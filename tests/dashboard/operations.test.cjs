const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {once}=require("node:events");
const journal=require("../../tools/dashboard/journal.js");
const daily=require("../../tools/dashboard/daily.js");
const {openStore}=require("../../tools/review-store.cjs");
const {saveReport,localServer}=require("../../tools/monitor.cjs");

const h=3600000,day=h*24,t=Date.parse("2024-02-01T00:00:00+09:00");
const row=(uuid,ts=t,severity="high")=>({ts,uuid,severity,source:"Elastic",entity:"demo",rule:"test",fw:["example"]});
function indexed(rows){
  const log=journal.create("api");
  log.index(rows);
  return log;
}

test("SLA includes the exact deadline, uses raw severity, and validates all custom limits",()=>{
  const rows=Object.keys(journal.targets).map(k=>row(k,t,k));
  const log=indexed(rows);
  for(const e of rows){
    const due=t+journal.targets[e.severity]*h;
    assert.equal(log.service(e,due).late,false);
    assert.equal(log.service(e,due+1).late,true);
    log.record([e],{state:"done"},due);
  }
  const metrics=log.performance(rows,t+8*day);
  assert.equal(journal.rate(metrics),"100%");
  assert.equal(metrics.late,0);
  assert.equal(log.performance(rows,t+8*day,{...journal.targets,high:1}).met,rows.length-1);
  for(const bad of [undefined,NaN,-1,0,"24",1.2,8761])assert.throws(()=>journal.validateTargets({...journal.targets,high:bad}));
  assert.equal(journal.rate(log.performance([],t)),"—");
});

test("reopens, reassignments, false positives and invalid durations keep separate denominators",()=>{
  const rows=Array.from({length:6},(_,i)=>row(String(i)));
  const [a,b,c,d,e]=rows,log=indexed(rows);
  log.record([a,b,c,d],{state:"done",owner:"first"},t+2*h);
  log.record([b,c],{state:"active"},t+3*h);
  log.record([b],{state:"done"},t+5*h);
  log.record([d],{state:"falsePositive"},t+6*h);
  log.record([a],{owner:"second",note:"changed"},t+8*h);
  log.record([e],{state:"done"},t-1);
  const metrics=log.performance(rows,t+9*h);
  assert.equal(metrics.timed,2);
  assert.equal(metrics.average,3.5*h);
  assert.equal(metrics.late,2);
  assert.equal(metrics.met,1);
  assert.equal(journal.rate(metrics),"50%");
  assert.equal(metrics.byOwner.find(r=>r.owner==="first").late,1);
  assert.equal(metrics.byOwner.find(r=>r.owner==="second").average,2*h);
  assert.equal(metrics.byOwner.find(r=>!r.owner).total,2);
});

test("KST weeks start Monday across years and months include leap day only once",()=>{
  const week=daily.period("2025-01-01","weekly");
  assert.equal(week.first,"2024-12-30");
  assert.equal(week.last,"2025-01-05");
  assert.equal(week.file,"weekly-2024-12-30.html");
  assert.equal(daily.period("2025-01-05","weekly").start,week.start);
  assert.equal(daily.period("2025-01-06","weekly").start,week.end);
  const month=daily.period("2024-02-29","monthly");
  assert.equal(month.start,t);
  assert.equal(month.end,t+29*day);
  assert.equal(month.file,"monthly-2024-02.html");
  const rows=[month.start-1,month.start,month.end-1,month.end].map((ts,i)=>row(String(i),ts));
  assert.deepEqual(daily.summarize(rows,"2024-02-10","monthly").rows,rows.slice(1,3));
  assert.throws(()=>daily.period("2023-02-29","monthly"));
  assert.throws(()=>daily.period("2024-01-01","constructor"));
});

test("reports show coverage and limits, keep notes private, and only include escaped owner names on request",()=>{
  const rows=[row("1"),row("2",t+day),row("3",t+40*day)],log=indexed(rows);
  log.record(rows,{state:"done",note:"private text",owner:"<private>"},t+3*h);
  const options={kind:"monthly",label:"demo",sources:["Elastic"],coverage:"partial <gap>",log,limits:{...journal.targets,high:2}};
  const report=showOwners=>daily.html(rows,{ips:[],date:"2024-02-01"},"2024-02-01",{...options,showOwners});
  const html=report(false);
  assert.match(html,/월간 탐지 보고서/);
  assert.match(html,/전체 탐지<b>2/);
  assert.match(html,/partial &lt;gap&gt;/);
  assert.match(html,/높음 2시간/);
  assert.match(html,/준수율 0% \(0\/1\)/);
  assert.match(html,/2024-02-02 00:00:00/);
  assert.doesNotMatch(html,/private/);
  assert.match(report(true),/&lt;private&gt;/);
  assert.doesNotMatch(report(true),/private text|<private>/);
});

test("weekly and monthly files have stable dates and never replace earlier reports",ctx=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"aad-period-"));
  ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const save=(date,kind)=>saveReport(dir,date,[row("1")],["Elastic"],false,null,kind);
  assert.equal(save("2024-02-01","weekly"),true);
  assert.equal(save("2024-02-02","weekly"),false);
  assert.equal(save("2024-02-29","monthly"),true);
  assert.deepEqual(fs.readdirSync(dir).sort(),["monthly-2024-02.html","weekly-2024-01-29.html"]);
});

test("monthly archive includes closed events and excludes the overlapping live partition",async ctx=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"aad-archive-"));
  const store=openStore(path.join(dir,"data.sqlite"),"endpoint");
  const updated=Date.parse("2024-02-22T12:00:00Z");
  const cutoff=Math.floor(updated/day)*day-6*day;
  const rows=[row("before",t-1),row("closed",t),row("open",cutoff-1),row("recent",cutoff)];
  const {log}=store.track(rows,t-day);
  log.record([rows[1]],{state:"done"},t+h);
  store.save("api",journal.parse(log.backup(),"api"));
  const {server,route}=localServer({updated},store);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  ctx.after(()=>{server.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const url="http://127.0.0.1:"+server.address().port+route+"archive/monthly/2024-02-01/";
  const response=await fetch(url+cutoff);
  const older=await response.json();
  assert.deepEqual(older.map(e=>e.uuid),["closed","open"]);
  assert.equal((await fetch(url+(cutoff-day))).status,409);
  const restored=indexed(older);
  restored.restore(store.load("api"),older);
  assert.equal(restored.performance(older,updated).met,1);
});
