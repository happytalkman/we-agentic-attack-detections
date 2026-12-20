const {test}=require("node:test");
const assert=require("node:assert/strict");
const {once}=require("node:events");
const {DatabaseSync}=require("node:sqlite");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const journal=require("../../tools/dashboard/journal.js");
const daily=require("../../tools/dashboard/daily.js");
const {localServer,monitor,duePeriod}=require("../../tools/monitor.cjs");
const {openStore,Conflict}=require("../../tools/review-store.cjs");
const maintenance=require("../../tools/review-maintenance.cjs");
const day=86400000,now=Date.parse("2024-04-01T09:00:00+09:00"); // Monday and first of the month.
function fixture(ctx){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"aad-schedule-"));
  const file=path.join(dir,"reviews.sqlite");
  ctx.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  return {dir,file};
}
const event=(ts,uuid)=>({ts,uuid,rule:"Demo",ruleId:"",entity:"local",fw:["test"],severity:"high",source:"Splunk"});
const limits={...journal.targets,high:17};

test("notification acknowledgement is independent of notes, closes and reopens",()=>{
  const log=journal.create("file"),a=event(now-day,"a"),b=event(now-2*day,"b");
  log.index([a,b]);
  const ack=new Map();
  const alerts=()=>log.deadlines([a,b],now,journal.targets,ack);
  assert.equal(alerts().unseen,2);
  assert.equal(alerts().expired[0].e,b);
  for(const {key,due,closed} of alerts().expired)ack.set(key,{due,closed});
  log.record([a],{note:"assigned",owner:"Kim",state:"active"},now);
  assert.equal(alerts().unseen,0);
  assert.equal(log.deadlines([a,b],now,limits,ack).unseen,2);
  log.record([a],{state:"done"},now);
  assert.equal(alerts().expired.length,1);
  log.record([a],{state:"active"},now);
  assert.equal(alerts().unseen,1);
  assert.equal(log.current(b).state,"open");
});

test("legacy database opens and settings survive backup, restore and stale writers",ctx=>{
  const {file,dir}=fixture(ctx);
  const old=openStore(file,"local");old.close();
  const legacy=new DatabaseSync(file);
  legacy.exec("DROP TABLE coverage; DROP TABLE sla; DROP TABLE rule_changes; DROP TABLE monthly_targets; DROP TABLE improvements");
  legacy.close();
  assert.deepEqual(maintenance.check(file),{reviews:0,observed:0});
  const first=openStore(file,"local"),other=openStore(file,"local");
  assert.equal(first.goals().revision,0);
  first.setGoals(0,limits);
  assert.throws(()=>other.setGoals(0,journal.targets),Conflict);
  first.close();other.close();
  const separate=openStore(file,"API");
  assert.equal(separate.goals().revision,0);
  separate.close();
  const target=path.join(dir,"restored.sqlite");
  maintenance.snapshot(maintenance.manualBackup(file),target);
  const restored=openStore(target,"local");
  assert.deepEqual(restored.goals(),{revision:1,limits});
  restored.close();
});

test("SLA endpoint validates origin, range, revision and request size",async ctx=>{
  const {file}=fixture(ctx),store=openStore(file,"local");
  const {server,route}=localServer(null,store);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  ctx.after(()=>{server.close();store.close();});
  const origin="http://127.0.0.1:"+server.address().port,url=origin+route+"goals";
  const send=(limits,from=origin)=>fetch(url,{method:"POST",headers:{origin:from,"content-type":"application/json"},
    body:JSON.stringify({limits,revision:0})});
  assert.equal((await send(limits,"https://other.invalid")).status,404);
  assert.equal((await send({...limits,low:0})).status,400);
  assert.equal((await send({...limits,other:1})).status,400);
  assert.equal((await send("x".repeat(5000))).status,413);
  assert.equal((await send(limits)).status,200);
  assert.equal((await send(journal.targets)).status,409);
  assert.deepEqual(await (await fetch(url)).json(),{revision:1,limits});
});

