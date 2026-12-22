"use strict";
const fs=require("node:fs");
const path=require("node:path");
const {randomBytes}=require("node:crypto");
const journal=require("./dashboard/journal.js");
const revisions=require("./dashboard/revisions.js");
const monthly=require("./dashboard/monthly.js");
const improvements=require("./dashboard/improvements.js");
const DAY=86400000;
const stamp=now=>new Date(now+9*3600000).toISOString().slice(0,10);

function policy(env){
  function days(name,min){
    const value=env[name]??"0";
    if(!/^(0|[1-9]\d*)$/.test(value) || (+value!==0 && (+value<min || +value>36500)))
      throw Error(name+" 값은 0 또는 "+min+"~36500 범위의 일수여야 합니다.");
    return Number(value);
  }
  return {reviews:days("AAD_REVIEW_RETENTION_DAYS",7),backups:days("AAD_BACKUP_RETENTION_DAYS",1)};
}

function readOnly(filename,action){
  const stat=fs.lstatSync(filename);
  if(!stat.isFile() || !stat.size || (process.platform!=="win32" && (stat.mode&0o077)))
    throw Error("private database required");
  const {DatabaseSync}=require("node:sqlite");
  const db=new DatabaseSync(filename,{readOnly:true});
  try{
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000");
    return action(db);
  }finally{db.close();}
}

