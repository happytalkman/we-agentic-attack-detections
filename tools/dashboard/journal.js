"use strict";
// Shared validation for the in-memory journal, JSON backups and optional local store.
const journal = (() => {
  const labels = {open:"미처리", active:"확인 중", falsePositive:"오탐", done:"처리 완료"};
  const targets=Object.freeze({critical:1,high:4,medium:24,low:72,informational:168,unknown:4});
  function validateTargets(values){
    if(!values || typeof values!=="object" || Array.isArray(values) ||
        Object.keys(values).length!==Object.keys(targets).length)throw Error("위험도별 목표 시간이 필요합니다.");
    for(const key of Object.keys(targets)){
      const h=values?.[key];
      if(!Number.isInteger(h)||h<1||h>8760)throw Error("목표 시간을 1~8760 사이의 정수로 입력하세요.");
    }
    return Object.fromEntries(Object.keys(targets).map(k=>[k,values[k]]));
  }
  const rate=({met,timed})=>timed?(met*100/timed).toFixed(1).replace(/\.0$/,"")+"%":"—";
  const initial = {state:"open",owner:"",note:""};
  const invalid = () => {throw Error("처리 이력 파일의 형식이나 값이 올바르지 않습니다.");};

  function entry(value, previous) {
    if (!value || typeof value.state!=="string" || !Object.hasOwn(labels,value.state) ||
        typeof value.owner!=="string" || value.owner.length>60 ||
        typeof value.note!=="string" || value.note.length>1000 ||
        !Number.isSafeInteger(value.at) || value.at<0 || value.at>253402300799999 ||
        (previous && value.at<previous.at)) invalid();
    const {state, owner, note, at} = value;
    return {state, owner:owner.trim(), note:note.trim(), at};
  }

  function duration(ms) {
    if (ms===null) return "—";
    if (ms<60000) return "1분 미만";
    const minutes=Math.floor(ms/60000);
    return [minutes>=1440?Math.floor(minutes/1440)+"일":"",
      minutes>=60?Math.floor(minutes/60)%24+"시간":"",minutes%60+"분"].filter(Boolean).join(" ");
  }

  function parse(text,mode) {
    const now=Date.now(),data=JSON.parse(text);
    if (data?.format!=="weagentic-review-v1" || !Array.isArray(data.records)) invalid();
    if (mode!==data.mode) throw Error("예시·파일·API 중 같은 데이터 출처의 백업을 선택하세요.");
    const records=new Map();
    for (const record of data.records) {
      if (!Array.isArray(record) || record.length!==2) invalid();
      const [key,rows]=record;
      if (typeof key!=="string" || !key || records.has(key) || !Array.isArray(rows) || !rows.length) invalid();
      const list=[];
      for (const row of rows) list.push(entry(row,list.at(-1)));
      if (list.at(-1).at>now) throw Error("미래 시각의 기록이 있습니다. 기기 시각과 백업 파일을 확인하세요.");
      records.set(key,list);
    }
    return records;
  }
  const encode=(mode,records)=>JSON.stringify({format:"weagentic-review-v1",mode,records:[...records]});
  function extendsHistory(old,next) {
    return old.length<=next.length && old.every((row,i)=>JSON.stringify(row)===JSON.stringify(next[i]));
  }
  function create(mode, histories=new Map(), keys=new WeakMap()) {
    let dirty = false;
    // Index the complete snapshot before any filters or grouping. Never inherit a
    // disposition from an older batch when a new alert joins it.
    function index(events) {
      const occurrences = new Map();
      for (const e of events) {
        if (mode==="api" && e.archiveKey) {keys.set(e,e.archiveKey);continue;}
        const key=JSON.stringify([e.source,e.uuid||"",e.ts,e.ruleId||e.rule,e.entity,e.severity,[...e.fw].sort()]);
        if (!occurrences.has(key)) occurrences.set(key,[]);
        occurrences.get(key).push(e);
      }
      for (const [key,list] of occurrences) {
        list.forEach((e,i)=>keys.set(e,list.length===1?key:key+"#"+list.length+"."+i));
      }
    }
    const history = e => histories.get(keys.get(e)) || [];
    const current = e => history(e).at(-1) || initial;
    function record(events, changes, at=Date.now()) {
      const pending = new Map();
      for (const e of events) {
        const key=keys.get(e), previous=current(e);
        if (!key) throw Error("경보를 다시 불러오세요.");
        const next=entry({state:changes.state??previous.state, owner:changes.owner??previous.owner,
          note:changes.note??"",at},previous);
        if (!next.note && next.owner===previous.owner && next.state===previous.state) continue;
        pending.set(key,[...history(e),next]);
      }
      for (const [key,list] of pending) histories.set(key,list);
      if (pending.size) dirty=true;
      return pending.size;
    }

    function service(e,now,limits=targets){
      const {state,owner}=current(e);
      const due=e.ts+(limits[e.severity]??limits.unknown)*3600000;
      const pending=state==="open"||state==="active";
      let elapsed=null;
      if(state==="done"){
        // Reassignment and notes after closure do not restart the clock.
        const list=history(e);
        let i=list.length-1;
        while(i>0 && list[i-1].state==="done")i--;
        if(list[i].at>=e.ts)elapsed=list[i].at-e.ts;
      }
      return {state,owner,due,elapsed,pending,late:pending && now>due,met:elapsed!==null && e.ts+elapsed<=due};
    }
    function performance(events,now,limits=targets){
      validateTargets(limits);
      const empty=()=>({counts:{open:0,active:0,falsePositive:0,done:0},total:0,late:0,met:0,timed:0,elapsed:0});
      const all=empty(),owners=new Map();
      for(const e of events){
        const s=service(e,now,limits);
        if(!owners.has(s.owner))owners.set(s.owner,empty());
        for(const row of [all,owners.get(s.owner)]){
          row.counts[s.state]++;
          row.total++;
          if(s.late)row.late++;
          if(s.met)row.met++;
          if(s.elapsed!==null){
            row.elapsed+=s.elapsed;
            row.timed++;
          }
        }
      }
      const finish=({elapsed,...data})=>({...data,average:data.timed?elapsed/data.timed:null});
      const byOwner=[...owners].map(([owner,data])=>({owner,...finish(data)}))
        .sort((a,b)=>b.late-a.late||b.total-a.total||a.owner.localeCompare(b.owner,"ko"));
      return {...finish(all),byOwner};
    }
    function stats(events){
      const {counts,timed,average}=performance(events,Date.now());
      return {counts,timed,average};
    }

    function overdue(events,now,hours) {
      const cutoff=now-hours*3600000;
      return events.filter(e=>e.ts<=cutoff && ["open","active"].includes(current(e).state))
        .sort((a,b)=>a.ts-b.ts);
    }
    function deadlines(events,now,limits,acknowledged){
      const expired=[];
      let unseen=0;
      for(const e of events){
        const {late,due}=service(e,now,limits);
        if(!late)continue;
        const key=keys.get(e);
        // A note or reassignment leaves the acknowledgement intact. A new
        // deadline or reopening after a terminal state starts a new alert.
        const closed=history(e).findLastIndex(r=>r.state==="done" || r.state==="falsePositive");
        const seen=acknowledged.get(key);
        if(seen?.due!==due || seen?.closed!==closed)unseen++;
        expired.push({e,key,due,closed});
      }
      return {expired:expired.sort((a,b)=>a.due-b.due),unseen};
    }
    // Keep the displayed journal unchanged unless the complete batch is committed.
    async function save(change,write) {
      const staged=new Map(histories);
      const result=change(create(mode,staged,keys));
      const delta=[...staged].filter(([key,list])=>histories.get(key)!==list);
      if(delta.length){
        await write(encode(mode,delta));
        for(const [key,list] of delta) histories.set(key,list);
      }
      return result;
    }
    function restore(text,events) {
      const records=parse(text,mode);
      const allowed=new Set(events.map(e=>keys.get(e))), pending=new Map();
      let matched=0;
      for (const [key,list] of records) {
        if (!allowed.has(key)) continue;
        matched++;
        const old=histories.get(key)||[];
        if (!extendsHistory(old,list) && !extendsHistory(list,old))
          throw Error("현재 기록과 충돌합니다. 기존 이력을 유지했습니다.");
        if (list.length>old.length) pending.set(key,list);
      }
      for (const [key,list] of pending) histories.set(key,list);
      return {added:pending.size,matched,skipped:records.size-matched};
    }
    return {index,history,current,record,stats,performance,service,overdue,deadlines,backup:()=>encode(mode,histories),restore,save,key:e=>keys.get(e),
      get size(){return histories.size;},get dirty(){return dirty;},saved(){dirty=false;}};
  }
  return {labels,create,duration,parse,encode,extendsHistory,targets,validateTargets,rate};
})();
if (typeof module!=="undefined") module.exports=journal;
