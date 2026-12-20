"use strict";
const monthlyUI=(()=>{
  const {keys,metrics}=monthly;
  let last="",count=6,platform="",metric="score",request=0,loaded=null,exercise=null;
  const saved=new Map();
  const maxMonth=()=>daily.date(live?snapshot.updated:events===sample?Date.parse(db.date):events[0].ts).slice(0,7);
  const key=mode=>"weagentic.monthly.v1."+mode;
  const fmtValue=(k,v)=>v==null?"—":Number(v.toFixed(1))+metrics[k].unit;
  const threshold=(k,targets)=>fmtValue(k,targets[k])+(metrics[k].lower?" 이하":" 이상");
  const label=()=>events===sample?"월별 실습용 가상 자료":live?"API 조회":"가져온 경보";
  const ranges=()=>monthly.periods(last||maxMonth(),count);
  const caption=()=>`${label()} · ${platform||"플랫폼 전체"} · ${ranges()[0].first.slice(0,7)} – ${last||maxMonth()} · KST`;
  function reset(){last=platform="";loaded=null;request++;}
  function controls(){
    const options=live?snapshot.sources:events===sample?platforms:[...new Set(events.map(e=>e.source))];
    $("mode").textContent=label()+(persistent?" · SQLite":"");
    $("subtitle").textContent="월별 실적과 목표 달성률 · 한국 시각 기준";
    $("filters").innerHTML=`<div class="actions">
      ${select("monthPlatform","월별 플랫폼",{"":"플랫폼 전체",...Object.fromEntries(options.map(k=>[k,k]))},platform)}
      ${select("monthCount","월별 기간",{3:"3개월",6:"6개월",12:"12개월"},count,"calendar")}
      <label class="flex">기준 월 <input id="monthEnd" type="month" min="1971-01" max="${maxMonth()}" value="${last||maxMonth()}"></label></div>
      <div class="flex"><button id="monthGoals" class="secondary" disabled>운영 목표 설정</button>
      <button id="saveMonths" class="primary" disabled>월별 성과 저장</button></div>`;
    $("monthCount").onchange=e=>{count=Number(e.target.value);render();};
    $("monthPlatform").onchange=e=>{platform=e.target.value;render();};
    $("monthEnd").onchange=e=>{
      const value=e.target.value;
      if(!value){last="";render();return;}
      if(!e.target.reportValidity()||!/^\d{4}-\d\d$/.test(value)||value>maxMonth())return;
      last=value;render();
    };
    $("monthGoals").onclick=edit;
    $("saveMonths").onclick=download;
  }
  async function read(url){
    const res=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(30000)});
    if(!res.ok)throw Error();
    return res.json();
  }
  function localGoals(mode){
    if(!saved.has(mode)){
      let limits=monthly.defaults;
      try{
        const text=localStorage.getItem(key(mode));
        if(text)limits=monthly.validate(JSON.parse(text));
      }catch{/* Storage may be disabled on file URLs. */}
      saved.set(mode,{revision:0,limits});
    }
    return saved.get(mode);
  }
  function localData(){
    if(events===sample){
      if(!exercise)exercise=monthly.exampleRange(maxMonth());
      return exercise;
    }
    return {events,log:book(),first:live?periodEnd()-7*DAY:events.at(-1).ts,
      until:live?snapshot.updated:events[0].ts+1,file:!live};
  }
  async function series(){
    if(live&&persistent)return read(`./months/${snapshot.updated}/${last||maxMonth()}/${count}/${platform||"all"}`);
    const {events:rows,log,...range}=localData();
    return monthly.collect(ranges(),rows,log,{...range,source:platform,limits:goals});
  }
  async function effects(entries){
    if(live&&persistent)return read(`./effects/${snapshot.updated}/${entries.length}`);
    const {events:rows,log,...range}=localData();
    const buckets=new Map();
    for(const e of rows){
      const month=daily.date(e.ts).slice(0,7);
      if(!buckets.has(month))buckets.set(month,[]);
      buckets.get(month).push(e);
    }
    return improvements.effects(entries,(spans,source)=>monthly.collectByMonth(spans,
      span=>buckets.get(span.first.slice(0,7))||[],log,{...range,source,limits:goals}));
  }
  async function drivers({month,metric,goal,value,row}){
    if(live&&persistent){
      const result=await read(`./drivers/${snapshot.updated}/${month}/${platform||"all"}/${metric}`);
      if(result.goal!==goal||result.value!==value||result.base!==row.bases[metric])throw Error();
      return result.drivers;
    }
    const span=daily.period(month+"-01","monthly");
    const data=events===sample?exercise:{events,log:book()};
    const rows=data.events.filter(e=>e.ts>=span.start&&e.ts<span.end&&(!platform||platform===e.source));
    return improvements.drivers(row,rows,data.log,goals,metric,goal);
  }
  async function show(){
    const id=++request,mode=modeKey();
    const selection=loaded?.selection,expanded=loaded?.expanded;
    loaded=null;
    controls();
    $("content").innerHTML='<div class="card" role="status">월별 실적을 집계하고 있습니다.</div>';
    try{
      const [rows,settings,actions]=await Promise.all([series(),persistent?read("./monthly-goals/"+mode):localGoals(mode),
        improvementUI.load(mode,read)]);
      if(id!==request||view!=="months")return;
      monthly.validate(settings.limits);
      loaded={rows,settings,mode,actions,selection,expanded};
      $("monthGoals").disabled=false;
      updateDownload();
      paint();
    }catch{
      if(id===request&&view==="months")$("content").innerHTML='<div class="card" role="alert">월별 자료를 불러오지 못했습니다. <button class="link" id="reloadMonths">다시 조회</button></div>';
      if(id===request&&$("reloadMonths"))$("reloadMonths").onclick=show;
    }
  }
  function bars(months,targets){
    const k=metric;
    const columns=months.map(row=>{
      const v=row.values[k],status=row.result[k];
      const tone=status===null?"held":status?"pass":"miss";
      return `<div class="month-col ${tone}" title="${row.month} · ${monthly.states[row.status]} · ${fmtValue(k,v)}">
        <span>${fmtValue(k,v)}</span><div><i style="height:${v??0}%"></i></div><small>${row.month.slice(2).replace("-",".")}</small></div>`;
    }).join("");
    return `<div class="month-scroll"><div class="month-chart" style="--width:${months.length*58}px">
      <div class="goal-line" style="bottom:calc(26px + ${targets[k]*1.38}px)"></div>${columns}</div></div>`;
  }
  function cell(r,k,targets,interactive){
    const value=fmtValue(k,r.values[k]),status=r.result[k],delta=r.delta[k];
    const base=k==="score"?r.scored+" / "+r.observed+"개":k==="closure"?r.closed+" / "+r.total:
      k==="sla"?r.met+" / "+r.timed:k==="fp"?r.fp+" / "+r.closed:r.repeat+" / "+r.total;
    const detail=delta==null?"":k==="score"?
      `공통 ${r.common.count}개 · ${delta>0?"+":""}${Number(delta.toFixed(1))}점`:quality.pointLabel(delta);
    const state=status===null?"평가 보류":status?"달성":"미달";
    const amount=interactive&&status===false?
      `<button class="miss" data-miss="${k}" data-month="${r.month}" aria-label="${r.month} ${metrics[k].label} ${value} 미달 분석">${value}</button>`:
      `<b title="${state}" class="${status===null?"held":status?"pass":"miss"}">${value}</b>`;
    return `<td data-label="${metrics[k].label} · ${threshold(k,targets)}">${amount}
      <small>${r.total?base:""}</small><small>${detail}</small></td>`;
  }
  function panel(interactive){
    const targets=loaded.settings.limits;
    const {months,met,total}=monthly.assess(loaded.rows,targets);
    const evaluated=months.filter(r=>r.eligible);
    const latest=evaluated.at(-1);
    const metricsList=keys.map(k=>`<button data-month-key="${k}" aria-pressed="${metric===k}">${metrics[k].label}</button>`).join("");
    const goalLabels=keys.map(k=>`<th>${metrics[k].label}<small>${threshold(k,targets)}</small></th>`).join("");
    const rows=[...months].reverse().map(r=>`<tr><th>${r.month}<small>${monthly.states[r.status]}</small></th>
      <td data-label="경보">${!r.total&&["gap","empty"].includes(r.status)?"—":fmt(r.total)}</td>
      ${keys.map(k=>cell(r,k,targets,interactive)).join("")}
      <td data-label="목표 달성"><b>${quality.percent(r.achieved,r.eligible)}</b><small>${r.eligible?r.achieved+" / "+r.eligible:"평가 보류"}</small></td></tr>`).join("");
    const scope=events===sample?"월별 분석을 위한 별도 가상 자료입니다. 기본 14일 예시와 처리 기록을 공유하지 않습니다.":
      live?persistent?"수집 공백이 있는 달은 평가에서 제외합니다.":"최근 UTC 7일 자료만 표시합니다. 월 전체를 평가하려면 SQLite 저장 모드가 필요합니다.":
      "파일의 최초·최종 경보 사이에 포함된 달만 추정 평가합니다. 중간 수집 공백은 원본에서 확인하세요.";
    return `<div class="months">
      <p class="month-note">${scope}${loaded.unsaved?" 브라우저 저장이 차단되어 목표는 현재 탭에서만 유지됩니다.":""}</p>
      <section class="month-stats">
        <div><span>기간 목표 달성률</span><b>${quality.percent(met,total)}</b><small>달성 ${met} / 평가 ${total}개</small></div>
        <div><span>평가한 달</span><b>${evaluated.length} / ${months.length}</b><small>평가 가능 지표 1개 이상</small></div>
        <div><span>최근 평가월 달성률</span><b>${latest?quality.percent(latest.achieved,latest.eligible):"—"}</b><small>${latest?latest.month+" · "+latest.achieved+" / "+latest.eligible+"개":"평가 자료 부족"}</small></div>
      </section>
      <section class="month-card"><div class="month-title"><h2>${metrics[metric].label} 추세</h2>
      ${interactive?`<div class="month-choice">${metricsList}</div>`:""}</div>
      <div class="month-legend"><b>목표 ${threshold(metric,targets)}</b><span class="pass">● 달성</span><span class="miss">● 미달</span><span class="held">● 보류</span></div>
      ${bars(months,targets)}</section>
      ${interactive?'<section class="month-card" id="improvementPanel"></section>':improvementUI.summary(months)}
      <section class="month-card"><h2>월별 실적과 전월 대비 변화</h2><div class="month-scroll">
      <table><thead><tr><th>기준 월</th><th>경보</th>${goalLabels}<th>목표 달성</th></tr></thead><tbody>${rows}</tbody></table></div></section>
      <div class="month-method"><p>기간 달성률은 월별로 달성한 지표 수를 전체 평가 지표 수로 나눕니다. 진행 중이거나 수집 범위가 부족한 달은 보류합니다. 평가에는 현재 목표와 판정을 사용합니다.</p>
      <p>운영 품질은 채점 규칙 3개 이상, 비율은 분모 5건 이상부터 평가합니다. 목표 달성 여부는 반올림 전에 판정합니다. 품질 아래 숫자는 채점 규칙 / 경보 발생 규칙입니다. 전월과 공통으로 채점된 규칙이 3개 이상일 때 그 규칙들의 평균 점수 차이를 표시합니다. 나머지 변화는 %p 단위입니다.</p></div>
    </div>`;
  }
  function paint(){
    $("content").innerHTML=panel(true);
    improvementUI.mount(loaded,platform,drivers,effects);
    for(const b of $("content").querySelectorAll("[data-month-key]"))b.onclick=()=>{metric=b.dataset.monthKey;paint();};
  }
  function updateDownload(){
    if($("saveMonths"))$("saveMonths").disabled=!loaded||live&&$("report").disabled;
  }
  function download(){
    if(!loaded||live&&$("report").disabled)return;
    const title=esc(caption());
    const html=`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
      <title>월별 운영 성과 · ${title}</title><style>*{box-sizing:border-box}body{max-width:1120px;margin:auto;padding:20px;background:#f5f6fb;color:#171e37;font:14px/1.5 sans-serif}h1{font-size:24px}
      ${ $("monthStyle").textContent }</style></head><body><h1>월별 운영 성과</h1><p>${title}</p>${panel(false)}</body></html>`;
    downloadFile(html,"text/html","performance-"+(last||maxMonth())+"-"+count+"m.html");
  }
  function edit(){
    if(!loaded)return;
    const state=loaded;
    const inputs=keys.map(k=>`<label>${metrics[k].label} · ${metrics[k].unit} ${metrics[k].lower?"이하":"이상"}
      <input id="monthly-${k}" type="number" min="0" max="100" step="1" required value="${state.settings.limits[k]}"></label>`);
    $("modal").innerHTML=`<h2>월별 운영 목표</h2><p>${label()} · 과거 월에도 변경한 기준을 적용합니다. 플랫폼 전체에 공통으로 적용하며 처리 기한은 바뀌지 않습니다.</p>
      <form id="monthlyForm" class="work-editor"><div class="edit-fields">${inputs.join("")}</div>
      <div class="item"><button class="link" type="button" id="monthDefaults">기본값 불러오기</button><button class="primary" id="applyMonthly">적용</button></div>
      <p id="monthlyResult" role="status">${persistent?"현재 출처의 SQLite에 저장합니다.":"이 브라우저에 목표값만 저장합니다."}</p></form>`;
    const form=$("monthlyForm");
    form.oninput=()=>{form.dataset.draft="true";};
    const fill=values=>{for(const k of keys)$("monthly-"+k).value=values[k];};
    $("monthDefaults").onclick=()=>{fill(monthly.defaults);form.dataset.draft="true";};
    form.onsubmit=async e=>{
      e.preventDefault();
      if(writing)return;
      const limits=monthly.validate(Object.fromEntries(keys.map(k=>[k,$("monthly-"+k).valueAsNumber])));
      writing=true;
      const fields=[...form.elements];fields.forEach(f=>f.disabled=true);
      try{
        if(persistent){
          const url="./monthly-goals/"+state.mode;
          const res=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({limits,revision:state.settings.revision}),signal:AbortSignal.timeout(12000)});
          if(res.status===409){
            state.settings=await read(url);fill(state.settings.limits);paint();
            $("monthlyResult").textContent="다른 탭의 최신 목표를 불러왔습니다. 확인 후 다시 적용하세요.";return;
          }
          if(!res.ok)throw Error();
          state.settings=await res.json();
        }else{
          state.settings={revision:0,limits};saved.set(state.mode,state.settings);
          try{localStorage.setItem(key(state.mode),JSON.stringify(limits));state.unsaved=false;}
          catch{state.unsaved=true;}
        }
        delete form.dataset.draft;
        $("dialog").close();paint();
      }catch{$("monthlyResult").textContent="목표 저장을 확인하지 못했습니다. 연결을 확인하세요.";}
      finally{writing=false;fields.forEach(f=>f.disabled=false);}
    };
    $("dialog").showModal();
  }
  setInterval(()=>{
    if(view==="months"&&loaded&&!$("dialog").open&&loaded.day!==daily.date(Date.now()))paint();
  },60000);
  return {show,reset,updateDownload};
})();
