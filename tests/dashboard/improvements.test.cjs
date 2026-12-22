const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {once}=require("node:events");
const {DatabaseSync}=require("node:sqlite");
const monthly=require("../../tools/dashboard/monthly.js");
const journal=require("../../tools/dashboard/journal.js");
const actions=require("../../tools/dashboard/improvements.js");
const {openStore,Conflict}=require("../../tools/review-store.cjs");
const {localServer}=require("../../tools/monitor.cjs");
const maintenance=require("../../tools/review-maintenance.cjs");
const span=monthly.periods("2024-02",3).at(-1),hour=3600000;
function fixture(ctx){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"actions-"));
  ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return path.join(dir,"data.sqlite");
}
function sample(){
  const events=[];
  const log=journal.create("api");
  for(const [rule,n] of [["large",20],["small",5],["good",5],["open",3]]){
    for(let i=0;i<n;i++)events.push({ts:span.start+hour*(i+1),rule,source:"Splunk",severity:"medium",
      uuid:"private-"+i,entity:"private-host",fw:["private-fw"]});
  }
  log.index(events);
  events.forEach((e,i)=>{
    if(e.rule==="open"||i===19)return;
    const state=i<8||i===20||i===21||i===22?"falsePositive":"done";
    log.record([e],{state,owner:"private-owner",note:"private-note"},e.ts+(i<12?25:2)*hour);
  });
  const [row]=monthly.collect([span],events,log,{first:span.start,until:span.end});
  return {events,log,row};
}
const initial={month:"2024-02",platform:"",metric:"fp",goal:20,value:40,state:"active",owner:"A",note:"review",at:1000};
const done={...initial,state:"done",note:"checked",at:2000};

const assigned={...initial,at:Date.parse("2024-03-01T12:00:00Z"),due:"2024-03-08"};
const completed={...done,at:Date.parse("2024-04-02T00:00:00Z"),completed:"2024-03-09"};

test("KST day boundaries, rescheduling, completion and reopening preserve earlier deadlines",()=>{
  const midnight=Date.parse("2024-03-08T15:00:00Z");
  const status=(list,at=midnight)=>actions.threads(list,at)[0].status;
  assert.equal(status([assigned],midnight-1),"today");
  assert.equal(status([assigned]),"late");
  assert.equal(status([assigned,{...assigned,due:"2024-03-10"}]),"planned");
  const history=actions.validate([assigned,completed]);
  assert.equal(status(history),"done");
  assert.equal(actions.threads(history)[0].due,assigned.due);
  const reopened=[...history,{...initial,at:completed.at+1}];
  assert.equal(status(reopened),"unset");
  assert.deepEqual(actions.effects(reopened,()=>assert.fail()),[]);
  assert.throws(()=>actions.validate([...reopened,{...completed,completed:"2024-03-02",at:completed.at+2}]));
  const list=actions.threads([initial,{...assigned,platform:"Splunk"},{...assigned,platform:"Elastic",due:"2024-03-09"}],midnight);
  assert.deepEqual(list.map(e=>e.status),["late","today","unset"]);
});

test("v1 actions survive migration, v2 preserves dates and rejects invalid completion or due fields",()=>{
  const backup={format:"weagentic-improvements-v1",mode:"file",entries:[initial,done]};
  assert.deepEqual(actions.parse(backup,"file"),[initial,done]);
  assert.equal(actions.completion({...done,at:Date.parse("2024-02-29T15:00:00Z")}),"2024-03-01");
  const data=JSON.parse(actions.encode("file",[assigned,completed]));
  assert.equal(data.format,"weagentic-improvements-v2");
  assert.deepEqual(actions.parse(data,"file"),[assigned,completed]);
  for(const due of ["",null,"2023-02-29","2024-04-31",1,"2024-3-09"])
    assert.throws(()=>actions.validate([{...assigned,due}]));
  for(const date of ["2024-02-29","2024-03-32","2024-04-03",null])
    assert.throws(()=>actions.validate([assigned,{...completed,completed:date}]));
  assert.throws(()=>actions.validate([{...assigned,completed:"2024-03-01"}]));
  assert.throws(()=>actions.validate([assigned,{...completed,due:assigned.due}]));
});

test("streaks count consecutive misses within the range and split on holds, passes or missing months",()=>{
  const row=(month,fp=false)=>({month,result:{fp}});
  const rows=[row("2023-12"),row("2024-01"),row("2024-02",null),row("2024-03"),row("2024-05"),
    row("2024-06",true),row("2024-07"),row("2024-08"),row("2024-09")];
  assert.deepEqual(actions.streaks(rows),[
    {metric:"fp",first:"2024-07",last:"2024-09",length:3},
    {metric:"fp",first:"2023-12",last:"2024-01",length:2}
  ]);
});

