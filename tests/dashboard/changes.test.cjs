const {test}=require("node:test");
const assert=require("node:assert/strict");
const {once}=require("node:events");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const quality=require("../../tools/dashboard/quality.js");
const journal=require("../../tools/dashboard/journal.js");
const daily=require("../../tools/dashboard/daily.js");
const {openStore}=require("../../tools/review-store.cjs");
const {localServer,monitor}=require("../../tools/monitor.cjs");
const day=86400000,split=Date.parse("2024-03-25T00:00:00Z");
const event=(ts,i=0)=>({source:"Splunk",rule:"Demo",ruleId:"",ts,uuid:"hidden-"+i,entity:"private-host",severity:"high",fw:["Demo"]});
const fixture=(key,fp,closed,fpGroups=fp)=>({key,rule:key,source:"Elastic",fp,closed,fpGroups,total:closed+1,repeats:0});

test("matched UTC windows clip the final day, exclude endpoints, and reject invalid or incomplete dates",()=>{
  const until=split+day/2;
  const span=quality.windows("2024-03-25",1,until);
  assert.deepEqual(span,{start:split-day,previousEnd:until-day,split,end:until});
  const rows=[span.start-1,span.start,span.previousEnd-1,span.previousEnd,split-1,split,until-1,until].map(event);
  const [change]=quality.track(rows,{},null,["Splunk"],span);
  assert.equal(change.before.total,2);
  assert.equal(change.after.total,2);
  assert.equal(change.points,null);
  assert.equal(quality.windows("2024-02-30",1,until),null);
  assert.equal(quality.windows("2024-03-25",7,until),null);
  assert.equal(quality.windows("2024-03-25",0,until),null);
  assert.equal(quality.windows("2024-03-25",1,split+2*day).end,split+day);
});

test("surge boundaries use unrounded ratios, minimum closures and independent false-positive groups",()=>{
  const compare=(a,b)=>quality.compare([a],[b])[0];
  const exact=compare(fixture("id",2,5),fixture("id",3,5));
  assert.equal(exact.surge,true);
  assert.equal(exact.points,20);
  assert.equal(quality.pointLabel(exact.points),"+20%p");
  assert.equal(compare(fixture("id",2,5),fixture("id",3,5,1)).surge,false);
  const near=compare(fixture("id",0,5),fixture("id",1999,10000));
  assert.equal(near.surge,false);
  assert.equal(quality.pointLabel(near.points),"+20%p 미만");
  assert.equal(compare(fixture("id",0,4),fixture("id",5,5)).points,null);
  assert.equal(compare(fixture("id",0,5),fixture("id",4,4)).status,"표본 부족");
  const rows=quality.compare([fixture("fall",5,5),fixture("old",0,7),fixture("rise",2,5)],
    [fixture("rise",3,5),fixture("new",5,5),fixture("fall",0,5)]);
  assert.deepEqual(rows.map(r=>r.status),["오탐 급증","비중 하락","이후만 발생","이전만 발생"]);
  assert.equal(rows[1].points,-100);
  assert.equal(rows[2].before,null);
  assert.equal(rows[3].after,null);
});

function pair(at){
  return [-day,0].flatMap(offset=>Array.from({length:5},(_,i)=>event(at+offset+i*3600000,i)));
}
function decide(log,rows){
  log.record(rows,{state:"done",owner:"private-owner",note:"private-note"},split+day);
  log.record(rows.slice(5,8),{state:"falsePositive"},split+day);
}
test("the latest disposition is applied to both periods, and archived and live reports agree",()=>{
  const date="2024-03-25", start=daily.bounds(date)[0];
  const rows=pair(start).map(e=>({...e,rule:"<b>foreign</b>"}));
  const log=journal.create("file");
  log.index(rows);decide(log,rows);
  const options={sources:["Splunk"],log,label:"test",prior:{total:5,high:5}};
  const db={ips:[],date};
  const result=daily.html(rows,db,date,options);
  assert.match(result,/오탐 급증 \+60%p/);
  assert.doesNotMatch(result,/private-note|private-owner|<b>foreign/);
  const previousRules=quality.analyze(rows.slice(0,5),db,log).rows;
  const archived=daily.html(rows.slice(5),db,date,{...options,previousRules});
  assert.match(archived,/오탐 급증 \+60%p/);
  log.record([rows[5]],{state:"active"},split+day+1);
  assert.match(daily.html(rows,db,date,options),/비교 가능 0개/);
  assert.match(daily.html(rows,db,date,{...options,prior:null}),/비교를 보류/);
});

test("SQLite comparison respects gaps, snapshot boundaries, filters and privacy",async ctx=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"quality-trend-"));
  const store=openStore(path.join(dir,"test.sqlite"),"scope");
  const rows=pair(split);
  const updated=split+6*day+day/2;
  const previousWeek=daily.bounds("2024-03-18","weekly")[0];
  const {log}=store.track(rows,previousWeek,split-day);
  decide(log,rows);
  store.save("api",journal.parse(log.backup(),"api"));
  store.track(rows.slice(5),split,updated);
  const state={updated,events:rows.slice(5),sources:["Splunk"]};
  const {server,route}=localServer(state,store);
  server.listen(0,"127.0.0.1");await once(server,"listening");
  ctx.after(()=>{server.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});
  const root="http://127.0.0.1:"+server.address().port+route;
  const url=root+"quality/"+updated+"/2024-03-25/7";
  assert.equal(await (await fetch(url)).json(),null);
  store.track([],split-day,split);
  const result=await (await fetch(url+"?source=Splunk&framework=Demo")).json();
  assert.equal(result.length,1);
  assert.equal(result[0].surge,true);
  assert.equal(result[0].after.total,5);
  assert.doesNotMatch(JSON.stringify(result),/private-|hidden-/);
  assert.deepEqual(await (await fetch(url+"?severity=low")).json(),[]);
  assert.equal((await fetch(url.replace(String(updated),String(updated-1)))).status,409);
  assert.equal((await fetch(url+"0")).status,400);
  const response=await fetch(root+"archive/daily/2024-03-25/"+split+"/quality");
  const data=await response.json();
  assert.equal(data.previousRules[0].closed,5);
  assert.doesNotMatch(JSON.stringify(data.previousRules),/private-|hidden-/);
  const m=monitor({Splunk:async()=>[]},dir,60,store);
  await m.tick(split+7*day);
  const html=fs.readFileSync(path.join(dir,"weekly-2024-03-25.html"),"utf8");
  assert.match(html,/오탐 급증 \+60%p/);
  assert.doesNotMatch(html,/private-note|private-owner/);
});
