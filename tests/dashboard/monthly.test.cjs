const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {once}=require("node:events");
const {DatabaseSync}=require("node:sqlite");
const monthly=require("../../tools/dashboard/monthly.js");
const journal=require("../../tools/dashboard/journal.js");
const {localServer}=require("../../tools/monitor.cjs");
const {openStore,Conflict}=require("../../tools/review-store.cjs");
const maintenance=require("../../tools/review-maintenance.cjs");
const periods=monthly.periods("2024-03",3),[jan,feb,mar]=periods;
const day=86400000;
const event=(ts,rule="hidden-rule",source="Splunk")=>({ts,rule,source,entity:"hidden-host",uuid:"private-"+ts,
  fw:["private-framework"],ruleId:"",severity:"medium"});
function reviewed(rows,mode="file"){
  const log=journal.create(mode);log.index(rows);
  for(const e of rows)log.record([e],{state:"done",owner:"private-owner",note:"private-note"},e.ts+60000);
  return log;
}
function fixture(ctx){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"monthly-"));
  ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return path.join(dir,"data.sqlite");
}

test("KST month boundaries, leap years, end-exclusive timestamps and source selection",()=>{
  assert.equal(feb.end-feb.start,29*day);
  assert.equal(new Date(feb.start).toISOString(),"2024-01-31T15:00:00.000Z");
  assert.equal(monthly.periods("2024-02",12)[0].first,"2023-03-01");
  assert.throws(()=>monthly.periods("2024-13",6));
  assert.throws(()=>monthly.periods("2024-03",48));
  const rows=[event(jan.start),event(feb.start-1),event(feb.start),event(mar.end),event(feb.start,"B","Elastic")];
  const months=monthly.collect(periods,rows,reviewed(rows),{first:jan.start,until:mar.end,source:"Splunk"});
  assert.deepEqual(months.map(m=>m.total),[2,1,0]);
  assert.equal(months[2].values.sla,null);
  assert.equal(months[2].status,"full");
  assert.doesNotMatch(JSON.stringify(months),/private-|hidden-/);
});

test("partial or missing coverage and current months are excluded, gaps never create comparisons",()=>{
  const rows=periods.flatMap(s=>Array.from({length:6},(_,i)=>event(s.start+(i+1)*day)));
  const log=reviewed(rows);
  const file=monthly.collect(periods,rows,log,{first:rows[0].ts,until:rows.at(-1).ts+1,file:true});
  assert.deepEqual(file.map(r=>r.status),["partial","estimated","partial"]);
  const a=monthly.assess(file,monthly.defaults);
  assert.equal(a.total,4);
  assert.deepEqual(a.months.map(r=>r.eligible),[0,4,0]);
  assert.equal(a.rate,100);
  const api=monthly.collect(periods,rows,log,{first:jan.start,until:mar.end,covers:start=>start!==feb.start});
  assert.equal(api[1].status,"gap");
  assert.deepEqual(monthly.assess(api,monthly.defaults).months[2].delta,{});
  const empty=monthly.collect(periods,[],log,{first:jan.start,until:mar.end,file:true});
  assert.equal(monthly.assess(empty,monthly.defaults).rate,null);
});

test("targets include exact boundaries and compare unrounded values, with equally weighted valid metrics",()=>{
  const row={status:"full",values:{...monthly.defaults},bases:{score:3,closure:5,sla:5,fp:5,repeat:5}};
  const b={...row,values:{...row.values,fp:20.001,score:79.999},bases:{...row.bases,repeat:4}};
  const summary=monthly.assess([row,b],monthly.defaults);
  assert.equal(summary.met,7);assert.equal(summary.total,9);
  assert.equal(summary.months[1].result.repeat,null);
  assert.equal(summary.months[1].result.fp,false);
  assert.equal(summary.months[1].result.score,false);
  assert.equal(summary.months[1].delta.score,undefined);
  assert.throws(()=>monthly.validate({...monthly.defaults,score:"50"}));
  assert.throws(()=>monthly.validate({...monthly.defaults,extra:1}));
});

