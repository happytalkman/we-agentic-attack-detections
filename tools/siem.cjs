"use strict";
const {normalize} = require("./dashboard/data.js");
const PAGE=1000, LIMIT=20000;
class SourceError extends Error {}

function client(url, authorization, request=fetch) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || endpoint.pathname !== "/") {
    throw new SourceError("사용자 정보와 경로가 없는 HTTPS 주소가 필요합니다.");
  }
  return async (path, body, method=body?"POST":"GET") => {
    const form=body instanceof URLSearchParams;
    const response=await request(endpoint.origin+path, {
      method, redirect:"error", signal:AbortSignal.timeout(45000),
      headers:{authorization, accept:"application/json",
        ...(body?{"content-type":form?"application/x-www-form-urlencoded":"application/json"}:{})},
      body:form?body:JSON.stringify(body)
    });
    if (!response.ok) throw new SourceError("HTTP "+response.status);
    return response.json();
  };
}

function checkSplunk(result) {
  if (result.messages?.some(m=>["ERROR","FATAL","WARN"].includes(m.type)) || result.preview) {
    throw new SourceError("Splunk 검색 경고 또는 미완료 결과");
  }
}
async function splunk(call, start, end) {
  const query="search index=summary search_name=* aad_framework=* "+
    "| eval aad_time=tonumber(_time) | fields aad_time aad_rule aad_entity aad_framework search_name severity event_id | fields - _raw";
  const job=await call("/services/search/jobs?output_mode=json",new URLSearchParams({
    search:query, exec_mode:"blocking", earliest_time:String(start/1000),
    latest_time:String(end/1000), max_count:String(LIMIT+1), output_mode:"json"
  }));
  checkSplunk(job);
  if (!job.sid) throw new SourceError("검색 작업 ID 누락");
  const sid=encodeURIComponent(job.sid);
  const info=await call("/services/search/jobs/"+sid+"?output_mode=json");
  checkSplunk(info);
  const jobState=info.entry[0].content;
  checkSplunk(jobState);
  const total=Number(jobState.resultCount);
  if (jobState.dispatchState!=="DONE" || [true,1,"1","true"].includes(jobState.isFinalized) || !Number.isSafeInteger(total) || total<0) {
    throw new SourceError("완료되지 않은 검색 작업");
  }
  if (total>LIMIT) throw new SourceError("단일 플랫폼 조회 한도 20,000건 초과");
  const rows=[];
  while (rows.length<total) {
    const result=await call(`/services/search/v2/jobs/${sid}/results?output_mode=json&count=${PAGE}&offset=${rows.length}`);
    checkSplunk(result);
    if (!result.results?.length || rows.length+result.results.length>total ||
        (result.init_offset!=null && Number(result.init_offset)!==rows.length)) throw new SourceError("검색 결과 페이지 불일치");
    rows.push(...result.results);
  }
  return rows;
}

async function elastic(call, start, end, ids) {
  const pit=await call("/.alerts-security.alerts-default/_pit?keep_alive=2m&allow_partial_search_results=false",undefined,"POST");
  if (!pit.id) throw new SourceError("검색 스냅샷 ID 누락");
  let id=pit.id, after;
  const rows=[];
  try {
    do {
      const res=await call("/_search?allow_partial_search_results=false", {
        size:PAGE, pit:{id,keep_alive:"2m"}, sort:["_shard_doc"], search_after:after,
        _source:false, fields:["@timestamp","kibana.alert.uuid","kibana.alert.rule.rule_id",
          "kibana.alert.rule.name","kibana.alert.severity","host.name","source.ip","destination.ip","user.name"],
        query:{bool:{filter:[
          {terms:{"kibana.alert.rule.rule_id":ids}},
          {range:{"@timestamp":{gte:new Date(start).toISOString(),lt:new Date(end).toISOString()}}}
        ]}}
      });
      id=res.pit_id || id;
      if (res.timed_out || res._shards?.failed || res.terminated_early) throw new SourceError("검색이 일부만 완료됨");
      const hits=res.hits.hits;
      if (!Array.isArray(hits)) throw new SourceError("경보 목록 누락");
      rows.push(...hits);
      if (rows.length>LIMIT) throw new SourceError("단일 플랫폼 조회 한도 20,000건 초과");
      if (hits.length<PAGE) break;
      const next=hits.at(-1).sort;
      if (!next?.length || JSON.stringify(after)===JSON.stringify(next)) throw new SourceError("검색 페이지 불일치");
      after=next;
    } while (true);
    return rows;
  } finally {
    // Only the temporary search context is closed. The PIT also expires automatically.
    await call("/_pit",{id},"DELETE").catch(()=>{});
  }
}

function configure(env, db, request=fetch) {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED==="0") throw new SourceError("TLS 인증서 검증이 필요합니다.");
  const sources={};
  for (const [name,url,token] of [["Splunk",env.AAD_SPLUNK_URL,env.AAD_SPLUNK_TOKEN],
                                  ["Elastic",env.AAD_ELASTIC_URL,env.AAD_ELASTIC_API_KEY]]) {
    if (!url && !token) continue;
    if (!url || !token || /\s/.test(token)) throw new SourceError(name+" 주소와 인증정보 설정을 확인하세요.");
    const call=client(url,(name==="Splunk"?"Bearer ":"ApiKey ")+token,request);
    sources[name]=(start,end)=>name==="Splunk"?splunk(call,start,end):elastic(call,start,end,Object.keys(db.elastic));
  }
  if (!Object.keys(sources).length) throw new SourceError("SIEM 환경변수가 없습니다. 설정 방법은 deploy/dashboard/README.md를 확인하세요.");
  return sources;
}

async function collect(sources, db, start, end) {
  const names=Object.keys(sources);
  const results=await Promise.allSettled(names.map(async name=>{
    const rows=await sources[name](start,end);
    const events=[], seen=new Set();
    for (const row of rows) {
      const e=normalize(row,db);
      if (!e || e.source!==name || e.ts<start || e.ts>=end) throw new SourceError("필드 또는 조회 기간 불일치");
      if (e.uuid && seen.has(e.uuid)) continue;
      if (e.uuid) seen.add(e.uuid);
      events.push(e);
    }
    return events;
  }));
  const failures=[];
  results.forEach((r,i)=>{
    if(r.status==="rejected") failures.push(names[i]+" · "+(r.reason instanceof SourceError?r.reason.message:"연결 또는 응답 오류"));
  });
  if (failures.length) throw new SourceError(failures.join(", "));
  return results.flatMap(r=>r.value).sort((a,b)=>b.ts-a.ts);
}
module.exports={configure,collect,SourceError};
