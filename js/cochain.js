/* =================================================================
   핏가이드 · 약점 동반 예측 레이어 (v54)
   -----------------------------------------------------------------
   · 기존 추천(가장 약한 항목 1개 → KSPO 루틴)은 그대로 두고,
     그 아래에 '같이 챙기면 좋은 운동' 카드를 새로 붙입니다.
   · 근거: 국민체력100 성인 측정 데이터에서 성별·연령대별로 찾은 약점 동반 연관규칙
     (api/kspo/cochain-rules.json, 학습 70%·검증 30% 양쪽에서 모두 나온 규칙만)
   · 계산: 회원 측정값 → 같은 성별·연령대 기준 Z점수 → 하위/중위/상위 3구간
           → 약점 조합이 규칙 조건과 맞으면(향상도 1.5 이상), 아직 괜찮은 결론 항목을 '예방'으로 추천
   · 성인(19~64세)이 아니거나 측정값이 모자라면 카드를 띄우지 않습니다.
   · 기존 레이어와 같은 방식(window.updateDynamicUI 감싸기)으로 연결하며,
     index.html 의 v54 로더 블록만 지우면 이전 동작으로 돌아갑니다.
   ================================================================= */
(function(){
  const DATA_URL = 'api/kspo/cochain-rules.json';
  const CARD_ID = 'cochain-card';

  const LABEL = {
    'BMI': '체질량지수(BMI)', '유연성': '유연성', '상대악력': '근력(상대악력)',
    '근지구력': '근지구력', '심폐지구력_통합': '심폐지구력', '순발민첩_통합': '순발력·민첩성'
  };
  // 결론 항목별 예방 운동 (videos.json 에 있는 KSPO 공식 종목명)
  const PREVENT = {
    'BMI':            { goal: '체지방 관리 유산소', items: [['빠르게 걷기', '주 3회 × 30분'], ['계단 오르기', '2세트 × 5분']] },
    '유연성':         { goal: '하체·허리 스트레칭', items: [['넙다리 뒤쪽 스트레칭', '3세트 × 30초'], ['허리 스트레칭', '3세트 × 30초']] },
    '상대악력':       { goal: '상체·전신 근력', items: [['팔굽혀펴기(무릎대고 실시)', '3세트 × 10회'], ['덤벨 잡고 앉았다 일어서기', '3세트 × 12회']] },
    '근지구력':       { goal: '코어 근지구력', items: [['엎드려 버티기', '3세트 × 30초'], ['윗몸 말아 올리기', '3세트 × 15회']] },
    '심폐지구력_통합': { goal: '심폐 유산소', items: [['빠르게 걷기', '주 3회 × 30분'], ['실외 자전거타기', '주 2회 × 20분']] },
    '순발민첩_통합':  { goal: '순발력·민첩성', items: [['사이드 스텝', '3세트 × 20초'], ['줄넘기', '3세트 × 1분']] }
  };

  let D = null;
  const $ = id => document.getElementById(id);
  const tag = t => { const [f, lv] = t.split('='); return { f, lv }; };
  const isWeakTier = (f, tier) => tier === D.method.weak[f];

  /* ---------- 회원 → 6대 지표 3구간 ---------- */
  function analyze(idx){
    const rec = (window.KSPO.fitnessRecords || [])[idx];          // v49 레이어와 같은 순서 매핑(EXT[currentPersonaIdx])
    const m = rec && D.measures[rec.memberId];
    if (!rec || !m) return null;
    const sex = rec.sex === '여' ? 'F' : rec.sex === '남' ? 'M' : null;
    const ag = Object.keys(D.ageRange).find(k => rec.age >= D.ageRange[k][0] && rec.age <= D.ageRange[k][1]);
    if (!sex || !ag) return null;
    const segKey = `${sex}_${ag}`, seg = D.segments[segKey];
    const z = c => (m[c] == null || !seg.std[c]) ? null : (m[c] - seg.mean[c]) / seg.std[c];
    const neg = v => v == null ? null : -v;
    const agi = [z('022'), z('041'), neg(z('040')), neg(z('021'))].filter(v => v != null);
    const score = {
      'BMI': z('018'), '유연성': z('012'), '상대악력': z('028'), '근지구력': z('019'),
      '심폐지구력_통합': z('037') ?? z('030') ?? z('035'),
      '순발민첩_통합': agi.length ? agi.reduce((a, b) => a + b, 0) / agi.length : null
    };
    if (Object.values(score).some(v => v == null)) return null;
    const tier = {};
    Object.keys(score).forEach(f => {
      const [a, b] = seg.cuts[f];
      tier[f] = score[f] < a ? '하위' : score[f] >= b ? '상위' : '중위';
    });
    const who = `${sex === 'F' ? '여성' : '남성'} ${D.ageRange[ag][0]}~${D.ageRange[ag][1]}세`;
    return { segKey, seg, tier, who };
  }

  /* ---------- 규칙 매칭 ---------- */
  function match(a){
    const minLift = D.method.showMinLift || 0;                 // 평균 대비 1.5배 이상 뚜렷한 규칙만 추천
    const fired = D.rules.filter(r => r.rule_id.startsWith(a.segKey + '_') && r.lift >= minLift &&
      r.conditions.every(c => { const { f, lv } = tag(c); return a.tier[f] === lv; }));
    const best = {};
    fired.forEach(r => { if (!best[r.target] || r.confidence > best[r.target].confidence) best[r.target] = r; });
    const all = Object.values(best).sort((x, y) => y.confidence - x.confidence);
    return {
      prevent: all.filter(r => !isWeakTier(r.target, a.tier[r.target])).slice(0, 2),   // 아직 괜찮은 항목 → 예방
      together: all.filter(r => isWeakTier(r.target, a.tier[r.target]))                // 이미 함께 낮은 항목
    };
  }

  /* ---------- 카드 ---------- */
  function card(){
    let el = $(CARD_ID);
    if (!el){
      const list = $('rx-routine-list');
      const anchor = list && list.closest('.rx-card');
      if (!anchor) return null;
      el = document.createElement('div');
      el.id = CARD_ID;
      el.className = 'rx-card';
      el.style.cursor = 'default';
      anchor.insertAdjacentElement('afterend', el);
    }
    return el;
  }

  const condText = r => r.conditions.map(c => LABEL[tag(c).f]).join('·');
  const outcome = f => f === 'BMI' ? '높았어요' : '낮았어요';

  function render(){
    if (!D || typeof personas === 'undefined') return;
    const el = card(); if (!el) return;
    const a = analyze(currentPersonaIdx);
    if (!a){ el.style.display = 'none'; return; }
    const { prevent, together } = match(a);
    const weakNow = Object.keys(a.tier).filter(f => isWeakTier(f, a.tier[f])).map(f => LABEL[f]);

    let body;
    if (!prevent.length){
      body = `<div style="font-size:12px; color:var(--ink-soft); line-height:1.55; font-weight:600;">
          ${a.who} 데이터에서 <b style="color:var(--ink);">${weakNow.join('·') || '현재 약점'}</b>과 함께 떨어지는 경향이 뚜렷한 항목은 나오지 않았어요.
          지금은 위의 처방 루틴에 집중하면 충분한 <b style="color:var(--primary);">단일 약점형</b>이에요.</div>`;
    } else {
      body = prevent.map(r => {
        const ex = PREVENT[r.target];
        return `<div style="background:var(--surface); border-radius:12px; padding:12px 14px; margin-top:10px;">
            <div style="font-size:13px; font-weight:800; color:var(--ink);">${LABEL[r.target]} <span style="font-size:11px; font-weight:800; color:var(--primary); background:var(--primary-soft); padding:2px 7px; border-radius:6px; margin-left:4px;">지금은 괜찮지만 ${r.target === 'BMI' ? '높아지기' : '떨어지기'} 쉬워요</span></div>
            <div style="font-size:11.5px; color:var(--ink-soft); line-height:1.5; margin:6px 0 4px; font-weight:600;">
              ${a.who} 중 ${condText(r)}이 함께 낮은 사람의 <b style="color:var(--ink);">${(r.confidence * 100).toFixed(1)}%</b>가 ${LABEL[r.target]}도 ${outcome(r.target)} (평균의 ${r.lift.toFixed(1)}배)
            </div>
            <div style="font-size:11px; font-weight:800; color:var(--primary); margin-top:6px;">예방 운동 · ${ex.goal}</div>
            ${ex.items.map(([name, sets]) => `
              <div class="rx-item" style="padding:8px 0;">
                <button class="rx-play-btn" onclick="openGuideVideo(event, '${name}')">▶</button>
                <div class="rx-name">${name}</div><div class="rx-set">${sets}</div>
              </div>`).join('')}
          </div>`;
      }).join('');
      if (together.length){
        body += `<div style="font-size:11px; color:var(--ink-soft); margin-top:10px; line-height:1.5; font-weight:600;">
            지금 함께 낮은 ${weakNow.join('·')}도 같은 규칙에서 자주 묶이는 조합이에요.</div>`;
      }
    }
    const v = D.validation;
    el.style.display = '';
    el.innerHTML = `
      <div class="rx-head"><span>🔗 같이 챙기면 좋은 운동</span>
        <span style="font-size:10px; font-weight:800; color:var(--ink-soft); background:var(--surface); padding:2px 7px; border-radius:6px; border:1px solid var(--line);">약점 동반 예측</span></div>
      <div style="font-size:11.5px; color:var(--ink-soft); margin:-2px 0 2px; line-height:1.5;">
        국민체력100 ${a.who} ${a.seg.n.toLocaleString()}명에서 찾은 규칙으로, 내 약점과 <b style="color:var(--ink);">같이 떨어지기 쉬운 항목</b>을 미리 알려드려요.</div>
      ${body}
      <div style="font-size:10.5px; color:var(--ink-faint); margin-top:10px; line-height:1.5;">
        재측정 회원 ${v.pairs.toLocaleString()}명 검증: 규칙에 걸린 항목은 다음 측정에서 약점 구간으로 떨어진 비율이 ${v.flagged.toFixed(1)}%로, 걸리지 않은 항목(${v.others.toFixed(1)}%)의 약 ${(v.flagged / v.others).toFixed(1)}배였어요.</div>`;
  }

  /* ---------- 기존 함수에 연결 ---------- */
  const prevUpdate = window.updateDynamicUI;
  window.updateDynamicUI = function(){
    const out = prevUpdate.apply(this, arguments);
    try { render(); } catch(e){ console.warn('[v54] 약점 동반 카드 경고', e); }
    return out;
  };

  fetch(DATA_URL)
    .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(j => { D = j; try { render(); } catch(e){ console.warn('[v54] 약점 동반 카드 경고', e); } })
    .catch(err => console.warn('[v54] 약점 동반 규칙을 불러오지 못해 기존 화면만 표시합니다', err));
})();
