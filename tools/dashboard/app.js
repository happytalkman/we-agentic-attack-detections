"use strict";
const $ = id=>document.getElementById(id);
const db=JSON.parse($("catalog").textContent);
const live=document.body.dataset.monitor==="true";
const persistent=document.body.dataset.store==="true";
let writing=false, overdueOnly=false, ageHours=24, aged=[], reviewNow=0;
let goals={...journal.targets},lateOnly=false,ownerFilter=null,ownersOpen=false,owners=[];
let goalRevision=0,deadlineView=false,expired=[],acknowledged=new Map();
const savedGoalsKey="weagentic.sla.v1";
const reviewClock=()=>live?snapshot.updated:events===sample?events[0].ts:Date.now();
let snapshot=null;
const sample=live ? [] : example(db);
let events=sample, view="home", source="", period=7, severity="", framework="", status="", search="", page=0;
let date=live ? new Date().toISOString().slice(0,10) : db.date, visible=[], series=[];
const paths={
 months:"M3 6h18v15H3zM7 3v6m10-6v6M3 11h18M7 17l3-3 3 3 4-4",
 quality:"M3 3v18h18M7 17v-5m5 5V6m5 11V9",
 review:"M4 6l2 2 3-4m3 2h9M4 13l2 2 3-4m3 2h9M4 20h5m3 0h9",
 home:"M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
 alerts:"M2 12h5l3-9 4 18 3-9h5",groups:"M12 3 2 8l10 5 10-5z M2 12l10 5 10-5 M2 16l10 5 10-5",
 ioc:"M12 2 3 6v6q0 6 9 10 9-4 9-10V6z M8 12l3 3 5-6",help:"M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9a3 3 0 1 1 4 3q-1 .4-1 2M12 17v.2",
 upload:"M12 15V3m-5 5 5-5 5 5M4 14v5q0 2 2 2h12q2 0 2-2v-5",down:"m6 9 6 6 6-6",next:"m9 6 6 6-6 6",prev:"m15 6-6 6 6 6",
 calendar:"M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2M3 10h18M8 3v4m8-4v4",
 risk:"M10.3 4a2 2 0 0 1 3.4 0l8.2 14A2 2 0 0 1 20 21H4a2 2 0 0 1-1.9-3zM12 9v4m0 3v.5",
 host:"M5 3h14q2 0 2 2v10q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M8 21h8m-4 0v-4",
 filter:"M4 7h4m4 0h8M8 5v4h4V5zM4 17h9m4 0h3m-7-2v4h4v-4z"
};
const icon=(name,n=18)=>'<svg width="'+n+'" height="'+n+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+paths[name]+'"/></svg>';
const esc=v=>String(v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmt=n=>n.toLocaleString("ko-KR"), sum=(rows,test)=>rows.filter(test).length;
const day=t=>new Date(t).toISOString().slice(0,10), short=t=>day(t).slice(5).replace("-","/");
const time=t=>new Date(t).toISOString().slice(0,19).replace("T"," ");
const high=e=>["critical","high"].includes(e.severity);
const nav={home:"대시보드",review:"경보 검토",quality:"탐지 품질",months:"월별 성과",alerts:"탐지 내역",groups:"프레임워크",ioc:"IOC 관리",help:"사용 안내"};
const states={soon:"60일 이내",valid:"61일 이상",expired:"기한 경과",none:"기한 없음"};
const colors={soon:"#f2ae4b",valid:"#6e55df",expired:"#ef647e",none:"#abb5c8"};
const platforms=["Splunk","Elastic"];
const platform=p=>'<span class="platform"><i class="dot '+p+'"></i>'+p+'</span>';
const pill=(s,labels=levels)=>'<span class="pill '+s+'">'+labels[s]+'</span>';
const link=(id,text="전체 보기")=>'<button class="link" data-go="'+id+'">'+text+icon("next",14)+'</button>';
function select(id,label,values,current,symbol){
  return '<label class="control">'+(symbol?icon(symbol,16):'')+'<select id="'+id+'" aria-label="'+label+'">'+
    Object.entries(values).map(([k,v])=>'<option value="'+esc(k)+'" '+(String(current)===k?'selected':'')+'>'+esc(v)+'</option>').join("")+'</select>'+icon("down",15)+'</label>';
}
function periodEnd(){return Date.parse(day(live ? snapshot.updated : events[0].ts))+DAY;}
function frame(){
  const end=periodEnd(), start=period?end-period*DAY:Date.parse(day(events.at(-1).ts));
  return {start,end};
}
function inScope(e){
  return (!source||e.source===source)&&(!severity||e.severity===severity)&&(!framework||e.fw.includes(framework));
}
const matches=(...xs)=>!search||xs.join(" ").toLowerCase().includes(search.trim().toLowerCase());
function render(){
  $("nav").innerHTML=Object.entries(nav).filter(([k])=>k!=="help").map(([k,v])=>'<button data-go="'+k+'" class="'+(view===k?"active":"")+'">'+icon(k,19)+v+'</button>').join("");
  $("upload").hidden=live;
  $("report").innerHTML=icon("calendar")+"탐지 보고서";
  $("report").hidden=$("sources").hidden=view==="months";
  document.body.classList.toggle("month-demo",view==="months"&&events===sample);
  document.querySelector("footer span").textContent=view==="months"?"월별 실적은 한국 시각(KST) 기준입니다.":"모든 시각은 UTC 기준입니다.";
  $("upload").innerHTML=icon("upload")+"경보 불러오기";
  $("help").innerHTML=icon("help")+"사용 안내";
  $("help").className=view==="help"?"active":"";
  $("sources").innerHTML='<div class="caption">'+(live?"API 조회 · 최근 7일":events===sample?"예시 경보 · 전체 기간":"불러온 경보 · 전체 기간")+'</div>'+(live?snapshot.sources:platforms).map(p=>'<div class="source">'+platform(p)+'<b>'+fmt(sum(events,e=>e.source===p))+'</b></div>').join("");
  $("heading").textContent=view==="home"?"통합 탐지 현황":nav[view];
  $("mode").hidden=["help","ioc"].includes(view);
  $("mode").className=events===sample?"example":"imported";
  $("mode").textContent=live?"API 조회":events===sample?"예시 경보":"가져온 경보";
  if(persistent)$("mode").textContent+=" · SQLite";
  $("reset").hidden=live||events===sample;
  const {start,end}=frame();
  $("subtitle").textContent=view==="ioc"?"저장소 IP 지표 · 스냅샷 "+db.date+" · 검토 당일까지 유효":view==="help"?"Splunk · Elastic 통합 분석":
    day(start).replaceAll("-",".")+" – "+day(end-1).replaceAll("-",".")+"  ·  UTC  ·  "+(live?"마지막 조회 기준":"최신 경보일 기준");
  const filters=$("filters");
  const input='<input type="search" id="search" placeholder="'+(view==="ioc"?"IP 또는 프레임워크 검색":view==="review"?"규칙, 대상, ID, 담당자 검색":view==="quality"?"규칙명, ID, 프레임워크 검색":"규칙, 대상, 프레임워크 검색")+'" aria-label="검색" value="'+esc(search)+'">';
  if(view==="ioc"){
    filters.innerHTML='<div class="actions">'+select("status","검토 상태",{"":"상태 전체",...states},status,"filter")+input+'</div><label class="flex">검토 기준일 <input id="date" type="date" value="'+date+'"></label>';
  } else if(view==="help"||view==="months") filters.innerHTML="";
  else {
    const rows=view==="review" && (overdueOnly||deadlineView) ? indexedEvents():events;
    const groups=[...new Set([...rows.flatMap(e=>e.fw),framework].filter(Boolean))].sort();
    filters.innerHTML='<div class="segment">'+["",...(live?snapshot.sources:platforms)].map(p=>'<button data-source="'+p+'" class="'+(source===p?"active":"")+'">'+(p||"전체")+'</button>').join("")+'</div>'+
      '<div class="actions">'+(["alerts","review","quality"].includes(view)?input:"")+select("framework","프레임워크",{"":"모든 프레임워크",...Object.fromEntries(groups.map(g=>[g,g]))},framework)+select("severity","위험도",{"":"위험도 전체",...levels},severity,"filter")+
      select("period","기간",live?{1:"최근 1일",7:"최근 7일"}:{1:"최근 1일",7:"최근 7일",14:"최근 14일",30:"최근 30일",0:"전체 기간"},period,"calendar")+'</div>';
  }
  if(view==="review" && (overdueOnly||deadlineView)){
    $("period").replaceChildren(new Option("전체 기간","0"));
    $("period").disabled=true;
    $("subtitle").textContent=(deadlineView?"기한 초과 알림":"장기 미처리")+" · 전체 기간 · UTC";
  }
  if(view==="quality"&&qualityTab==="changes"){
    $("period").parentElement.hidden=true;
    $("heading").textContent="규칙별 품질 변화";
    $("subtitle").textContent="변경일 전후 비교 · UTC · 경보 발생 시각 기준";
  }
  if(view==="quality"&&qualityTab==="revisions"){
    filters.innerHTML="";
    $("heading").textContent="규칙 변경 이력";
    $("subtitle").textContent="변경일 전후 자동 평가 · UTC · 전체 자료 기준";
  }
  draw();
}
function line(points){
  return points.map(([x,y],i)=>{if(!i)return "M"+x+" "+y;
    const [px,py]=points[i-1],mx=(x+px)/2;
    return "C"+mx+" "+py+" "+mx+" "+y+" "+x+" "+y;
  }).join(" ");
}
function spark(values,color){
  const max=Math.max(...values,1), points=values.map((n,i)=>[i*94/Math.max(1,values.length-1),28-25*n/max]);
  return '<svg viewBox="0 0 94 32" aria-hidden="true"><path d="'+line(points)+' L94 32H0Z" fill="'+color+'" opacity=".08"/><path d="'+line(points)+'" fill="none" stroke="'+color+'" stroke-width="2" stroke-linecap="round"/></svg>';
}
function stat(label,type,color,value,detail,values){
  return '<div class="card stat"><div class="label"><i class="badge" style="--t:'+color+'">'+icon(type,19)+'</i>'+label+'</div><div class="numbers"><b class="big">'+fmt(value)+'</b>'+(values?spark(values,color):"")+'</div><small>'+detail+'</small></div>';
}
function rank(rows){
  const groups=new Map();
  for(const e of rows) for(const name of e.fw){
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name).push(e);
  }
  return [...groups].sort((a,b)=>b[1].length-a[1].length);
}
function makeSeries(rows){
  const {start,end}=frame();
  const span=end-start, step=span===DAY?3600000:Math.max(1,Math.ceil(span/(31*DAY)))*DAY;
  const points=Array.from({length:Math.ceil(span/step)},(_,i)=>({t:start+i*step,Splunk:0,Elastic:0,rows:[]}));
  for(const e of rows){const bucket=points[Math.floor((e.ts-start)/step)];bucket[e.source]++;bucket.rows.push(e);}
  return points;
}
function plot(){
  const el=$("plot");
  if(!el||!series.length)return;
  const w=el.clientWidth,h=el.clientHeight,b=h-26,l=series.some(v=>v.Splunk>=1000||v.Elastic>=1000)?52:32,r=w-16;
  const x=i=>l+(r-l)*i/(series.length-1);
  const max=Math.max(4,...series.flatMap(v=>[v.Splunk,v.Elastic]));
  const inc=max>20?Math.ceil(max/20)*5:Math.ceil(max/4);
  const y=n=>b-(b-10)*n/(inc*4);
  const label=v=>series.length===24&&series[1].t-series[0].t<DAY?time(v.t).slice(11,13)+"시":short(v.t);
  let svg='<svg role="img" aria-label="기간별 플랫폼 탐지 건수" viewBox="0 0 '+w+' '+h+'">';
  for(let i=0;i<=4;i++){
    const t=y(i*inc);
    svg+='<path stroke="#e2e6f1" stroke-dasharray="4 4" d="M'+l+' '+t+'H'+r+'"/><text x="'+(l-9)+'" y="'+(t+4)+'" text-anchor="end">'+(i*inc)+'</text>';
  }
  const every=Math.ceil((series.length-1)/Math.max(2,Math.floor((r-l)/53)));
  series.forEach((v,i)=>{if(i%every===0||i===series.length-1&&i%every>=every*.7)svg+='<text text-anchor="middle" x="'+x(i)+'" y="'+(h-3)+'">'+label(v)+'</text>';});
  for(const [i,p] of platforms.entries()){
    if(source&&source!==p)continue;
    const color=["#694de3","#10a99e"][i];
    const pts=series.map((v,i)=>[x(i),y(v[p])]);
    svg+='<defs><linearGradient id="'+p+'" x1="0" y1="0" x2="0" y2="1"><stop stop-color="'+color+'" stop-opacity=".22"/><stop offset="1" stop-color="'+color+'" stop-opacity=".015"/></linearGradient></defs>'+
      '<path fill="url(#'+p+')" d="'+line(pts)+'L'+r+' '+b+'H'+l+'Z"/><path d="'+line(pts)+'" stroke="'+color+'" stroke-width="2.7" fill="none"/>'+
      pts.map(([a,c])=>'<circle cx="'+a+'" cy="'+c+'" r="'+(pts.length>14?2.5:4)+'" fill="white" stroke="'+color+'" stroke-width="2"/>').join("");
  }
  el.innerHTML=svg+'</svg><div class="hint" hidden></div>';
  const hint=el.lastChild;
  el.onpointermove=ev=>{
    const i=Math.max(0,Math.min(series.length-1,Math.round((ev.clientX-el.getBoundingClientRect().left-l)/(r-l)*(series.length-1))));
    const v=series[i],until=(series[i+1]?.t||frame().end)-1;
    hint.innerHTML=(day(v.t)===day(until)?label(v):label(v)+" – "+short(until))+platforms.filter(p=>!source||source===p).map(p=>'<br>'+p+' &nbsp; '+fmt(v[p])+'건').join("");
    hint.hidden=false;hint.style.left=Math.max(0,Math.min(w-hint.offsetWidth,x(i)+8))+"px";
  };
  el.onpointerleave=()=>hint.hidden=true;
}
function comparisonPanel(rows){
  const {start,end}=frame(),span=end-start;
  const cutoff=live?snapshot.updated:events[0].ts+1;
  const first=live?end-7*DAY:Date.parse(day(events.at(-1).ts));
  let previous;
  if(live && period===7 && snapshot.baseline){
    previous={total:0,high:0};
    for(const group of snapshot.baseline.filter(inScope)){
      previous.total+=group.n;
      if(high(group))previous.high+=group.n;
    }
  }else if(period && start-span>=first){
    previous=daily.totals(events.filter(inScope),start-span,cutoff-span);
  }else return '<div class="comparison small">이전 기간 비교 · 같은 길이의 이전 자료가 부족합니다.</div>';
  const summary=daily.comparison({total:rows.length,high:sum(rows,high)},previous);
  return `<div class="comparison"><b>직전 ${period}일 대비</b><span>${esc(summary)}</span>
    <small>수집 자료 기준 · 양쪽 모두 마지막 날 ${time(cutoff-1).slice(11,16)} UTC까지</small></div>`;
}
function overview(rows){
  series=makeSeries(rows);
  const counts=rank(rows), unique=list=>new Set(list.filter(e=>e.entity!=="—").map(e=>e.entity)).size;
  const metric=(label,type,color,calc,hint)=>stat(label,type,color,calc(rows),hint,series.map(p=>calc(p.rows)));
  const cards=metric("전체 탐지","alerts","#6751e3",a=>a.length,"선택 기간 경보 수")+
    metric("고위험 탐지","risk","#e34a68",a=>sum(a,high),"심각 · 높음 등급")+
    metric("탐지 대상","host","#149e95",unique,"고유 호스트 · 사용자 · IP")+
    metric("프레임워크","groups","#4c87e8",a=>rank(a).length,"탐지된 분류 수");
  return '<div class="stats">'+cards+'</div>'+comparisonPanel(rows)+reviewSummary()+'<div class="columns"><div class="card"><div class="head"><h2>탐지 추이</h2><div class="legend">'+platforms.filter(p=>!source||source===p).map(platform).join("")+'</div></div>'+
    (rows.length?'<div class="plot" id="plot"></div>':empty())+'</div>'+
    '<div class="card"><div class="head"><h2>주요 프레임워크</h2>'+link("groups")+'</div><div class="bars">'+
    (counts.slice(0,5).map(([name,list],i)=>'<button data-fw="'+esc(name)+'" class="bar"><span class="item"><span>'+esc(name)+'</span><b>'+fmt(list.length)+'</b></span><span class="track"><i style="width:'+list.length/counts[0][1].length*100+'%;opacity:'+(1-i*.12)+'"></i></span></button>').join("")||empty())+'</div></div></div>'+
    '<div class="columns">'+eventTable(rows,true)+ring()+'</div>';
}
function empty(){return '<div class="empty">조건에 맞는 결과가 없습니다.</div>';}
function table(title,heads,rows,makeRow,compact=false){
  if(!compact)page=Math.min(page,Math.max(0,Math.ceil(rows.length/15)-1));
  const offset=compact?0:page*15;
  const pager=compact||!rows.length?"":'<div class="pager"><button aria-label="이전 페이지" data-page="-1" '+(!page?"disabled":"")+'>'+icon("prev")+'</button>'+(page+1)+' / '+Math.ceil(rows.length/15)+'<button aria-label="다음 페이지" data-page="1" '+(offset+15>=rows.length?"disabled":"")+'>'+icon("next")+'</button></div>';
  return '<div class="card tablecard '+(compact?"compact":"")+'"><div class="head"><h2>'+title+'</h2>'+(compact?link("alerts"):'<span class="sub">'+fmt(rows.length)+'건</span>')+'</div>'+
    (rows.length?'<div class="scroll"><table><thead><tr>'+heads+'</tr></thead><tbody>'+rows.slice(offset,offset+(compact?6:15)).map((e,i)=>makeRow(e,i+offset)).join("")+'</tbody></table></div>':empty())+pager+'</div>';
}
function eventTable(rows,compact){
  const h='<th>시각</th><th>플랫폼</th><th>프레임워크</th><th class="optional">탐지 대상</th><th>위험도</th>'+(compact?'':'<th>규칙</th>');
  return table(compact?"최근 탐지":"탐지 내역",h,rows,(e,i)=>'<tr data-event="'+i+'"><td><time>'+time(e.ts).slice(compact?5:0,16)+'</time></td><td>'+platform(e.source)+'</td><td><button data-event="'+i+'" title="'+esc(e.rule)+'">'+esc(e.fw.join(", "))+'</button></td><td class="optional">'+esc(e.entity)+'</td><td>'+pill(e.severity)+'</td>'+(compact?"":'<td title="'+esc(e.rule)+'">'+esc(e.rule)+'</td>')+'</tr>',compact);
}
function ring(){
  const items=inventory(db,date);
  let a=0,stops=[],keys="";
  for(const s of ["valid","soon","expired","none"]){
    const n=sum(items,e=>e.status===s);
    if(!n&&s==="none")continue;
    const b=a+100*n/items.length;
    stops.push(colors[s]+" "+a+"% "+b+"%");a=b;
    keys+='<button class="key" data-status="'+s+'"><span><i class="dot" style="background:'+colors[s]+'"></i>'+states[s]+'</span><b>'+fmt(n)+'</b></button>';
  }
  return '<div class="card"><div class="head"><h2>IOC 검토 기한</h2>'+link("ioc")+'</div><div class="small">전체 IP 지표 · '+date+' 기준</div><div class="ring" style="background:conic-gradient('+stops.join(",")+')"><div class="hole"><span class="big">'+fmt(items.length)+'</span><span class="small">IP 지표</span></div></div>'+keys+'</div>';
}
function iocView(){
  const rows=inventory(db,date).filter(e=>(!status||e.status===status)&&matches(e.ip,...e.fw))
    .sort((a,b)=>Object.keys(states).indexOf(a.status)-Object.keys(states).indexOf(b.status)||a.due.localeCompare(b.due));
  return table("IP 지표 목록","<th>IP / CIDR</th><th>프레임워크</th><th>신뢰도</th><th>검토 기한</th><th>상태</th>",rows,
    e=>'<tr><td>'+esc(e.ip)+'</td><td title="'+esc(e.fw.join(", "))+'">'+esc(e.fw.join(", "))+'</td><td>'+levels[e.confidence]+'</td><td>'+(e.due||"—")+'</td><td>'+pill(e.status,states)+'</td></tr>');
}
let queue=[], priority="", scope="";
const journals={example:journal.create("example"),file:journal.create("file"),api:journal.create("api")};
const modeKey=()=>live?"api":events===sample?"example":"file";
const book=()=>journals[modeKey()];
book().index(events);
const indexedEvents=()=>[...events,...(snapshot?.past||[])];
async function loadHistory(mode,rows){
  const r=await fetch("./history/"+mode,{cache:"no-store",signal:AbortSignal.timeout(10000)});
  if(!r.ok)throw Error("SQLite 이력 조회 실패");
  const text=await r.text();
  const log=journal.create(mode);
  log.index(rows);
  log.restore(text,rows);
  return log;
}
async function changeHistory(change){
  if(!persistent)return change(book());
  const fields=[...$("modal").querySelectorAll("button:not(:disabled),input,select,textarea")];
  writing=true;
  fields.forEach(el=>el.disabled=true);
  try{
    return await book().save(change,async body=>{
      const r=await fetch("./history/"+modeKey(),{method:"POST",body,headers:{"Content-Type":"application/json"},
        signal:AbortSignal.timeout(15000)}).catch(()=>null);
      if(r?.status===409)throw Error("다른 기록과 충돌합니다. 메모를 복사하고 새로고침한 뒤 이력을 확인하세요.");
      if(r?.status===413)throw Error("저장 요청이 20 MB를 초과합니다. 대상 수를 줄이세요.");
      if(!r?.ok)throw Error("SQLite 저장을 확인하지 못했습니다. 연결과 이력을 확인하세요.");
    });
  }finally{
    writing=false;
    fields.forEach(el=>el.disabled=false);
  }
}
let disposition="";
window.addEventListener("beforeunload",e=>{
  if(writing || hasDraft() || revisionUI.dirty() || improvementUI.dirty() || Object.values(journals).some(j=>j.dirty)){e.preventDefault();e.returnValue=true;}
});
function hasDraft(){
  return !!$("modal").querySelector("form[data-draft=true]");
}
function discardDraft(){
  if(writing)return false;
  return !hasDraft() || window.confirm("아직 기록하지 않은 변경 사항을 버리시겠습니까?");
}
function matchesReview(e){
  const r=book().current(e);
  return (!lateOnly||book().service(e,reviewNow,goals).late) &&
    (ownerFilter===null||ownerFilter===r.owner) &&
    (!disposition||disposition===r.state)&&matches(e.entity,e.rule,e.uuid,e.ruleId,r.owner,...e.fw);
}
function downloadFile(text,type,name){
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob([text],{type:type+";charset=utf-8"}));
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),10000);
}

