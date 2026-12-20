#!/usr/bin/env node
"use strict";
// Credentials stay in the monitor. Persistence is opt-in and limited to loopback.
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const http=require("node:http");
const {randomBytes}=require("node:crypto");
const {configure,collect,SourceError}=require("./siem.cjs");
const {openStore,historyRequest}=require("./review-store.cjs");
const maintenance=require("./review-maintenance.cjs");
const daily=require("./dashboard/daily.js");
const quality=require("./dashboard/quality.js");
const revisions=require("./dashboard/revisions.js");
const monthly=require("./dashboard/monthly.js");
const improvements=require("./dashboard/improvements.js");
const journal=require("./dashboard/journal.js");
const {example}=require("./dashboard/data.js");
const DAY=86400000;
const page=fs.readFileSync(path.join(__dirname,"../deploy/dashboard/index.html"),"utf8");
const db=JSON.parse(page.match(/id="catalog">([^<]+)<\/script>/)[1]);

function saveReport(folder,day,events,sources,demo=false,log=null,kind="daily",settings={}) {
  const span=daily.period(day,kind);
  const file=path.join(folder,daily.filename(span,kind,demo,settings.operationsOnly));
  const options={sources,label:demo?"예시 경보":"API 조회",log,kind,...settings};
  if(demo){
    const prev=daily.previous(span,kind);
    if(events.at(-1)?.ts<=prev.start && events[0].ts>=span.end)options.prior=daily.totals(events,prev.start,prev.end);
  }
  if(demo && kind!=="daily"){
    const asOf=events[0].ts;
    const sample=journal.create("example");
    sample.index(events);
    // Synthetic assignments exist only in preview files, never in the live journal.
    events.forEach((e,i)=>{
      const at=e.ts+(15+(i*47)%480)*60000;
      if(at>asOf || i%11===0)return;
      sample.record([e],{owner:"관제 "+(i%3+1)+"조",state:i%7===0?"active":i%5===0?"falsePositive":"done"},at);
    });
    const dates=daily.date(events.at(-1).ts)+" – "+daily.date(asOf);
    if(options.operationsOnly){
      const rule=events.find(e=>e.uuid==="repeat-0-0");
      const date=new Date(Date.parse(db.date)-8*DAY).toISOString().slice(0,10);
      if(rule)options.assessments=revisions.local([{...rule,date,days:3,objective:"repeat"}],events,sample,events.at(-1).ts,asOf);
    }
    Object.assign(options,{asOf,log:sample,showOwners:true,
      coverage:"가상 경보와 처리 기록입니다. 예시 자료 범위는 "+dates+" KST입니다. 범위 밖의 자료는 포함되지 않습니다."});
  }
  const text=daily.html(events,db,day,options);
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const temp=file+"."+randomBytes(8).toString("hex");
  fs.writeFileSync(temp,text,{mode:0o600,flag:"wx"});
  try {
    // Preserve existing reports, including those made before a restart.
    fs.linkSync(temp,file);
  } catch(e) {
    if (e.code!=="EEXIST") throw e;
    return false;
  } finally {
    fs.unlinkSync(temp);
  }
  return true;
}

// 09:00 Korea time falls at 00:00 UTC. Use the most recent completed reporting window.
function dueDay(now) {
  return new Date(now-DAY).toISOString().slice(0,10);
}

// At 09:00 KST the UTC calendar advances. Use the last period whose
// following morning has already reached that cutoff, including on restart.
function duePeriod(now,kind){
  const current=daily.period(new Date(now).toISOString().slice(0,10),kind);
  return daily.previous(current,kind);
}

function periodRows(state,store,span,cutoff){
  const older=span.start<cutoff?store.archive(span.start,Math.min(cutoff,span.end)):[];
  return older.concat(state.events.filter(e=>e.ts>=span.start && e.ts<span.end));
}
function storedHistory(store,rows){
  const history=journal.create("api");
  history.index(rows);
  history.restore(store.load("api"),rows);
  return history;
}
function priorData(state,store,span,kind,cutoff){
  const prev=daily.previous(span,kind);
  if(span.end>state.updated || (prev.start<cutoff && !store?.covers(prev.start,span.end)))return {};
  const rows=periodRows(state,store,prev,cutoff);
  const history=store?storedHistory(store,rows):null;
  return {prior:daily.totals(rows,prev.start,prev.end),previousRules:quality.analyze(rows,db,history,state.sources).rows};
}

