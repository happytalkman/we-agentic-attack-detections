const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {once}=require("node:events");
const {configure,collect}=require("../../tools/siem.cjs");
const {monitor,localServer,dueDay,saveReport}=require("../../tools/monitor.cjs");
const daily=require("../../tools/dashboard/daily.js");
const db={names:{artex:"ARTEX"},splunk:{Demo:["artex","high"]},elastic:{abc:["artex","low","Demo"]},ips:[],date:"2026-12-19"};
const env={AAD_SPLUNK_URL:"https://splunk.invalid:8089", AAD_SPLUNK_TOKEN:"secret1",
  AAD_ELASTIC_URL:"https://elastic.invalid", AAD_ELASTIC_API_KEY:"secret2"};
const [start,end]=daily.bounds(db.date);
const sp={aad_time:start/1000,aad_framework:"artex",aad_rule:"Demo",aad_entity:"<em>test</em>"};
const el={fields:{"@timestamp":[new Date(end-1).toISOString()],"kibana.alert.rule.rule_id":["abc"]}};
const reply=body=>new Response(JSON.stringify(body));

test("Korean midnight bounds, report cutoff and HTML escaping",async()=>{
  assert.equal(new Date(start).toISOString(),"2026-12-18T15:00:00.000Z");
  assert.throws(()=>daily.bounds("2026-02-30"));
  assert.equal(dueDay(Date.parse("2026-12-20T08:59:59+09:00")),"2026-12-18");
  assert.equal(dueDay(Date.parse("2026-12-20T09:00:00+09:00")),"2026-12-19");
  const rows=await collect({Splunk:async()=>[sp],Elastic:async()=>[el]},db,start,end);
  const data=[...rows,{...rows[0],ts:end},{...rows[0],ts:start-1}];
  const result=daily.summarize(data,db.date);
  assert.equal(result.rows.length,2);
  assert.equal(result.urgent.length,1);
  const html=daily.html(data,db,db.date,{sources:["Splunk","Elastic"],label:"예시 경보"});
  assert.match(html,/&lt;em&gt;test/);
  assert.doesNotMatch(html,/<em>/);
  assert.match(html,/Splunk 1건.*Elastic 1건/);
});

test("API clients request only configured sources and read all pages",async()=>{
  let closed=false, second=false;
  const sources=configure(env,db,async(url,options)=>{
    const u=new URL(url);
    assert.equal(options.redirect,"error");
    if(u.hostname==="splunk.invalid"){
      assert.equal(options.headers.authorization,"Bearer secret1");
      if(u.pathname.endsWith("/jobs")){
        assert.equal(options.body.get("earliest_time"),String(start/1000));
        assert.match(options.body.get("search"),/^search index=summary /);
        return reply({sid:"1"});
      }
      if(u.pathname.endsWith("/jobs/1"))return reply({entry:[{content:{dispatchState:"DONE",resultCount:2}}]});
      assert.equal(u.pathname,"/services/search/v2/jobs/1/results");
      const i=Number(u.searchParams.get("offset"));
      return reply({init_offset:i,results:[{...sp,event_id:"row"+i}]});
    }
    assert.equal(options.headers.authorization,"ApiKey secret2");
    if(u.pathname.endsWith("/_pit")&&options.method==="POST")return reply({id:"first"});
    const body=JSON.parse(options.body);
    if(options.method==="DELETE"){
      assert.equal(body.id,"last");
      closed=true;
      return reply({});
    }
    assert.equal(body._source,false);
    assert.deepEqual(body.query.bool.filter[0].terms["kibana.alert.rule.rule_id"],["abc"]);
    if(!body.search_after)return reply({pit_id:"next",hits:{hits:Array.from({length:1000},(_,i)=>({...el,_id:"id"+i,sort:[i]}))}});
    assert.equal(body.pit.id,"next");
    assert.deepEqual(body.search_after,[999]);
    second=true;
    return reply({pit_id:"last",hits:{hits:[{...el,_id:"id0"},{...el,_id:"id1000"}]}});
  });
  const events=await collect(sources,db,start,end);
  assert.equal(events.length,1003);
  assert.ok(closed && second);
  assert.doesNotMatch(JSON.stringify(events),/secret/);
});

test("invalid config, incomplete results and timeouts fail closed",async()=>{
  assert.throws(()=>configure({},db));
  assert.throws(()=>configure({...env,AAD_SPLUNK_TOKEN:""},db));
  assert.throws(()=>configure({...env,AAD_ELASTIC_URL:"http://elastic.invalid"},db));
  assert.throws(()=>configure({...env,NODE_TLS_REJECT_UNAUTHORIZED:"0"},db));
  const sources=configure(env,db,async url=>{
    if(url.includes("splunk"))return reply({messages:[{type:"ERROR",text:"private"}]});
    if(url.includes("_pit"))return reply({id:"one"});
    return reply({timed_out:true,hits:{hits:[]}});
  });
  await assert.rejects(collect(sources,db,start,end),e=>/Splunk.*Elastic/.test(e.message)&&!e.message.includes("private"));
  await assert.rejects(collect({Splunk:async()=>[{...sp,aad_time:end/1000}]},db,start,end));
});

test("failed refresh leaves last good data, no partial reports, no overwrite",async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"aad-monitor-"));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
  let fail=true;
  const {tick,state}=monitor({Splunk:async()=>[sp],Elastic:async()=>{if(fail)throw Error("secret");return [];}},dir,60);
  const now=Date.parse("2026-12-20T09:00:00+09:00");
  await tick(now);
  assert.equal(state.updated,null);
  assert.doesNotMatch(state.error,/secret/);
  assert.deepEqual(fs.readdirSync(dir),[]);
  fail=false;
  await tick(now);
  assert.equal(state.events.length,1);
  const file=path.join(dir,"daily-2026-12-19.html");
  assert.equal(fs.statSync(file).mode&0o077,0);
  assert.equal(saveReport(dir,db.date,[],["Splunk"]),false);
  assert.match(fs.readFileSync(file,"utf8"),/Splunk 1건/);
  fail=true;
  await tick(now+86400000);
  assert.equal(state.updated,now);
  assert.equal(state.events.length,1);
  assert.equal(fs.readdirSync(dir).length,1);
});

test("viewer serves only the local dashboard and snapshot via its random URL",async t=>{
  const {server,route}=localServer({events:[]});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const root="http://127.0.0.1:"+server.address().port;
  assert.equal((await fetch(root+"/snapshot")).status,404);
  assert.equal((await fetch(root+route,{headers:{origin:"https://other.invalid"}})).status,404);
  const page=await fetch(root+route);
  assert.match(await page.text(),/<body data-monitor="true">/);
  assert.equal(page.headers.get("cache-control"),"no-store");
  const res=await fetch(root+route+"snapshot");
  assert.deepEqual(await res.json(),{events:[]});
});