async function fetchGoals(){
  const response=await fetch("./goals",{cache:"no-store",signal:AbortSignal.timeout(8000)});
  if(!response.ok)throw Error("SQLite 설정 조회 실패");
  const data=await response.json();
  return {revision:data.revision,limits:journal.validateTargets(data.limits)};
}
function useGoals(data){
  goalRevision=data.revision;
  goals=data.limits;
}
function goalDialog(){
  const fields=Object.keys(goals).map(k=>`<label>${levels[k]}<input id="limit-${k}" type="number" required min="1" max="8760" step="1" value="${goals[k]}"></label>`);
  $("modal").innerHTML=`<h2>위험도별 처리 목표 (SLA)</h2>
    <p>탐지부터 처리 완료까지의 시간입니다. 휴일과 야간도 포함합니다. 앞서 기록한 경보의 실적도 변경한 기준으로 다시 계산합니다.</p>
    <div class="work-editor"><h3>목표 시간 · 시간 단위</h3><div class="edit-fields">${fields.join("")}</div></div>
    <div class="item"><button class="link" id="defaults">기본값 불러오기</button><button class="primary" id="applyGoals">적용</button></div>
    <p class="small" id="goalStatus" role="status">${persistent?(live?"이 API 연결의 SQLite 설정과 이후 자동 보고서에 반영합니다.":"이 로컬 DB에서 예시와 파일에 공통으로 적용됩니다."):live?"현재 탭에서만 적용됩니다. 영구 저장하려면 serve --store로 시작하세요.":"목표 시간만 이 브라우저에 저장합니다. 브라우저가 저장을 차단하면 현재 탭에서만 적용됩니다."}</p>`;
  $("defaults").onclick=()=>{for(const k of Object.keys(goals))$("limit-"+k).value=journal.targets[k];};
  $("applyGoals").onclick=async()=>{
    const next={};
    for(const k of Object.keys(goals)){
      const field=$("limit-"+k);
      if(!field.reportValidity())return;
      next[k]=field.valueAsNumber;
    }
    const limits=journal.validateTargets(next);
    if(persistent){
      writing=true;
      const fields=[...$("modal").querySelectorAll("input,button")];
      fields.forEach(f=>f.disabled=true);
      try{
        const r=await fetch("./goals",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({revision:goalRevision,limits}),signal:AbortSignal.timeout(10000)});
        if(r.status===409){
          useGoals(await fetchGoals());
          for(const k of Object.keys(goals))$("limit-"+k).value=goals[k];
          $("goalStatus").textContent="다른 탭에서 변경한 최신 값을 불러왔습니다. 확인한 뒤 다시 적용하세요.";
          draw();return;
        }
        if(!r.ok)throw Error();
        useGoals(await r.json());
      }catch{
        $("goalStatus").textContent="목표 시간 저장을 확인하지 못했습니다. 서버 연결을 확인하세요.";
        return;
      }finally{writing=false;fields.forEach(f=>f.disabled=false);}
    }else{
      goals=limits;
      if(!live){
        try{localStorage.setItem(savedGoalsKey,JSON.stringify(goals));}
        catch{$("notice").hidden=false;$("notice").textContent="브라우저 저장을 사용할 수 없어 목표 시간을 현재 탭에만 적용합니다.";}
      }
    }
    $("dialog").close();page=0;draw();
  };
  $("dialog").showModal();
}
function ownerTable(){
  const rows=owners.map((o,i)=>`<tr>
    <td><button class="link" data-owner="${i}" title="${esc(o.owner||"미지정")}">${esc(o.owner||"미지정")}</button></td>
    <td>${fmt(o.total)}</td><td>${o.counts.open+o.counts.active}</td><td>${o.late}</td><td>${o.counts.falsePositive}</td><td>${o.counts.done}</td>
    <td>${journal.rate(o)} (${o.met}/${o.timed})</td><td>${journal.duration(o.average)}</td></tr>`);
  return `<div id="ownerStats"><p>현재 담당자 기준입니다. 이름을 누르면 해당 경보가 있는 묶음만 표시합니다.</p>
    <div class="scroll"><table><thead><tr><th>담당자</th><th>전체</th><th>미완료</th><th>기한 초과</th><th>오탐</th><th>완료</th><th>완료 건 준수율</th><th>평균 처리 시간</th></tr></thead>
    <tbody>${rows.join("")}</tbody></table>${rows.length?"":empty()}</div></div>`;
}
function progressBar(){
  const metrics=book().performance(visible,reviewNow,goals);
  const {counts,timed,average,met,late,byOwner}=metrics;
  owners=byOwner;
  const buttons=Object.entries(journal.labels).map(([state,label])=>
    `<button data-state="${state}" aria-pressed="${disposition===state}">${label} <b>${fmt(counts[state])}</b></button>`);
  return `<section class="workload" aria-label="처리 현황">
    <div class="flex"><b>경보별 처리 현황</b><button class="link" id="backup">${book().dirty?"백업 필요 · ":""}이력 백업 및 복원${icon("next",14)}</button></div>
    <div class="work-counts">${buttons.join("")}<span title="탐지부터 처리 완료까지 · ${timed}건">평균 처리 시간 <b>${journal.duration(average)}</b></span></div>
    <div class="sla-line">
      <button id="lateOnly" aria-pressed="${lateOnly||deadlineView}">기한 초과 <b>${fmt(late)}건</b></button>
      ${deadlineView?"":`<button id="allDeadlines" class="link">전체 기간 ${fmt(expired.length)}건</button>`}
      <span>완료 건 준수율 <b>${journal.rate(metrics)}</b> (${met}/${timed})</span>
      <button class="link" id="goals">목표 시간 설정 (SLA)</button>
      <button class="link" id="owners" aria-expanded="${ownersOpen}">담당자별 실적 ${icon(ownersOpen?"down":"next",14)}</button>
    </div>
    ${ownersOpen?ownerTable():""}
    ${ownerFilter!==null?`<button class="secondary owner-chip" id="clearOwner">${esc(ownerFilter||"미지정")} ×</button>`:""}
    <div class="aging"><button id="overdue" aria-pressed="${overdueOnly}">장기 미처리 <b>${fmt(aged.length)}건</b></button>
      ${select("hours","장기 미처리 기준",{24:"24시간 이상",48:"48시간 이상",72:"72시간 이상",168:"7일 이상"},ageHours)}
      <span>전체 기간 · 미처리 및 확인 중${aged.length?" · 최장 "+journal.duration(reviewNow-aged[0].ts):""}</span></div>
  </section>`;
}