function monitor(sources,folder,interval,store=null) {
  const state={sources:Object.keys(sources),interval,events:[],updated:null,error:"",report:""};
  let completed="";
  async function tick(now=Date.now()) {
    const end=Math.floor(now/1000)*1000, start=Math.floor(end/DAY)*DAY-6*DAY;
    let log=null;
    try {
      const events=await collect(sources,db,start,end);
      if(store){
        try{
          const tracked=store.track(events,start,end);
          log=tracked.log;
          const baseline=store.comparison(start-7*DAY,end-7*DAY);
          Object.assign(state,{past:tracked.past,baseline});
        }catch{throw new SourceError("SQLite 저장 실패 · 갱신 보류");}
      }
      Object.assign(state,{events,updated:end,error:""});
    } catch(e) {
      state.error=e instanceof SourceError?e.message:"조회 실패";
      return;
    }
    const day=dueDay(end);
    if (completed===day) return;
    const messages=[];
    let failed=false;
    for(const kind of store?["daily","weekly","monthly"]:["daily"]){
      const span=duePeriod(end,kind);
      const label=daily.kinds[kind];
      try{
        if(fs.existsSync(path.join(folder,span.file))){
          messages.push(label+" 기존 파일 유지");
          continue;
        }
        if(kind!=="daily" && !store.covers(span.start,span.end)){
          messages.push(label+" 보류(수집 기간 부족)");
          continue;
        }
        let rows=state.events,history=log;
        if(kind!=="daily"){
          rows=periodRows(state,store,span,start);
          history=storedHistory(store,rows);
        }
        const previous=priorData(state,store,span,kind,start);
        saveReport(folder,span.first,rows,state.sources,false,history,kind,
          {limits:store?.goals().limits,asOf:end,generated:end,...previous});
        messages.push(label+" "+span.first+" 저장됨");
      }catch{
        failed=true;
        messages.push(label+" 보고서 저장 실패");
      }
    }
    if(!failed)completed=day;
    state.report=messages.join(" · ");
  }
  return {tick,state};
}

function assessStored(state,store,entries){
  if(!state?.updated || !entries.length)return [];
  const cutoff=Math.floor(state.updated/DAY)*DAY-6*DAY;
  // Read overlapping archive ranges once, preserving original occurrence keys.
  const windows=revisions.plan(entries,0,state.updated,store.covers);
  const keys=new Set(),ranges=[];
  for(const {i,status,start,end} of windows){
    if(status)continue;
    keys.add(quality.keyOf(entries[i]));
    if(start<cutoff)ranges.push([start,Math.min(end,cutoff)]);
  }
  if(!keys.size)return windows;
  const rows=[...state.events];
  let until=-Infinity;
  for(const [first,end] of ranges.sort((a,b)=>a[0]-b[0])){
    if(end<=until)continue;
    for(const e of store.archive(Math.max(first,until),end)){
      if(keys.has(quality.keyOf(e)))rows.push(e);
    }
    until=end;
  }
  const log=storedHistory(store,rows);
  return revisions.assess(entries,windows,rows,log);
}

function monthlyReader(state,store){
  const cutoff=Math.floor(state.updated/DAY)*DAY-6*DAY;
  const limits=store.goals().limits;
  const history=journal.create("api",journal.parse(store.load("api"),"api"));
  // Read only the requested months. Index before platform filtering.
  const readMonth=span=>{
    const rows=periodRows(state,store,span,cutoff);
    history.index(rows);
    return rows;
  };
  return (spans,source)=>monthly.collectByMonth(spans,readMonth,history,
    {first:spans[0].start,until:state.updated,source,limits,covers:store.covers});
}

