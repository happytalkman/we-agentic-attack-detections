"use strict";
// Shared by the offline dashboard and the local SIEM monitor.
const daily = (() => {
  const review = typeof module !== "undefined" ? require("./triage.js") : triage;
  const work = typeof module !== "undefined" ? require("./journal.js") : journal;
  const ruleset = typeof module !== "undefined" ? require("./quality.js") : quality;
  const dayMs = 86400000, offset = 9 * 3600000;
  const date = ts => new Date(ts + offset).toISOString().slice(0, 10);
  const clock = ts => new Date(ts + offset).toISOString().slice(11, 19);
  const escape = value => String(value).replace(/[&<>"']/g, c =>
    ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[c]);
  const kinds={daily:"일일",weekly:"주간",monthly:"월간"};
  function bounds(day,kind="daily") {
    const start = Date.parse(day + "T00:00:00+09:00");
    if (!Number.isFinite(start) || date(start) !== day || !Object.hasOwn(kinds,kind)) throw Error("보고 기간을 확인하세요.");
    const local=new Date(start+offset);
    if(kind==="weekly"){
      const monday=start-(local.getUTCDay()+6)%7*dayMs;
      return [monday,monday+7*dayMs];
    }
    if(kind==="monthly"){
      local.setUTCDate(1);
      const first=local.getTime()-offset;
      local.setUTCMonth(local.getUTCMonth()+1);
      return [first,local.getTime()-offset];
    }
    return [start, start + dayMs];
  }
  function period(day,kind="daily"){
    const [start,end]=bounds(day,kind);
    const first=date(start), last=date(end-1);
    return {start,end,first,last,title:kinds[kind]+" 탐지 보고서",
      range:first===last?first+" 00:00 – 24:00":first+" – "+last,
      file:kind+"-"+(kind==="monthly"?first.slice(0,7):first)+".html"};
  }
  function filename(span,kind,demo=false,operationsOnly=false){
    return (demo?"example-":"")+(operationsOnly?"operations-":"")+
      (demo&&kind==="daily"?span.first+".html":span.file);
  }
  function previous(span,kind){
    return period(date(span.start-1),kind);
  }
  function totals(events,start,end){
    let total=0,high=0;
    for(const e of events){
      if(e.ts<start || e.ts>=end)continue;
      total++;
      if(e.severity==="critical" || e.severity==="high")high++;
    }
    return {total,high};
  }
  function delta(value,base){
    if(value===base)return "변동 없음";
    const difference=value-base;
    const count=Math.abs(difference).toLocaleString("ko-KR")+"건";
    const text=count+(difference>0?" 증가":" 감소");
    return base?text+" ("+(difference>0?"+":"")+(100*difference/base).toFixed(1)+"%)":text+" (이전 0건)";
  }
  function comparison(current,prior){
    if(!prior)return "이전 기간과 비교할 자료가 부족합니다.";
    return `전체 ${prior.total}건 → ${current.total}건 · ${delta(current.total,prior.total)}　|　고위험 ${prior.high}건 → ${current.high}건 · ${delta(current.high,prior.high)}`;
  }
  function countBy(values) {
    const counts = new Map();
    for (const k of values) counts.set(k, (counts.get(k) || 0) + 1);
    return [...counts].sort((a,b) => b[1]-a[1]);
  }
  function summarize(events, day, kind="daily") {
    const [start, end] = bounds(day,kind);
    const rows = events.filter(e => e.ts >= start && e.ts < end);
    const urgent = rows.filter(e => ["critical", "high"].includes(e.severity))
      .sort((a,b) => (b.severity==="critical") - (a.severity==="critical") || b.ts-a.ts);
    return {rows, urgent, entities:new Set(rows.filter(e=>e.entity!=="—").map(e=>e.entity)).size,
      frameworks:countBy(rows.flatMap(e=>e.fw)), rules:countBy(rows.map(e=>e.rule)),
      severity:new Map(countBy(rows.map(e=>e.severity)))};
  }
  function html(events, db, day, {label, sources, generated=Date.now(), log=null,kind="daily",
      limits=work.targets,asOf=generated,showOwners=false,coverage="",prior=null,previousRules=null,
      operationsOnly=false,assessments=null}) {
    const span=period(day,kind);
    const {rows, urgent, entities, frameworks, rules, severity} = summarize(events,day,kind);
    const queue = operationsOnly?[]:review.group(rows, db);
    const title=operationsOnly?kinds[kind]+" 운영 성과 보고서":span.title;
    const q=ruleset.analyze(rows,db,log,sources);
    const name=r=>r.source+" · "+r.rule+(r.source==="Elastic"?" · "+(r.ruleId||"ID 없음"):"");
    const prev=prior?previous(span,kind):null;
    const earlier=prev?(previousRules??ruleset.analyze(events.filter(e=>e.ts>=prev.start&&e.ts<prev.end),db,log,sources).rows):null;
    const scores=ruleset.scoreSummary(q.rows,earlier);
    const performance=log?.performance(rows,asOf,limits);
    const {percent,scoreLabel}=ruleset;
    function scoreOverview(){
      const change=scores.common?`두 기간 공통 ${scores.common}개 규칙 평균　${scoreLabel(scores.previous)} → ${scoreLabel(scores.current)}`:
        prev?"양쪽 기간 모두 채점된 규칙이 없어 점수 비교를 보류했습니다.":"이전 기간 자료가 부족해 점수 비교를 보류했습니다.";
      return `<p>규칙 평균 ${scoreLabel(scores.average)}　·　채점 ${scores.count}개　·　보류 ${scores.held}개</p>
        <p>${change}</p>`;
    }
    function priorities(){
      return q.candidates.slice(0,5).map(r=>`<article class="priority"><b>${r.rank}위　${escape(name(r))}</b>
        <div>검토 대상 ${r.impact}건 · ${r.actions.join(" · ")} · ${r.hold?"채점 보류 ("+r.hold+")":scoreLabel(r.score)}</div>
        <p>경보 ${r.total}건 중 반복 ${r.repeats}건　·　종결 ${r.closed}건 중 오탐 ${r.fp}건 (오탐 포함 ${r.fpGroups}개 묶음)</p></article>`).join("")||
        "<p>현재 자료에서 개선 기준을 충족한 규칙이 없습니다.</p>";
    }
    function operations(){
      const stats=[
        ["전체 경보",rows.length.toLocaleString("ko-KR"),"고위험 "+urgent.length+"건"],
        ["종결률",log?percent(q.closed,rows.length):"—",log?"종결 "+q.closed+"건":"처리 기록 미연결"],
        ["완료 건 준수율",log?work.rate(performance):"—",log?"목표 이내 "+performance.met+" / "+performance.timed+"건":"처리 기록 미연결"],
        ["기한 초과",log?performance.late+"건":"—",log?"미종결 "+(rows.length-q.closed)+"건":"처리 기록 미연결"]
      ];
      const platformRows=sources.map(source=>{
        const list=q.rows.filter(r=>r.source===source);
        const sum=key=>list.reduce((total,r)=>total+r[key],0);
        const total=sum("total"),closed=sum("closed"),evaluated=ruleset.scoreSummary(list);
        return `<tr><td>${escape(source)}</td><td data-label="경보">${total}</td><td data-label="종결률">${log?percent(closed,total):"—"}</td>
          <td data-label="오탐 비중">${percent(sum("fp"),closed)}</td><td data-label="반복 비중">${percent(sum("repeats"),total)}</td>
          <td data-label="평균 점수 · 채점 / 발생">${scoreLabel(evaluated.average)}<br>${evaluated.count} / ${list.length}개</td></tr>`;
      }).join("");
      const related=assessments?.filter(r=>r.split>=span.start&&r.split<span.end&&r.status!=="void");
      const count=status=>related.filter(r=>r.status===status).length;
      const revisionText=related?`변경 ${related.length}건　·　개선 신호 ${count("down")}건　·　저하 신호 ${count("up")}건　·　큰 변화 없음 ${count("stable")}건　·　보류 ${related.length-count("up")-count("down")-count("stable")}건`:
        "규칙 변경 이력이 연결되지 않아 평가 결과를 표시하지 않습니다.";
      const impact=q.candidates.reduce((n,r)=>n+r.impact,0);
      const lowScores=q.scores.filter(r=>r.score!==null).slice(0,5).map(r=>`<div class="score-line">
        <span>${escape(name(r))}<small>완료 묶음 ${r.doneGroups}개 / 종결 ${r.closed}건</small></span>
        <i><i style="width:${r.score}%"></i></i><b>${scoreLabel(r.score)}</b></div>`).join("");
      const holds=countBy(q.rows.filter(r=>r.hold).map(r=>r.hold)).map(([reason,n])=>reason+" "+n+"개");
      return `<section class="metrics operations">${stats.map(([label,value,note])=>`<div>${label}<b>${value}</b><small>${note}</small></div>`).join("")}</section>
        <p>${prev?prev.range+" KST 대비　":""}${escape(comparison({total:rows.length,high:urgent.length},prior))}</p>
        ${log?`<p>평균 처리 시간 ${work.duration(performance.average)}　·　오탐 ${q.fp}건　·　반복 경보 ${q.repeats}건</p>`:""}
        <section class="score-overview"><h2>규칙 운영 품질</h2>${scoreOverview()}</section>
        <h2>플랫폼별 운영 지표</h2>
        <table class="platform-results"><thead><tr><th>플랫폼</th><th>경보</th><th>종결률</th><th>오탐 비중</th><th>반복 비중</th><th>평균 점수<br>채점 / 발생</th></tr></thead>
          <tbody>${platformRows}</tbody></table>
        <h2>규칙별 점수 · 낮은 순 최대 5개</h2>
        ${lowScores||"<p>채점할 수 있는 규칙이 없습니다.</p>"}
        ${holds.length?`<p>채점 보류　${holds.join("　·　")}</p>`:""}
        <h2>개선 우선순위 · 후보 ${q.candidates.length}개 · 검토 대상 ${impact}건</h2>
        <p>상위 5개까지 표시합니다. ${ruleset.rankCriteria}</p>${priorities()}
        <h2>기간 중 변경한 규칙 · 현재 평가</h2><p>${revisionText}</p>
        <h2>집계 기준</h2><p>${ruleset.scoreCriteria}</p><p>${ruleset.criteria}</p>
        <p>종결률은 전체 경보 중 처리 완료와 오탐의 비율입니다. 준수율은 완료 시각이 유효한 처리 완료 건만 집계합니다.
        지연 기준 시각은 ${date(asOf)} ${clock(asOf)} KST입니다. 목표 시간은 ${grades.map(([key,label])=>label+" "+limits[key]+"시간").join(", ")}입니다.</p>`;
    }
    function ruleQuality() {
      function changes(){
        const heading="<h2>직전 기간 대비 규칙별 변화</h2>";
        if(!prior)return heading+"<p>두 기간을 모두 확인할 수 없어 규칙별 비교를 보류했습니다.</p>";
        const result=ruleset.compare(earlier,q.rows);
        const comparable=result.filter(r=>r.points!==null);
        const surges=comparable.filter(r=>r.surge).length;
        const fp=r=>r.fp+"/"+r.closed+" ("+ruleset.percent(r.fp,r.closed)+")";
        const topChanges=comparable.slice(0,5).map(r=>`<article><b>${escape(name(r))}</b> · ${r.status} ${ruleset.pointLabel(r.points)}
          <p>오탐 / 종결　${fp(r.before)} → ${fp(r.after)}　·　경보 ${r.before.total} → ${r.after.total}건　·　반복 ${r.before.repeats} → ${r.after.repeats}건</p></article>`).join("");
        return heading+`<p>${prev.range} KST 대비　·　비교 가능 ${comparable.length}개　·　오탐 급증 ${surges}개　·　표본 부족 또는 한 기간만 발생 ${result.length-comparable.length}개</p>
          ${topChanges?"<p>급증 규칙을 먼저 표시하고 변화 폭이 큰 순으로 최대 5개를 보여줍니다.</p>"+topChanges:""}
          <p>${ruleset.changeCriteria}</p>`;
      }
      const repeatList=q.repeated.slice(0,5).map(r=>[name(r),r.repeats]);
      const ratioList=q.judged.filter(r=>!r.small).slice(0,5).map(r=>[name(r),
        ruleset.percent(r.fp,r.closed)+" ("+r.fp+"/"+r.closed+")"]);
      return `<h2>탐지 품질 · 플랫폼별 규칙</h2>
        <p>규칙 관측률 ${ruleset.percent(q.matched,q.definitions)} (등록 ${q.definitions}개 중 ${q.matched}개)　·　미연결 규칙 ${q.unlinked.length}개　·　반복 경보 ${q.repeats}건</p>
        <p>종결 중 오탐 비중 ${ruleset.percent(q.fp,q.closed)} (종결 ${q.closed}건 중 오탐 ${q.fp}건)</p>
        <p>현재 자료에서 경보가 발생한 등록 규칙을 집계했습니다. 경보가 없는 규칙의 배포 여부는 알 수 없습니다.</p>
        <section class="pair"><div><h2>반복 경보 상위 5개 · 추가 건수</h2>${top(repeatList)}</div>
        <div><h2>오탐 비중 상위 5개 · 오탐 / 종결</h2>${ratioList.length?top(ratioList):"<p>종결 5건 이상인 규칙이 없습니다.</p>"}</div></section>
        <h2>개선 후보 ${q.candidates.length}개 · 최대 5개 표시</h2>${scoreOverview()}${priorities()}
        <p>${ruleset.scoreCriteria}</p><p>${ruleset.rankCriteria}</p><p>${ruleset.criteria}</p>${changes()}`;
    }
    function progress() {
      if (!log) return "";
      const metrics=performance;
      const {counts,average,timed,met,late,byOwner}=metrics;
      const totals=Object.entries(work.labels).map(([k,v])=>v+" "+counts[k]+"건").join("　·　");
      const owners=showOwners && byOwner.length?`<h2>담당자별 실적 · 현재 배정 기준</h2>
        <table><thead><tr><th>담당자</th><th>전체</th><th>지연</th><th>완료</th><th>준수율</th><th>평균 시간</th></tr></thead><tbody>
        ${byOwner.map(o=>`<tr><td>${escape(o.owner||"미지정")}</td><td>${o.total}</td><td>${o.late}</td><td>${o.counts.done}</td><td>${work.rate(o)}</td><td>${work.duration(o.average)}</td></tr>`).join("")}</tbody></table>`:"";
      return `<h2>처리 현황 · 보고서 생성 시점</h2><p>${totals}</p>
        <p>평균 처리 시간 ${work.duration(average)} · 처리 기한 초과 <strong>${late}건</strong> · 완료 건 준수율 ${work.rate(metrics)} (${met}/${timed})</p>
        <p>지연 기준 시각 ${date(asOf)} ${clock(asOf)} KST · 목표 시간은 ${grades.map(([key,name])=>name+" "+limits[key]+"시간").join(", ")}입니다.</p>
        <p>이력이 없는 경보는 미처리로 봅니다. 준수율은 유효한 완료 건 중 탐지부터 마지막 완료까지 목표 시간을 지킨 비율입니다. 오탐은 제외합니다.</p>${owners}`;
    }
    function trend(){
      if(kind==="daily" || !rows.length)return "";
      const days=new Map();
      for(const e of rows){
        const d=date(e.ts);
        if(!days.has(d))days.set(d,{total:0,high:0});
        const bucket=days.get(d);
        bucket.total++;
        if(["critical","high"].includes(e.severity))bucket.high++;
      }
      const maximum=Math.max(...[...days.values()].map(v=>v.total));
      return `<h2>일별 탐지 · 경보가 있는 날짜</h2><p>전체 / 고위험　·　${days.size}일에 경보가 기록됐습니다.</p>
        ${[...days].sort(([a],[b])=>a.localeCompare(b)).map(([d,v])=>`<div class="trend"><span>${d}</span><i style="width:${v.total*100/maximum}%"></i><b>${v.total} / ${v.high}</b></div>`).join("")}`;
    }
    const moment=ts=>(kind==="daily"?"":date(ts)+" ")+clock(ts);
    const repeat = queue.filter(g=>g.items.length>1).length;
    const counts = review.priorities.map((label,i)=>label+" "+queue.filter(g=>g.priority===i).length);
    function reviewRow(g) {
      const records=g.items.map(e=>`<li>${moment(e.ts)} · ${escape(e.source)} · ${escape(e.rule)} · ID ${escape(e.uuid||"없음")}</li>`).join("");
      return `<article>
        <div class="summary"><b class="p${g.priority}">${review.priorities[g.priority]}</b>
          <span>${moment(g.last)}　${escape(g.entity)}　·　${escape(g.sources.join(" / "))} · ${g.items.length}건</span></div>
        <b>${escape(g.rule)}</b>
        <p>${escape(g.reasons.join(" · "))}　|　${g.guide[0]}</p>
        <div>${g.guide[1]}</div>
        <details><summary>추가 확인 사항 및 관련 경보</summary><p>${g.guide[2]}</p>
        <ul>${records}</ul></details>
      </article>`;
    }
    const schedule = db.ips.filter(item => item[3]);
    const overdue = schedule.filter(item => item[3] < span.last).length;
    const soon = schedule.filter(item => item[3] >= span.last && Date.parse(item[3])-Date.parse(span.last) <= 60*dayMs).length;
    const sourceInfo = sources.map(s => escape(s)+" "+rows.filter(e=>e.source===s).length+"건").join("　·　");
    const metrics = [["전체 탐지",rows.length],["고위험",urgent.length],["탐지 대상",entities],["프레임워크",frameworks.length]];
    function top(list) {
      return list.slice(0,5).map(([k,n])=>`<div class="rank"><span>${escape(k)}</span><b>${n}</b></div>`).join("") || "<p>해당 경보가 없습니다.</p>";
    }
    const grades = [["critical","심각"],["high","높음"],["medium","보통"],["low","낮음"],["informational","정보"],["unknown","미분류"]];
    return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>${span.first} ${title} · ${escape(label)}</title>
<style>
*{box-sizing:border-box}body{background:#f4f5fc;color:#1c2440;font:14px/1.55 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo",sans-serif;margin:0}
main{max-width:970px;margin:24px auto;background:white;padding:40px;border-top:5px solid #624ad7}
header,.rank{display:flex;justify-content:space-between;align-items:center;gap:12px}
header{font-weight:700;color:#624ad7}header span{padding:4px 10px;background:#eeeafd;border-radius:6px}
h1{margin:20px 0 0;letter-spacing:-1px}h2{font-size:16px;margin:18px 0 10px}p{color:#546180;margin:6px 0}
.metrics,.pair{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:20px 0 10px}
.metrics div{background:#f4f5fc;padding:14px 18px;border-radius:9px;color:#546180}.metrics b{display:block;font-size:26px;color:#212743}.metrics div:nth-child(2) b,strong{color:#c23859}
.pair{grid-template-columns:2fr 3fr;gap:28px;margin-top:0}.rank{border-top:1px solid #e3e8f3;padding:7px 0;font-size:13px}
.rank b{color:#624ad7;white-space:nowrap}span,td{overflow-wrap:anywhere}table{border-collapse:collapse;width:100%;font-size:13px}
article{border-top:1px solid #dfe4ef;margin-top:10px;padding:10px 0;font-size:13px;overflow-wrap:anywhere;break-inside:avoid}
.summary{display:flex;gap:10px;align-items:center;margin:0 0 7px;color:#596580}
.summary b{white-space:nowrap;padding:2px 7px;border-radius:5px;background:#eeeefe;color:#5344ae}
.summary b.p0{background:#ffebee;color:#ae2344}.summary b.p1{background:#fff1d9;color:#944900}
summary{cursor:pointer;color:#5747b9;margin-top:7px}ul{padding-left:20px}
td,th{text-align:left;padding:9px;border-bottom:1px solid #e3e8f3}th{white-space:nowrap;background:#f4f5fb}
.trend{display:grid;grid-template-columns:84px 1fr 80px;align-items:center;gap:10px;font-size:13px;margin:6px 0;break-inside:avoid}
.trend b{text-align:right}.trend i{background:#7663d9;height:8px;border-radius:5px;print-color-adjust:exact}
.coverage{padding:10px 14px;background:#fff4db;color:#71480e;border-radius:8px}th{white-space:normal}table{table-layout:fixed}
footer{font-size:12px;margin-top:20px;border-top:1px solid #d9deed;padding-top:10px}
.operations div:nth-child(2) b{color:#212743}.operations div:last-child b{color:#ac2045}
.score-overview{border-left:4px solid #6549df;background:#f6f5fd;margin:18px 0 0;padding:12px 16px;break-inside:avoid}
.score-overview h2{margin:0}.platform-results th:first-child{width:19%}.platform-results th:last-child{width:21%}
.priority div{margin-top:4px;color:#5142a5}.platform-results{break-inside:avoid}
.score-line{display:grid;grid-template-columns:1fr 20% 58px;gap:12px;align-items:center;padding:8px 0;border-top:1px solid #e3e8f3;break-inside:avoid;font-size:13px}
.score-line small{display:block;color:#546180}.score-line b{text-align:right;color:#5142a5}
.score-line i{background:#eae8f9;display:block;border-radius:6px;height:8px;print-color-adjust:exact}.score-line i i{background:#6549df}
.operations,.score-overview,main>p,main>h2{word-break:keep-all;overflow-wrap:anywhere}
@media screen and (max-width:500px){
  .platform-results,.platform-results tbody{display:block}
  .platform-results thead{position:absolute;clip-path:inset(100%);width:1px;height:1px;overflow:hidden}
  .platform-results tr{display:grid;grid-template-columns:repeat(2,1fr);margin:10px 0;border:1px solid #e3e8f3;border-radius:9px}
  .platform-results tr td{border:none;padding:6px 10px;font-size:13px}
  .platform-results td:first-child,.platform-results td:last-child{grid-column:1/-1}
  .platform-results td:first-child{font-weight:bold;color:#5142a5}
  .platform-results td[data-label]::before{content:attr(data-label);display:block;color:#546180;font-size:12px}
  .platform-results br{display:none}.platform-results td:last-child br{display:block}
  .score-line{grid-template-columns:1fr 48px;gap:6px}.score-line i{display:none}
}
@media(max-width:650px){main{margin:0;padding:16px}.metrics{grid-template-columns:1fr 1fr}.pair{grid-template-columns:1fr;gap:0}table{font-size:11px}td,th{padding:5px}}
@media print{@page{size:A4;margin:14mm}body{background:white;font-size:12px}main{padding:10px 0;margin:0}tr,.rank{break-inside:avoid}h2{break-after:avoid}.pair{grid-template-columns:2fr 3fr}td,th{padding:5px}}
</style></head><body><main><header>WeAgentic　/　보안 관제<span>${escape(label)}</span></header>
<h1>${title}</h1><p>${span.range} KST　·　${sourceInfo}</p>
${coverage?`<p class="coverage">${escape(coverage)}</p>`:""}
${operationsOnly?operations():`
<section class="metrics">${metrics.map(([k,n])=>`<div>${k}<b>${n.toLocaleString("ko-KR")}</b></div>`).join("")}</section>
<p><b>직전 기간 비교</b>　${prior?previous(span,kind).range+" KST　":""}${escape(comparison({total:rows.length,high:urgent.length},prior))}</p>
<p>${grades.map(([k,v])=>v+" "+(severity.get(k)||0)).join("　·　")}</p>
<section class="pair"><div><h2>주요 프레임워크</h2>${top(frameworks)}</div><div><h2>주요 탐지 규칙</h2>${top(rules)}</div></section>
${progress()}${trend()}${ruleQuality()}<h2>경보 검토 · ${queue.length}개 항목</h2>
<p>${counts.join("　·　")}</p>
<p>같은 대상과 분류에서 같은 규칙이 최초 탐지부터 15분 이내에 반복된 묶음은 ${repeat}개입니다. 두 플랫폼에서 탐지되거나 3건 이상 반복되면 검토 순위를 한 단계 올립니다.</p>
${queue.length ? `<p>우선순위가 높은 항목부터 최대 8개를 표시합니다. 시각은 각 항목의 마지막 탐지 시각입니다.</p>${queue.slice(0,8).map(reviewRow).join("")}<p>두 플랫폼이 공통 로그를 사용했는지 확인하세요. 원본 기록과 검토 결과를 보존하고 승인되지 않은 활동은 사고 대응 담당자에게 전달하세요.</p>` : "<p>해당 날짜에 검토할 경보가 없습니다.</p>"}
<h2>IP 지표 검토</h2><p>저장소 ${escape(db.date)} 기준 자료를 ${span.last} UTC 기준으로 집계했습니다. 검토 기한을 넘긴 지표는 ${overdue}개, 60일 이내 도래 지표는 ${soon}개입니다.</p>
`}
<footer><p>생성 시각　${date(generated)} ${clock(generated)} KST　·　경보 건수는 플랫폼별로 합산합니다. 한 경보에 여러 분류가 포함될 수 있습니다.</p>
<p>${operationsOnly?"내부 검토용 · 규칙명과 규칙 ID가 포함될 수 있습니다.":"내부 검토용 · 호스트명, 사용자명, IP 주소가 포함될 수 있습니다."}</p></footer></main></body></html>`;
  }
  return {date, bounds, period, filename, previous, totals, delta, comparison, kinds, summarize, html};
})();
if (typeof module !== "undefined") module.exports=daily;