function dispositionCell(g){
  const current=g.items.map(book().current);
  const states=new Set(current.map(r=>r.state)),owners=new Set(current.map(r=>r.owner));
  const state=states.size===1?current[0].state:"mixed";
  const owner=owners.size===1?current[0].owner||"미지정":"여러 담당자";
  const late=g.items.filter(e=>book().service(e,reviewNow,goals).late).length;
  return `<td class="work-cell"><b class="work-${state}">${journal.labels[state]||"상태 혼합"}</b><small title="${esc(owner)}">${esc(owner)}</small>
    ${late?`<small class="breach">기한 초과 ${late}건</small>`:""}</td>`;
}

async function showBackupStatus(){
  const el=$("backupStatus");
  if(!el)return;
  try{
    const r=await fetch("./maintenance",{cache:"no-store",signal:AbortSignal.timeout(5000)});
    if(!r.ok)throw Error();
    const data=await r.json();
    el.textContent=data.failed?"SQLite 백업 또는 정리 실패 · 서버 터미널을 확인하세요.":data.day?
      "전체 DB 자동 백업 확인 · "+data.day+" KST":"전체 DB 자동 백업 대기 · 첫 기록 후 시작합니다.";
  }catch{el.textContent="SQLite 자동 백업 상태를 확인할 수 없습니다.";}
}
function backupDialog(){
  const log=book(), mode=modeKey();
  $("modal").innerHTML=`<h2>처리 이력 백업 및 복원</h2>
    <p>${live?"API 조회":events===sample?"예시 경보":"가져온 경보"} · 기록이 있는 경보 ${fmt(log.size)}건</p>
    ${persistent?'<div class="playbook" id="backupStatus" role="status">자동 백업 상태 확인 중</div>':""}
    <p>${persistent?"로컬 SQLite에 자동 저장합니다. JSON에는 현재 불러온 경보의 이력을 포함합니다.":"현재 탭에만 기록합니다. 새로고침하거나 탭을 닫기 전에 백업하세요. 같은 출처에서 이전에 열었던 경보와 필터 밖의 이력도 포함됩니다."}</p>
    <p>JSON 파일에는 대상, 규칙, 경보 ID, 담당자와 메모가 평문으로 저장됩니다. 접근이 제한된 위치에 보관하세요.</p>
    <button class="primary" id="exportLog" ${log.size?"":"disabled"}>JSON 백업</button>
    <h3>이력 복원</h3><p>현재 불러온 경보와 일치하는 기록만 복원합니다. 기존 기록과 충돌하면 변경하지 않습니다.</p>
    <input type="file" id="logFile" aria-label="이력 파일" accept=".json">
    <button class="secondary" id="restoreLog">이력 복원</button><p id="logResult" role="status"></p>`;
  $("exportLog").onclick=()=>{
    downloadFile(log.backup(),"application/json","review-"+mode+"-"+Date.now()+".json");
    log.saved();
    draw();
    $("logResult").textContent="다운로드한 파일을 확인하세요.";
  };
  $("restoreLog").onclick=async()=>{
    const button=$("restoreLog"),file=$("logFile").files[0];
    button.disabled=true;
    try{
      if(!file)throw Error("JSON 백업 파일을 선택하세요.");
      const text=await file.text();
      if(!$("dialog").open || button!==$("restoreLog"))return;
      const {added,matched,skipped}=await changeHistory(draft=>draft.restore(text,indexedEvents()));
      revisionUI.invalidate();
      if(persistent)showBackupStatus();
      $("logResult").textContent=`일치 ${matched}건 · 복원 ${added}건 · 대상 외 ${skipped}건`;
      $("exportLog").disabled=!log.size;
      draw();
    }catch(err){
      if(button===$("restoreLog"))$("logResult").textContent=err instanceof SyntaxError?"JSON 파일을 확인하세요.":err.message;
    }finally{button.disabled=false;}
  };
  if(persistent)showBackupStatus();
  $("dialog").showModal();
}