function localServer(state,store=null) {
  const route="/"+randomBytes(24).toString("hex")+"/";
  const live=page.replace("connect-src 'none'","connect-src 'self'").replace("<body>",
    "<body"+(state?' data-monitor="true"':'')+(store?' data-store="true"':'')+">");
  const modes=state?["api"]:["file","example"];
  const server=http.createServer((req,res)=>{
    const host="127.0.0.1:"+server.address().port;
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("X-Frame-Options","DENY");
    res.setHeader("Cross-Origin-Resource-Policy","same-origin");
    if (req.headers.host!==host || (req.headers.origin && req.headers.origin!=="http://"+host)) {
      res.writeHead(404).end();
      return;
    }
    const mode=modes.find(m=>req.url===route+"history/"+m);
    if(store && mode)return historyRequest(req,res,store,mode,host);
    const changeMode=modes.find(m=>req.url===route+"revisions/"+m);
    if(store && changeMode)return historyRequest(req,res,store,changeMode,host,entries=>assessStored(state,store,entries));
    if(store && req.url===route+"goals")return historyRequest(req,res,store,"goals",host);
    const targetMode=modes.find(m=>req.url===route+"monthly-goals/"+m);
    if(store && targetMode)return historyRequest(req,res,store,"monthly/"+targetMode,host);
    const actionMode=modes.find(m=>req.url===route+"actions/"+m);
    if(store && actionMode)return historyRequest(req,res,store,"actions/"+actionMode,host);
    if(store && state?.updated && req.method==="GET" && req.url.startsWith(route+"effects/")){
      const match=/^(\d+)\/(\d+)$/.exec(req.url.slice((route+"effects/").length));
      if(!match)return res.writeHead(400).end();
      try{
        const entries=store.actions.list("api");
        if(Number(match[1])!==state.updated||Number(match[2])!==entries.length)return res.writeHead(409).end();
        const results=improvements.effects(entries,monthlyReader(state,store));
        res.setHeader("Content-Type","application/json; charset=utf-8");
        return res.end(JSON.stringify(results));
      }catch{return res.writeHead(500).end();}
    }
    if(store && state?.updated && req.method==="GET" && req.url.startsWith(route+"drivers/")){
      const match=/^(\d+)\/(\d{4}-\d\d)\/(all|Splunk|Elastic)\/([a-z]+)$/.exec(req.url.slice((route+"drivers/").length));
      if(!match)return res.writeHead(400).end();
      const [,updated,month,source,metric]=match;
      if(!monthly.keys.includes(metric)||month<"1970-01"||month>daily.date(state.updated).slice(0,7)||
         source!=="all"&&!state.sources.includes(source))return res.writeHead(400).end();
      if(Number(updated)!==state.updated)return res.writeHead(409).end();
      let span;
      try{span=daily.period(month+"-01","monthly");}catch{return res.writeHead(400).end();}
      try{
        if(span.end>state.updated||!store.covers(span.start,span.end))return res.writeHead(409).end();
        const cutoff=Math.floor(state.updated/DAY)*DAY-6*DAY;
        const rows=periodRows(state,store,span,cutoff).filter(e=>source==="all"||e.source===source);
        const log=storedHistory(store,rows),limits=store.goals().limits;
        const goal=store.monthlyGoals("api").limits[metric];
        const [row]=monthly.collect([span],rows,log,{first:span.start,until:span.end,limits});
        const drivers=improvements.drivers(row,rows,log,limits,metric,goal);
        res.setHeader("Content-Type","application/json; charset=utf-8");
        return res.end(JSON.stringify({goal,value:row.values[metric],base:row.bases[metric],drivers}));
      }catch{return res.writeHead(500).end();}
    }
    if(store && state?.updated && req.method==="GET" && req.url.startsWith(route+"months/")){
      const m=/^(\d+)\/(\d{4}-\d\d)\/(3|6|12)\/(all|Splunk|Elastic)$/.exec(req.url.slice((route+"months/").length));
      if(!m||m[2]>daily.date(state.updated).slice(0,7)||m[4]!=="all"&&!state.sources.includes(m[4]))return res.writeHead(400).end();
      if(Number(m[1])!==state.updated)return res.writeHead(409).end();
      let spans;
      try{spans=monthly.periods(m[2],Number(m[3]));}catch{return res.writeHead(400).end();}
      try{
        const totals=monthlyReader(state,store)(spans,m[4]==="all"?"":m[4]);
        res.setHeader("Content-Type","application/json; charset=utf-8");
        return res.end(JSON.stringify(totals));
      }catch{return res.writeHead(500).end();}
    }
    // Return rule totals only. Group after filtering so repeat windows match the dashboard.
    if(store && state?.updated && req.method==="GET" && req.url.startsWith(route+"quality/")){
      const [path,query]=req.url.slice((route+"quality/").length).split("?");
      const m=/^(\d+)\/(\d{4}-\d\d-\d\d)\/(1|3|7|14|30)$/.exec(path);
      if(!m)return res.writeHead(400).end();
      if(Number(m[1])!==state.updated)return res.writeHead(409).end();
      const span=quality.windows(m[2],Number(m[3]),state.updated);
      if(!span)return res.writeHead(400).end();
      try{
        res.setHeader("Content-Type","application/json; charset=utf-8");
        if(!store.covers(span.start,span.end))return res.end("null");
        const filters=new URLSearchParams(query);
        const source=filters.get("source"),severity=filters.get("severity"),fw=filters.get("framework");
        const cutoff=Math.floor(state.updated/DAY)*DAY-6*DAY;
        const rows=periodRows(state,store,span,cutoff);
        const history=storedHistory(store,rows);
        const selected=rows.filter(e=>(!source||source===e.source)&&(!severity||severity===e.severity)&&(!fw||e.fw.includes(fw)));
        return res.end(JSON.stringify(quality.track(selected,db,history,state.sources,span)));
      }catch{return res.writeHead(500).end();}
    }
    // Read only the older partition. The browser already has the recent snapshot.
    if(store && state?.updated && req.method==="GET" && req.url.startsWith(route+"archive/")){
      const m=/^(daily|weekly|monthly)\/(\d{4}-\d\d-\d\d)\/(\d+)(\/quality)?$/.exec(req.url.slice((route+"archive/").length));
      if(!m)return res.writeHead(400).end();
      const cutoff=Math.floor(state.updated/DAY)*DAY-6*DAY;
      if(Number(m[3])!==cutoff)return res.writeHead(409).end();
      try{
        const span=daily.period(m[2],m[1]);
        const rows=store.archive(span.start,Math.min(span.end,cutoff));
        const {prior,previousRules}=priorData(state,store,span,m[1],cutoff);
        if(prior)res.setHeader("X-Previous-Counts",JSON.stringify(prior));
        res.setHeader("Content-Type","application/json; charset=utf-8");
        return res.end(JSON.stringify(m[4]?{rows,previousRules}:rows));
      }catch{return res.writeHead(500).end();}
    }
    if(store && req.method==="GET" && req.url===route+"maintenance"){
      res.setHeader("Content-Type","application/json; charset=utf-8");
      return res.end(JSON.stringify(store.status));
    }
    if (req.method!=="GET" || (req.url!==route && !(state && req.url===route+"snapshot"))) {
      res.writeHead(404).end();
      return;
    }
    const dashboard=req.url===route;
    res.setHeader("Content-Type",(dashboard?"text/html":"application/json")+"; charset=utf-8");
    res.end(dashboard?live:JSON.stringify(state));
  });
  return {server,route};
}

