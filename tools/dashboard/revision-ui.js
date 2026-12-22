"use strict";
const revisionUI=(()=>{
  const books=new Map();
  let filter="all";
  function current(){
    const mode=modeKey();
    if(!books.has(mode))books.set(mode,{mode,entries:[],results:[],ack:new Map(),dirty:false,request:0});
    return books.get(mode);
  }
  function notice(state){
    const el=$("qualityNotice");
    const {unseen}=revisions.notifications(state.results,state.ack);
    el.hidden=!unseen.length&&!state.error;
    el.innerHTML=state.error?'변경 이력 조회 실패 <button id="retryRevisions">다시 조회</button>':
      unseen.length?`<b>${state.mode==="example"?"예시 · ":""}규칙 품질 저하 신호 · 미확인 ${unseen.length}건</b>
        <div class="flex"><button id="viewSignals">평가 결과 보기</button><button id="ackSignals">알림 확인</button></div>`:"";
  }
  function local(state){
    const first=live?periodEnd()-7*DAY:Date.parse(day(events.at(-1).ts));
    const until=live?snapshot.updated:events[0].ts+1;
    state.results=state.entries.length?revisions.local(state.entries,events,book(),first,until):[];
  }
  function invalidate(){current().loaded=null;}
  async function refresh(){
    const state=current();
    if(state.loaded===events){notice(state);return;}
    state.loaded=events;
    state.error=false;
    if(!persistent){local(state);notice(state);return;}
    const request=++state.request;
    state.loading=true;
    notice(state);
    try{
      const response=await fetch("./revisions/"+state.mode,{cache:"no-store",signal:AbortSignal.timeout(15000)});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(request!==state.request||current()!==state)return;
      state.entries=revisions.validate(data.entries);
      if(live)state.results=data.results;
      else local(state);
    }catch{
      if(request===state.request)state.error=true;
    }finally{
      if(request===state.request){
        state.loading=false;
        if(current()===state){
          notice(state);
          if(view==="quality"&&qualityTab==="revisions")redrawList();
        }else state.loaded=null;
      }
    }
  }
  async function commit(state,entries){
    const next=revisions.extension(state.entries,entries);
    const body=revisions.encode(state.mode,next);
    if(new Blob([body]).size>20_000_000)throw Error("변경 이력 파일은 20 MB까지 지원합니다.");
    if(persistent){
      const response=await fetch("./revisions/"+state.mode,{method:"POST",body,headers:{"Content-Type":"application/json"},
        signal:AbortSignal.timeout(15000)}).catch(()=>null);
      if(response?.status===409){
        invalidate();await refresh();
        throw Error("다른 기록과 충돌해 최신 이력을 불러왔습니다. 내용을 확인한 뒤 다시 시도하세요.");
      }
      if(!response?.ok)throw Error("저장을 확인하지 못했습니다. 변경 이력을 다시 조회하세요.");
    }
    state.entries=next;
    state.dirty=!persistent;
    invalidate();
    await refresh();
  }
  function open(onlySignals=false){
    filter=onlySignals?"up":"all";
    view="quality";qualityTab="revisions";page=0;search="";
    ruleFocus=null;
    render();window.scrollTo(0,0);
  }
  function dialog(title,body,submit,prepare){
    const state=current();
    $("modal").innerHTML=`<h2>${title}</h2><form id="revisionForm" class="work-editor">${body}
      <p class="small">${persistent?"SQLite에 저장합니다.":"이 탭에만 저장합니다. 닫기 전에 변경 이력 JSON을 백업하세요."} SIEM 설정은 변경되지 않습니다.</p>
      <button class="primary" id="saveRevision">${submit}</button><p id="revisionError" role="alert"></p></form>`;
    const form=$("revisionForm");
    form.oninput=()=>{form.dataset.draft="true";};
    form.onsubmit=async event=>{
      event.preventDefault();
      if(writing)return;
      writing=true;
      const inputs=[...form.querySelectorAll("button,input,select,textarea")];
      inputs.forEach(el=>el.disabled=true);
      try{
        const next=await prepare(state);
        await commit(state,next);
        delete form.dataset.draft;
        $("dialog").close();
        open();
      }catch(err){
        $("revisionError").textContent=err instanceof SyntaxError?"JSON 파일을 확인하세요.":err.message;
      }finally{
        inputs.forEach(el=>el.disabled=false);
        writing=false;
      }
    };
    $("dialog").showModal();
  }
  function record(row){
    const state=current();
    if(state.loading||state.error){open();return;}
    const {source,rule,ruleId=""}=row;
    const exercise=events===sample&&sample.some(e=>e.uuid==="repeat-0-0"&&quality.keyOf(e)===row.key);
    const latest=exercise?day(Date.parse(db.date)-8*DAY):day(periodEnd()-1);
    const days=exercise||live&&!persistent?3:7;
    dialog("규칙 변경 기록",`<p class="revision-title">${esc(source)} · ${esc(rule)}<br>${esc(ruleId)}</p>
      ${exercise?"<p>예시 실습용 날짜와 반복 경보 목표를 선택했습니다. 변경 내용을 입력하면 전후 각 3일의 결과를 볼 수 있습니다.</p>":""}
      <div class="edit-fields"><label>변경일 · UTC<input type="date" id="revisionDate" required value="${latest}" max="${day(Math.max(periodEnd()-1,Date.now()))}"></label>
      <label>평가 기간<select id="revisionDays">${[1,3,7,14,30].map(n=>`<option value="${n}" ${n===days?"selected":""}>전후 각 ${n}일</option>`).join("")}</select></label></div>
      <label>개선 목표<select id="revisionGoal"><option value="fp">오탐 비중 감소</option><option value="repeat" ${exercise?"selected":""}>반복 경보 비중 감소</option></select></label>
      <label>변경 내용<textarea required id="revisionNote" rows="3" maxlength="500" placeholder="변경 사유와 작업 번호를 기록하세요."></textarea></label>
      <p>변경일 00시부터 이후 기간으로 봅니다. 두 구간이 모두 끝나면 전체 경보로 평가합니다.</p>`,"기록 저장",
      state=>[...state.entries,{source,rule,ruleId,date:$("revisionDate").value,days:Number($("revisionDays").value),
        objective:$("revisionGoal").value,note:$("revisionNote").value,at:Date.now()}]);
  }
  function restore(){
    dialog("규칙 변경 이력 복원",`<p>같은 출처에서 받은 JSON만 복원합니다. 기존 이력과 다르면 변경하지 않습니다.</p>
      <label>변경 이력 JSON<input type="file" accept=".json" id="revisionFile" required></label>`,"복원",
      async state=>{
        const file=$("revisionFile").files[0];
        if(file.size>20_000_000)throw Error("파일은 20 MB까지 지원합니다.");
        return revisions.parse(JSON.parse(await file.text()),state.mode);
      });
  }
  function cancel(i){
    const e=current().entries[i];
    dialog("변경 기록 취소",`<p class="revision-title">${esc(e.rule)} · ${e.date}<br>${esc(e.note)}</p>
      <p>해당 기록을 평가에서 제외합니다. 원래 내용과 취소 시각은 이력에 남습니다.</p>`,"기록 취소",
      state=>[...state.entries,{cancel:i,at:Date.now()}]);
  }
  const metric=m=>m?quality.percent(m.count,m.base)+`<small>${fmt(m.count)} / ${fmt(m.base)}</small>`:"—";
  function history(){
    const state=current(),all=state.results;
    const categories={all,up:all.filter(r=>r.status==="up"),down:all.filter(r=>r.status==="down"),
      held:all.filter(r=>!["up","down","stable","void"].includes(r.status))};
    const labels={all:"전체",up:"저하 신호",down:"개선 신호",held:"평가 보류"};
    const tabs=Object.entries(categories).map(([name,rows])=>`<button data-revision-filter="${name}" aria-pressed="${name===filter}">${labels[name]} <b>${rows.length}</b></button>`);
    const buttons=`<div class="revision-tools flex"><button class="link" data-quality-tab="rows">규칙 목록으로 돌아가기</button>
      <button class="link" id="retryRevisions">다시 조회</button>
      <button class="secondary" id="backupRevisions" ${!state.entries.length||state.loading?"disabled":""}>JSON 백업</button>
      <button class="secondary" id="restoreRevisions" ${state.loading||state.error?"disabled":""}>이력 복원</button></div>`;
    if(state.loading||state.error)return buttons+`<div class="card">${state.loading?"변경 이력을 확인하고 있습니다.":"변경 이력을 읽지 못했습니다."}</div>`;
    const headings="<th>규칙 / 변경 내역</th><th>변경일 · 목표</th><th>이전</th><th>이후</th><th>평가</th><th>기록 관리</th>";
    return buttons+`<div class="quality-tabs change-tabs">${tabs.join("")}</div>
      <p class="quality-hint">규칙 목록의 ‘변경 기록’에서 등록하세요. 평가에는 화면 필터를 적용하지 않습니다. ${persistent?"SQLite 자동 저장":"현재 탭에만 저장"} · JSON에 변경 내용이 포함됩니다.</p>
      <div class="change-table revision-table">${table("변경 이력과 평가",headings,categories[filter],r=>{
        const e=state.entries[r.i];
        return `<tr class="rule-row"><td>${esc(e.rule)}<small>${esc(e.source)}${e.ruleId?" · "+esc(e.ruleId):""}</small>
          <details><summary>변경 내역</summary><p>${esc(e.note)}</p><small>기록 ${time(e.at)}</small>
          ${r.status==="void"?`<small>취소 ${time(r.canceledAt)}</small>`:`<small>이전 ${day(r.start)} ~ ${day(r.split-1)}<br>이후 ${day(r.split)} ~ ${day(r.end-1)}</small>`}</details></td>
          <td data-label="변경일">${e.date}<small>${revisions.objectives[e.objective]} · 각 ${e.days}일</small></td>
          <td data-label="이전">${metric(r.a)}</td><td data-label="이후">${metric(r.b)}</td>
          <td data-label="평가"><b class="${r.status==="up"?"rise":r.status==="down"?"fall":""}">${revisions.labels[r.status]}</b>
          <small>${quality.pointLabel(r.points??null)}</small></td>
          <td>${r.status==="void"?"—":`<button class="link" data-cancel-revision="${r.i}">기록 취소</button>`}</td></tr>`;
      })}</div>
      <details class="policy"><summary>평가 기준과 보류 사유</summary>
        <p>오탐 비중은 오탐 / 종결, 반복 경보 비중은 추가 경보 / 전체 경보입니다. 양쪽 분모가 각각 5건 이상일 때 평가합니다. 차이가 20%p 이상이고 비중이 높은 쪽에 오탐이 나온 묶음 또는 추가 경보가 3개 이상이면 상승은 저하 신호, 하락은 개선 신호입니다.</p>
        <p>평가 기간이 끝나지 않았거나 자료가 부족하면 보류합니다. 같은 규칙의 다른 변경이 기간에 포함돼도 평가를 보류합니다. 두 구간 모두 현재 판정 기준입니다. 변경의 영향을 판단할 때는 수집 범위와 원본 로그도 확인하세요.</p></details>`;
  }
  function click(button){
    const state=current(),d=button.dataset;
    if(button.id==="openRevisions")open();
    else if(button.id==="viewSignals")open(true);
    else if(button.id==="ackSignals"){state.ack=revisions.notifications(state.results,state.ack).current;notice(state);}
    else if(button.id==="retryRevisions"){invalidate();draw();}
    else if(button.id==="backupRevisions"){
      downloadFile(revisions.encode(state.mode,state.entries),"application/json","changes-"+state.mode+"-"+Date.now()+".json");
      state.dirty=false;
    }else if(button.id==="restoreRevisions")restore();
    else if(d.revisionFilter){filter=d.revisionFilter;page=0;redrawList();}
    else if(d.cancelRevision!==undefined)cancel(+d.cancelRevision);
    else if(d.recordRevision!==undefined)record(qualityRows[+d.recordRevision]);
    else return false;
    return true;
  }
  function assessments(){
    const state=current();
    if(state.loading||state.error||state.loaded!==events)return null;
    return state.results.map(({split,status})=>({split,status}));
  }
  return {history,refresh,click,invalidate,assessments,dirty:()=>[...books.values()].some(s=>s.dirty)};
})();