function editor(g){
  const log=book();
  const target=$("workTarget");
  const form=$("workForm");
  const filtered=g.items.filter(matchesReview);
  if(filtered.length && filtered.length!==g.items.length)target.value=String(g.items.indexOf(filtered[0]));
  let previous=target.value;
  form.oninput=()=>{form.dataset.draft="true";};
  const selected=()=>target.value===""?g.items:[g.items[Number(target.value)]];
  function populate(){
    delete form.dataset.draft;
    const rows=selected(), states=new Set(), owners=new Set(), entries=[];
    for(const e of rows){
      const now=log.current(e);
      states.add(now.state); owners.add(now.owner);
      for(const record of log.history(e))entries.push({e,record});
    }
    const state=states.size===1?[...states][0]:"";
    const owner=owners.size===1?[...owners][0]:"";
    const options=states.size===1?journal.labels:{"":"각 상태 유지",...journal.labels};
    const timeline=entries.sort((a,b)=>b.record.at-a.record.at).map(({e,record:r})=>
      `<li><small>${time(r.at)} · ${esc(e.source)} · ${esc(e.uuid||time(e.ts))}</small>
        <b>${journal.labels[r.state]}</b> · ${esc(r.owner||"미지정")}${r.note?`<div>${esc(r.note)}</div>`:""}</li>`).join("");
    const services=rows.map(e=>log.service(e,reviewNow,goals));
    const pending=services.filter(s=>s.pending).sort((a,b)=>a.due-b.due);
    const due=pending.length?`${pending.length>1?"가장 이른 ":""}처리 기한 ${time(pending[0].due)} UTC · 기한 초과 ${pending.filter(s=>s.late).length}건`:
      `완료 건 중 기한 준수 ${services.filter(s=>s.met).length} / ${services.filter(s=>s.elapsed!==null).length}건`;
    form.innerHTML=`<p class="${pending[0]?.late?"breach":"small"}">${due}</p>
      <div class="edit-fields"><label>처리 상태<select id="workState">${Object.entries(options).map(([k,v])=>`<option value="${k}" ${k===state?"selected":""}>${v}</option>`).join("")}</select></label>
      <label>담당자<input id="owner" maxlength="60" autocomplete="off" placeholder="${owners.size>1?"각 담당자 유지":"미지정"}" value="${esc(owner)}"></label></div>
      <label>조사 메모<textarea id="note" rows="2" maxlength="1000" placeholder="확인한 내용과 판단 근거를 기록하세요"></textarea></label>
      <div class="flex"><button class="primary" id="recordWork">${rows.length}건 기록</button><span class="small" id="workResult" role="status">${persistent?"기록하면 로컬 SQLite에 저장됩니다.":"탭을 닫기 전에 이력을 백업하세요."}</span></div>
      <details class="timeline" ${entries.length?"open":""}><summary>변경 이력 ${fmt(entries.length)}건 · UTC</summary><ol>${timeline}</ol></details>`;
    $("recordWork").onclick=async()=>{
      const changes={state:$("workState").value||undefined,owner:owners.size>1&&!$("owner").value.trim()?undefined:$("owner").value,note:$("note").value};
      try{
        const n=await changeHistory(draft=>draft.record(rows,changes));
        revisionUI.invalidate();
        if(!n){$("workResult").textContent="상태나 담당자를 변경하거나 메모를 입력하세요.";return;}
        draw();populate();
        $("workResult").textContent=`${n}건 기록됨 · ${persistent?"SQLite 저장 완료":"이력 백업 필요"}`;
      }catch(err){$("workResult").textContent=err.message;}
    };
  }
  target.onchange=()=>{
    if(!discardDraft()){target.value=previous;return;}
    previous=target.value;
    populate();
  };
  populate();
}

const priorityBadge=i=>`<span class="pill priority-${i}">${triage.priorities[i]}</span>`;
function reviewSummary(){
  const total=queue.length, hot=sum(queue,g=>g.priority===0);
  return `<button class="review-summary" data-go="review">
    <span class="flex">${icon("review",20)}<b>경보 검토</b>
      <span>경보 ${fmt(visible.length)}건 · 검토 항목 ${fmt(total)}개</span></span>
    <span class="flex"><span class="pill priority-0">즉시 검토 ${fmt(hot)}개</span>${icon("next",16)}</span>
  </button>`;
}

function reviewTable(){
  const totals=triage.priorities.map((label,i)=>`<button data-priority="${i}" class="priority-filter priority-${i}"
    aria-pressed="${priority===String(i)}"><span>${label}</span><b>${fmt(sum(queue,g=>g.priority===i))}</b></button>`);
  const filtered=queue.map((g,i)=>({g,i})).filter(({g})=>{
    if(priority!=="" && g.priority!==Number(priority))return false;
    if(scope==="repeat" && g.items.length<2)return false;
    if(scope==="both" && g.sources.length<2)return false;
    return g.items.some(matchesReview);
  });
  const selector=select("scope","묶음 유형",{"":"전체 항목",repeat:"반복 경보만",both:"두 플랫폼 공통"},scope);
  const toolbar=`<div class="review-tools"><span>경보 <b>${fmt(visible.length)}건</b> · 검토 항목 <b>${fmt(queue.length)}개</b> · 반복 묶음 <b>${fmt(sum(queue,g=>g.items.length>1))}개</b></span>
    <div class="flex">${selector}<button class="link" data-clear-review>필터 초기화</button></div></div>`;
  const headings=(overdueOnly?"<th>경과 시간</th>":"")+"<th>검토 순위</th><th>대상 / 규칙</th><th>처리 상태 / 담당자</th><th>경보 수</th><th>최고 위험도</th><th>플랫폼</th><th>최근 시각</th>";
  return `<div class="priority-filters">${totals.join("")}</div>${progressBar()}${toolbar}`+
    table("검토 목록",headings,filtered,({g,i})=>`<tr data-batch="${i}">
      ${overdueOnly?"<td>"+journal.duration(reviewNow-g.first)+"</td>":""}
      <td>${priorityBadge(g.priority)}</td>
      <td><button class="batch-name" data-batch="${i}" title="${esc(g.rule)}"><b>${esc(g.entity)}</b><span>${esc(g.rule)}</span></button></td>
      ${dispositionCell(g)}<td>${g.items.length}건</td><td>${pill(g.severity)}</td>
      <td><span class="platforms">${g.sources.map(platform).join("")}</span></td>
      <td>${time(g.last).slice(5,16)}</td></tr>`)+
    `<details class="policy"><summary>묶음과 우선순위 기준</summary>${policy}</details>`;
}
const policy=`<p>선택한 기간·플랫폼·프레임워크·위험도에 해당하는 경보를 먼저 모읍니다. 대상과 프레임워크, 규칙이 같은 경보를 최초 탐지부터 15분 이내로 묶습니다. 대상이 없으면 개별로 표시합니다. 두 플랫폼의 규칙은 공통 Sigma ID가 있을 때만 연결합니다.</p>
  <p>심각은 즉시 검토, 높음은 우선 검토, 보통은 일반 검토, 낮음·정보는 관찰입니다. 3건 이상이거나 두 플랫폼에 함께 나타나면 한 단계 올립니다. 등급 미분류가 있으면 최소 우선 검토로 표시합니다.</p>
  <p>검색어와 묶음 유형, 검토 순위, 처리 상태는 이미 계산한 목록을 좁힙니다. 처리 현황은 개별 경보 기준입니다. 처리 상태를 누르면 해당 경보가 포함된 묶음 전체를 보여줍니다.</p>
  <p>장기 미처리는 기간 필터와 관계없이 전체 자료에서 미처리와 확인 중 경보를 찾습니다. 예시는 최신 경보, 파일은 현재 시각, API는 마지막 조회 시각부터 거꾸로 계산합니다. 묶음에서 가장 오래된 탐지부터 표시합니다.</p>
  <p>기한 초과는 현재 집계 범위에서 위험도별 목표 시간을 넘긴 미처리와 확인 중 경보입니다. 준수율은 유효한 완료 건 중 목표 시간 이내에 처리한 비율입니다. 기한 초과·담당자·처리 상태 선택은 목록만 좁힙니다. 담당자는 현재 배정을 기준으로 합니다.</p>
  <p>평균 처리 시간은 처리 완료 상태인 경보의 탐지부터 마지막 완료까지입니다. 오탐과 음수 시간은 제외합니다. ${persistent?"담당자와 메모는 로컬 SQLite에 저장합니다.":"처리 기록은 현재 탭에만 남으므로 닫기 전에 JSON으로 백업하세요."} 경보 원본은 변경하지 않습니다.</p>`;

