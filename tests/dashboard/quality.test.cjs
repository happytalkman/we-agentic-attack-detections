const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {analyze,percent}=require("../../tools/dashboard/quality.js");
const {create}=require("../../tools/dashboard/journal.js");
const {example}=require("../../tools/dashboard/data.js");
const daily=require("../../tools/dashboard/daily.js");
const db={date:"2026-12-19",names:{demo:"Demo"},ips:[],splunk:{Search:["demo","medium","abc"]},
  elastic:{abc:["demo","high","Title"],xyz:["demo","low","Title"]}};
const [start,end]=daily.bounds(db.date);
const base={ts:start,source:"Elastic",rule:"Title",ruleId:"abc",entity:"host",fw:["Demo"],severity:"high"};
const sp={...base,source:"Splunk",rule:"Search"};
const events=(n,step=60000)=>Array.from({length:n},(_,i)=>({...base,uuid:String(i),ts:start+i*step}));

test("coverage counts platform definitions once and separates renamed, unknown and missing IDs",()=>{
  const rows=[sp,base,{...base,rule:"new title"},{...base,ruleId:""},{...base,ruleId:"__proto__"},
    {...sp,rule:"constructor"},{...base,ruleId:"Title"}];
  const q=analyze(rows,db);
  assert.equal(q.definitions,3);
  assert.equal(q.matched,2);
  assert.equal(q.repeats,1);
  assert.equal(q.unlinked.length,4);
  assert.equal(q.inactive[0].ruleId,"xyz");
  assert.equal(q.rows[0].total,2);
  assert.equal(q.rows[0].aliases,"new title");
  const one=analyze(rows,db,null,["Splunk"]);
  assert.deepEqual([one.matched,one.definitions,one.rows.length],[1,1,2]);
  assert.equal(analyze([],db,null,["Elastic"]).inactive.length,2);
  assert.equal(percent(0,0),"—");
});

test("repeat ranking anchors at the first alert, respects framework sets and ignores missing targets",()=>{
  const rows=[...events(3,900000),{...base,ts:start+900001},{...base,fw:["Other"]},
    {...base,entity:"—"},{...base,entity:"—"},sp,{...sp,ts:start+1}];
  const q=analyze(rows.reverse(),db);
  assert.equal(q.repeats,3);
  assert.deepEqual(q.repeated.map(r=>r.repeats),[2,1]);
  assert.equal(q.candidates.length,0);
  assert.equal(analyze(events(3),db).candidates.length,0);
  assert.deepEqual(analyze(events(4),db).candidates[0].actions,["반복 원인 확인"]);
});

test("recommendations require independent groups and a minimum number of current closures",()=>{
  const rows=events(8,1000000), log=create("file");
  log.index(rows);
  log.record(rows.slice(0,3),{state:"falsePositive"});
  log.record([rows[3]],{state:"done"});
  assert.equal(analyze(rows,db,log).candidates.length,0);
  log.record(rows.slice(4,6),{state:"done"});
  const q=analyze(rows,db,log);
  assert.equal(q.closed,6);
  assert.equal(q.fp,3);
  assert.deepEqual(q.candidates[0].actions,["탐지 조건 검토"]);
  log.record([rows[2]],{state:"active"});
  assert.equal(analyze(rows,db,log).closed,5);
  assert.equal(analyze(rows,db,log).candidates.length,0);
  const batch=events(7);
  log.index(batch);
  log.record(batch,{state:"falsePositive"});
  const burst=analyze(batch,db,log);
  assert.equal(burst.rows[0].fpGroups,1);
  assert.deepEqual(burst.candidates[0].actions,["반복 원인 확인"]);
});

test("KST reports exclude adjacent periods, private notes and unescaped rule titles",()=>{
  const rows=events(5).map(e=>({...e,ruleId:"external",rule:"<b>custom</b>"}));
  rows.push({...rows[0],ts:start-1},{...rows[0],ts:end});
  const log=create("file");
  log.index(rows);
  log.record(rows,{state:"falsePositive",owner:"hidden-owner",note:"private-note"});
  const html=daily.html(rows,db,db.date,{sources:["Elastic"],log,label:"test"});
  assert.match(html,/등록 2개 중 0개/);
  assert.match(html,/오탐 포함 1개 묶음/);
  assert.match(html,/경보 5건 중 반복 4건/);
  assert.match(html,/100% \(5\/5\)/);
  assert.match(html,/&lt;b&gt;custom/);
  assert.doesNotMatch(html,/<b>custom|private-note|hidden-owner/);
});

test("reports distinguish rules with identical names, escaping foreign IDs",()=>{
  const rows=["abc","xyz","<img>"].flatMap(ruleId=>events(4).map(e=>({...e,ruleId})));
  const html=daily.html(rows,db,db.date,{sources:["Elastic"],label:"test"});
  assert.match(html,/Elastic · Title · abc/);
  assert.match(html,/Elastic · Title · xyz/);
  assert.match(html,/Elastic · Title · &lt;img&gt;/);
  assert.doesNotMatch(html,/<img>/);
});

test("shipped example has a reviewable repeat candidate without synthetic closures",()=>{
  const html=fs.readFileSync(path.join(__dirname,"../../deploy/dashboard/index.html"),"utf8");
  const catalog=JSON.parse(html.match(/id="catalog">([^<]+)/)[1]);
  const rows=example(catalog).filter(e=>e.ts>=Date.parse(catalog.date)-6*86400000);
  const q=analyze(rows,catalog);
  assert.equal(q.closed,0);
  assert.equal(q.unlinked.length,0);
  assert.ok(q.candidates.some(r=>r.repeats>=3));
  assert.equal(q.matched+q.inactive.length,Object.keys(catalog.elastic).length+Object.keys(catalog.splunk).length);
});