test("quality changes require three common scored rules and ignore entrants",()=>{
  const rows=periods.flatMap((s,n)=>Array.from({length:3+n},(_,r)=>
    Array.from({length:6},(_,i)=>event(s.start+day*(i+1),"r"+r))).flat());
  const log=reviewed(rows);
  for(const e of rows.filter(e=>e.rule==="r3"))log.record([e],{state:"falsePositive"},e.ts+70000);
  const months=monthly.collect(periods,rows,log,{first:jan.start,until:mar.end});
  assert.equal(months[1].values.score,75);
  assert.equal(months[1].common.count,3);
  assert.equal(monthly.assess(months,monthly.defaults).months[1].delta.score,0);
});

test("SQLite migration from rule-change schema, stale writers, mode isolation and backups",ctx=>{
  const file=fixture(ctx);
  openStore(file,"local").close();
  const old=new DatabaseSync(file);old.exec("DROP TABLE monthly_targets; DROP TABLE improvements");old.close();
  maintenance.check(file);
  const a=openStore(file,"local",{reviews:0,backups:0}),b=openStore(file,"local");
  const limits={...monthly.defaults,score:95,fp:0};
  a.setMonthlyGoals("file",0,limits);
  assert.ok(a.status.day);
  assert.throws(()=>b.setMonthlyGoals("file",0,monthly.defaults),Conflict);
  assert.deepEqual(b.monthlyGoals("example").limits,monthly.defaults);
  assert.deepEqual(a.goals().limits,journal.targets);
  a.close();b.close();
  maintenance.snapshot(maintenance.manualBackup(file),file+".restored");
  const copy=openStore(file+".restored","local");
  assert.deepEqual(copy.monthlyGoals("file"),{revision:1,limits});copy.close();
  const bad=new DatabaseSync(file);bad.exec("UPDATE monthly_targets SET targets='{}'");bad.close();
  assert.throws(()=>maintenance.check(file));
});

test("month API merges live and archived alerts once and returns aggregates only",async ctx=>{
  const store=openStore(fixture(ctx),"scope");
  const updated=mar.end-2*day;
  const cutoff=Math.floor(updated/day)*day-6*day;
  const rows=[event(jan.start),event(feb.start),event(cutoff-1),event(cutoff)];
  store.track(rows,jan.start,feb.end-day);
  store.track(rows.slice(2),mar.start,updated);
  store.save("api",journal.parse(reviewed(rows,"api").backup(),"api"));
  const {server,route}=localServer({updated,events:rows.slice(3),sources:["Splunk"]},store);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  ctx.after(()=>{server.close();store.close();});
  const origin="http://127.0.0.1:"+server.address().port,root=origin+route;
  const url=root+"months/"+updated+"/2024-03/3/";
  const value=await (await fetch(url+"all")).json();
  assert.deepEqual(value.map(r=>r.closed),[1,1,2]);
  assert.deepEqual(value.map(r=>r.status),["full","gap","current"]);
  assert.doesNotMatch(JSON.stringify(value),/private-|hidden-/);
  assert.equal((await fetch(url+"Elastic")).status,400);
  assert.equal((await fetch(url.replace(String(updated),String(updated-1))+"all")).status,409);
  const send=(limits,from=origin)=>fetch(root+"monthly-goals/api",{method:"POST",headers:{origin:from,"content-type":"application/json"},body:JSON.stringify({revision:0,limits})});
  assert.equal((await send(monthly.defaults,"https://elsewhere.invalid")).status,404);
  assert.equal((await send({...monthly.defaults,sla:101})).status,400);
  assert.equal((await send(monthly.defaults)).status,200);
  assert.equal((await send(monthly.defaults)).status,409);
  assert.equal((await fetch(root+"monthly-goals/file")).status,404);
});