function retention(env){
  try{return maintenance.policy(env);}
  catch(err){throw new SourceError(err.message);}
}

function databaseCommand(args,file,env){
  const [command,input,output]=args;
  const usage="사용법: node tools/monitor.cjs db-check [FILE] | db-backup | db-plan | db-restore BACKUP NEW_FILE";
  try{
    if(command==="db-check" && args.length<=2){
      const counts=maintenance.check(input?path.resolve(input):file);
      console.log("SQLite 무결성 정상 · 처리 이력 "+counts.reviews+"건 · API 경보 "+counts.observed+"건");
    }else if(command==="db-backup" && args.length===1){
      console.log("검증된 SQLite 백업  "+maintenance.manualBackup(file));
    }else if(command==="db-plan" && args.length===1){
      const result=maintenance.plan(file,retention(env));
      console.log("정리 대상 · 처리 이력 "+result.reviews+"건 · 자동 백업 "+result.backups+"개 · 변경 없음");
    }else if(command==="db-restore" && args.length===3 && input && output){
      const target=path.resolve(output);
      maintenance.snapshot(path.resolve(input),target);
      console.log("복구 파일 검증 완료  "+target);
      console.log("복구본으로 시작하려면 AAD_REVIEW_DB를 이 파일로 지정하세요.");
    }else throw new SourceError(usage);
  }catch(err){
    if(err instanceof SourceError)throw err;
    if(err.message==="occupied")throw new SourceError("대상 파일이나 SQLite 보조 파일이 있습니다. 새 경로를 지정하세요.");
    throw new SourceError("SQLite 작업 실패 · 파일 경로, 권한, 무결성, 여유 공간과 node:sqlite 지원을 확인하세요.");
  }
}