test("effects exclude completion month and compare only eligible common rules with the original goal",()=>{
  const before={status:"full",values:{fp:24,closure:90},bases:{fp:25,closure:30,score:4}};
  const after={status:"estimated",values:{fp:20,closure:85},bases:{fp:20,closure:30,score:4},
    common:{count:3,prior:62,current:74}};
  const entries=[completed,{...completed,metric:"score",goal:80},{...completed,metric:"closure",goal:95}];
  let reads=0;
  const collect=(spans,source)=>{
    reads++;
    assert.equal(source,"");
    assert.deepEqual(spans.map(s=>s.first),["2024-02-01","2024-04-01"]);
    return [before,after];
  };
  const cutoff=Date.parse("2024-04-30T15:00:00Z");
  assert.equal(actions.effects([completed],collect,cutoff-1)[0].status,"pending");
  const results=actions.effects(entries,collect,cutoff).sort((a,b)=>a.index-b.index);
  assert.equal(reads,1);
  assert.deepEqual(results.map(r=>[r.status,r.met]),[["better",true],["better",false],["worse",false]]);
  assert.equal(results[0].estimated,true);
  assert.equal(results[1].common,3);
  assert.equal(results[1].to,74);
  after.common.count=2;
  after.bases.fp=4;
  assert.ok(actions.effects(entries.slice(0,2),collect,cutoff).every(r=>r.status==="small"));
  before.status="gap";
  assert.equal(actions.effects(entries,collect,cutoff)[0].status,"missing");
});

test("SQLite effect endpoint checks both revisions and excludes action notes and individual alerts",async ctx=>{
  const file=fixture(ctx),store=openStore(file,"scope");
  const {events,log}=sample();
  const april=monthly.periods("2024-04",3).at(-1);
  const rows=events.map(e=>({...e,ts:e.ts-span.start+april.start}));
  log.index(rows);
  for(const e of rows)log.record([e],{state:"done"},e.ts+hour);
  store.track(events,span.start,span.end);
  store.track(rows,april.start,april.end);
  store.save("api",journal.parse(log.backup(),"api"));
  store.actions.append("api",[assigned,completed]);
  const updated=april.end+10*24*hour;
  const {server,route}=localServer({updated,events:[],sources:["Splunk"]},store);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  ctx.after(()=>{server.close();store.close();});
  const url="http://127.0.0.1:"+server.address().port+route+"effects/";
  const response=await fetch(url+updated+"/2");
  assert.equal(response.status,200);
  const results=await response.json();
  assert.equal(results[0].status,"better");
  assert.equal(results[0].to,0);
  assert.doesNotMatch(JSON.stringify(results),/private-|checked|owner|note|rule/);
  assert.equal((await fetch(url+updated+"/1")).status,409);
  assert.equal((await fetch(url+(updated-1)+"/2")).status,409);
  assert.equal((await fetch(url+"bad")).status,400);
  maintenance.snapshot(maintenance.manualBackup(file),file+".copy");
  const copy=openStore(file+".copy","scope");
  assert.deepEqual(copy.actions.list("api"),[assigned,completed]);
  copy.close();
});

test("weighted rule impact ranks excess volume, while quality weights scored rules equally",()=>{
  const {row,events,log}=sample();
  const ranked=k=>actions.drivers(row,events,log,journal.targets,k,monthly.defaults[k]);
  const fp=ranked("fp");
  assert.deepEqual(fp.map(r=>r.rule),["large","small"]);
  assert.ok(Math.abs(fp[0].impact-(800-19*20)/29)<1e-9);
  assert.deepEqual(ranked("score").map(r=>r.rule),["small","large"]);
  assert.equal(ranked("score")[0].impact,40/3);
  assert.deepEqual(ranked("closure").map(r=>[r.rule,r.count]),[["open",3]]);
  assert.deepEqual(ranked("sla").map(r=>[r.rule,r.count,r.base]),[["large",4,11]]);
  assert.deepEqual(ranked("repeat"),[]);
  assert.deepEqual(actions.drivers({...row,status:"gap"},events,log,journal.targets,"score",99),[]);
  assert.deepEqual(actions.drivers({...row,bases:{fp:4}},events,log,journal.targets,"fp",1),[]);
  assert.deepEqual(actions.drivers(row,events,log,journal.targets,"fp",80),[]);
  assert.doesNotMatch(JSON.stringify(fp),/private-/);
});