// Check the application records too. SQLite page checks alone cannot catch
// a stale state column or unreadable history in a structurally valid file.
function inspect(db){
  const result=db.prepare("PRAGMA integrity_check").all();
  if(result.length!==1 || result[0].integrity_check!=="ok")throw Error("integrity");
  const schema=db.prepare("SELECT type,name FROM sqlite_schema WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  // Backups from before SLA persistence have only observed and reviews.
  const tables=schema.map(r=>r.name).join(",");
  if(schema.some(r=>r.type!=="table") || !["observed,reviews","coverage,observed,reviews,sla","coverage,observed,reviews,rule_changes,sla",
    "coverage,monthly_targets,observed,reviews,rule_changes,sla",
    "coverage,improvements,monthly_targets,observed,reviews,rule_changes,sla"].includes(tables))throw Error("schema");
  if(schema.length>=7){
    for(const row of db.prepare("SELECT scope,entries FROM improvements").iterate()){
      if(!["api","example","file"].includes(JSON.parse(row.scope)[1]))throw Error("mode");
      improvements.validate(JSON.parse(row.entries));
    }
  }
  if(schema.length>=6){
    for(const row of db.prepare("SELECT scope,revision,targets FROM monthly_targets").iterate()){
      if(!["api","example","file"].includes(JSON.parse(row.scope)[1])||!Number.isSafeInteger(row.revision)||row.revision<1)throw Error("monthly targets");
      monthly.validate(JSON.parse(row.targets));
    }
  }
  if(schema.length>=5){
    for(const row of db.prepare("SELECT scope,entries FROM rule_changes").iterate()){
      if(!["api","example","file"].includes(JSON.parse(row.scope)[1]))throw Error("mode");
      revisions.validate(JSON.parse(row.entries));
    }
  }
  if(schema.length>=4){
    for(const row of db.prepare("SELECT revision,limits FROM sla").iterate()){
      if(!Number.isSafeInteger(row.revision)||row.revision<1)throw Error("revision");
      journal.validateTargets(JSON.parse(row.limits));
    }
    if(db.prepare("SELECT 1 FROM coverage WHERE typeof(first)!='integer' OR typeof(until)!='integer' OR until<=first LIMIT 1").get())throw Error("coverage");
  }
  let reviews=0,observed=0;
  for(const row of db.prepare("SELECT scope,id,history,state FROM reviews").iterate()){
    const [,mode]=JSON.parse(row.scope);
    if(!["api","example","file"].includes(mode))throw Error("mode");
    const values=JSON.parse(row.history);
    const checked=journal.parse(journal.encode(mode,[[row.id,values]]),mode);
    if(checked.get(row.id).at(-1).state!==row.state)throw Error("state");
    reviews++;
  }
  const index=journal.create("api");
  for(const row of db.prepare("SELECT scope,id,ts,event FROM observed").iterate()){
    const e=JSON.parse(row.event);
    if(JSON.parse(row.scope)[1]!=="api" || !row.id || !Number.isSafeInteger(row.ts) ||
       e.ts!==row.ts || !["Splunk","Elastic"].includes(e.source) || typeof e.rule!=="string" ||
       typeof e.entity!=="string" || !Array.isArray(e.fw) || !e.fw.every(f=>typeof f==="string") ||
       !["unknown","informational","low","medium","high","critical"].includes(e.severity))
      throw Error("event");
    if("archiveKey" in e)throw Error("event");
    index.index([e]);
    const key=index.key(e);
    if(row.id!==key && !(row.id.startsWith(key) && /^#\d+\.\d+$/.test(row.id.slice(key.length))))throw Error("event key");
    observed++;
  }
  return {reviews,observed};
}
const check=filename=>readOnly(filename,inspect);

// Publish only a complete, independently checked SQLite file. Never replace a
// target or attach old rollback/WAL files to a new database.
function snapshot(source,destination){
  const temp=destination+"."+randomBytes(12).toString("hex")+".partial";
  const assertFree=()=>{
    for(const suffix of ["","-journal","-wal","-shm"]){
      if(fs.lstatSync(destination+suffix,{throwIfNoEntry:false}))throw Error("occupied");
    }
  };
  assertFree();
  fs.writeFileSync(temp,"",{mode:0o600,flag:"wx"});
  try{
    readOnly(source,db=>{
      inspect(db);
      db.prepare("VACUUM INTO ?").run(temp);
    });
    const counts=check(temp);
    assertFree();
    fs.linkSync(temp,destination);
    return counts;
  }finally{fs.unlinkSync(temp);}
}

function folderFor(file){
  const folder=file+".backups";
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const stat=fs.lstatSync(folder);
  if(!stat.isDirectory() || (process.platform!=="win32" && (stat.mode&0o077)))throw Error("private folder required");
  return folder;
}

function manualBackup(file){
  const destination=path.join(folderFor(file),"manual-"+Date.now()+"-"+randomBytes(5).toString("hex")+".sqlite");
  snapshot(file,destination);
  return destination;
}

// Only terminal histories qualify. The timestamp is the last edit, including
// any reassignment or note after resolution. Keep recent observations as well.
const eligible=`SELECT r.scope,r.id FROM reviews r
  LEFT JOIN observed o ON r.scope=o.scope AND r.id=o.id
  WHERE r.state IN ('done','falsePositive')
    AND json_extract(r.history,'$[#-1].at') < ?
    AND (o.ts IS NULL OR o.ts < ?)`;
function expiredBackups(file,days,now){
  if(!days || !fs.existsSync(file+".backups"))return [];
  const folder=file+".backups";
  if(!fs.lstatSync(folder).isDirectory())throw Error("folder");
  const cutoff=stamp(now-days*DAY);
  return fs.readdirSync(folder,{withFileTypes:true}).filter(entry=>{
    const match=/^auto-(\d{4}-\d\d-\d\d)\.sqlite$/.exec(entry.name);
    if(!entry.isFile() || !match || match[1]>=cutoff)return false;
    const name=path.join(folder,entry.name);
    if(["-wal","-shm","-journal"].some(suffix=>fs.existsSync(name+suffix)))return false;
    try{check(name);return true;}catch{return false;}
  }).map(entry=>path.join(folder,entry.name));
}
function plan(file,limits,now=Date.now()){
  return readOnly(file,db=>{
    inspect(db);
    const cutoff=now-limits.reviews*DAY;
    const count=limits.reviews?db.prepare("SELECT count(*) AS n FROM ("+eligible+")").get(cutoff,cutoff).n:0;
    return {reviews:count,backups:expiredBackups(file,limits.backups,now).length};
  });
}

function maintain(db,file,limits,now=Date.now()){
  const day=stamp(now);
  const destination=path.join(folderFor(file),"auto-"+day+".sqlite");
  let removed=0,created=false;
  // A separate read-only connection takes the snapshot while this connection
  // holds the writer reservation. No concurrent changes can slip into the purge.
  db.exec("BEGIN IMMEDIATE");
  try{
    if(fs.existsSync(destination)){
      check(destination);
    }else{
      if(!db.prepare("SELECT EXISTS(SELECT 1 FROM observed) OR EXISTS(SELECT 1 FROM reviews) OR EXISTS(SELECT 1 FROM sla) OR EXISTS(SELECT 1 FROM rule_changes) OR EXISTS(SELECT 1 FROM monthly_targets) OR EXISTS(SELECT 1 FROM improvements) AS active").get().active){
        db.exec("COMMIT");
        return null;
      }
      snapshot(file,destination);
      created=true;
      if(limits.reviews){
        const cutoff=now-limits.reviews*DAY;
        db.exec("CREATE TEMP TABLE expired(scope TEXT,id TEXT,PRIMARY KEY(scope,id)) WITHOUT ROWID");
        db.prepare("INSERT INTO expired "+eligible).run(cutoff,cutoff);
        // Once observations have been removed we can no longer attest to an
        // uninterrupted window before the retention cutoff for that source.
        db.prepare("DELETE FROM coverage WHERE until<=? AND scope IN (SELECT scope FROM expired)").run(cutoff);
        db.prepare("UPDATE coverage SET first=? WHERE first<? AND scope IN (SELECT scope FROM expired)").run(cutoff,cutoff);
        db.exec("DELETE FROM observed WHERE (scope,id) IN (SELECT scope,id FROM expired)");
        removed=db.prepare("DELETE FROM reviews WHERE (scope,id) IN (SELECT scope,id FROM expired)").run().changes;
        db.exec("DROP TABLE temp.expired");
      }
    }
    db.exec("COMMIT");
  }catch(err){db.exec("ROLLBACK");throw err;}
  const old=expiredBackups(file,limits.backups,now);
  for(const name of old)fs.unlinkSync(name);
  return {day,created,removed,expired:old.length,destination};
}
module.exports={check,inspect,policy,plan,snapshot,manualBackup,maintain,stamp};

