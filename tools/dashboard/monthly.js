"use strict";
// Calendar boundaries and quality group identities are shared with the KST reports.
const monthly=(()=>{
  const calendar=typeof module!=="undefined"?require("./daily.js"):daily;
  const rules=typeof module!=="undefined"?require("./quality.js"):quality;
  const reviews=typeof module!=="undefined"?require("./journal.js"):journal;
  const metrics={
    score:{label:"운영 품질",goal:80,unit:"점",min:3,base:"채점 규칙"},
    closure:{label:"종결률",goal:90,unit:"%",min:5,base:"전체 경보"},
    sla:{label:"기한 준수율",goal:90,unit:"%",min:5,base:"유효 완료"},
    fp:{label:"오탐 비중",goal:20,unit:"%",min:5,base:"종결 경보",lower:true},
    repeat:{label:"반복 비중",goal:15,unit:"%",min:5,base:"전체 경보",lower:true}
  };
  const keys=Object.keys(metrics);
  const defaults=Object.freeze(Object.fromEntries(keys.map(k=>[k,metrics[k].goal])));
  const states={full:"수집 완료",estimated:"파일 추정",partial:"일부 자료",gap:"수집 공백",current:"진행 중",empty:"자료 없음"};
  function validate(values){
    if(!values||typeof values!=="object"||Array.isArray(values)||Object.keys(values).length!==keys.length||
      keys.some(k=>!Object.hasOwn(values,k)||!Number.isInteger(values[k])||values[k]<0||values[k]>100))
      throw Error("모든 목표를 0~100 사이의 정수로 입력하세요.");
    return Object.fromEntries(keys.map(k=>[k,values[k]]));
  }
  function periods(last,count){
    if(typeof last!=="string"||!/^\d{4}-\d\d$/.test(last)||last<"1971-01"||last>"9998-12"||
      ![3,6,12].includes(count))throw Error("기준 월과 기간을 확인하세요.");
    const spans=[calendar.period(last+"-01","monthly")];
    while(spans.length<count)spans.unshift(calendar.previous(spans[0],"monthly"));
    return spans;
  }
  const ratio=(n,d)=>d?100*n/d:null;
  const complete=row=>row.status==="full"||row.status==="estimated";
  function collect(spans,events,log,options){
    const buckets=new Map(spans.map(s=>[s.first.slice(0,7),[]]));
    for(const e of events){
      if(e.ts<spans[0].start||e.ts>=spans.at(-1).end)continue;
      buckets.get(calendar.date(e.ts).slice(0,7))?.push(e);
    }
    return collectByMonth(spans,span=>buckets.get(span.first.slice(0,7)),log,options);
  }
  function collectByMonth(spans,readMonth,log,{first,until,source="",limits=reviews.targets,covers=null,file=false}){
    let previous=null;
    return spans.map(span=>{
      const month=span.first.slice(0,7);
      const rows=readMonth(span).filter(e=>e.ts>=first&&e.ts<until&&(!source||source===e.source));
      let status="full";
      if(span.start>=until||span.end<=first)status="empty";
      else if(span.end>until)status=file?"partial":"current";
      else if(span.start<first)status="partial";
      else if(covers&&!covers(span.start,span.end))status="gap";
      else if(file)status=rows.length?"estimated":"empty";
      const q=rules.analyze(rows,{},log);
      const summary=rules.scoreSummary(q.rows,previous);
      const perf=log.performance(rows,until,limits);
      const row={month,status,total:rows.length,closed:q.closed,met:perf.met,timed:perf.timed,fp:q.fp,
        repeat:q.repeats,scored:summary.count,observed:q.rows.length,
        values:{score:summary.average,closure:ratio(q.closed,rows.length),sla:ratio(perf.met,perf.timed),
          fp:ratio(q.fp,q.closed),repeat:ratio(q.repeats,rows.length)},
        bases:{score:summary.count,closure:rows.length,sla:perf.timed,fp:q.closed,repeat:rows.length}};
      if(complete(row)&&summary.common)row.common={count:summary.common,prior:summary.previous,current:summary.current};
      previous=complete(row)?q.rows:null;
      return row;
    });
  }
  function assess(rows,values){
    const goals=validate(values);
    let met=0,total=0;
    const months=rows.map((row,i)=>{
      const result={},delta={};
      let achieved=0,eligible=0;
      for(const k of keys){
        const v=row.values[k],m=metrics[k];
        const valid=complete(row)&&Number.isFinite(v)&&row.bases[k]>=m.min;
        result[k]=valid?(m.lower?v<=goals[k]:v>=goals[k]):null;
        if(valid){eligible++;if(result[k])achieved++;}
        const prior=rows[i-1];
        if(!valid||!prior||!complete(prior)||prior.bases[k]<m.min)continue;
        if(k==="score"){
          if(row.common?.count>=m.min)delta.score=row.common.current-row.common.prior;
        }else if(Number.isFinite(prior.values[k]))delta[k]=v-prior.values[k];
      }
      met+=achieved;total+=eligible;
      return {...row,result,delta,achieved,eligible};
    });
    return {months,met,total,rate:ratio(met,total)};
  }
  // A separate exercise for the long-range view. No demo entries enter the review journal.
  function exampleRange(anchor){
    const spans=periods(anchor,12),events=[],log=reviews.create("example");
    const until=spans.at(-1).start+15*86400000;
    spans.forEach((s,i)=>{
      for(const source of ["Splunk","Elastic"]){
        for(let r=0;r<5;r++){
          const n=15+(i*5+r*3+(source==="Elastic"?4:0))%15;
          const repeated=Math.floor(n*[.26,.21,.23,.18,.15,.2,.14,.11,.18,.1,.08,.09][i]);
          for(let j=0;j<n;j++){
            const ts=s.start+(j<=repeated?j*60000:j*8*3600000);
            events.push({source,ts,rule:"예시 "+r,ruleId:"demo-"+r,entity:"test",fw:["Demo"],severity:"medium",
              uuid:[i,r,j].join("-")});
          }
        }
      }
    });
    log.index(events);
    events.forEach((e,n)=>{
      const i=Number(e.uuid.split("-")[0]);
      if((n*17)%100<Math.max(5,23-i*2))return;
      const fp=(n*37)%100<Math.max(8,32-i*2);
      const elapsed=(n*23)%100<Math.max(4,20-i*2)?32:2;
      log.record([e],{state:fp?"falsePositive":"done"},e.ts+elapsed*3600000);
    });
    return {events,log,first:spans[0].start,until};
  }
  return {metrics,keys,states,defaults,validate,periods,complete,collect,collectByMonth,assess,exampleRange};
})();
if(typeof module!=="undefined")module.exports=monthly;
