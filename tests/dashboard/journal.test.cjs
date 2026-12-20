const {test}=require("node:test");
const assert=require("node:assert/strict");
const {create,duration}=require("../../tools/dashboard/journal.js");
const daily=require("../../tools/dashboard/daily.js");
const day="2020-12-19", t=daily.bounds(day)[0];
const a={ts:t,uuid:"1",source:"Elastic",entity:"one",rule:"rule",fw:["A","B"],severity:"medium"};
const b={...a,source:"Splunk"}, c={...a,uuid:"2"};
function setup(rows=[a,b],mode="file"){
  const log=create(mode);
  log.index(rows);
  return log;
}

test("tracking follows individual alerts across snapshots and never closes a new group member",()=>{
  const log=setup();
  assert.equal(log.record([a,b],{state:"active",owner:"Kim"},t),2);
  assert.equal(log.record([a],{state:"done",note:"resolved"},t+60000),1);
  const copy={...a,fw:["B","A"]};
  const next=[copy,{...b},c,{...a,entity:"other"},{...a,ts:t+1},{...a,severity:"high"}];
  log.index(next);
  assert.deepEqual(next.map(e=>log.current(e).state),["done","active","open","open","open","open"]);
  assert.equal(log.history(copy).length,2);
  assert.equal(log.current(copy).owner,"Kim");
  assert.equal(log.record([copy],{state:"done"},t+80000),0);
  assert.equal(log.record([copy,c],{note:"review"},t+90000),2);
  assert.equal(log.current(c).state,"open");
  assert.equal(log.current(copy).state,"done");
  assert.equal(log.current(copy).owner,"Kim");
});

test("identical rows without IDs keep individual histories and changing multiplicity resets the match",()=>{
  const one={...a,uuid:""}, two={...one};
  const log=setup([one,two]);
  log.record([one],{state:"falsePositive"},t);
  assert.equal(log.current(two).state,"open");
  const fresh={...one};
  log.index([fresh]);
  assert.equal(log.current(fresh).state,"open");
});

test("handling time uses the most recent closure, excluding false positives, reopened and future alerts",()=>{
  const future={...c,ts:t+1e7},rows=[a,b,c,future],log=setup(rows);
  log.record(rows,{state:"done"},t+60000);
  log.record([b],{state:"falsePositive"},t+70000);
  log.record([a],{state:"active"},t+80000);
  assert.deepEqual(log.stats(rows),{counts:{open:0,active:1,falsePositive:1,done:2},average:60000,timed:1});
  log.record([a],{state:"done"},t+180000);
  log.record([a],{owner:"other",note:"follow up"},t+360000);
  assert.equal(log.stats(rows).average,120000);
  assert.equal(duration(log.stats(rows).average),"2분");
  assert.equal(duration(log.stats([b]).average),"—");
  assert.equal(duration(0),"1분 미만");
});

test("backups are scoped, apply only to matching alerts and cannot roll back local changes",()=>{
  const log=setup(), target=setup([a,c]);
  log.record([a,b],{owner:"Min",state:"active",note:"memo"},t);
  const file=log.backup();
  assert.equal(log.dirty,true);
  log.saved();
  assert.equal(log.dirty,false);
  assert.throws(()=>setup([a,b],"example").restore(file,[a,b]),/출처/);
  assert.deepEqual(target.restore(file,[a,c]),{added:1,matched:1,skipped:1});
  assert.deepEqual(target.history(a),log.history(a));
  target.record([a],{state:"done"},t+5000);
  assert.equal(target.restore(file,[a,c]).added,0);
  assert.equal(target.current(a).state,"done");
  assert.equal(target.dirty,true);
  assert.equal(log.restore(target.backup(),[a,b]).added,1);
  assert.deepEqual(log.history(a),target.history(a));
});

test("invalid or conflicting imports leave the entire journal untouched",()=>{
  const source=setup(), target=setup();
  source.record([a,b],{state:"active"},t);
  target.record([b],{state:"done"},t);
  const before=target.backup();
  assert.throws(()=>target.restore(source.backup(),[a,b]),/충돌/);
  const future=JSON.parse(source.backup());
  future.records[1][1][0].at=Date.now()+60000;
  assert.throws(()=>target.restore(JSON.stringify(future),[a,b]),/미래/);
  for (const changes of [{owner:"a".repeat(61)},{note:"0".repeat(1001)},{state:"__proto__"},{at:-1}]){
    const data=JSON.parse(source.backup());
    Object.assign(data.records[1][1][0],changes);
    assert.throws(()=>target.restore(JSON.stringify(data),[a,b]),/형식/);
  }
  assert.equal(target.backup(),before);
  assert.equal(target.current(a).state,"open");
});

test("manual daily report includes only aggregate handling metrics for the KST day",()=>{
  const next={...b,ts:t+86400000}, rows=[a,b,next],log=setup(rows);
  log.record([a,next],{state:"done",owner:"private-owner",note:"private-note"},t+60000);
  const options={label:"test",sources:["Elastic","Splunk"]};
  const result=daily.html(rows,{ips:[]},day,{...options,log});
  assert.match(result,/처리 완료 1건/);
  assert.match(result,/미처리 1건/);
  assert.match(result,/평균 처리 시간 1분/);
  assert.doesNotMatch(result,/private-owner|private-note/);
  assert.doesNotMatch(daily.html(rows,{ips:[]},day,options),/처리 현황/);
});