async function main(args,env) {
  const operationsOnly=["report","example"].includes(args[0])&&args.at(-1)==="--operations";
  if(operationsOnly)args=args.slice(0,-1);
  const [command,day,kind="daily"]=args;
  const file=path.resolve(env.AAD_REVIEW_DB||path.join(os.homedir(),".weagentic","reviews.sqlite"));
  if(command?.startsWith("db-"))return databaseCommand(args,file,env);
  const local=command==="local", persistent=local || (command==="serve" && day==="--store");
  const valid=local && args.length===1 ||
    command==="serve" && args.length===(persistent?2:1) ||
    command==="example" && args.length<=2 && Object.hasOwn(daily.kinds,day??"daily") ||
    command==="report" && args.length>=2 && args.length<=3 && Object.hasOwn(daily.kinds,kind);
  if(!valid){
    throw new SourceError("사용법: node tools/monitor.cjs local | serve [--store] | report YYYY-MM-DD [daily|weekly|monthly] [--operations] | example [daily|weekly|monthly] [--operations] | db-check | db-backup | db-plan | db-restore BACKUP NEW_FILE");
  }
  const folder=path.resolve(env.AAD_REPORT_DIR || path.join(os.homedir(),".weagentic","reports"));
  if(command==="example"){
    const rows=example(db);
    const preview=day??"daily";
    const anchor=preview==="weekly"?daily.date(daily.period(daily.date(rows[0].ts),"weekly").start-1):db.date;
    // Extend only the weekly preview with a synthetic earlier week for the comparison.
    if(preview==="weekly"){
      const earliest=rows.at(-1).ts;
      const earlier=rows.filter(e=>e.ts<earliest+7*DAY).map(e=>({...e,ts:e.ts-7*DAY,uuid:e.uuid?"prior-"+e.uuid:""}));
      rows.push(...earlier);
    }
    console.log(saveReport(folder,anchor,rows,["Splunk","Elastic"],true,null,preview,{operationsOnly})?"예시 보고서 저장":"기존 예시 보고서 유지");
    return;
  }
  const sources=local?{}:configure(env,db);
  if(command==="report"){
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day))throw new SourceError("YYYY-MM-DD 형식이 필요합니다.");
    const [start,end]=daily.bounds(day,kind);
    if(end>Date.now())throw new SourceError("한국 시각으로 종료된 기간을 선택하세요.");
    const events=await collect(sources,db,start,end);
    console.log(saveReport(folder,day,events,Object.keys(sources),false,null,kind,{operationsOnly})?daily.kinds[kind]+" 보고서 저장":"기존 보고서 유지");
    return;
  }
  const seconds=local?60:Number(env.AAD_INTERVAL_SECONDS || 60);
  if(!Number.isInteger(seconds)||seconds<30||seconds>3600)throw new SourceError("조회 주기는 30~3600초입니다.");
  let store=null;
  if(persistent){
    const limits=retention(env);
    const namespace=local?"local":[env.AAD_SPLUNK_URL||"",env.AAD_ELASTIC_URL||""];
    try{store=openStore(file,namespace,limits);}
    catch{throw new SourceError("SQLite 시작 실패 · node:sqlite 지원과 DB 경로, 파일 권한을 확인하고 db-check로 검사하세요.");}
    console.log("처리 이력 SQLite  "+file);
  }
  const {state,tick}=monitor(sources,folder,seconds,store);
  const {server,route}=localServer(local?null:state,store);
  if(store)server.once("close",()=>store.close());
  server.on("error",()=>{console.error("로컬 대시보드 시작 실패");process.exitCode=1;});
  server.listen(0,"127.0.0.1",async()=>{
    console.log("로컬 대시보드  http://127.0.0.1:"+server.address().port+route);
    if(local)return;
    console.log("보고서 폴더  "+folder);
    async function loop(){
      const started=Date.now();
      await tick(started);
      if(state.error)console.error(state.error);
      if(state.report.includes("실패"))console.error(state.report);
      setTimeout(loop,Math.max(1000,seconds*1000-(Date.now()-started)));
    }
    await loop();
  });
}
if(require.main===module)main(process.argv.slice(2),process.env).catch(e=>{
  console.error(e instanceof SourceError ? e.message : "실행 실패 · 날짜, 주소, 파일 권한을 확인하세요.");
  process.exitCode=1;
});
module.exports={monitor,localServer,dueDay,duePeriod,saveReport};
