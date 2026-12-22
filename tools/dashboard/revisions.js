"use strict";
// Append-only annotations. These records never change a deployed detection rule.
const revisions=(()=>{
  const rules=typeof module!=="undefined"?require("./quality.js"):quality;
  const day=86400000;
  const objectives={fp:"오탐 비중",repeat:"반복 경보 비중"};
  const labels={up:"저하 신호",down:"개선 신호",stable:"큰 변화 없음",weak:"근거 부족",small:"표본 부족",
    pending:"관찰 중",missing:"자료 부족",overlap:"변경 중첩",void:"기록 취소"};
  const format="weagentic-rule-changes-v1";
  function validate(entries){
    const invalid=()=>{throw Error("변경 이력의 형식이나 순서를 확인하세요.");};
    if(!Array.isArray(entries))invalid();
    const active=new Map(),keys=[];
    return entries.map((e,i)=>{
      if(!e||!Number.isSafeInteger(e.at)||e.at<0||e.at>253402300799999)invalid();
      if(Object.hasOwn(e,"cancel")){
        if(!Number.isSafeInteger(e.cancel)||active.get(keys[e.cancel])!==e.cancel)invalid();
        active.delete(keys[e.cancel]);
        return {at:e.at,cancel:e.cancel};
      }
      const {source,rule,ruleId,date,days,objective,note,at}=e;
      if(!["Splunk","Elastic"].includes(source)||typeof rule!=="string"||!rule.trim()||rule.length>1024||
         typeof ruleId!=="string"||ruleId.length>1024||typeof note!=="string"||!note.trim()||note.length>500||
         typeof objective!=="string"||!Object.hasOwn(objectives,objective)||typeof date!=="string"||
         !/^\d{4}-\d\d-\d\d$/.test(date)||!rules.windows(date,days,253402300799999))invalid();
      const key=JSON.stringify([rules.keyOf(e),date]);
      if(active.has(key))throw Error("같은 규칙의 해당 날짜에 이미 기록이 있습니다. 잘못된 기록은 취소한 뒤 다시 등록하세요.");
      active.set(key,i);
      keys[i]=key;
      return {source,rule,ruleId,date,days,objective,note:note.trim(),at};
    });
  }
  function extension(current,incoming){
    const next=validate(incoming);
    if(current.length>next.length || current.some((e,i)=>JSON.stringify(e)!==JSON.stringify(next[i])))
      throw Error("현재 이력과 일치하지 않습니다. 기존 기록은 유지됩니다.");
    return next;
  }
  function parse(data,mode){
    if(data?.format!==format||data.mode!==mode)throw Error("같은 출처의 규칙 변경 이력 파일을 선택하세요.");
    return validate(data.entries);
  }
  const encode=(mode,entries)=>JSON.stringify({format,mode,entries});

  function evaluate(entry,before,after){
    const fp=entry.objective==="fp";
    const summarize=r=>({count:fp?r?.fp||0:r?.repeats||0,base:fp?r?.closed||0:r?.total||0});
    const a=summarize(before),b=summarize(after);
    if(a.base<5||b.base<5)return {status:"small",a,b};
    const diff=b.count*a.base-a.count*b.base, base=a.base*b.base;
    const points=100*diff/base;
    const larger=diff>0?after:before;
    const evidence=fp?larger.fpGroups:larger.repeats;
    const status=Math.abs(diff)*5<base?"stable":evidence<3?"weak":diff>0?"up":"down";
    return {status,a,b,points};
  }

  // Fetch only complete windows. Adjacent periods never share a boundary event.
  function plan(entries,first,until,covered=()=>true){
    const canceled=new Map(),byRule=new Map();
    entries.forEach((e,i)=>{
      if(e.cancel!==undefined){canceled.set(e.cancel,e.at);return;}
      const key=rules.keyOf(e);
      if(!byRule.has(key))byRule.set(key,[]);
      byRule.get(key).push(i);
    });
    const results=[];
    for(const indexes of byRule.values()){
      const active=indexes.filter(i=>!canceled.has(i)).sort((a,b)=>entries[a].date.localeCompare(entries[b].date));
      for(const i of indexes){
        if(canceled.has(i))results.push({i,status:"void",canceledAt:canceled.get(i)});
      }
      active.forEach((i,n)=>{
        const e=entries[i], split=Date.parse(e.date),start=split-e.days*day,end=split+e.days*day;
        const result={i,start,split,end};
        if((n>0&&Date.parse(entries[active[n-1]].date)>=start)||
           (n+1<active.length&&Date.parse(entries[active[n+1]].date)<end))result.status="overlap";
        else if(end>until)result.status="pending";
        else if(start<first||!covered(start,end))result.status="missing";
        results.push(result);
      });
    }
    return results.sort((a,b)=>b.i-a.i);
  }
  function assess(entries,windows,events,log){
    const groups=new Map(windows.filter(r=>!r.status).map(r=>[rules.keyOf(entries[r.i]),[]]));
    for(const e of events)groups.get(rules.keyOf(e))?.push(e);
    return windows.map(r=>{
      if(r.status)return r;
      const entry=entries[r.i],rows=groups.get(rules.keyOf(entry));
      const metric=(a,b)=>rules.analyze(rows.filter(e=>e.ts>=a&&e.ts<b),{},log).rows[0];
      return {...r,...evaluate(entry,metric(r.start,r.split),metric(r.split,r.end))};
    });
  }
  function local(entries,events,log,first,until){
    return assess(entries,plan(entries,first,until),events,log);
  }
  // Re-arm when a signal clears, or when the supporting counts change.
  function notifications(results,ack){
    const current=new Map(),unseen=[];
    for(const row of results){
      if(row.status!=="up")continue;
      const signature=JSON.stringify([row.a,row.b]);
      if(ack.get(row.i)!==signature)unseen.push(row.i);
      current.set(row.i,signature);
    }
    for(const key of ack.keys())if(!current.has(key))ack.delete(key);
    return {unseen,current};
  }
  return {objectives,labels,validate,extension,encode,parse,plan,assess,local,notifications};
})();
if(typeof module!=="undefined")module.exports=revisions;
