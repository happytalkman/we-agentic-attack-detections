"use strict";
const DAY = 86400000;
const levels = { critical:"심각", high:"높음", medium:"보통", low:"낮음", informational:"정보", unknown:"미분류" };

function csvRows(text) {
  const rows = [];
  let quoted = false, cell = "", row = [];
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? "\n";
    if (ch === '"') {
      if (quoted && text[i+1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (ch === ',' || ch === '\n')) {
      row.push(cell.replace(/\r$/, "")); cell = "";
      if (ch === '\n') {
        if (row.some(v => v.trim())) rows.push(row);
        row = [];
      }
    } else cell += ch;
  }
  if (quoted) throw Error("CSV 따옴표가 닫히지 않았습니다.");
  const keys = (rows.shift() || []).map(k => k.trim());
  if (new Set(keys).size !== keys.length) throw Error("CSV 열 이름이 중복됩니다.");
  return rows.map(values => {
    if (values.length !== keys.length) throw Error("CSV의 열 수가 일정하지 않습니다.");
    return Object.fromEntries(keys.map((k,i) => [k,values[i]]));
  });
}

function records(text) {
  text = text.trim();
  if (!text) return [];
  if (!/^[\[{]/.test(text)) return csvRows(text);
  let data;
  try { data = JSON.parse(text); }
  catch { return text.split(/\r?\n/).filter(s => s.trim()).map(s => JSON.parse(s)); }
  if (Array.isArray(data)) return data;
  return data.hits?.hits ?? data.results ?? [data];
}

function field(row, key) {
  return row[key] ?? key.split(".").reduce((obj,k) => obj?.[k],row);
}
function timestamp(value) {
  let t = String(value ?? "").trim();
  if (/^\d+(\.\d+)?$/.test(t)) return new Date(+t * (+t < 1e11 ? 1000 : 1)).getTime();
  // Exported local times without an offset use UTC, regardless of the browser's time zone.
  if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(t)) t = t.replace(" ","T")+"Z";
  return Date.parse(t);
}
function normalize(input, db) {
  if (!input || typeof input !== "object") return null;
  const obj = input.result ?? input._source ?? input.fields ?? input;
  const read = (...keys) => {
    for (const key of keys) {
      let v = field(obj,key);
      if (Array.isArray(v)) v = v.join(" ");
      if (typeof v === "string" || typeof v === "number") {
        const s = String(v).trim();
        if (s) return s;
      }
    }
    return "";
  };
  const splunk = !!read("aad_rule","search_name","aad_framework");
  const id = read("kibana.alert.rule.rule_id");
  const title = splunk ? read("aad_rule","search_name") : read("kibana.alert.rule.name");
  if (!splunk && !id && !title) return null;
  const catalog = splunk ? db.splunk : db.elastic;
  const key = splunk ? title : id;
  const meta = Object.hasOwn(catalog,key) ? catalog[key] : null;
  const ts = timestamp(splunk ? read("aad_time","_time") : read("@timestamp","kibana.alert.start"));
  const rule = title || meta?.[2] || id;
  if (!Number.isFinite(ts) || ts < 0 || ts >= Date.UTC(9999,11,31) || !rule) return null;
  const raw = read("kibana.alert.severity","severity","alert.severity").toLowerCase();
  const sev = (splunk && ({2:"informational",3:"low",4:"medium",5:"high",6:"critical"})[raw]) || raw || meta?.[1];
  const group = read("aad_framework") || meta?.[0] || "";
  const fw = group.split(/[,;\s]+/).filter(Boolean).map(k => Object.hasOwn(db.names,k) ? db.names[k] : k);
  const uuid = read("kibana.alert.uuid","event_id") || (!splunk && input._id);
  const ruleId = splunk ? meta?.[2] || "" : id;
  return {ts, rule, ruleId, kind:meta?.[3] || "other", source:splunk?"Splunk":"Elastic", fw:[...new Set(fw.length ? fw : ["미분류"])],
    entity:read("aad_entity","host.name","user.name","source.ip","destination.ip") || "—",
    severity:Object.hasOwn(levels,sev) ? sev : "unknown", uuid:uuid || ""};
}
function loadAlerts(texts,db) {
  let skipped = 0, duplicate = 0;
  const events = [], seen = new Set();
  for (const text of texts) {
    const rows = records(text);
    if (!Array.isArray(rows)) throw Error("결과 목록을 찾을 수 없습니다.");
    let valid = 0;
    for (const row of rows) {
      const e = normalize(row,db);
      if (!e) { skipped++; continue; }
      valid++;
      if (e.uuid) {
        const key = e.source + ":" + e.uuid;
        if (seen.has(key)) { duplicate++; continue; }
        seen.add(key);
      }
      events.push(e);
    }
    if (!valid) throw Error("읽을 수 있는 경보가 없는 파일이 있습니다. 시간과 규칙 필드를 확인하세요.");
  }
  return {events:events.sort((a,b) => b.ts-a.ts), skipped, duplicate};
}

function inventory(db, date) {
  const now = Date.parse(date);
  return db.ips.map(([ip,groups,confidence,due]) => {
    const days = due ? (Date.parse(due)-now)/DAY : null;
    return {ip, fw:groups.split(" ").map(k=>db.names[k] || k), confidence, due, days,
      status:days===null ? "none" : days<0 ? "expired" : days<=60 ? "soon" : "valid"};
  });
}

function example(db) {
  let seed=617;
  const random=()=>((seed=seed*16807%2147483647)/2147483647);
  const groups=["artex","pentagi","hexstrike","decepticon","hermes","nyxstrike","strix","shannon","autopt","cairn"];
  const series=[[18,12,24,21,29,16,27,24,38,29,50,34,61,46],[9,14,12,20,16,18,12,13,21,16,30,20,38,28]];
  const events=[];
  const lists=[Object.entries(db.splunk).map(([name,[key,sev,id,kind]])=>[key,sev,name,id,kind]),
    Object.entries(db.elastic).map(([id,[key,sev,name,kind]])=>[key,sev,name,id,kind])];
  const hosts=["web-prod","dev-api","ws-fin","build","db-test","ops"];
  series.forEach((counts,i)=>counts.forEach((n,day)=>{
    for(let j=0;j<n;j++){
      const k=random(), group=groups[k<.32?0:k<.54?1:k<.69?2:k<.8?3:k<.89?4:5+Math.floor(random()*5)];
      const rules=lists[i].filter(r=>r[0]===group);
      const [key,severity,name,ruleId,kind]=rules[Math.floor(random()*rules.length)];
      const entity=hosts[Math.floor(random()*hosts.length)]+"-0"+(1+Math.floor(random()*8));
      events.push({ruleId,kind,source:i?"Elastic":"Splunk", severity,entity,rule:name,fw:[db.names[key]],
        ts:Date.parse(db.date)+(day-13)*DAY+Math.floor(random()*DAY)});
    }
  }));
  // Include a small cross-platform burst in the example, keeping daily platform totals intact.
  const pair=lists[0].find(([slug,,,id,kind])=>slug==="artex" && kind==="process_creation" && db.elastic[id]?.[1]==="high");
  if (pair) {
    const [key,severity,name,ruleId,kind]=pair;
    const t=Date.parse(db.date)+9*3600000;
    const lastSplunk=series[0].reduce((a,b)=>a+b)-1;
    for(const [i,row] of [events[lastSplunk-1],events[lastSplunk],events.at(-1)].entries()){
      Object.assign(row,{ts:t+i*120000,ruleId,kind,entity:"build-07",fw:[db.names[key]],
        rule:i<2?name:db.elastic[ruleId][2],severity:i<2?severity:db.elastic[ruleId][1],uuid:"demo-"+(i+1)});
    }
  }
  // Show a recurring rule in both weekly previews without changing daily platform counts.
  const recurring=lists[1].find(([slug,sev,,,kind])=>!groups.includes(slug) && sev==="medium" && kind==="web");
  if(recurring){
    const [key,severity,rule,ruleId,kind]=recurring;
    // The earlier six observations are spaced out for a before/after exercise.
    for(const daysAgo of [10,7,0]){
      const start=Date.parse(db.date)-daysAgo*DAY;
      const interval=daysAgo===10?3600000:120000;
      const rows=events.filter(e=>e.source==="Elastic"&&!e.uuid&&e.ts>=start&&e.ts<start+15*3600000);
      rows.slice(0,6).forEach((row,i)=>Object.assign(row,{rule,ruleId,kind,severity,fw:[db.names[key]],
        entity:"dev-api-03",ts:start+4*3600000+i*interval,uuid:"repeat-"+daysAgo+"-"+i}));
    }
  }
  return events.sort((a,b)=>b.ts-a.ts);
}
if (typeof module !== "undefined") module.exports={records,loadAlerts,inventory,example,timestamp,normalize};
