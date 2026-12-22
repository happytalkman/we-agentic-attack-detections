"use strict";
const improvementUI=(()=>{
  const {metrics,keys}=monthly;
  const {guidance,units,key,states}=improvements;
  const books=new Map();
  const title=e=>`${e.month} · ${e.platform||"전체"} · ${metrics[e.metric].label}`;
  const number=n=>Number(n.toFixed(2))||"<0.01";
  const display=e=>`실적 ${Number(e.value.toFixed(2))}${metrics[e.metric].unit} · 목표 ${e.goal}${metrics[e.metric].unit} ${metrics[e.metric].lower?"이하":"이상"}`;
  const unit=k=>k==="score"?"점":"%p";
  const latest=(entries,item)=>entries.findLast(e=>key(e)===key(item));
  const dateNote=e=>e.state==="done"?"완료일 "+improvements.completion(e):e.due?"기한 "+e.due:"기한 미지정";
  function misses(months,platform,targets){
    return [...months].reverse().flatMap(row=>keys.filter(k=>row.result[k]===false).map(metric=>({
      month:row.month,platform,metric,goal:targets[metric],value:row.values[metric],row
    })));
  }
  function summary(months){
    const items=keys.map(k=>{
      const n=months.filter(r=>r.result[k]===false).length;
      return n?`<p><b>${metrics[k].label} · ${n}개월 미달</b>　${guidance[k]}</p>`:"";
    }).join("");
    return items?`<section class="month-card"><h2>목표 미달 지표별 권고</h2>${streakNotice(months,false)}${items}</section>`:"";
  }
  function streakNotice(months,interactive){
    const runs=improvements.streaks(months);
    if(!runs.length)return "";
    const list=runs.map(r=>{
      const text=`${metrics[r.metric].label} · ${r.length}개월 (${r.first} ~ ${r.last})`;
      return interactive?`<button data-miss="${r.metric}" data-month="${r.last}">${text}</button>`:`<span>${text}</span>`;
    });
    return `<div class="streak-notice" role="status"><b>조회 기간 중 연속 미달</b>${list.join("")}</div>`;
  }
  async function load(mode,read){
    if(!persistent){
      if(!books.has(mode))books.set(mode,{mode,entries:[],dirty:false});
      return books.get(mode);
    }
    try{
      return {mode,entries:improvements.parse(await read("./actions/"+mode),mode)};
    }catch{return {mode,entries:[],error:true};}
  }
  async function save(book,entries){
    const next=improvements.extension(book.entries,entries);
    const body=improvements.encode(book.mode,next);
    if(new Blob([body]).size>20_000_000)throw Error("조치 이력은 20 MB까지 저장할 수 있습니다.");
    if(persistent){
      const response=await fetch("./actions/"+book.mode,{method:"POST",body,headers:{"Content-Type":"application/json"},
        signal:AbortSignal.timeout(15000)}).catch(()=>null);
      if(response?.status===409)throw Error("다른 탭에서 변경했습니다. 창을 닫고 월별 성과를 다시 조회하세요.");
      if(!response?.ok)throw Error("저장을 확인하지 못했습니다. 월별 성과를 다시 조회하세요.");
    }
    book.entries=next;
    book.dirty=!persistent;
  }
  function editor(book,item,repaint){
    const past=item?book.entries.filter(e=>key(e)===key(item)).reverse():[];
    const prior=past[0],original=prior||item;
    const timeline=past.map(e=>`<li><b>${states[e.state]} · ${esc(e.owner)} · ${dateNote(e)}</b>
      <small>${time(e.at+9*3600000)} KST</small><p>${esc(e.note)}</p></li>`).join("");
    const firstDay=item?daily.date(daily.period(item.month+"-01","monthly").end):"";
    const previousDone=past.find(e=>e.state==="done");
    const minDay=previousDone?improvements.completion(previousDone):firstDay;
    const formBody=item?`<p>${title(item)}<br>최초 등록 기준 · ${display(original)}</p>
      <label>담당자<input id="actionOwner" maxlength="80" required value="${esc(prior?.owner||"")}"></label>
      <label>상태<select id="actionState"><option value="active">${prior?.state==="done"?"재개":"진행 중"}</option>
      ${prior?.state==="active"?'<option value="done">완료</option>':""}</select></label>
      <label>처리 기한 (선택 · 한국 시각)<input id="actionDue" type="date" min="1970-01-01" max="9998-12-31" value="${prior?.due||""}"></label>
      <label hidden>실제 완료일 (한국 시각)<input id="actionCompleted" type="date" min="${minDay}" max="${daily.date(Date.now())}" value="${daily.date(Date.now())}" required disabled></label>
      <label>조치 내용<textarea id="actionNote" rows="3" maxlength="500" required></textarea></label>`:
      `<p>같은 출처의 JSON을 선택하세요. 현재 이력을 모두 포함하는 백업만 복원합니다.</p>
      <label>조치 이력 파일<input id="actionFile" type="file" accept=".json" required></label>`;
    $("modal").innerHTML=`<h2>${item?"개선 조치 기록":"조치 이력 복원"}</h2><form id="actionForm" class="work-editor">
      ${formBody}<p class="small">${persistent?"SQLite에 저장합니다.":"현재 탭에만 보관합니다. 닫기 전에 조치 이력을 백업하세요."} SIEM 설정과 경보 판정은 변경하지 않습니다.</p>
      <button class="primary" id="saveAction">${item?"기록 추가":"복원"}</button><p id="actionError" role="alert"></p></form>
      ${past.length?`<h3>이전 기록</h3><ol class="action-log">${timeline}</ol>`:""}`;
    const form=$("actionForm");
    if(item)$("actionState").onchange=()=>{
      const done=$("actionState").value==="done";
      $("actionDue").disabled=$("actionDue").parentNode.hidden=done;
      $("actionCompleted").disabled=$("actionCompleted").parentNode.hidden=!done;
    };
    form.oninput=()=>{form.dataset.draft="true";};
    form.onsubmit=async event=>{
      event.preventDefault();
      if(writing)return;
      writing=true;
      const fields=[...form.elements].filter(f=>!f.disabled);
      fields.forEach(f=>f.disabled=true);
      try{
        let entries;
        if(item){
          const {month,platform,metric,goal,value}=original;
          const entry={month,platform,metric,goal,value,owner:$("actionOwner").value,
            state:$("actionState").value,note:$("actionNote").value,at:Date.now()};
          if(entry.state==="done")entry.completed=$("actionCompleted").value;
          else if($("actionDue").value)entry.due=$("actionDue").value;
          entries=[...book.entries,entry];
        }else{
          const file=$("actionFile").files[0];
          if(!file||file.size>20_000_000)throw Error("20 MB 이하의 JSON을 선택하세요.");
          entries=improvements.parse(JSON.parse(await file.text()),book.mode);
        }
        await save(book,entries);
        delete form.dataset.draft;
        $("dialog").close();
        repaint(true);
      }catch(err){
        $("actionError").textContent=err instanceof SyntaxError?"JSON 형식을 확인하세요.":err.message;
      }finally{writing=false;fields.forEach(f=>f.disabled=false);}
    };
    $("dialog").showModal();
    $("dialog").scrollTop=0;
  }
  function effectText(e,r){
    const labels={pending:"관찰 중",missing:"수집 범위 부족",small:"표본 부족",better:"개선",worse:"악화",stable:"변화 없음"};
    const label=labels[r.status];
    if(r.from===undefined)return `${label} · ${r.before} → ${r.after}`;
    const fmt=n=>Number(n.toFixed(2))+metrics[e.metric].unit;
    const delta=r.to-r.from;
    const change=r.status==="stable"?"":` (${delta>0?"+":"−"}${number(Math.abs(delta))}${unit(e.metric)})`;
    return `${label}${change} · ${r.before} ${fmt(r.from)} → ${r.after} ${fmt(r.to)} · 최초 목표 ${e.goal}${metrics[e.metric].unit} ${r.met?"달성":"미달"}`+
      (r.common?` · 공통 규칙 ${r.common}개`:"")+(r.estimated?" · 파일 추정":"");
  }
  function deadline(e){
    if(e.status==="done")return dateNote(e)+(e.due?(improvements.completion(e)>e.due?" · 기한 후 완료":" · 기한 내 완료"):"");
    if(e.status==="late")return "기한 초과 · "+e.due;
    if(e.status==="today")return "오늘 마감 · "+e.due;
    return dateNote(e);
  }
  function history(book,expanded,items){
    if(book.error)return '<p role="alert">조치 이력을 읽지 못했습니다. 월별 성과를 다시 조회하세요.</p>';
    const open=items.filter(e=>e.state==="active").length;
    return `<details class="action-history" ${expanded?"open":""}><summary>조치 이력 · 진행 중 ${open}건 / 전체 ${items.length}건</summary>
      <div class="improvement-title"><small>현재 출처의 모든 월·플랫폼 · ${persistent?"SQLite 저장":"탭에만 보관"} · JSON에는 담당자와 조치 내용이 포함됩니다.</small>
      <div class="flex"><button class="link" id="backupActions" ${items.length?"":"disabled"}>조치 JSON 백업</button>
      <button class="link" id="restoreActions">이력 복원</button></div></div>
      ${open<items.length?"<small>완료일이 속한 달을 제외하고 직전 달과 다음 달을 비교합니다. 현재 판정과 처리 기한을 적용하므로 다른 운영 변화도 결과에 영향을 줄 수 있습니다.</small>":""}
      ${items.map(e=>`<div class="action-row"><div><b>${title(e)}</b><small>${states[e.state]} · ${esc(e.owner)} · 기록 ${daily.date(e.at)}</small>
        <small class="due-${e.status}">${deadline(e)}</small>
        ${e.state==="done"?`<small data-effect="${e.index}">전후 실적 비교 중</small>`:""}</div>
        <button class="link" data-action-id="${e.index}">이력 및 기록</button></div>`).join("")}</details>`;
  }
  async function showEffects(container,state,getEffects){
    const nodes=container.querySelectorAll("[data-effect]");
    if(!nodes.length)return;
    const entries=state.actions.entries;
    const date=daily.date(Date.now());
    if(state.comparison?.entries!==entries||state.comparison.date!==date){
      state.comparison={entries,date,promise:getEffects(entries)};
    }
    const comparison=state.comparison;
    try{
      const results=new Map((await comparison.promise).map(r=>[r.index,r]));
      for(const node of nodes){
        const i=+node.dataset.effect,r=results.get(i);
        node.textContent=effectText(entries[i],r);
        node.className=r.status==="better"?"pass":r.status==="worse"?"miss":"";
      }
    }catch{
      if(state.comparison===comparison)state.comparison=null;
      for(const node of nodes)node.textContent="비교 조회 실패 · 월별 성과를 다시 조회하세요.";
    }
  }
  async function explain(item,getDrivers){
    const output=$("driverRows"),k=item.metric;
    try{
      const rows=await getDrivers(item);
      if(!rows.length)throw Error();
      output.innerHTML=rows.map(r=>{
        const reason=k==="score"?`${Number(r.value.toFixed(1))}점`:`${units[k]} ${fmt(r.count)} / ${fmt(r.base)}건`;
        return `<div class="action-row"><div><small>${esc(r.source)}${r.ruleId?" · "+esc(r.ruleId):""}</small>
          <b>${esc(r.rule)}</b></div><div>${reason}<small>미달 기여 ${number(r.impact)}${unit(k)}</small></div></div>`;
      }).join("");
    }catch{output.textContent="분석 자료가 달라졌거나 조회할 수 없습니다. 월별 성과를 다시 조회하세요.";}
  }
  function mount(state,platform,getDrivers,getEffects){
    const container=$("improvementPanel"),book=state.actions;
    const {months}=monthly.assess(state.rows,state.settings.limits);
    const items=misses(months,platform,state.settings.limits);
    function choose(b){
      state.selection=key({month:b.dataset.month,metric:b.dataset.miss,platform});
      paint();
      container.scrollIntoView({block:"start"});
      $("missedGoal").focus({preventScroll:true});
    }
    function paint(expanded=state.expanded){
      const actions=improvements.threads(book.entries);
      const late=actions.filter(e=>e.status==="late").length,today=actions.filter(e=>e.status==="today").length;
      state.day=daily.date(Date.now());
      const selected=items.find(e=>key(e)===state.selection)||items[0];
      const options=items.map((e,i)=>`<option value="${i}" ${selected===e?"selected":""}>${title(e)}</option>`).join("");
      const prior=selected&&latest(book.entries,selected);
      container.innerHTML=`<div class="improvement-title"><h2>목표 미달 분석 · ${items.length}건</h2>
        ${selected?`<select id="missedGoal" aria-label="미달 항목">${options}</select>`:""}</div>
        ${late||today?`<button id="dueNotice">전체 조치 · 기한 초과 ${late}건 · 오늘 마감 ${today}건　이력 보기</button>`:""}
        ${streakNotice(months,true)}
        ${selected?`<div class="action-guide"><b>${display(selected)} · 차이 ${number(Math.abs(selected.value-selected.goal))}${unit(selected.metric)}</b>
        <p>${guidance[selected.metric]}</p></div>
        <div class="improvement-title"><b>우선 확인할 규칙</b>
        ${book.error?"":`<button class="link" id="recordAction">${prior?states[prior.state]+" · 조치 이력 보기":"개선 조치 등록"}</button>`}</div>
        <div id="driverRows" role="status">규칙별 기여도를 집계하고 있습니다.</div>
        <small>미달 방향의 차이에 규칙별 표본 비중을 곱해 상위 3개를 표시합니다. 목표를 초과 달성한 규칙의 상쇄 효과는 제외합니다.</small>`:
        `<p>${months.some(r=>r.eligible)?"평가한 지표가 모두 목표를 달성했습니다.":"평가할 수 있는 월별 지표가 없습니다."}</p>`}
        ${history(book,expanded,actions)}`;
      for(const b of container.querySelectorAll("[data-miss]"))b.onclick=()=>choose(b);
      if(selected){
        $("missedGoal").onchange=e=>{state.selection=key(items[+e.target.value]);paint();$("missedGoal").focus({preventScroll:true});};
        if(!book.error)$("recordAction").onclick=()=>editor(book,selected,paint);
        explain(selected,getDrivers);
      }
      if(book.error)return;
      const details=container.querySelector(".action-history");
      details.ontoggle=()=>{if(details.isConnected)state.expanded=details.open;};
      if($("dueNotice"))$("dueNotice").onclick=()=>{
        details.open=true;
        details.querySelector("summary").focus();
        details.scrollIntoView({block:"start"});
      };
      showEffects(container,state,getEffects);
      container.querySelectorAll("[data-action-id]").forEach(b=>b.onclick=()=>editor(book,book.entries[+b.dataset.actionId],paint));
      $("restoreActions").onclick=()=>editor(book,null,paint);
      $("backupActions").onclick=()=>{
        downloadFile(improvements.encode(book.mode,book.entries),"application/json",`actions-${book.mode}-${Date.now()}.json`);
        book.dirty=false;
      };
    }
    for(const b of $("content").querySelectorAll("[data-miss]"))b.onclick=()=>choose(b);
    paint();
  }
  return {load,mount,summary,dirty:()=>[...books.values()].some(b=>b.dirty)};
})();
