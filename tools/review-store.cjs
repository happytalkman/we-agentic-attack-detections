"use strict";
const fs=require("node:fs");
const path=require("node:path");
const journal=require("./dashboard/journal.js");
const revisions=require("./dashboard/revisions.js");
const monthly=require("./dashboard/monthly.js");
const improvements=require("./dashboard/improvements.js");
const maintenance=require("./review-maintenance.cjs");

class Conflict extends Error {}

function openStore(filename,namespace,limits=null) {
  // Require SQLite lazily so file-only builds and the read-only monitor still work on Node 20.
  const {DatabaseSync}=require("node:sqlite");
  fs.mkdirSync(path.dirname(filename),{mode:0o700,recursive:true});
  const existing=fs.existsSync(filename);
  const fd=fs.openSync(filename,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600);
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile() || (process.platform!=="win32" && (stat.mode&0o077))) throw Error("private file required");
  } finally {fs.closeSync(fd);}
  const db=new DatabaseSync(filename);
  try{
    db.exec("PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF");
    if(existing)maintenance.inspect(db);
    db.exec(`
      CREATE TABLE IF NOT EXISTS reviews(
        scope TEXT NOT NULL, id TEXT NOT NULL, history TEXT NOT NULL, state TEXT NOT NULL,
        PRIMARY KEY(scope,id)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS observed(
        scope TEXT NOT NULL, id TEXT NOT NULL, ts INTEGER NOT NULL, event TEXT NOT NULL,
        PRIMARY KEY(scope,id)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS observed_age ON observed(scope,ts);
      CREATE TABLE IF NOT EXISTS sla(
        scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, limits TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS rule_changes(
        scope TEXT PRIMARY KEY, entries TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS monthly_targets(
        scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, targets TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS improvements(
        scope TEXT PRIMARY KEY, entries TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS coverage(
        scope TEXT NOT NULL, first INTEGER NOT NULL, until INTEGER NOT NULL,
        PRIMARY KEY(scope,first)) WITHOUT ROWID;`);
  }catch(err){db.close();throw err;}
  const scope=mode=>JSON.stringify([namespace,mode]);
  const settingsKey=JSON.stringify(namespace);
  function monthlyGoals(mode){
    const row=db.prepare("SELECT revision,targets FROM monthly_targets WHERE scope=?").get(scope(mode));
    return row?{revision:row.revision,limits:monthly.validate(JSON.parse(row.targets))}:
      {revision:0,limits:monthly.defaults};
  }
  function setMonthlyGoals(mode,revision,values){
    const limits=monthly.validate(values);
    transaction(()=>{
      if(monthlyGoals(mode).revision!==revision)throw new Conflict();
      db.prepare("INSERT OR REPLACE INTO monthly_targets(scope,revision,targets) VALUES(?,?,?)")
        .run(scope(mode),revision+1,JSON.stringify(limits));
    });
    runMaintenance();
    return {revision:revision+1,limits};
  }
  function historyTable(table,codec){
    const readEntries=db.prepare(`SELECT entries FROM ${table} WHERE scope=?`);
    const writeEntries=db.prepare(`INSERT OR REPLACE INTO ${table}(scope,entries) VALUES(?,?)`);
    function list(mode){
      const row=readEntries.get(scope(mode));
      return row?codec.validate(JSON.parse(row.entries)):[];
    }
    function append(mode,entries){
      const next=codec.validate(entries);
      transaction(()=>{
        try{codec.extension(list(mode),next);}
        catch{throw new Conflict();}
        writeEntries.run(scope(mode),JSON.stringify(next));
      });
      runMaintenance();
    }
    return {list,append};
  }
  const {list:changes,append:appendChanges}=historyTable("rule_changes",revisions);
  const actions=historyTable("improvements",improvements);
  const readGoals=db.prepare("SELECT revision,limits FROM sla WHERE scope=?");
  function goals(){
    const row=readGoals.get(settingsKey);
    return row?{revision:row.revision,limits:journal.validateTargets(JSON.parse(row.limits))}:
      {revision:0,limits:journal.targets};
  }
  function setGoals(revision,values){
    const limits=journal.validateTargets(values);
    transaction(()=>{
      if(goals().revision!==revision)throw new Conflict();
      db.prepare("INSERT OR REPLACE INTO sla(scope,revision,limits) VALUES(?,?,?)")
        .run(settingsKey,revision+1,JSON.stringify(limits));
    });
    runMaintenance();
    return {revision:revision+1,limits};
  }
  function covers(start,end){
    return !!db.prepare("SELECT 1 FROM coverage WHERE scope=? AND first<=? AND until>=?")
      .get(scope("api"),start,end);
  }
  function markWindow(key,start,end){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<=start)throw Error("invalid interval");
    const overlaps=db.prepare("SELECT min(first) AS earliest,max(until) AS latest FROM coverage WHERE scope=? AND first<=? AND until>=?");
    const range=overlaps.get(key,end,start);
    db.prepare("DELETE FROM coverage WHERE scope=? AND first<=? AND until>=?").run(key,end,start);
    db.prepare("INSERT INTO coverage VALUES(?,?,?)").run(key,Math.min(start,range.earliest??start),Math.max(end,range.latest??end));
  }
  const read=db.prepare("SELECT id,history FROM reviews WHERE scope=?");
  const archived=db.prepare("SELECT id,event FROM observed WHERE scope=? AND ts>=? AND ts<? ORDER BY ts");
  function archive(start,end){
    return archived.all(scope("api"),start,end).map(row=>({...JSON.parse(row.event),archiveKey:row.id}));
  }
  // Only counts for the dashboard's comparison pass through to the browser.
  const baseline=db.prepare(`SELECT json_extract(event,'$.source') AS source,
      json_extract(event,'$.severity') AS severity,json_extract(event,'$.fw') AS fw,count(*) AS n
      FROM observed WHERE scope=? AND ts>=? AND ts<? GROUP BY source,severity,fw`);
  function comparison(start,end){
    if(!covers(start,end))return null;
    return baseline.all(scope("api"),start,end).map(r=>({...r,fw:JSON.parse(r.fw)}));
  }
  const current=db.prepare("SELECT history FROM reviews WHERE scope=? AND id=?");
  const put=db.prepare(`INSERT INTO reviews(scope,id,history,state) VALUES(?,?,?,?)
    ON CONFLICT(scope,id) DO UPDATE SET history=excluded.history,state=excluded.state`);
  const observe=db.prepare("INSERT OR IGNORE INTO observed(scope,id,ts,event) VALUES(?,?,?,?)");
  const old=db.prepare(`SELECT o.id,o.event FROM observed o LEFT JOIN reviews r ON r.scope=o.scope AND r.id=o.id
    WHERE o.scope=? AND o.ts<? AND (r.state IS NULL OR r.state IN ('open','active')) ORDER BY o.ts`);
  const status={day:"",failed:false};
  let retryAt=0;
  function runMaintenance(){
    const now=Date.now();
    if(!limits || status.day===maintenance.stamp(now) || now<retryAt)return;
    try{
      const result=maintenance.maintain(db,filename,limits,now);
      status.failed=false;
      if(!result)return;
      status.day=result.day;
      console.log("SQLite 백업 확인  "+result.destination+" · 처리 이력 정리 "+result.removed+"건 · 백업 정리 "+result.expired+"개");
    }catch{
      // The original write is already committed. Do not report it as failed.
      status.failed=true;
      retryAt=now+60000;
      console.error("SQLite 백업 또는 정리 실패 · DB 무결성, 경로, 권한과 남은 공간을 확인하세요. 1분 뒤 재시도합니다.");
    }
  }
  runMaintenance();
  const timer=limits?setInterval(runMaintenance,60000).unref():null;
  function transaction(action){
    db.exec("BEGIN IMMEDIATE");
    try{action();db.exec("COMMIT");}
    catch(err){db.exec("ROLLBACK");throw err;}
  }
  function load(mode){
    return journal.encode(mode,read.all(scope(mode)).map(row=>[row.id,JSON.parse(row.history)]));
  }
  function save(mode,records){
    const key=scope(mode);
    transaction(()=>{
      for(const [id,list] of records){
        const prev=current.get(key,id);
        if(prev && !journal.extendsHistory(JSON.parse(prev.history),list))throw new Conflict();
        put.run(key,id,JSON.stringify(list),list.at(-1).state);
      }
    });
    runMaintenance();
  }
  // Retain only normalized API fields, never source responses or credentials.
  function track(events,start,end){
    const key=scope("api"),log=journal.create("api");
    log.index(events);
    transaction(()=>{
      for(const e of events) observe.run(key,log.key(e),e.ts,JSON.stringify(e));
      if(end!==undefined)markWindow(key,start,end);
    });
    runMaintenance();
    // A closed sibling can disappear from a set of otherwise identical rows.
    // Preserve the original occurrence key so the remaining records stay editable.
    const past=old.all(key,start).map(row=>({...JSON.parse(row.event),archiveKey:row.id}));
    log.restore(load("api"),events);
    return {past,log};
  }
  return {load,save,track,archive,comparison,goals,setGoals,monthlyGoals,setMonthlyGoals,changes,appendChanges,actions,covers,status,close:()=>{clearInterval(timer);db.close();}};
}

