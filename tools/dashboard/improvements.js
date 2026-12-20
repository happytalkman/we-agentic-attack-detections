"use strict";
const improvements=(()=>{
  const trends=typeof module!=="undefined"?require("./monthly.js"):monthly;
  const calendar=typeof module!=="undefined"?require("./daily.js"):daily;
  const rules=typeof module!=="undefined"?require("./quality.js"):quality;
  const guidance={
    score:"점수가 낮은 규칙의 종결 묶음에서 오탐과 같은 묶음 안의 중복 완료 건을 먼저 확인하세요.",
    closure:"미종결 경보가 많은 규칙부터 미배정 건과 장기 확인 중인 건을 나눠 담당자를 정하세요.",
    sla:"기한을 넘긴 완료 건에서 위험도별 처리 기한과 담당자 인계 시점을 확인하세요.",
    fp:"오탐으로 종결된 묶음의 공통 정상 작업을 원본 로그와 대조하고 조건 변경 전후를 비교하세요.",
    repeat:"15분 안에 반복된 경보의 이벤트 ID와 발생 시각을 대조해 중복 수집 여부를 확인하세요."
  };
  const units={score:"점수",closure:"미종결",sla:"기한 초과",fp:"오탐",repeat:"반복"};
  // Each rule's signed contribution uses the monthly denominator. Better-than-goal
  // rules offset the deficit, so the largest positive contributions need not sum to it.
  function drivers(row,events,log,limits,metric,goal){
    const m=trends.metrics[metric];
    if(!trends.keys.includes(metric)||!Number.isInteger(goal)||goal<0||goal>100)throw Error("목표를 확인하세요.");
    if(!trends.complete(row)||row.bases[metric]<m.min)return [];
    const direction=m.lower?1:-1;
    if(!(direction*(row.values[metric]-goal)>0))return [];
    const timed=new Map();
    if(metric==="sla")for(const e of events){
      const service=log.service(e,e.ts,limits);
      if(service.elapsed===null)continue;
      const key=rules.keyOf(e);
      if(!timed.has(key))timed.set(key,{met:0,total:0});
      const r=timed.get(key);
      r.total++;
      if(service.met)r.met++;
    }
    const result=[];
    for(const r of rules.analyze(events,{},log).rows){
      let count,base,value;
      if(metric==="score"){
        if(r.score===null)continue;
        base=1;value=r.score;
      }else{
        if(metric==="closure"){count=r.total-r.closed;base=r.total;}
        if(metric==="sla"){
          const s=timed.get(r.key);
          if(!s)continue;
          count=s.total-s.met;base=s.total;
        }
        if(metric==="fp"){count=r.fp;base=r.closed;}
        if(metric==="repeat"){count=r.repeats;base=r.total;}
        if(!base)continue;
        value=100*(m.lower?count:base-count)/base;
      }
      const impact=direction*(value-goal)*base/row.bases[metric];
      if(impact>0)result.push({source:r.source,rule:r.rule,ruleId:r.ruleId||"",impact,value,base,count});
    }
    return result.sort((a,b)=>b.impact-a.impact).slice(0,3);
  }
  const format="weagentic-improvements-v2";
  const states={active:"진행 중",done:"완료"};
  const key=e=>JSON.stringify([e.month,e.platform,e.metric]);
  const completion=e=>e.completed||calendar.date(e.at);
  function validDay(day){
    if(typeof day!=="string"||!/^\d{4}-\d\d-\d\d$/.test(day)||day<"1970-01-01"||day>"9998-12-31")return false;
    try{calendar.bounds(day);return true;}catch{return false;}
  }
  function validate(entries){
    const invalid=()=>{throw Error("조치 이력의 항목과 순서를 확인하세요.");};
    if(!Array.isArray(entries))invalid();
    const previous=new Map(),finished=new Map();
    return entries.map(e=>{
      if(!e||typeof e!=="object"||Array.isArray(e))invalid();
      const {month,platform,metric,goal,value,state,owner,note,at}=e;
      if(typeof month!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)||month<"1970-01"||month>"9998-12"||
        !["","Splunk","Elastic"].includes(platform)||!trends.keys.includes(metric)||
        !Number.isInteger(goal)||goal<0||goal>100||!Number.isFinite(value)||value<0||value>100||
        !(trends.metrics[metric].lower?value>goal:value<goal)||
        !["active","done"].includes(state)||typeof owner!=="string"||!owner.trim()||owner.length>80||
        typeof note!=="string"||!note.trim()||note.length>500||!Number.isSafeInteger(at)||at<0||at>Date.now())invalid();
      const prior=previous.get(key(e));
      if(prior){
        if(prior.at>at||prior.value!==value||prior.goal!==goal||prior.state==="done"&&state==="done")invalid();
      }else if(state!=="active")invalid();
      const record={month,platform,metric,goal,value,state,owner:owner.trim(),note:note.trim(),at};
      if(Object.hasOwn(e,"due")){
        if(state!=="active"||!validDay(e.due))invalid();
        record.due=e.due;
      }
      if(Object.hasOwn(e,"completed")){
        if(state!=="done"||!validDay(e.completed)||e.completed>calendar.date(at)||
          e.completed.slice(0,7)<=month||e.completed<finished.get(key(e)))invalid();
        record.completed=e.completed;
      }
      if(state==="done")finished.set(key(e),completion(e));
      previous.set(key(e),record);
      return record;
    });
  }
  function extension(current,entries){
    const next=validate(entries);
    if(current.length>next.length||current.some((e,i)=>JSON.stringify(e)!==JSON.stringify(next[i])))
      throw Error("현재 이력과 일치하지 않아 기존 기록을 유지했습니다.");
    return next;
  }
  const encode=(mode,entries)=>JSON.stringify({format,mode,entries});
  function parse(data,mode){
    if(![format,"weagentic-improvements-v1"].includes(data?.format)||data.mode!==mode)throw Error("같은 출처의 조치 이력 파일을 선택하세요.");
    return validate(data.entries);
  }
  function threads(entries,now=Date.now()){
    const current=new Map(),today=calendar.date(now);
    entries.forEach((e,index)=>{
      const due=e.state==="done"?current.get(key(e))?.due:e.due;
      const status=e.state==="done"?"done":!due?"unset":due<today?"late":due===today?"today":"planned";
      current.set(key(e),{...e,index,due,status});
    });
    const order={late:0,today:1,planned:2,unset:3,done:4};
    return [...current.values()].sort((a,b)=>order[a.status]-order[b.status]||
      (a.status==="done"?0:a.due?.localeCompare(b.due))||b.index-a.index);
  }
  function streaks(months){
    const runs=[];
    for(const metric of trends.keys){
      let run=null;
      for(const row of months){
        if(row.result[metric]!==false){run=null;continue;}
        const prior=calendar.previous(calendar.period(row.month+"-01","monthly"),"monthly").first.slice(0,7);
        if(run?.last!==prior)run={metric,first:row.month,length:0};
        run.last=row.month;
        if(++run.length===2)runs.push(run);
      }
    }
    return runs.sort((a,b)=>b.last.localeCompare(a.last)||b.length-a.length);
  }
  // Compare complete calendar months on either side of the implementation month.
  // Passing just this pair makes the quality common cohort span the two windows.
  function effects(entries,collect,now=Date.now()){
    const pairs=new Map(),results=[];
    for(const e of threads(entries,now)){
      if(e.state!=="done")continue;
      const span=calendar.period(completion(e),"monthly");
      const before=calendar.previous(span,"monthly"),after=calendar.period(calendar.date(span.end),"monthly");
      const item={index:e.index,before:before.first.slice(0,7),after:after.first.slice(0,7),status:"pending"};
      results.push(item);
      if(after.end>now)continue;
      const id=span.first+e.platform;
      if(!pairs.has(id))pairs.set(id,collect([before,after],e.platform));
      const [a,b]=pairs.get(id);
      if(!trends.complete(a)||!trends.complete(b)){item.status="missing";continue;}
      const k=e.metric,m=trends.metrics[k];
      if(a.bases[k]<m.min||b.bases[k]<m.min||k==="score"&&!(b.common?.count>=m.min)){
        item.status="small";continue;
      }
      const from=k==="score"?b.common.prior:a.values[k],to=k==="score"?b.common.current:b.values[k];
      const change=(to-from)*(m.lower?-1:1);
      Object.assign(item,{from,to,estimated:a.status==="estimated"||b.status==="estimated",
        status:Math.abs(change)<1e-10?"stable":change>0?"better":"worse",met:m.lower?to<=e.goal:to>=e.goal});
      if(k==="score")item.common=b.common.count;
    }
    return results;
  }
  return {guidance,units,drivers,states,key,validate,extension,encode,parse,completion,threads,streaks,effects};
})();
if(typeof module!=="undefined")module.exports=improvements;
