const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {normalize, example} = require("../../tools/dashboard/data.js");
const {group, windowMs} = require("../../tools/dashboard/triage.js");
const daily = require("../../tools/dashboard/daily.js");
const page = fs.readFileSync(path.join(__dirname,"../../deploy/dashboard/index.html"),"utf8");
const db = JSON.parse(page.match(/id="catalog">([^<]+)<\/script>/)[1]);
const [title, [slug,, id, kind]] = Object.entries(db.splunk)
  .find(([,v])=>v[2] && db.elastic[v[2]] && v[3]==="process_creation");
const start=daily.bounds(db.date)[0];
const base = normalize({aad_time:start/1000, aad_rule:title, aad_entity:"host-A", severity:"high"},db);
const elastic = normalize({"@timestamp":new Date(start+5000).toISOString(), "kibana.alert.rule.rule_id":id,
  "host.name":"host-A", "kibana.alert.severity":"medium"},db);

test("shared Sigma IDs link two differently named platform rules without dropping records",()=>{
  const [batch] = group([elastic,base],db);
  assert.equal(batch.items[0],base);
  assert.equal(batch.items[1],elastic);
  assert.equal(batch.priority,0);
  assert.equal(batch.severity,"high");
  assert.equal(batch.ruleId,id);
  assert.equal(batch.guide[0],"프로세스 실행");
  assert.equal(elastic.severity,"medium");
  assert.equal(base.kind,kind);
  assert.deepEqual(base.fw,[db.names[slug]]);
});

test("the 15-minute window includes its endpoint and does not slide",()=>{
  assert.equal(windowMs,900000);
  const events=[16,15,0,12].map(minute=>({...base,ts:start+minute*60000}));
  const queue=group(events,db);
  assert.deepEqual(queue.map(g=>g.items.length),[3,1]);
  assert.deepEqual(queue.map(g=>g.priority),[0,1]);
  assert.equal(queue[0].last-queue[0].first,900000);
  assert.equal(events[0].ts,start+16*60000);
});

test("different entities, frameworks, IDs and ambiguous targets stay separate",()=>{
  for (const changes of [{entity:"host-B"},{ruleId:"not-in-catalog"},{fw:["other"]}]) {
    assert.equal(group([base,{...elastic,...changes}],db).length,2);
  }
  for(const entity of ["—","-","unknown","", "N/A"]){
    const row={...base,entity};
    assert.equal(group([row,row],db).length,2);
  }
  const custom={...base,ruleId:"",rule:"same"};
  assert.equal(group([custom,{...custom,source:"Elastic"}],db).length,2);
  assert.equal(group([custom,{...custom,rule:"different"}],db).length,2);
  assert.equal(group([custom,custom],db).length,1);
});

test("priorities cover unknown severity, repeat threshold and mixed grades",()=>{
  for(const [severity,single,burst] of [["critical",0,0],["high",1,0],["medium",2,1],["low",3,2],["informational",3,2],["unknown",1,1]]){
    const row={...base,severity};
    assert.equal(group([row],db)[0].priority,single);
    assert.equal(group([row,row],db)[0].priority,single);
    assert.equal(group([row,row,row],db)[0].priority,burst);
  }
  assert.equal(group([{...base,severity:"unknown"},{...base,severity:"low"}],db)[0].priority,1);
  assert.deepEqual(group([],db),[]);
});

test("the KST report groups only the selected day's events and escapes member data",()=>{
  const row={...base,uuid:'x<script>',entity:'<img>',rule:'<svg>'};
  const html=daily.html([row,{...row,ts:start-1,uuid:"outside-window"}],db,db.date,{label:"example",sources:["Splunk"]});
  assert.match(html,/검토 · 1개 항목/);
  assert.match(html,/x&lt;script&gt;/);
  assert.match(html,/프로세스 실행/);
  assert.doesNotMatch(html,/<script>|<img>|<svg>|outside-window/);
  const rows=example(db);
  const queue=group(rows,db);
  assert.equal(queue.reduce((n,g)=>n+g.items.length,0),rows.length);
  assert.ok(queue.some(g=>g.sources.length===2 && g.items.length>=3));
  for(const [name,meta] of Object.entries(db.splunk)){
    if(!meta[2] || !db.elastic[meta[2]])continue;
    assert.equal(meta[0],db.elastic[meta[2]][0],name);
    assert.equal(meta[3],db.elastic[meta[2]][3],name);
  }
});
