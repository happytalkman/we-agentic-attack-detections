const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {example, inventory, loadAlerts, records, timestamp} = require("../../tools/dashboard/data.js");
const html = fs.readFileSync(path.join(__dirname, "../../deploy/dashboard/index.html"), "utf8");
const db = JSON.parse(html.match(/id="catalog">([^<]+)<\/script>/)[1]);
const time = "2026-12-19T01:02:03Z";
const first = Object.keys(db.splunk)[0];
const elasticID = Object.keys(db.elastic)[0];

test("example uses the shipped catalog and distinct platform names", () => {
  const rows = example(db);
  assert.equal(new Set(rows.map(r=>r.source)).size, 2);
  assert.ok(rows.every(e=>e.fw[0] && e.rule && e.severity && Number.isFinite(e.ts)));
  assert.deepEqual(example(db), rows);
});

test("CSV handles BOM, CRLF, quotes, Unicode and multiline cells", () => {
  const csv = '\ufeff_time,aad_rule,aad_entity,aad_framework\r\n'+time+',"a, ""b""","테스트\n1",artex\r\n';
  const [row] = loadAlerts([csv],db).events;
  assert.equal(row.rule,'a, "b"');
  assert.equal(row.entity,'테스트\n1');
  assert.deepEqual(row.fw,["ARTEX"]);
  assert.equal(row.severity,"unknown");
  assert.throws(()=>records('a,b\n"x,y'));
  assert.throws(()=>records('a,b\na,b,c'));
});

test("Splunk export and Elastic hits keep distinct source IDs and resolve metadata", () => {
  const sp = {aad_time:Date.parse(time)/1000,search_name:first,event_id:"one"};
  const el = {_id:"one",_source:{"@timestamp":time,kibana:{alert:{rule:{rule_id:elasticID}}},host:{name:"demo"}}};
  const result = loadAlerts([JSON.stringify({results:[sp]}),JSON.stringify({hits:{hits:[el,el]}})],db);
  assert.equal(result.duplicate,1);
  assert.equal(result.events.length,2);
  const [a,b]=result.events;
  assert.equal(a.ts,b.ts);
  assert.equal(a.severity,db.splunk[first][1]);
  assert.equal(b.entity,"demo");
  assert.equal(b.rule,db.elastic[elasticID][2]);
  assert.equal(b.fw[0],db.names[db.elastic[elasticID][0]]);
});

test("NDJSON, array fields, missing IDs, severity overrides and rejected records", () => {
  const sp = {result:{_time:time,aad_rule:first, "alert.severity":"6",aad_framework:["artex","artex","pentagi"]}};
  const el = {fields:{"@timestamp":[time],"kibana.alert.rule.rule_id":[elasticID],"kibana.alert.severity":["low"]}};
  const result=loadAlerts([[el,sp,sp,{_time:"invalid",aad_rule:first}].map(e=>JSON.stringify(e)).join("\n")],db);
  assert.equal(result.skipped,1);
  assert.deepEqual(result.events.map(r=>r.severity),["low","critical","critical"]);
  assert.deepEqual(result.events[1].fw,["ARTEX","PentAGI"]);
  assert.throws(()=>loadAlerts([JSON.stringify([{rule_id:elasticID,name:"rule definition"}])],db));
  assert.throws(()=>loadAlerts([JSON.stringify(sp),"garbage"],db));
});

test("UTC, numeric timestamps, and inclusive review day", () => {
  const instant=Date.parse(time);
  for (const t of [instant,instant/1000,"2026-12-19 01:02:03","2026-12-19T10:02:03+09:00"]) {
    assert.equal(timestamp(t),instant);
  }
  const dates=["2026-12-18","2026-12-19","2027-02-17","2027-02-18",""];
  const fixture={...db,ips:dates.map(d=>["192.0.2.1","artex","medium",d])};
  assert.deepEqual(inventory(fixture,"2026-12-19").map(e=>e.status),["expired","soon","soon","valid","none"]);
});
