const {test}=require("node:test");
const assert=require("node:assert/strict");
const path=require("node:path"),fs=require("node:fs"),os=require("node:os");
const quality=require("../../tools/dashboard/quality.js");
const daily=require("../../tools/dashboard/daily.js");
const journal=require("../../tools/dashboard/journal.js");
const {saveReport}=require("../../tools/monitor.cjs");
const db={date:"2026-12-19",ips:[]};
const [start,end]=daily.bounds(db.date);
const event=(rule,i,state,entity="private-host")=>({rule,ruleId:"",source:"Splunk",state,entity,
  ts:start+i*3600000,fw:["hidden-framework"],severity:"medium",uuid:"private-alert-"+i});
const group=(rule,states)=>states.map((state,i)=>event(rule,i,state));
const done="done",fp="falsePositive";
const analyze=rows=>quality.analyze(rows,db,{current:e=>e});

test("quality counts each group with a completion once, including mixed batches",()=>{
  const rows=[event("sample",0,fp),event("sample",0.1,done),event("sample",0.2,done),
    event("sample",1,done),event("sample",2,fp)];
  const [r]=analyze(rows.reverse()).rows;
  assert.deepEqual([r.doneGroups,r.closedGroups,r.closed,r.score],[2,3,5,40]);
  assert.equal(analyze(group("all",Array(5).fill(done))).rows[0].score,100);
  assert.equal(analyze(group("none",Array(5).fill(fp))).rows[0].score,0);
  assert.equal(quality.scoreLabel(0),"0점");
  assert.equal(quality.scoreLabel(null),"—");
});

test("unreviewed, reopened and concentrated alerts have explicit hold reasons",()=>{
  const rows=group("one",Array(10).fill(done));
  for(const e of rows.slice(5))e.state="open";
  assert.equal(analyze(rows).rows[0].score,100);
  assert.equal(analyze([...rows,event("one",11,"open")]).rows[0].hold,"종결률 50% 미만");
  rows[4].state="active";
  assert.equal(analyze(rows).rows[0].hold,"종결 5건 미만");
  const burst=Array.from({length:5},(_,i)=>event("burst",i/100,fp));
  const q=analyze([...rows,...burst]);
  assert.equal(q.rows[1].hold,"종결 묶음 3개 미만");
  assert.equal(quality.scoreSummary(q.rows).average,null);
  assert.equal(q.candidates[0].impact,4);
});

test("improvement priority counts only qualifying signals and deduplicates overlap",()=>{
  const overlap=[event("two",0,fp),event("two",0.1,fp),event("two",0.2,done),
    event("two",0.21,done),event("two",1,fp),event("two",2,fp)];
  const large=group("large",Array(7).fill(fp));
  const tie=group("tie",Array(6).fill(fp));
  const single=group("one",Array(5).fill(fp));
  const q=analyze([...single,...large,...tie,...overlap]);
  assert.deepEqual(q.candidates.map(r=>[r.rank,r.rule,r.impact]),[[1,"large",7],[2,"two",6],[3,"tie",6],[4,"one",5]]);
  assert.equal(q.candidates[1].repeatedFP,1);
  assert.equal(q.candidates[1].actions.length,2);
  assert.equal(q.rows.reduce((total,r)=>total+r.impact,0),24);
  const onlyRepeat=Array.from({length:5},(_,i)=>event("repeat",i/100,i===0?fp:"open"));
  assert.equal(analyze(onlyRepeat).candidates[0].impact,4);
});

test("period means compare the same rule identities and omit held scores",()=>{
  const current=analyze([...group("a",Array(5).fill(fp)),...group("b",Array(5).fill(done)),event("c",1,done)]);
  const prior=analyze([...group("b",[done,done,fp,fp,fp]),...group("c",Array(5).fill(fp))]);
  assert.deepEqual(quality.scoreSummary(current.rows,prior.rows),{average:50,count:2,held:1,common:1,previous:40,current:100});
  const mixed=analyze(group("b",Array(5).fill(done)).map(e=>({...e,source:"Elastic"})));
  assert.equal(quality.scoreSummary(current.rows,mixed.rows).common,0);
  assert.deepEqual(current.scores.map(r=>r.score),[0,100,null]);
});

test("operations report respects KST boundaries and omits alert details, owners and notes",()=>{
  const rows=group("<img>",[done,done,fp,fp,fp]);
  rows.push({...rows[0],ts:start-1,rule:"outside"},{...rows[1],ts:end,rule:"outside"});
  const log=journal.create("file");
  log.index(rows);
  for(const e of rows)log.record([e],{state:e.state,owner:"private-owner",note:"private-memo"},e.ts+60000);
  const assessments=[{split:start,status:"down",note:"private-change"},{split:end,status:"up"},{split:start-1,status:"up"},
    {split:start,status:"void"},{split:start,status:"pending"}];
  const options={label:"demo",sources:["Splunk"],log,operationsOnly:true,showOwners:true,assessments};
  const result=daily.html(rows,db,db.date,options);
  assert.match(result,/일일 운영 성과 보고서/);
  assert.match(result,/전체 경보<b>5/);
  assert.match(result,/규칙 평균 40점/);
  assert.match(result,/변경 2건.*개선 신호 1건.*저하 신호 0건.*보류 1건/);
  assert.match(result,/검토 대상 3건/);
  assert.match(result,/&lt;img&gt;/);
  assert.doesNotMatch(result,/private-|outside|hidden-framework|<img>|경보 검토 ·/);
  const empty=daily.html([],db,db.date,{...options,log:null});
  assert.match(empty,/처리 기록 미연결/);
  assert.doesNotMatch(empty,/NaN|Infinity|규칙 평균 0점/);
});

test("performance summaries and full reports coexist without overwrites",ctx=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"aad-scores-"));
  ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const save=operationsOnly=>saveReport(dir,db.date,[],["Splunk"],false,null,"weekly",{operationsOnly});
  assert.equal(save(false),true);
  assert.equal(save(true),true);
  assert.equal(save(true),false);
  assert.deepEqual(fs.readdirSync(dir).sort(),["operations-weekly-2026-12-14.html","weekly-2026-12-14.html"]);
});