function reviewDetails(g){
  const [name,check,compare]=g.guide;
  const log=`<ol class="evidence">${g.items.map(e=>`<li>
    <span class="flex"><time>${time(e.ts)}</time>${platform(e.source)}${pill(e.severity)}</span>
    <b>${esc(e.rule)}</b><small>경보 ID　${esc(e.uuid||"없음")}</small></li>`).join("")}</ol>`;
  $("modal").innerHTML=`<h2>경보 검토 · ${fmt(g.items.length)}건</h2>
    <div class="flex">${priorityBadge(g.priority)}<span>${g.reasons.join(" · ")}</span></div>
    <dl><dt>대상</dt><dd>${esc(g.entity)}</dd><dt>프레임워크</dt><dd>${esc(g.fw.join(", "))}</dd>
    <dt>탐지 구간</dt><dd>${time(g.first)}${g.first!==g.last?" – "+time(g.last):""} UTC</dd>
    ${g.ruleId?`<dt>규칙 ID</dt><dd>${esc(g.ruleId)}</dd>`:""}</dl>
    <section class="work-editor"><h3>처리 기록</h3>
      <label ${g.items.length===1?"hidden":""}>기록 대상
        <select id="workTarget"><option value="">묶음 전체 · ${g.items.length}건</option>
          ${g.items.map((e,i)=>`<option value="${i}">${i+1}. ${e.source} · ${time(e.ts)} · ${esc(e.uuid||"ID 없음")}</option>`).join("")}
        </select>
      </label><div id="workForm"></div></section>
    <section class="playbook"><b>대응 가이드 · ${name}</b><ol>
    <li>${check}</li><li>${compare}</li>
    <li>원본 기록과 확인 결과를 보존하세요. 승인되지 않은 활동이 확인되면 영향 범위를 정리해 사고 대응 담당자에게 전달하세요.</li></ol></section>
    ${g.sources.length>1?"<p>두 플랫폼이 같은 로그를 사용했는지 원본 시각과 이벤트 ID를 비교하세요.</p>":""}
    <h3>관련 경보 · UTC</h3>${log}`;
  editor(g);
  if(!$("dialog").open)$("dialog").showModal();
  $("dialog").scrollTop=0;
}

