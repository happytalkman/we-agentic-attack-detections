"use strict";
// Measure each platform's implementation separately, even when triage links a shared Sigma ID.
const quality = (() => {
  const engine=typeof module!=="undefined"?require("./triage.js"):triage;
  const percent=(n,total)=>total?(100*n/total).toLocaleString("ko-KR",{maximumFractionDigits:1})+"%":"—";
  const scoreCriteria="운영 품질 점수는 처리 완료가 있는 묶음 수를 종결 경보 수로 나눈 백분율입니다. 한 묶음은 최대 1건만 인정합니다. 종결 5건 이상, 종결 경보가 있는 묶음 3개 이상, 전체 경보의 절반 이상 종결된 규칙만 채점합니다. 탐지 정확도나 위협 수준은 측정하지 않습니다.";
  const rankCriteria="개선 기준에 해당하는 오탐 또는 반복 경보 수가 많은 순서입니다. 두 기준에 모두 해당하는 경보는 한 번만 셉니다. 동률이면 충족한 기준 수, 전체 경보 수 순으로 정합니다.";
  const scoreLabel=value=>value==null?"—":Number(value.toFixed(1))+"점";
  function scoreRule(r){
    r.hold=r.closed<5?"종결 5건 미만":r.closedGroups<3?"종결 묶음 3개 미만":r.closed*2<r.total?"종결률 50% 미만":"";
    r.score=r.hold?null:100*r.doneGroups/r.closed;
    const fpCandidate=!r.small && r.fp*2>=r.closed && r.fpGroups>=3;
    const repeatCandidate=r.repeats>=3 && r.repeats*2>=r.total;
    if(fpCandidate)r.actions.push("탐지 조건 검토");
    if(repeatCandidate)r.actions.push("반복 원인 확인");
    r.impact=(fpCandidate?r.fp:0)+(repeatCandidate?r.repeats:0)-
      (fpCandidate&&repeatCandidate?r.repeatedFP:0);
  }
  function scoreSummary(rows,previous=null){
    const scored=rows.filter(r=>Number.isFinite(r.score));
    const mean=list=>list.length?list.reduce((n,r)=>n+r.score,0)/list.length:null;
    // Hold the set of rules constant when comparing two periods.
    const prior=new Map((previous||[]).filter(r=>Number.isFinite(r.score)).map(r=>[r.key,r]));
    const common=scored.filter(r=>prior.has(r.key));
    return {average:mean(scored),count:scored.length,held:rows.length-scored.length,common:common.length,
      previous:mean(common.map(r=>prior.get(r.key))),current:mean(common)};
  }
  const criteria="오탐 비중은 오탐과 처리 완료로 종결한 경보 중 오탐의 비율입니다. 종결 5건 이상, 오탐 비중 50% 이상이며 3개 이상 묶음에서 오탐이 나오면 탐지 조건 검토를 권합니다. "+
    "같은 플랫폼·규칙·대상·분류에서 첫 경보 후 15분 이내에 추가로 발생한 경보가 3건 이상이고 전체의 50% 이상이면 반복 원인 확인을 권합니다. 대상이 없으면 각각 별도로 셉니다.";
  function keyOf(e) {
    return JSON.stringify(e.source==="Elastic" && e.ruleId
      ? [e.source,"id",e.ruleId] : [e.source,"name",e.rule]);
  }

  function analyze(events,db,log,sources) {
    const catalog=new Map(), observed=new Map();
    const selected=new Set(sources??events.map(e=>e.source));
    function register(source,rule,ruleId,slug) {
      const key=keyOf({source,rule,ruleId});
      const framework=Object.hasOwn(db.names||{},slug)?db.names[slug]:slug;
      catalog.set(key,{key,source,rule,ruleId,framework,linked:true});
    }
    if(selected.has("Splunk"))for(const [rule,[slug,,id]] of Object.entries(db.splunk||{})){
      register("Splunk",rule,id,slug);
    }
    if(selected.has("Elastic"))for(const [id,[slug,,rule]] of Object.entries(db.elastic||{})){
      register("Elastic",rule,id,slug);
    }
    let repeats=0, closed=0, fp=0;
    for(const batch of engine.batchesFor(events.filter(e=>selected.has(e.source)),keyOf)){
      const e=batch[0], key=keyOf(e);
      if(!observed.has(key)){
        const meta=catalog.get(key)||{key,source:e.source,rule:e.rule,ruleId:e.ruleId,framework:e.fw.join(", "),linked:false};
        observed.set(key,{...meta,aliases:new Set(),total:0,repeats:0,closed:0,fp:0,fpGroups:0,
          doneGroups:0,closedGroups:0,repeatedFP:0,actions:[]});
      }
      const r=observed.get(key);
      r.total+=batch.length;
      r.repeats+=batch.length-1;
      repeats+=batch.length-1;
      let hasDone=false,hasFP=false;
      for(const [index,event] of batch.entries()){
        if(event.rule!==r.rule)r.aliases.add(event.rule);
        const state=log?.current(event).state;
        if(state==="done"||state==="falsePositive"){r.closed++;closed++;}
        if(state==="done")hasDone=true;
        if(state==="falsePositive"){hasFP=true;r.fp++;fp++;if(index>0)r.repeatedFP++;}
      }
      if(hasFP)r.fpGroups++;
      if(hasDone||hasFP)r.closedGroups++;
      if(hasDone)r.doneGroups++;
    }
    const rows=[...observed.values()].sort((a,b)=>b.total-a.total||a.key.localeCompare(b.key));
    for(const r of rows){
      r.aliases=[...r.aliases].join(", ");
      r.small=r.closed<5;
      scoreRule(r);
    }
    const inactive=[...catalog.values()].filter(r=>!observed.has(r.key));
    const unlinked=rows.filter(r=>!r.linked);
    const candidates=rows.filter(r=>r.actions.length).sort((a,b)=>b.impact-a.impact||b.actions.length-a.actions.length);
    candidates.forEach((r,i)=>{r.rank=i+1;});
    const scores=[...rows].sort((a,b)=>(a.score??101)-(b.score??101));
    const repeated=rows.filter(r=>r.repeats).sort((a,b)=>b.repeats-a.repeats);
    const judged=rows.filter(r=>r.closed).sort((a,b)=>a.small-b.small||b.fp/b.closed-a.fp/a.closed||b.closed-a.closed);
    return {rows,inactive,unlinked,candidates,scores,repeated,judged,matched:catalog.size-inactive.length,
      definitions:catalog.size,repeats,closed,fp};
  }

  const changeCriteria="양쪽 모두 종결 5건 이상인 규칙의 오탐 비중을 비교합니다. 20%p 이상 상승하고 이후 3개 이상의 묶음에서 오탐이 나오면 급증으로 표시합니다. 두 기간 모두 현재 판정 기준입니다.";
  const dayMs=86400000;
  // Split at midnight UTC. Align the final partial day on both sides.
  function windows(date,days,until){
    const split=Date.parse(date+"T00:00:00Z");
    if(!Number.isFinite(split)||new Date(split).toISOString().slice(0,10)!==date||
       ![1,3,7,14,30].includes(days)||!Number.isSafeInteger(until))return null;
    const span=days*dayMs;
    const end=Math.min(split+span,until);
    if(end<=split+span-dayMs)return null;
    return {start:split-span,previousEnd:end-span,split,end};
  }
  function pointLabel(value){
    if(value===null)return "—";
    if(value!==0 && Math.abs(value)<0.05)return value>0?"+0.1%p 미만":"하락 0.1%p 미만";
    if(value<20 && value>=19.95)return "+20%p 미만";
    return (value>0?"+":"")+Number(value.toFixed(1))+"%p";
  }
  function compare(before,after){
    const old=new Map(before.map(r=>[r.key,r]));
    const recent=new Map(after.map(r=>[r.key,r]));
    const changes=[];
    for(const key of new Set([...old.keys(),...recent.keys()])){
      const a=old.get(key), b=recent.get(key);
      const {rule,source,ruleId,framework}=b||a;
      const eligible=a?.closed>=5 && b?.closed>=5;
      // Use integer products for the threshold. Rounded display values must not trigger an alert.
      const difference=eligible?b.fp*a.closed-a.fp*b.closed:0;
      const base=eligible?a.closed*b.closed:1;
      const points=eligible?100*difference/base:null;
      const surge=eligible && 5*difference>=base && b.fpGroups>=3;
      const status=!a?"이후만 발생":!b?"이전만 발생":!eligible?"표본 부족":
        surge?"오탐 급증":points>0?"비중 상승":points<0?"비중 하락":"비중 동일";
      const counts=r=>r?{total:r.total,repeats:r.repeats,closed:r.closed,fp:r.fp,fpGroups:r.fpGroups}:null;
      changes.push({source,rule,ruleId,framework,aliases:[a?.rule,a?.aliases,b?.aliases].filter(Boolean).join(" "),
        before:counts(a),after:counts(b),points,surge,status});
    }
    return changes.sort((a,b)=>Number(b.surge)-Number(a.surge)||
      Number(a.points===null)-Number(b.points===null)||Math.abs(b.points)-Math.abs(a.points)||
      (b.after?.total||0)-(a.after?.total||0)||a.rule.localeCompare(b.rule));
  }
  function track(events,db,log,sources,span){
    const rows=(start,end)=>analyze(events.filter(e=>e.ts>=start&&e.ts<end),db,log,sources).rows;
    return compare(rows(span.start,span.previousEnd),rows(span.split,span.end));
  }
  return {keyOf,analyze,criteria,percent,windows,compare,track,changeCriteria,pointLabel,
    scoreCriteria,rankCriteria,scoreLabel,scoreSummary};
})();
if(typeof module!=="undefined")module.exports=quality;