test("KST 09:00 rollover, previous monthly range and zero baselines",()=>{
  assert.equal(duePeriod(now-1,"weekly").first,"2024-03-18");
  assert.equal(duePeriod(now,"weekly").first,"2024-03-25");
  assert.equal(duePeriod(now-1,"monthly").last,"2024-02-29");
  assert.equal(duePeriod(now,"monthly").last,"2024-03-31");
  assert.equal(duePeriod(now-1,"daily").first,"2024-03-30");
  assert.equal(duePeriod(now,"daily").first,"2024-03-31");
  assert.match(daily.delta(3,0),/이전 0건/);
  assert.match(daily.delta(1,4),/-75.0%/);
  assert.equal(daily.delta(0,0),"변동 없음");
  assert.match(daily.comparison({total:1,high:0},null),/부족/);
});

test("complete stored periods generate once, compare prior observations and use stored goals after restart",async ctx=>{
  const {file,dir}=fixture(ctx);
  const setup=openStore(file,"api");
  setup.setGoals(0,limits);
  const start=Date.parse("2024-02-01T00:00:00+09:00");
  const older=[event(start,"feb"),event(now-10*day,"prior"),event(now-7*day,"archived")];
  setup.track(older,start,now-6*day);
  setup.close();
  const store=openStore(file,"api");
  ctx.after(()=>store.close());
  const sources={Splunk:async()=>[{aad_time:(now-2*day)/1000,aad_rule:"Demo",aad_entity:"local",severity:"high",event_id:"recent"}]};
  const m=monitor(sources,dir,60,store);
  await m.tick(now);
  assert.equal(m.state.error,"");
  const weekly=path.join(dir,"weekly-2024-03-25.html"),monthly=path.join(dir,"monthly-2024-03.html");
  assert.match(fs.readFileSync(weekly,"utf8"),/전체 탐지<b>2/);
  const result=fs.readFileSync(monthly,"utf8");
  assert.match(result,/높음 17시간/);
  assert.match(result,/전체 1건 → 3건/);
  assert.match(result,/전체 탐지<b>3/);
  assert.equal(m.state.baseline.reduce((n,r)=>n+r.n,0),1);
  assert.doesNotMatch(JSON.stringify(m.state.baseline),/local|feb|prior/);
  store.setGoals(1,journal.targets);
  await monitor(sources,dir,60,store).tick(now+10000);
  assert.equal(fs.readFileSync(monthly,"utf8"),result);
});

test("a gap, failed refresh or retention purge cannot produce a complete period",async ctx=>{
  const {file,dir}=fixture(ctx),store=openStore(file,"api");
  ctx.after(()=>store.close());
  const month=duePeriod(now,"monthly");
  const row=event(month.start,"old");
  const {log}=store.track([row],month.start,now-12*day);
  store.track([],now-11*day,now-6*day);
  let fail=true;
  const m=monitor({Splunk:async()=>{if(fail)throw Error();return [];}},dir,60,store);
  await m.tick(now);
  assert.ok(m.state.error);
  assert.equal(fs.readdirSync(dir).some(x=>x.endsWith(".html")),false);
  fail=false;
  await m.tick(now+1000);
  assert.equal(store.covers(month.start,month.end),false);
  assert.equal(store.comparison(month.start,month.end),null);
  assert.match(m.state.report,/월간 보류/);
  assert.equal(fs.existsSync(path.join(dir,month.file)),false);
  store.track([],now-12*day,now-11*day);
  assert.equal(store.covers(month.start,month.end),true);
  log.record([row],{state:"done"},month.start+1000);
  store.save("api",journal.parse(log.backup(),"api"));
  const db=new DatabaseSync(file);
  try{maintenance.maintain(db,file,{reviews:7,backups:0},now);}finally{db.close();}
  assert.equal(store.covers(month.start,month.end),false);
  assert.equal(store.covers(now-6*day,now),true);
});
