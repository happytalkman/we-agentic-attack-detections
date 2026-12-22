const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {once}=require("node:events");
const {DatabaseSync}=require("node:sqlite");
const rev=require("../../tools/dashboard/revisions.js");
const journal=require("../../tools/dashboard/journal.js");
const {example}=require("../../tools/dashboard/data.js");
const {openStore,Conflict}=require("../../tools/review-store.cjs");
const maintenance=require("../../tools/review-maintenance.cjs");
const {localServer}=require("../../tools/monitor.cjs");
const day=86400000,t=Date.parse("2024-03-25");
const base={source:"Elastic",rule:"Rule",ruleId:"abc",date:"2024-03-25",days:1,objective:"fp",note:"ticket",at:t};
const events=(before,after)=>[-1,0].flatMap(offset=>Array.from({length:5},(_,i)=>({
  ts:t+offset*day+i*3600000,rule:offset?"Old name":"Rule",source:"Elastic",ruleId:"abc",fw:["Demo"],
  entity:"private-host",uuid:"private-"+i,severity:"low",state:i<(offset?before:after)?"falsePositive":"done"
})));
const evaluate=(entries,rows,first=t-day,until=t+day)=>rev.local(entries,rows,{current:e=>e},first,until);
function fixture(ctx){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"changes-db-"));
  ctx.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  return path.join(dir,"db.sqlite");
}

test("the example exercise compares two complete three-day periods without preloading reviews",()=>{
  const html=fs.readFileSync(path.join(__dirname,"../../deploy/dashboard/index.html"),"utf8");
  const db=JSON.parse(html.match(/id="catalog">([^<]+)/)[1]);
  const rows=example(db),rule=rows.find(e=>e.uuid==="repeat-0-0");
  const date=new Date(Date.parse(db.date)-8*day).toISOString().slice(0,10);
  const [r]=rev.local([{...rule,date,days:3,objective:"repeat"}],rows,journal.create("example"),
    Date.parse(db.date)-13*day,rows[0].ts+1);
  assert.equal(r.status,"up");
  assert.deepEqual(r.a,{count:0,base:6});
  assert.deepEqual(r.b,{count:5,base:6});
});

test("revision validation isolates modes, enforces identity, protects earlier entries and retains cancellations",()=>{
  const undo={cancel:0,at:t+1};
  const next=rev.validate([base,undo,{...base,at:t+2}]);
  assert.deepEqual(rev.parse(JSON.parse(rev.encode("file",next)),"file"),next);
  assert.throws(()=>rev.parse(JSON.parse(rev.encode("example",next)),"file"));
  assert.throws(()=>rev.validate([base,{...base,rule:"Renamed"}]));
  assert.throws(()=>rev.extension([base],[{...base,note:"overwritten"}]));
  assert.throws(()=>rev.extension(next,[base]));
  assert.throws(()=>rev.validate([base,undo,undo]));
  assert.throws(()=>rev.validate([base,undo,{cancel:1,at:t}]));
  for(const overrides of [{date:"2024-02-30"},{days:4},{source:"constructor"},{objective:"__proto__"},{note:"   "},{note:"x".repeat(501)}]){
    assert.throws(()=>rev.validate([{...base,...overrides}]));
  }
  const assessed=evaluate(next,events(1,4));
  assert.deepEqual(assessed.map(r=>r.status),["up","void"]);
  assert.equal(assessed[1].canceledAt,t+1);
});

test("only complete, covered and isolated intervals are assessed, including the exact end boundary",()=>{
  const rows=events(2,3);
  assert.equal(evaluate([base],rows,t-day,t+day-1)[0].status,"pending");
  assert.equal(evaluate([base],rows,t-day+1)[0].status,"missing");
  const result=evaluate([base],rows)[0];
  assert.equal(result.status,"up");
  assert.equal(result.points,20);
  assert.equal(evaluate([base],events(3,2))[0].status,"down");
  assert.equal(evaluate([base],events(0,1))[0].status,"weak");
  assert.equal(evaluate([base],events(2,2))[0].status,"stable");
  assert.equal(evaluate([base],rows.slice(1))[0].status,"small");
  const adjacent={...base,date:"2024-03-26"};
  const series=evaluate([base,adjacent],rows,t-day,t+day*2);
  assert.deepEqual(series.map(r=>r.status),["overlap","up"]);
  assert.equal(evaluate([{...base,days:3},adjacent],rows,t-3*day,t+day*3)[1].status,"overlap");
  assert.equal(evaluate([base,{...base,ruleId:"def"}],rows)[1].status,"up");
});