// Writes require the random session URL, exact loopback origin and JSON content type.
async function historyRequest(req,res,store,mode,host,changeSummary=null) {
  const actionMode=mode.startsWith("actions/")?mode.slice(8):null;
  const monthlyMode=mode.startsWith("monthly/")?mode.slice(8):null;
  const settings=mode==="goals"||!!monthlyMode;
  res.setHeader("Content-Type","application/json; charset=utf-8");
  try {
    if(req.method==="GET"){
      if(actionMode)return res.end(improvements.encode(actionMode,store.actions.list(actionMode)));
      if(changeSummary){
        const entries=store.changes(mode);
        return res.end(JSON.stringify({entries,results:changeSummary(entries)}));
      }
      if(monthlyMode)return res.end(JSON.stringify(store.monthlyGoals(monthlyMode)));
      return res.end(settings?JSON.stringify(store.goals()):store.load(mode));
    }
    if(req.method!=="POST" || req.headers.origin!=="http://"+host ||
        req.headers["content-type"]!=="application/json")return res.writeHead(403).end();
    const chunks=[];
    let size=0;
    for await(const chunk of req){
      size+=chunk.length;
      if(size>(settings?4096:20_000_000)){res.writeHead(413).end();return;}
      chunks.push(chunk);
    }
    const text=Buffer.concat(chunks).toString("utf8");
    if(actionMode||changeSummary){
      let entries;
      try{entries=actionMode?improvements.parse(JSON.parse(text),actionMode):revisions.parse(JSON.parse(text),mode);}
      catch{return res.writeHead(400).end();}
      if(actionMode)store.actions.append(actionMode,entries);
      else store.appendChanges(mode,entries);
      return res.writeHead(204).end();
    }
    if(settings){
      let data;
      try{
        data=JSON.parse(text);
        if(!Number.isSafeInteger(data.revision)||data.revision<0)throw Error();
        if(monthlyMode)monthly.validate(data.limits);
        else journal.validateTargets(data.limits);
      }catch{return res.writeHead(400).end();}
      if(monthlyMode)return res.end(JSON.stringify(store.setMonthlyGoals(monthlyMode,data.revision,data.limits)));
      return res.end(JSON.stringify(store.setGoals(data.revision,data.limits)));
    }
    let records;
    try{records=journal.parse(text,mode);}
    catch{return res.writeHead(400).end();}
    store.save(mode,records);
    res.writeHead(204).end();
  }catch(err){res.writeHead(err instanceof Conflict?409:500).end();}
}
module.exports={openStore,historyRequest,Conflict};