function updateDeadlines(){
  const now=reviewClock(),log=book(),el=$("deadlines");
  const alerts=log.deadlines(indexedEvents(),now,goals,acknowledged);
  expired=alerts.expired;
  const next=alerts.unseen?`<div><b>${events===sample?"예시 · ":""}처리 기한 초과 · 미확인 ${fmt(alerts.unseen)}건</b>
    <span>전체 자료 기준 · 최장 ${journal.duration(now-expired[0].due)} 초과</span></div>
    <div><button id="viewDeadlines">전체 ${fmt(expired.length)}건 보기</button><button id="ackDeadlines">알림 확인</button></div>`:"";
  if(el.innerHTML!==next)el.innerHTML=next;
  el.hidden=!next;
}
let qualityTab="rows", qualityRows=[], ruleFocus=null, qualityResult=null;
let scoreFilter="all";
let changeDays=7,changeDate="",changeFilter="all",changeDataSet=null;
const comparisonDate=()=>changeDate||day(periodEnd()-changeDays*DAY);
function prepareChanges(){
  const date=comparisonDate(),until=live?snapshot.updated:events[0].ts+1;
  const span=quality.windows(date,changeDays,until);
  const state=changeDataSet={span,rows:null,message:""};
  const insufficient="두 기간을 비교할 자료가 부족합니다. 변경일이나 기간을 조정하세요.";
  if(!span){state.message=insufficient;return;}
  const first=live?periodEnd()-7*DAY:Date.parse(day(events.at(-1).ts));
  if(span.start>=first){
    state.rows=quality.track(events.filter(inScope),db,book(),source?[source]:undefined,span);
    return;
  }
  if(!live||!persistent){state.message=insufficient;return;}
  state.message="SQLite 보관 자료를 확인하고 있습니다.";
  const filters=new URLSearchParams({source,severity,framework});
  fetch(`./quality/${snapshot.updated}/${date}/${changeDays}?${filters}`,
    {cache:"no-store",signal:AbortSignal.timeout(15000)}).then(async response=>{
      if(!response.ok)throw Error();
      state.rows=await response.json();
      state.message=state.rows?"":insufficient;
    }).catch(()=>{state.message="보관 자료 조회에 실패했습니다. 연결과 최근 조회 시각을 확인하세요.";})
      .finally(()=>{
        if(view==="quality"&&qualityTab==="changes"&&changeDataSet===state)redrawList();
      });
}
function changeView(){
  const {span,rows,message}=changeDataSet;
  const options={1:"각 1일",3:"각 3일",7:"각 7일",14:"각 14일",30:"각 30일"};
  const range=(start,end)=>day(start)+" – "+time(end-1).slice(0,16);
  const controls=`<section class="card change-controls"><div class="flex">
    <label class="flex">변경일 <input type="date" id="changeDate" max="${day(periodEnd()-1)}" value="${esc(comparisonDate())}"></label>
    ${select("changeDays","전후 비교 기간",options,changeDays,"calendar")}
    <button class="link" id="latestChange">최근 기간</button>
    <button class="link" data-quality-tab="rows">규칙 목록으로 돌아가기</button></div>
    ${span?`<div class="change-range"><span>이전　${range(span.start,span.previousEnd)}</span><span>이후　${range(span.split,span.end)}</span></div>`:""}
    <p class="small">변경일 00시 UTC부터 이후 기간입니다. 마지막 날은 양쪽 모두 같은 시각까지 집계합니다. ${live?(persistent?"":"최근 7일 안에서만 비교할 수 있습니다."):events===sample?"예시 경보는 직접 검토한 뒤 오탐 비중을 비교할 수 있습니다.":"파일의 수집 공백은 확인할 수 없습니다."}</p>
    </section>`;
  if(!rows)return controls+`<div class="card" role="status">${message}</div>`;
  const groups={all:rows,surge:rows.filter(r=>r.surge),down:rows.filter(r=>r.points<0),missing:rows.filter(r=>r.points===null)};
  const names={all:"전체",surge:"오탐 급증",down:"비중 하락",missing:"비교 보류"};
  const tabs=Object.entries(groups).map(([key,list])=>`<button data-change-filter="${key}" aria-pressed="${changeFilter===key}">${names[key]} <b>${fmt(list.length)}</b></button>`).join("");
  const filtered=groups[changeFilter].filter(r=>matches(r.rule,r.ruleId,r.framework,r.aliases));
  const fp=r=>r?`${quality.percent(r.fp,r.closed)}<small>${r.fp} / ${r.closed}</small>`:"—";
  const count=(r,key)=>r?fmt(r[key]):"—";
  const headings="<th>규칙 / 플랫폼</th><th>이전 오탐 / 종결</th><th>이후 오탐 / 종결</th><th>비중 변화</th><th>경보 · 전 → 후</th><th>반복 · 전 → 후</th>";
  return controls+`<div class="quality-tabs change-tabs">${tabs}</div>
    <p class="quality-hint"><b>비교 가능 ${fmt(rows.length-groups.missing.length)}개</b> · ${quality.changeCriteria} 변경 효과는 원본 로그와 함께 확인하세요.</p>
    <div class="change-table">${table("규칙별 전후 비교",headings,filtered,r=>`<tr class="rule-row">
      <td title="${esc(r.rule)}">${esc(r.rule)}<small>${esc(r.source)} · ${esc(r.ruleId||r.framework)}</small></td>
      <td data-label="이전 오탐 / 종결">${fp(r.before)}</td><td data-label="이후 오탐 / 종결">${fp(r.after)}</td>
      <td data-label="비중 변화"><b class="${r.surge?"rise":r.points<0?"fall":""}">${quality.pointLabel(r.points)}</b>
      <small>${r.status}${r.surge?" · "+r.after.fpGroups+"묶음":""}</small></td>
      <td data-label="경보 · 전 → 후">${count(r.before,"total")} → ${count(r.after,"total")}</td>
      <td data-label="반복 · 전 → 후">${count(r.before,"repeats")} → ${count(r.after,"repeats")}</td></tr>`)}</div>`;
}
function qualityView(result){
  if(qualityTab==="revisions")return revisionUI.history();
  if(qualityTab==="changes")return changeView();
  const {matched,definitions,repeats,fp,closed,candidates}=result;
  const tabs={rows:"경보 발생",candidates:"개선 순위",scores:"품질 점수",repeated:"반복 순위",judged:"오탐 비중",inactive:"경보 없음",unlinked:"미연결"};
  const buttons=Object.entries(tabs).map(([id,title])=>`<button data-quality-tab="${id}" aria-pressed="${id===qualityTab}">${title} <b>${fmt(result[id].length)}</b></button>`).join("");
  qualityRows=result[qualityTab].filter(r=>matches(r.rule,r.ruleId,r.framework,r.aliases));
  const scoring=qualityTab==="scores",ranked=qualityTab==="candidates";
  const summary=quality.scoreSummary(result.rows);
  if(scoring&&scoreFilter!=="all")qualityRows=qualityRows.filter(r=>(r.score===null)===(scoreFilter==="held"));
  const scoreTools=scoring?`<div class="score-tools flex"><b>평균 ${quality.scoreLabel(summary.average)}</b>
    <div class="segment">${Object.entries({all:"전체",scored:"채점 "+fmt(summary.count),held:"보류 "+fmt(summary.held)}).map(([key,label])=>
      `<button data-score-filter="${key}" aria-pressed="${scoreFilter===key}" class="${scoreFilter===key?"active":""}">${label}</button>`).join("")}</div></div>`:"";
  const cards=stat("규칙 관측률","quality","#6549df",quality.percent(matched,definitions),`등록 ${fmt(definitions)}개 중 ${fmt(matched)}개 발생`)+
    stat("반복 경보","alerts","#c87822",repeats,`전체 ${fmt(visible.length)}건 중 ${quality.percent(repeats,visible.length)}`)+
    stat("종결 중 오탐 비중","review","#119b95",quality.percent(fp,closed),`종결 ${fmt(closed)}건 중 오탐 ${fmt(fp)}건`)+
    stat("개선 후보","filter","#da496a",candidates.length,"검토 권장 규칙 · 수동 확인");
  const inactive=qualityTab==="inactive";
  const hints={
    rows:"경보가 많은 순서입니다. 규칙명을 누르면 해당 플랫폼의 경보만 검토할 수 있습니다.",
    candidates:quality.rankCriteria+" 규칙과 위험도는 자동 변경되지 않습니다.",
    scores:"낮은 점수부터 표시하며 보류한 규칙은 평균에서 제외합니다. "+quality.scoreCriteria,
    repeated:"각 묶음의 첫 경보를 제외한 추가 경보 수가 많은 순서입니다.",
    judged:"오탐 비중이 높은 순서입니다. 종결 건수가 5건 미만인 규칙은 뒤에 표시합니다.",
    inactive:"현재 필터에 해당하는 경보가 없습니다. 배포 여부와 로그 수집 상태를 별도로 확인하세요.",
    unlinked:"저장소의 검색명 또는 규칙 ID와 연결되지 않아 관측률에서 제외했습니다."
  };
  const titles={rows:"경보가 발생한 규칙",candidates:"개선 우선순위",scores:"규칙별 운영 품질 점수",repeated:"규칙별 반복 경보 순위",judged:"규칙별 오탐 비중",inactive:"경보가 없는 등록 규칙",unlinked:"저장소와 연결되지 않은 규칙"};
  const heads="<th>번호</th><th>플랫폼</th><th>규칙 / 프레임워크</th>"+(inactive?"<th>규칙 ID</th>":
    "<th>경보</th><th>반복</th><th>오탐 / 종결</th><th>검토 권장 사항</th>");
  const scoreHeads="<th>규칙 / 플랫폼</th><th>품질 점수</th><th>완료 묶음 / 종결</th><th>종결 / 전체</th><th>개선 순위</th><th>검토 권장 사항</th>";
  function scoreRow(r,i){
    const points=r.score===null?`보류<small>${r.hold}</small>`:
      `<b>${quality.scoreLabel(r.score)}</b><span class="score-bar"><i style="width:${r.score}%"></i></span>`;
    return `<tr class="rule-row"><td><button class="rule-name" data-quality-rule="${i}" title="${esc(r.rule)}">${esc(r.rule)}</button>
      <small>${esc(r.source)} · ${esc(r.ruleId||r.framework)}</small><button class="link record-revision" data-record-revision="${i}">변경 기록</button></td>
      <td data-label="품질 점수">${points}</td><td data-label="완료 묶음 / 종결">${r.doneGroups} / ${r.closed}<small>종결 묶음 ${r.closedGroups}개</small></td>
      <td data-label="종결 / 전체">${quality.percent(r.closed,r.total)}<small>${r.closed} / ${r.total}</small></td>
      <td data-label="개선 순위">${r.rank?`<b>${r.rank}위</b><small>대상 ${fmt(r.impact)}건</small>`:"—"}</td>
      <td data-label="검토 권장 사항">${r.actions.join("<br>")||"—"}<small>오탐 ${r.fp} · 반복 ${r.repeats}건</small></td></tr>`;
  }
  return `<div class="stats">${cards}</div>
    <div class="quality-tabs">${buttons}<button data-quality-tab="changes">${icon("quality",15)}변화 비교</button><button id="openRevisions">변경 이력</button></div>
    ${scoreTools}<p class="quality-hint">${hints[qualityTab]}</p>
    ${scoring||ranked?`<div class="change-table score-table">${table(titles[qualityTab],scoreHeads,qualityRows,scoreRow)}</div>`:table(titles[qualityTab],heads,qualityRows,(r,i)=>{
      const name=inactive?esc(r.rule):`<button class="rule-name" data-quality-rule="${i}" title="${esc(r.rule)}">${esc(r.rule)}</button>`;
      const detail=inactive?`<td>${esc(r.ruleId||"—")}</td>`:
        `<td>${fmt(r.total)}</td><td>${fmt(r.repeats)}<small>${quality.percent(r.repeats,r.total)}</small></td>
        <td>${quality.percent(r.fp,r.closed)}<small>${r.fp} / ${r.closed} ${r.small?"· 표본 부족":""}</small></td>
        <td>${r.actions.join("<br>")||"—"}${r.fp?`<small>오탐 포함 ${r.fpGroups}개 묶음</small>`:""}${r.score!==null?`<small>운영 품질 ${quality.scoreLabel(r.score)}</small>`:""}</td>`;
      return `<tr class="rule-row"><td>${i+1}</td><td>${platform(r.source)}${r.linked?"":"<small>미연결</small>"}</td>
        <td>${name}<small>${esc(r.framework)}${!inactive&&r.ruleId?" · "+esc(r.ruleId):""}</small><button class="link record-revision" data-record-revision="${i}">변경 기록</button>
        ${r.aliases?`<small title="${esc(r.aliases)}">경보명 · ${esc(r.aliases)}</small>`:""}</td>${detail}</tr>`;
    })}
    <details class="policy"><summary>관측률과 점수, 개선 순위 산정 기준</summary>
    <p>관측률은 선택한 플랫폼의 저장소 규칙 전체 중 현재 조건에서 경보가 발생한 규칙의 비율입니다. 배포 여부는 알 수 없습니다. 검색어는 목록에만 적용됩니다.</p>
    <p>${quality.criteria}</p><p>${quality.scoreCriteria}</p><p>${quality.rankCriteria}</p></details>`;
}
function draw(){
  const {start,end}=frame();
  revisionUI.refresh();
  updateDeadlines();
  if(view==="months"){monthlyUI.show();return;}
  visible=events.filter(e=>e.ts>=start&&e.ts<end&&inScope(e)&&(view==="review"||view==="quality"||matches(e.rule,e.entity,...e.fw)));
  if(view==="review"){
    reviewNow=reviewClock();
    aged=book().overdue(indexedEvents().filter(inScope),reviewNow,ageHours);
    if(overdueOnly)visible=aged;
    if(deadlineView)visible=expired.map(r=>r.e).filter(inScope);
    if(ruleFocus)visible=visible.filter(e=>quality.keyOf(e)===ruleFocus.key);
  }
  queue=["home","alerts","review"].includes(view)?triage.group(visible,db):[];
  if(view==="review" && overdueOnly)queue.sort((a,b)=>a.first-b.first);
  if(view==="review" && deadlineView){
    const deadlines=new Map(expired.map(r=>[r.e,r.due]));
    for(const g of queue)g.due=g.items.reduce((at,e)=>Math.min(at,deadlines.get(e)),Infinity);
    queue.sort((a,b)=>a.due-b.due);
  }
  let html;
  if(view==="home")html=overview(visible);
  if(view==="quality"){
    const sources=source?[source]:live?snapshot.sources:[...new Set(events.map(e=>e.source))];
    if(qualityTab==="changes")prepareChanges();
    else if(qualityTab!=="revisions")qualityResult=quality.analyze(visible,db,book(),sources);
    html=qualityView(qualityResult);
  }
  if(view==="review")html=(ruleFocus?`<div class="review-tools rule-focus"><span>${esc(ruleFocus.source)} · ${esc(ruleFocus.rule)} ${esc(ruleFocus.ruleId||"")}</span>${link("quality","탐지 품질로 돌아가기")}</div>`:"")+reviewTable();
  if(view==="alerts")html=eventTable(visible,false);
  if(view==="groups")html=table("프레임워크별 탐지","<th>프레임워크</th><th>탐지 수</th><th>고위험</th><th>Splunk</th><th>Elastic</th><th>최근 탐지</th>",rank(visible),([name,list])=>
    '<tr><td><button class="link" data-fw="'+esc(name)+'">'+esc(name)+'</button></td><td>'+fmt(list.length)+'</td><td>'+fmt(sum(list,high))+'</td><td>'+sum(list,e=>e.source==="Splunk")+'</td><td>'+sum(list,e=>e.source==="Elastic")+'</td><td>'+time(list[0].ts)+'</td></tr>');
  if(view==="ioc")html=iocView();
  if(view==="help")html=guide()+'<div class="card guide policy"><h2>경보 검토</h2>'+policy+'</div>';
  $("content").innerHTML=html;
  plot();
}
// Searching and paging only change the list. Keep the metrics and ranking tied to the full scope.
function redrawList(){
  if(view==="quality")$("content").innerHTML=qualityView(qualityResult);
  else draw();
}
function guide(){
  if(live)return '<div class="card guide"><h2>API 조회</h2><p>연결된 플랫폼은 '+snapshot.sources.join(" · ")+'입니다. 오늘을 포함한 UTC 7일의 경보를 '+snapshot.interval+'초마다 다시 조회합니다. 조회에 실패하면 이전 결과를 유지하고 보고서 생성을 보류합니다.</p><h2>탐지 보고서</h2><p>서버가 실행 중이면 한국 시각 오전 9시 이후 첫 성공한 조회에서 전날 보고서를 저장합니다. 탐지 보고서에서 일일·주간·월간 자료를 저장합니다. 화면 필터는 적용하지 않습니다. 수집 범위를 확인하세요.</p><h2>집계 기준</h2><p>같은 플랫폼의 중복 경보 ID는 한 번만 집계합니다. 심각과 높음이 고위험 등급입니다. 여러 프레임워크에 해당하는 경보는 분류별로 한 번씩 집계됩니다. IOC는 저장소 IP 목록으로 계산합니다.</p></div>';
  return '<div class="card guide"><h2>탐지 보고서</h2><p>한국 시각 기준으로 일일·주간·월간 보고서를 HTML로 저장합니다. 주간은 월요일에 시작합니다. 전체 경보를 집계하며 화면 필터는 적용하지 않습니다. 보고서에서 브라우저 인쇄 기능으로 PDF를 저장할 수 있습니다.</p><h2>경보 불러오기</h2><p>CSV, JSON 또는 NDJSON 내보내기 파일을 한 번에 선택하세요. 성공하면 현재 경보를 모두 교체합니다. 파일은 브라우저에서 읽고 새로고침하면 예시로 돌아갑니다. '+(persistent?'다시 불러오면 SQLite에서 일치하는 처리 기록을 복원합니다.':'기록은 탭을 닫기 전에 JSON으로 백업하세요.')+' 전체 파일 합계는 20 MB까지 지원합니다.</p>'+
    '<h2>Splunk</h2><p>검색 기간을 지정하고 아래 검색 결과를 CSV 또는 JSON으로 저장하세요. 시간은 유닉스 초 또는 ISO 8601 형식으로 내보내세요.</p><pre>index=summary search_name=* aad_framework=*\n| eval aad_time=tonumber(_time)\n| table aad_time search_name aad_rule aad_framework aad_entity severity event_id</pre>'+
    '<h2>Elastic Security</h2><p>경보 문서의 JSON 배열, NDJSON 또는 Elasticsearch 검색 결과의 hits.hits를 지원합니다. CSV는 아래 필드를 열 이름으로 사용하세요. 규칙 정의 파일은 경보 데이터가 아닙니다.</p><pre>@timestamp, kibana.alert.rule.rule_id, kibana.alert.rule.name, kibana.alert.severity, kibana.alert.uuid, host.name, user.name, source.ip</pre>'+
    '<h2>집계 기준</h2><p>최신 경보의 UTC 날짜를 포함한 달력 기간입니다. 시간대가 없는 일시는 UTC로 해석합니다. 경보 한 행을 한 건으로 계산하며 같은 플랫폼의 동일한 경보 ID는 첫 행만 남깁니다. ID가 없거나 플랫폼이 다르면 별도 경보로 셉니다. 여러 프레임워크를 가진 경보는 해당 분류마다 한 번씩 집계합니다.</p>'+
    '<p>기본 위험도와 분류는 저장소의 Splunk 검색 '+Object.keys(db.splunk).length+'개와 Elastic 규칙 '+Object.keys(db.elastic).length+'개에서 가져옵니다. 파일에 명시된 위험도가 우선합니다. 심각과 높음을 고위험으로 집계합니다. 대상은 Splunk의 aad_entity 또는 Elastic의 호스트, 사용자, 출발지 IP, 목적지 IP 순으로 정합니다.</p>'+
    '<h2>IOC 검토</h2><p>경보 필터와 별개로 저장소의 IP 및 CIDR 행을 집계합니다. 기본 기준일은 '+db.date+'이며 기한 당일은 유효합니다. 기준일을 바꿔도 배포된 피드에는 영향을 주지 않습니다.</p></div>';
}
function navigate(to,focus=null){
  if(qualityTab==="changes"||qualityTab==="revisions")qualityTab="rows";
  ruleFocus=focus;
  deadlineView=overdueOnly=lateOnly=ownersOpen=false;ownerFilter=null;
  view=to;page=0;search=priority=scope=disposition="";
  if(to!=="ioc")status="";
  render();window.scrollTo(0,0);
}
function changeData(rows,message){
  monthlyUI.reset();
  qualityTab="rows";
  revisionUI.invalidate();
  acknowledged.clear();
  events=rows;book().index(events);source=severity=framework=status="";period=7;
  $("notice").hidden=!message;$("notice").textContent=message;
  navigate("home");
}
function details(e){
  const values=[["탐지 시각",time(e.ts)+" UTC"],["플랫폼",e.source],["위험도",levels[e.severity]],["프레임워크",e.fw.join(", ")],["탐지 대상",e.entity],["규칙",e.rule],["경보 ID",e.uuid||"—"]];
  $("modal").innerHTML='<h2>탐지 상세</h2><dl>'+values.map(([k,v])=>'<dt>'+k+'</dt><dd>'+esc(v)+'</dd>').join("")+'</dl>';
  const i=queue.findIndex(g=>g.items.includes(e));
  if(i>=0)$("modal").innerHTML+='<button class="primary" data-batch="'+i+'">대응 가이드 · 관련 경보 '+queue[i].items.length+'건</button>';
  $("dialog").showModal();
}
function upload(){
  $("modal").innerHTML='<h2>경보 불러오기</h2><p>Splunk와 Elastic 파일을 함께 선택할 수 있습니다. 가져오기에 성공하면 현재 경보를 교체합니다.</p><input aria-label="경보 파일" type="file" id="files" accept=".csv,.json,.ndjson,.jsonl" multiple><div class="small">CSV · JSON · NDJSON &nbsp; / &nbsp; 합계 20 MB 이하</div><p id="error" role="alert"></p><div class="item">'+link("help","파일 형식 안내")+'<button class="primary" id="apply">불러오기</button></div>';
  $("dialog").showModal();
  $("apply").onclick=async()=>{
    const files=[...$("files").files], current=$("apply");
    current.disabled=true;
    try {
      if(!files.length)throw Error("파일을 선택하세요.");
      if(files.reduce((n,f)=>n+f.size,0)>20000000)throw Error("파일 합계가 20 MB를 초과합니다.");
      const result=loadAlerts(await Promise.all(files.map(f=>f.text())),db);
      const stored=persistent?await loadHistory("file",result.events):null;
      if(!$("dialog").open||current!==$("apply"))return;
      if(stored)journals.file=stored;
      $("dialog").close();
      changeData(result.events,files.length+"개 파일에서 "+fmt(result.events.length)+"건을 불러왔습니다. 제외한 행 "+result.skipped+"건 · 중복 ID "+result.duplicate+"건");
    } catch(err){
      if(current===$("apply"))$("error").textContent=err instanceof SyntaxError?"JSON 구문을 확인하세요.":err.message;
    } finally {current.disabled=false;}
  };
}
$("dialog").onclose=()=>{$("modal").replaceChildren();};
$("dialog").oncancel=e=>{if(!discardDraft())e.preventDefault();};
$("close").onclick=()=>{if(discardDraft())$("dialog").close();};
$("upload").onclick=upload;
$("reset").onclick=()=>changeData(sample,"");
document.addEventListener("click",e=>{
  const c=e.target.closest("button,[data-event],[data-batch]");
  if(!c)return;
  const d=c.dataset;
  if(revisionUI.click(c))return;
  if(d.go){$("dialog").close();navigate(d.go);}
  else if(d.qualityTab){
    const toggle=qualityTab==="changes"||qualityTab==="revisions"||d.qualityTab==="changes";
    qualityTab=d.qualityTab;page=0;scoreFilter="all";
    if(toggle){
      changeDate="";changeDays=live&&!persistent?Math.min(period,3):period||7;changeFilter="all";render();
    }else redrawList();
  }
  else if(d.scoreFilter){scoreFilter=d.scoreFilter;page=0;redrawList();}
  else if(d.changeFilter){changeFilter=d.changeFilter;page=0;redrawList();}
  else if(c.id==="latestChange"){changeDate="";page=0;draw();}
  else if(d.qualityRule!==undefined)navigate("review",qualityRows[+d.qualityRule]);
  else if(d.batch!==undefined)reviewDetails(queue[+d.batch]);
  else if(c.id==="backup")backupDialog();
  else if(c.id==="goals")goalDialog();
  else if(c.id==="ackDeadlines"){
    acknowledged=new Map(expired.map(({key,due,closed})=>[key,{due,closed}]));
    updateDeadlines();
  }
  else if(c.id==="viewDeadlines" || c.id==="allDeadlines"){
    ruleFocus=null;
    view="review";source=severity=framework=search=priority=scope=disposition="";
    ownerFilter=null;lateOnly=overdueOnly=false;deadlineView=true;page=0;render();window.scrollTo(0,0);
  }
  else if(c.id==="owners"){ownersOpen=!ownersOpen;draw();}
  else if(d.owner!==undefined){ownerFilter=owners[+d.owner].owner;page=0;draw();}
  else if(c.id==="clearOwner"){ownerFilter=null;page=0;draw();}
  else if(c.id==="lateOnly"){lateOnly=deadlineView?false:!lateOnly;deadlineView=false;disposition="";page=0;render();}
  else if(c.id==="overdue"){ruleFocus=null;overdueOnly=!overdueOnly;deadlineView=lateOnly=false;ownerFilter=null;priority=scope=disposition=search="";page=0;render();}
  else if(d.state!==undefined){disposition=disposition===d.state?"":d.state;page=0;draw();}
  else if(d.priority!==undefined){priority=priority===d.priority?"":d.priority;page=0;draw();}
  else if(d.clearReview!==undefined){ruleFocus=null;source=framework=severity=priority=scope=search=disposition="";deadlineView=overdueOnly=lateOnly=false;ownerFilter=null;ageHours=24;period=7;page=0;render();}
  else if(d.fw){framework=d.fw;navigate("alerts");}
  else if(d.status){status=d.status;navigate("ioc");}
  else if(d.event!==undefined)details(visible[+d.event]);
  else if(d.source!==undefined){ruleFocus=null;source=d.source;page=0;render();}
  else if(d.page){page+=Number(d.page);redrawList();}
});
$("content").onchange=e=>{
  if(e.target.id==="changeDate"){changeDate=e.target.value;page=0;draw();}
  if(e.target.id==="changeDays"){changeDays=Number(e.target.value);page=0;draw();}
  if(e.target.id==="hours"){ageHours=Number(e.target.value);page=0;draw();}
  if(e.target.id==="scope"){scope=e.target.value;page=0;draw();}
};
$("filters").onchange=e=>{
  if(view==="months")return;
  const {id,value}=e.target;
  if(id==="search")return;
  if(id==="period")period=Number(value);
  if(id==="framework")framework=value;
  if(id==="severity")severity=value;
  if(id==="status")status=value;
  if(id==="date"&&/^\d{4}-\d\d-\d\d$/.test(value))date=value;
  page=0;render();
};
$("filters").oninput=e=>{if(e.target.id==="search"){search=e.target.value;page=0;redrawList();}};
window.addEventListener("resize",plot);

