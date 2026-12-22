"use strict";
// This policy orders a review queue. It never changes a source severity or issues a response action.
const triage = (() => {
  const priorities = ["즉시 검토", "우선 검토", "일반 검토", "관찰"];
  const severityOrder = ["critical", "high", "medium", "low", "informational", "unknown"];
  const severityLabel = ["심각", "높음", "보통", "낮음", "정보", "미분류"];
  const windowMs = 15 * 60 * 1000;
  const guides = {
    process_creation: ["프로세스 실행", "실행 계정, 부모 프로세스, 명령줄을 원본 로그와 대조하세요.",
      "같은 시각의 배포 작업과 실행 파일 서명을 확인하고 후속 파일 생성이나 외부 연결을 살펴보세요."],
    file_event: ["파일 변경", "파일 경로와 해시, 생성한 프로세스, 최초 변경 시각을 확인하세요.",
      "배포 기록과 대조하고 같은 해시나 경로가 다른 장비에도 나타나는지 확인하세요."],
    registry_set: ["레지스트리 변경", "변경된 키와 값, 변경 계정, 실행 프로세스를 확인하세요.",
      "정책 배포 이력과 대조하고 재로그인 후 관련 프로세스가 실행됐는지 확인하세요."],
    web: ["웹 요청", "웹 서버 로그에서 요청 경로, 출발지, 응답 코드와 요청 ID를 대조하세요.",
      "승인된 점검 시간과 비교하고 같은 요청의 애플리케이션 처리 결과를 확인하세요."],
    proxy: ["프록시 통신", "대상 호스트, 요청 URL, 전송량과 프록시 허용 여부를 확인하세요.",
      "사용자와 단말을 식별하고 해당 연결을 시작한 프로세스와 정상 업데이트 기록을 대조하세요."],
    dns_query: ["DNS 조회", "질의한 단말과 도메인, 응답 주소를 DNS 로그에서 확인하세요.",
      "조회 이후 실제 연결이 있었는지 프록시나 방화벽 기록과 대조하세요."],
    cloud: ["클라우드 활동", "감사 로그에서 주체, 세션, 원본 IP, 작업 결과와 대상 리소스를 확인하세요.",
      "승인된 변경 요청과 비교하고 해당 세션 전후의 로그인과 권한 변경 내역을 검토하세요."],
    indicators: ["지표 일치", "일치한 지표의 출처, 신뢰도, 검토 기한을 확인하세요.",
      "공유 주소나 재할당 가능성을 확인하고 같은 대상의 다른 탐지와 실제 통신 기록을 대조하세요."],
    correlations: ["연관 행위", "구성 경보의 시각과 원본 ID를 정렬해 동일한 사용자나 단말인지 확인하세요.",
      "공유 계정과 자동화 작업 여부를 확인하고 서로 다른 로그에서 활동의 순서를 검증하세요."],
    other: ["원본 확인", "원본 규칙의 탐지 조건, 대상과 시간대, 위험도 필드를 확인하세요.",
      "승인된 운영 작업과 대조하고 같은 시각에 다른 데이터 출처에서도 관찰됐는지 확인하세요."]
  };

  function classify(items) {
    const sources = [...new Set(items.map(e=>e.source))].sort();
    const grades = new Set(items.map(e=>e.severity));
    const rank = severityOrder.findIndex(s=>grades.has(s));
    const severity = severityOrder[rank] || "unknown";
    const elevated = sources.length>1 || items.length>=3;
    let priority;
    if (severity==="critical" || (severity==="high" && elevated)) priority=0;
    else if (severity==="high" || (severity==="medium" && elevated) || grades.has("unknown")) priority=1;
    else if (severity==="medium" || elevated) priority=2;
    else priority=3;
    const reasons = ["최고 위험도 "+(severityLabel[rank] || "미분류")];
    if (grades.has("unknown") && severity!=="unknown") reasons.push("등급 누락 포함");
    if (sources.length>1) reasons.push("두 플랫폼에서 탐지");
    if (items.length>=3) reasons.push("15분 내 "+items.length+"건");
    const latest = items.at(-1);
    const kind = Object.hasOwn(guides,latest.kind) ? latest.kind : "other";
    return {items, sources, severity, priority, reasons, guide:guides[kind],
      first:items[0].ts, last:latest.ts, entity:latest.entity, rule:latest.rule,
      ruleId:latest.ruleId, fw:latest.fw};
  }

  function batchesFor(events,ruleKey) {
    const active = new Map(), batches = [];
    // Anchor the window at the first event so recurring activity cannot form an endless chain.
    for (const event of [...events].sort((a,b)=>a.ts-b.ts)) {
      const missing = !event.entity || /^(?:—|-|unknown|null|n\/a|미분류|알 수 없음)$/i.test(event.entity);
      if (missing) {
        batches.push([event]);
        continue;
      }
      const identity = ruleKey(event);
      const key = JSON.stringify([identity,event.entity,[...event.fw].sort()]);
      const batch = active.get(key);
      if (batch && event.ts-batch[0].ts<=windowMs) {
        batch.push(event);
      } else {
        const next=[event];
        active.set(key,next);
        batches.push(next);
      }
    }
    return batches;
  }

  function group(events,db) {
    const shared = new Set(Object.values(db.splunk || {}).map(row=>row[2])
      .filter(id=>id && Object.hasOwn(db.elastic || {},id)));
    const batches=batchesFor(events,event=>shared.has(event.ruleId) ? ["sigma",event.ruleId]
      : [event.source,event.ruleId||"",event.rule]);
    return batches.map(classify).sort((a,b)=>a.priority-b.priority ||
      severityOrder.indexOf(a.severity)-severityOrder.indexOf(b.severity) ||
      b.items.length-a.items.length || b.last-a.last);
  }
  return {group, batchesFor, priorities, windowMs};
})();
if (typeof module!=="undefined") module.exports=triage;