test("a single bulk closure does not trigger a false-positive alert and repeated alerts have their own denominator",()=>{
  const rows=events(0,5);
  rows.slice(5).forEach((e,i)=>e.ts=t+i*60000);
  assert.equal(evaluate([base],rows)[0].status,"weak");
  const [r]=evaluate([{...base,objective:"repeat"}],rows.map(e=>({...e,state:"open"})));
  assert.deepEqual(r.b,{base:5,count:4});
  assert.equal(r.status,"up");
  assert.equal(r.points,80);
});

test("acknowledgement is temporary, changes in evidence and re-opened cases rearm the warning",()=>{
  const first=evaluate([base],events(0,4));
  const {unseen,current}=rev.notifications(first,new Map());
  assert.deepEqual(unseen,[0]);
  assert.deepEqual(rev.notifications(first,current).unseen,[]);
  assert.deepEqual(rev.notifications(evaluate([base],events(0,5)),current).unseen,[0]);
  rev.notifications(evaluate([base],events(0,1)),current);
  assert.deepEqual(rev.notifications(first,current).unseen,[0]);
});

test("pre-change schema migration, backup, restore, concurrent writes and invalid entries",ctx=>{
  const file=fixture(ctx);
  openStore(file,"local").close();
  const old=new DatabaseSync(file);
  old.exec("DROP TABLE rule_changes; DROP TABLE monthly_targets; DROP TABLE improvements");old.close();
  maintenance.check(file);
  const a=openStore(file,"local",{reviews:0,backups:0}),b=openStore(file,"local");
  a.appendChanges("example",[base]);
  assert.ok(a.status.day);
  assert.throws(()=>b.appendChanges("example",[{...base,note:"other"}]),Conflict);
  assert.deepEqual(b.changes("file"),[]);
  b.close();a.close();
  const destination=file+".restored";
  maintenance.snapshot(maintenance.manualBackup(file),destination);
  const copy=openStore(destination,"local");
  assert.deepEqual(copy.changes("example"),[base]);
  copy.close();
  const separate=openStore(destination,"other");
  assert.deepEqual(separate.changes("example"),[]);
  separate.close();
  const raw=new DatabaseSync(destination);
  raw.exec("UPDATE rule_changes SET entries='[{}]'");raw.close();
  assert.throws(()=>maintenance.check(destination));
});

test("loopback API evaluates stored and live rows without publishing individual events",async ctx=>{
  const store=openStore(fixture(ctx),"scope");
  const rows=events(0,4);
  const {log}=store.track(rows,t-day,t);
  store.track(rows.slice(5),t,t+6*day);
  for(const e of rows)log.record([e],{owner:"private-owner",state:e.state},t+day);
  store.save("api",journal.parse(log.backup(),"api"));
  const {server,route}=localServer({events:rows.slice(5),updated:t+6*day},store);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  ctx.after(()=>{server.close();store.close();});
  const origin="http://127.0.0.1:"+server.address().port;
  const url=origin+route+"revisions/api";
  const save=(rows,from=origin)=>fetch(url,{method:"POST",headers:{origin:from,"content-type":"application/json"},body:rev.encode("api",rows)});
  assert.equal((await fetch(origin+route+"revisions/file")).status,404);
  assert.equal((await save([base],"http://other.invalid")).status,404);
  assert.equal((await save([{}])).status,400);
  assert.equal((await save([base])).status,204);
  assert.equal((await save([])).status,409);
  const result=await (await fetch(url)).json();
  assert.equal(result.results[0].status,"up");
  assert.equal(result.results[0].points,80);
  assert.doesNotMatch(JSON.stringify(result),/private-/);
  assert.equal((await save([base,{cancel:0,at:t}])).status,204);
  assert.equal((await (await fetch(url)).json()).results[0].status,"void");
});