test("repeat contributors respect 15-minute groups, platform keys and the top-three limit",()=>{
  const events=[];
  for(const [source,n] of [["Splunk",5],["Elastic",4],["Elastic",3],["Splunk",2]]){
    for(let j=0;j<n;j++)events.push({source,rule:"r"+Math.ceil(n/2),ruleId:"id"+n,ts:span.start+j*60000,
      entity:"host",fw:["fw"],severity:"low"});
  }
  const log=journal.create("api");log.index(events);
  const [row]=monthly.collect([span],events,log,{first:span.start,until:span.end});
  const ranked=actions.drivers(row,events,log,journal.targets,"repeat",15);
  assert.deepEqual(ranked.map(r=>[r.source,r.count]),[["Splunk",4],["Elastic",3],["Elastic",2]]);
});

test("history preserves initial measurements through closure and reopening, rejects invalid imports",()=>{
  const history=[initial,done,{...initial,at:3000},{...initial,platform:"Splunk",goal:25}];
  const file=JSON.parse(actions.encode("file",history));
  assert.deepEqual(actions.parse(file,"file"),history);
  assert.throws(()=>actions.parse(file,"example"));
  assert.throws(()=>actions.extension(history,[initial]));
  assert.throws(()=>actions.extension([initial],[{...initial,note:"replaced"}]));
  assert.throws(()=>actions.validate([done]));
  assert.throws(()=>actions.validate([initial,done,done]));
  assert.throws(()=>actions.validate([initial,{...done,goal:15}]));
  for(const bad of [{month:"2024-13"},{metric:"other"},{value:20},{note:" "},{owner:""},{platform:"other"},
    {at:Date.now()+86400000},{state:"unknown"},{goal:"20"},{value:null}])
    assert.throws(()=>actions.validate([{...initial,...bad}]));
});

test("legacy SQLite upgrade, mode isolation, conflicting writes, backup and data checks",ctx=>{
  const file=fixture(ctx);
  openStore(file,"local").close();
  const old=new DatabaseSync(file);old.exec("DROP TABLE improvements");old.close();
  maintenance.check(file);
  const a=openStore(file,"local",{reviews:0,backups:0}),b=openStore(file,"local");
  a.actions.append("example",[initial]);
  assert.ok(a.status.day);
  assert.throws(()=>b.actions.append("example",[{...initial,note:"conflict"}]),Conflict);
  assert.deepEqual(b.actions.list("file"),[]);
  b.actions.append("example",[initial,done]);
  a.close();b.close();
  maintenance.snapshot(maintenance.manualBackup(file),file+".copy");
  const copy=openStore(file+".copy","local");
  assert.deepEqual(copy.actions.list("example"),[initial,done]);copy.close();
  const bad=new DatabaseSync(file);bad.exec("UPDATE improvements SET entries='[{}]'");bad.close();
  assert.throws(()=>maintenance.check(file));
});

test("monitor serves only eligible rule aggregates and checks action mode, origin and append order",async ctx=>{
  const store=openStore(fixture(ctx),"scope");
  const {events,log}=sample();
  store.track(events,span.start,span.end);
  store.save("api",journal.parse(log.backup(),"api"));
  const updated=span.end+10*24*hour;
  const {server,route}=localServer({updated,events:[],sources:["Splunk"]},store);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  ctx.after(()=>{server.close();store.close();});
  const origin="http://127.0.0.1:"+server.address().port,root=origin+route;
  const path=root+"drivers/"+updated+"/2024-02/";
  const summary=await (await fetch(path+"all/fp")).json();
  assert.equal(summary.drivers[0].rule,"large");
  assert.equal(summary.base,29);
  assert.doesNotMatch(JSON.stringify(summary),/private-/);
  assert.equal((await fetch(path+"Elastic/fp")).status,400);
  assert.equal((await fetch(path+"all/unknown")).status,400);
  assert.equal((await fetch(path.replace("02/","01/")+"all/fp")).status,409);
  assert.equal((await fetch(path.replace(String(updated),String(updated-1))+"all/fp")).status,409);
  const url=root+"actions/api";
  const post=(entries,from=origin)=>fetch(url,{method:"POST",headers:{origin:from,"content-type":"application/json"},
    body:actions.encode("api",entries)});
  assert.equal((await fetch(root+"actions/file")).status,404);
  assert.equal((await post([initial],"https://elsewhere.invalid")).status,404);
  assert.equal((await post([done])).status,400);
  assert.equal((await post([initial,done])).status,204);
  assert.equal((await post([initial])).status,409);
  assert.deepEqual(actions.parse(await (await fetch(url)).json(),"api"),[initial,done]);
});