function reportDialog(){
  const cutoff=live ? snapshot.updated : events[0].ts;
  const last=daily.date(live ? cutoff-DAY : cutoff);
  const selected=events===sample ? db.date : last;
  const boundary=live?periodEnd()-7*DAY:0;
  const first=live ? persistent?"1970-01-01":daily.date(boundary+DAY) : daily.date(events.at(-1).ts);
  const label=live?"API 조회":events===sample?"예시 경보":"가져온 경보";
  $("modal").innerHTML=`<h2>탐지 보고서</h2>
    <p>${label} · 선택한 날짜가 포함된 한국 시간 기준 달력 기간입니다. 화면 필터는 적용하지 않습니다.</p>
    <div class="flex">${select("reportKind","보고 기간",daily.kinds,"daily")}
    <label class="flex">기준일 <input type="date" id="reportDate" min="${first}" max="${last}" value="${selected}"></label></div>
    <div class="report-layout flex">보고서 종류 ${select("reportLayout","보고서 종류",{detail:"탐지 상세",operations:"운영 성과 요약"},"detail")}</div>
    <p id="periodRange"></p><p id="estimate" role="status"></p>
    <p class="small" id="coverage"></p>
    <label class="flex report-opt" id="ownerOption"><input type="checkbox" id="includeOwners">담당자 이름과 개인별 실적 포함</label>
    <p class="small" id="reportPrivacy">대상과 경보 ID가 포함됩니다. 조사 메모는 제외합니다.</p>
    <button class="primary" id="save">HTML 저장</button>`;
  const input=$("reportDate"),type=$("reportKind"),save=$("save");
  const summaryOnly=()=>$("reportLayout").value==="operations";
  $("reportLayout").onchange=()=>{
    $("ownerOption").hidden=summaryOnly();
    $("reportPrivacy").textContent=summaryOnly()?
      "규칙별 점수, 개선 순위와 처리 실적을 요약합니다. 규칙명과 규칙 ID는 포함하며 대상, 경보 ID, 담당자, 조사 메모와 변경 내용은 제외합니다.":
      "대상과 경보 ID가 포함됩니다. 조사 메모는 제외합니다.";
  };
  let request=0,prepared=null;
  async function prepare(){
    const seq=++request,day=input.value,kind=type.value;
    prepared=null;save.disabled=true;
    $("periodRange").textContent=$("coverage").textContent="";
    if(!day||!input.validity.valid){$("estimate").textContent="조회 범위 내 날짜를 선택하세요.";return;}
    const span=daily.period(day,kind);
    $("periodRange").textContent=span.range+" KST";
    $("estimate").textContent="집계 중…";
    let rows=events,log=book(),prior=null,previousRules=null;
    const prev=daily.previous(span,kind);
    const notes=[];
    if(!live)notes.push("불러온 자료만 집계합니다. 누락된 날짜의 경보 수는 알 수 없습니다.");
    if(span.end>cutoff)notes.push("기간 끝까지 자료가 없어 일부만 집계합니다.");
    try{
      if(live && prev.start<boundary){
        if(persistent){
          const response=await fetch(`./archive/${kind}/${day}/${boundary}/quality`,{cache:"no-store",signal:AbortSignal.timeout(15000)});
          if(!response.ok)throw Error();
          prior=JSON.parse(response.headers.get("X-Previous-Counts")||"null");
          const archived=await response.json();
          previousRules=archived.previousRules;
          rows=events.concat(archived.rows);
          log=await loadHistory("api",rows);
          if(span.start<boundary)notes.push("이전 날짜는 SQLite 보관분입니다. 수집 공백과 보관 정책으로 누락이 있을 수 있습니다.");
        }else if(span.start<boundary)notes.push("기간 일부만 집계합니다. API 화면에서 조회한 최근 UTC 7일 이전은 제외됩니다.");
      }else if(span.end<=cutoff && (live || events.at(-1).ts<=prev.start))prior=daily.totals(events,prev.start,prev.end);
      if(seq!==request || save!==$("save") || !$("dialog").open)return;
      const summary=daily.summarize(rows,day,kind);
      const asOf=live?cutoff:events===sample?events[0].ts:Date.now();
      const metrics=log.performance(summary.rows,asOf,goals);
      const batches=triage.group(summary.rows,db);
      $("estimate").textContent=`전체 탐지 ${fmt(summary.rows.length)}건 · 고위험 ${fmt(summary.urgent.length)}건 · 검토 항목 ${fmt(batches.length)}개 · 기한 초과 ${fmt(metrics.late)}건`;
      const coverage=notes.join(" ");
      $("coverage").textContent=coverage;
      prepared={rows,log,coverage,day,kind,span,asOf,prior,previousRules};
      save.disabled=false;
    }catch{
      if(seq===request && save===$("save"))$("estimate").textContent="보고서 자료를 불러오지 못했습니다. 연결과 조회 시각을 확인한 후 다시 여세요.";
    }
  }
  input.oninput=type.onchange=prepare;
  save.onclick=()=>{
    if(!prepared)return;
    if(live && $("report").disabled){$("estimate").textContent="연결 상태를 확인한 뒤 다시 시도하세요.";return;}
    const {rows,log,coverage,day,kind,span,asOf,prior,previousRules}=prepared;
    const sources=live?snapshot.sources:[...new Set(events.map(e=>e.source))];
    const operationsOnly=summaryOnly();
    const text=daily.html(rows,db,day,{label,sources,log,coverage,kind,asOf,prior,previousRules,limits:goals,
      operationsOnly,assessments:operationsOnly?revisionUI.assessments():null,showOwners:!operationsOnly&&$("includeOwners").checked});
    const name=daily.filename(span,kind,events===sample,operationsOnly);
    downloadFile(text,"text/html",name);
    $("dialog").close();
  };
  $("dialog").showModal();
  prepare();
}
$("report").onclick=reportDialog;

async function sync(){
  const notice=$("notice");
  notice.hidden=false;
  try{
    const r=await fetch("./snapshot",{cache:"no-store",signal:AbortSignal.timeout(8000)});
    if(!r.ok)throw Error();
    const data=await r.json();
    if(!data.updated){
      notice.textContent=data.error||"첫 조회를 기다리고 있습니다.";
      notice.classList.toggle("warning",!!data.error);
      return;
    }
    const stale=Date.now()-data.updated>(data.interval+90)*1000;
    notice.textContent=[data.error?"조회 실패 · 이전 결과 유지 · "+data.error:stale?"갱신 지연":"",
      "마지막 조회 "+time(data.updated)+" UTC",data.interval+"초 간격",data.report].filter(Boolean).join("　·　");
    notice.classList.toggle("warning",!!data.error||stale);
    $("report").disabled=!!data.error||stale;
    monthlyUI.updateDownload();
    if(snapshot?.updated===data.updated || $("dialog").open)return;
    if(persistent){
      const [stored,settings]=await Promise.all([loadHistory("api",[...data.events,...data.past]),fetchGoals()]);
      if($("dialog").open)return;
      useGoals(settings);
      journals.api=stored;
    }
    const first=!snapshot;
    snapshot=data;
    events=data.events;
    if(!persistent)book().index(events);
    if(first)render();
    else {
      const active=document.activeElement;
      const pos=active?.id==="search"?[active.selectionStart,active.selectionEnd]:null;
      render();
      if(pos&&$("search")){$("search").focus({preventScroll:true});$("search").setSelectionRange(...pos);}
    }
  }catch{
    notice.classList.add("warning");
    notice.textContent=snapshot?"로컬 연결이 끊겼습니다. 마지막 조회 "+time(snapshot.updated)+" UTC":"로컬 연결을 확인하세요.";
    $("report").disabled=true;
    monthlyUI.updateDownload();
  }finally{setTimeout(sync,5000);}
}
if(live){
  $("heading").textContent="통합 탐지 현황";
  $("mode").textContent="API 조회";
  $("notice").textContent="경보를 조회하고 있습니다.";
  $("upload").hidden=true;
  $("report").disabled=true;
  sync();
}else if(persistent){
  $("upload").disabled=$("report").disabled=true;
  Promise.all([loadHistory("example",sample),fetchGoals()]).then(([log,settings])=>{
    useGoals(settings);
    journals.example=log;
    $("upload").disabled=$("report").disabled=false;
    render();
  }).catch(()=>{
    $("notice").hidden=false;
    $("notice").textContent="SQLite 이력 조회 실패 · 로컬 서버를 확인한 뒤 새로고침하세요.";
  });
}else{
  try{
    const saved=localStorage.getItem(savedGoalsKey);
    if(saved)goals=journal.validateTargets(JSON.parse(saved));
  }catch{/* Storage can be unavailable for standalone files. */}
  render();
}
if(!live)setInterval(()=>{
  if(events===sample || $("dialog").open)return;
  if(view==="review" && !$("content").contains(document.activeElement))draw();
  else updateDeadlines();
},60000);
