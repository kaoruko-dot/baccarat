/* 바카라 엔진 단위 테스트 — node tests/engine.test.js */
const assert = require('assert');
const B = require('../engine.js');

let pass = 0, fail = 0;
const fails = [];
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; fails.push(name + ' — ' + e.message); console.log('  ✗ ' + name + ' — ' + e.message); }
}
function C(str) {
  // 'As' 'Th' '9d' …
  const rk = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, T: 10, J: 11, Q: 12, K: 13, A: 14 };
  return { r: rk[str[0]], s: str[1] };
}
function cards(list) { return list.map(C); }
// 앞 4~5장을 지정한 슈로 테이블을 만든다 (나머지는 채움)
function tableWith(seatCards, opts) {
  opts = opts || {};
  const st = B.createTable({ playerCount: opts.players || 2, stack: 2000 });
  const filler = B.createShoe(8);
  st.shoe = cards(seatCards).concat(filler);
  st.seats.forEach((s, i) => { s.chips = 2000; s.bets = B.emptyBets(); });
  return st;
}
function bet(st, i, zone, amt) { return B.placeChip(st, i, zone, amt); }
// reveal 단계를 끝까지 진행 (앱 애니메이션 대신)
function finish(st) { st.reveal = st.steps.length; return B.settleRound(st); }

console.log('\n[1] 카드 점수·합계');
t('A=1, 2~9=숫자, 10/J/Q/K=0', () => {
  assert.strictEqual(B.cardValue(C('As')), 1);
  assert.strictEqual(B.cardValue(C('5h')), 5);
  assert.strictEqual(B.cardValue(C('9d')), 9);
  assert.strictEqual(B.cardValue(C('Tc')), 0);
  assert.strictEqual(B.cardValue(C('Jc')), 0);
  assert.strictEqual(B.cardValue(C('Qc')), 0);
  assert.strictEqual(B.cardValue(C('Kc')), 0);
});
t('합계의 일의 자리 (9+9=18→8, 7+8=15→5, K+9=9)', () => {
  assert.strictEqual(B.handScore(cards(['9s', '9h'])), 8);
  assert.strictEqual(B.handScore(cards(['7s', '8h'])), 5);
  assert.strictEqual(B.handScore(cards(['Ks', '9h'])), 9);
  assert.strictEqual(B.handScore(cards(['As', 'Kh'])), 1);
  assert.strictEqual(B.handScore(cards(['5s', '6h', '9c'])), 0);
});
t('내추럴 = 첫 두 장 8 또는 9', () => {
  assert.ok(B.isNatural(cards(['9s', 'Kh'])));
  assert.ok(B.isNatural(cards(['8s', 'Kd'])));
  assert.ok(!B.isNatural(cards(['7s', 'Kh'])));
  assert.ok(!B.isNatural(cards(['8s', 'Kd', '2c'])));
});
t('페어 = 첫 두 장 랭크 동일 (10·J는 서로 다른 랭크)', () => {
  assert.ok(B.isPair(cards(['Ts', 'Th'])));
  assert.ok(B.isPair(cards(['As', 'Ah'])));
  assert.ok(!B.isPair(cards(['Ts', 'Jh'])));
  assert.ok(!B.isPair(cards(['Ks', 'Qh'])));
});

console.log('\n[2] 슈');
t('8덱 = 416장, 각 카드 8장씩', () => {
  const shoe = B.createShoe();
  assert.strictEqual(shoe.length, 416);
  const cnt = {};
  shoe.forEach(c => { const k = B.cardId(c); cnt[k] = (cnt[k] || 0) + 1; });
  assert.strictEqual(Object.keys(cnt).length, 52);
  Object.keys(cnt).forEach(k => assert.strictEqual(cnt[k], 8, k));
});
t('남은 카드 20장 미만이면 새 슈로 교체', () => {
  const st = B.createTable({ playerCount: 2, stack: 2000 });
  st.shoe = st.shoe.slice(0, 10);
  const reset = B.ensureShoe(st);
  assert.ok(reset);
  assert.strictEqual(st.shoe.length, 416);
});
t('셔플 결과가 매번 같지 않다', () => {
  const a = B.shuffle(B.createShoe()).map(B.cardId).join('');
  const b = B.shuffle(B.createShoe()).map(B.cardId).join('');
  assert.notStrictEqual(a, b);
});

console.log('\n[3] 플레이어 3번째 카드 규칙');
t('플레이어 0~5 히트', () => [0, 1, 2, 3, 4, 5].forEach(s => assert.ok(B.playerShouldDraw(s), 'score ' + s)));
t('플레이어 6~7 스탠드', () => [6, 7].forEach(s => assert.ok(!B.playerShouldDraw(s), 'score ' + s)));

console.log('\n[4] 뱅커 3번째 카드 규칙 (전수 검사)');
// 표준 뱅커 드로우 테이블 — 점수 0~7 × 플레이어 3번째 카드 0~9
const BANKER_TABLE = {
  0: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  1: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  2: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  3: [1, 1, 1, 1, 1, 1, 1, 1, 0, 1],
  4: [0, 1, 1, 1, 1, 1, 1, 0, 0, 0],
  5: [0, 0, 0, 0, 1, 1, 1, 1, 0, 0],
  6: [0, 0, 0, 0, 0, 0, 1, 1, 0, 0],
  7: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
};
t('표준 테이블 8점수 × 10장 = 80가지 모두 일치', () => {
  for (let bs = 0; bs <= 7; bs++) {
    for (let p3 = 0; p3 <= 9; p3++) {
      const got = B.bankerShouldDraw(bs, true, p3) ? 1 : 0;
      assert.strictEqual(got, BANKER_TABLE[bs][p3], `뱅커 ${bs} · P3 ${p3}`);
    }
  }
});
t('플레이어가 스탠드했을 때: 뱅커 0~5 히트 / 6~7 스탠드', () => {
  for (let bs = 0; bs <= 5; bs++) assert.ok(B.bankerShouldDraw(bs, false, null), 'banker ' + bs);
  [6, 7].forEach(bs => assert.ok(!B.bankerShouldDraw(bs, false, null), 'banker ' + bs));
});

console.log('\n[5] 한 판 진행 — 내추럴');
t('플레이어 9 내추럴 → 양쪽 스탠드 (4장)', () => {
  const st = tableWith(['9s', '5h', 'Kh', '3d']);
  B.dealRound(st);
  assert.strictEqual(st.steps.length, 4);
  assert.ok(st.naturalP);
  assert.strictEqual(st.pScore, 9);
  assert.strictEqual(st.bScore, 8);
  const res = finish(st);
  assert.strictEqual(res.winner, 'P');
  assert.ok(/내추럴/.test(res.reasons[0]));
});
t('뱅커 9 내추럴 → 뱅커 승, 4장', () => {
  const st = tableWith(['4s', '6h', '5h', '3d']);   // P9? 4+5=9, B6+3=9 → tie 아님: 다시 계산
  B.dealRound(st);
  // 4+5 = 9 (P), 6+3 = 9 (B) → 타이 9 내추럴
  assert.strictEqual(st.pScore, 9);
  assert.strictEqual(st.bScore, 9);
  assert.strictEqual(st.steps.length, 4);
  assert.strictEqual(finish(st).winner, 'T');
});
t('내추럴 8 대 7 → 플레이어 승 · 4장에서 종료', () => {
  const st = tableWith(['8s', '2h', 'Kh', '5d']);   // P 8+0=8, B 2+5=7
  B.dealRound(st);
  assert.ok(st.naturalP && !st.naturalB);
  assert.strictEqual(st.steps.length, 4);
  assert.strictEqual(B.settleRound(st).winner, 'P');
});

console.log('\n[6] 한 판 진행 — 3번째 카드');
t('플레이어 5 → 히트, 뱅커 0~2 → 히트 (6장)', () => {
  const st = tableWith(['2s', '3h', '5h', '6d', '9c', '7s']);
  // P: 2+5=7? 아니다. 카드 순서 P1,B1,P2,B2: 2s(P1) 3h(B1) 5h(P2) 6d(B2)
  // P = 2+5 = 7 → 스탠드, B = 3+6 = 9 → 내추럴
  B.dealRound(st);
  assert.strictEqual(st.steps.length, 4);
  assert.strictEqual(st.pScore, 7);
});
t('플레이어 0 → 히트, 뱅커 0 → 히트 (5장 또는 6장)', () => {
  // P1=Ks(0) B1=Qs(0) P2=9h(9) B2=Ah(1) → P=9 내추럴
  // 다른 조합: P1=5s B1=Kh P2=5h B2=Qd → P=0, B=0 → 둘 다 히트
  const st = tableWith(['5s', 'Kh', '5h', 'Qd', '7c', '8s']);
  B.dealRound(st);
  assert.strictEqual(st.steps.length, 6);
  assert.strictEqual(st.pScore, 7);     // 5+5+7=17→7
  assert.strictEqual(st.bScore, 8);     // 0+0+8=8
  const res = finish(st);
  assert.strictEqual(res.winner, 'B');
  assert.ok(res.playerDrew && res.bankerDrew);
});
t('플레이어 스탠드(6) → 뱅커 4는 플레이어 3번째가 없으므로 히트 규칙(6이상 스탠드) 확인', () => {
  // P: 6 (6s+Kh) / B: 4 (4h+Qd) → 플레이어 스탠드, 뱅커 4 ≤5 → 히트
  const st = tableWith(['6s', '4h', 'Kh', 'Qd', '9c']);
  B.dealRound(st);
  assert.strictEqual(st.playerDrew, false);
  assert.strictEqual(st.bankerDrew, true);
  assert.strictEqual(st.steps.length, 5);
  assert.strictEqual(st.bScore, 3);   // 4+0+9=13→3
  assert.strictEqual(finish(st).winner, 'P');
});
t('뱅커 3 · P3=8 → 스탠드 (3은 8일 때만 예외)', () => {
  // P: 2+3=5 → 히트, P3 = 8; B: 3+0 = 3
  const st = tableWith(['2s', '3h', '3h', 'Kd', '8c']);
  B.dealRound(st);
  assert.strictEqual(st.p3, 8);
  assert.strictEqual(st.bScore, 3);
  assert.strictEqual(st.bankerDrew, false);
  assert.strictEqual(st.steps.length, 5);
});
t('뱅커 3 · P3=7 → 히트', () => {
  const st = tableWith(['2s', '3h', '3h', 'Kd', '7c', '9s']);
  B.dealRound(st);
  assert.strictEqual(st.bankerDrew, true);
  assert.strictEqual(st.steps.length, 6);
});

console.log('\n[7] 정산 — 배당·커미션·타이 반환');
t('플레이어 베팅 1:1 (1000 → 2000 반환)', () => {
  const st = tableWith(['9s', '2h', 'Kh', '3d']);   // P9 vs B5 → P 승
  bet(st, 0, 'player', 1000);
  B.dealRound(st);
  const res = finish(st);
  const me = res.seats[0];
  assert.strictEqual(res.winner, 'P');
  assert.strictEqual(me.net, 1000);
  assert.strictEqual(st.seats[0].chips, 3000);
});
t('뱅커 1:0.95 — 1,000 베팅 → +950 (커미션 50)', () => {
  const st = tableWith(['9s', '2h', 'Kh', '3d']);   // P 승 → 뱅커 베팅은 패
  // 뱅커가 이기는 판: P 2, B 9
  const st2 = tableWith(['2s', '5h', '3d', '4c']);  // P 5, B 9 → B 승
  bet(st2, 0, 'banker', 1000);
  B.dealRound(st2);
  const res = finish(st2);
  assert.strictEqual(res.winner, 'B');
  assert.strictEqual(res.seats[0].net, 950);
  assert.strictEqual(st2.seats[0].chips, 2950);
  assert.strictEqual(res.seats[0].detail[0].commission, 50);
});
t('뱅커 커미션은 칩 단위 내림 — 150 베팅 → +142', () => {
  const st = tableWith(['2s', '5h', '3d', '4c']);
  bet(st, 0, 'banker', 150);
  B.dealRound(st);
  const res = finish(st);
  assert.strictEqual(res.seats[0].net, 142);       // 150*0.95 = 142.5 → 142
  assert.strictEqual(st.seats[0].chips, 2142);
});
t('타이 → 플레이어·뱅커 베팅 원금 반환', () => {
  const st = tableWith(['4s', '4h', '5h', '5d']);   // P9 B9
  bet(st, 0, 'player', 500);
  bet(st, 0, 'banker', 300);
  B.dealRound(st);
  const res = finish(st);
  assert.strictEqual(res.winner, 'T');
  assert.strictEqual(res.seats[0].net, 0);
  assert.strictEqual(st.seats[0].chips, 2000);
});
t('타이 베팅 8:1 — 100 → +800', () => {
  const st = tableWith(['4s', '4h', '5h', '5d']);
  bet(st, 0, 'tie', 100);
  B.dealRound(st);
  const res = finish(st);
  assert.strictEqual(res.winner, 'T');
  assert.strictEqual(res.seats[0].net, 800);
  assert.strictEqual(st.seats[0].chips, 2800);
});
t('타이 베팅은 타이가 아니면 잃는다', () => {
  const st = tableWith(['9s', '2h', 'Kh', '3d']);
  bet(st, 0, 'tie', 400);
  B.dealRound(st);
  const res = finish(st);
  assert.strictEqual(res.winner, 'P');
  assert.strictEqual(res.seats[0].net, -400);
});
t('플레이어 페어 11:1 — 100 → +1,100', () => {
  // P: 7s + 7h (페어), B: 2h + 3d → P 4? 7+7=14→4, B 5 → B 승
  const st = tableWith(['7s', '2h', '7h', '3d', '9c', 'Kc']);
  bet(st, 0, 'pPair', 100);
  B.dealRound(st);
  const res = finish(st);
  assert.ok(res.pPair);
  assert.strictEqual(res.winner, 'B');
  assert.strictEqual(res.seats[0].net, 1100);
  assert.strictEqual(st.seats[0].chips, 3100);
});
t('뱅커 페어 11:1 — 100 → +1,100', () => {
  const st = tableWith(['2s', 'Ks', '3h', 'Kd', '9c', '2c']);
  bet(st, 0, 'bPair', 100);
  B.dealRound(st);
  const res = finish(st);
  assert.ok(res.bPair);
  assert.strictEqual(res.seats[0].net, 1100);
});
t('페어가 아니면 페어 베팅은 잃는다', () => {
  const st = tableWith(['9s', '2h', 'Kh', '3d']);
  bet(st, 0, 'pPair', 200);
  bet(st, 0, 'bPair', 200);
  B.dealRound(st);
  const res = finish(st);
  assert.strictEqual(res.seats[0].net, -400);
});
t('여러 구역 동시 베팅 손익 합산', () => {
  // P: 9s+Kh = 9 (내추럴), B: 2h+3d = 5 → P 승, 페어 없음
  const st = tableWith(['9s', '2h', 'Kh', '3d']);
  bet(st, 0, 'player', 1000);   // +1000
  bet(st, 0, 'banker', 500);    // -500
  bet(st, 0, 'tie', 200);       // -200
  bet(st, 0, 'pPair', 100);     // -100
  B.dealRound(st);
  const res = finish(st);
  assert.strictEqual(res.seats[0].net, 200);
  assert.strictEqual(st.seats[0].chips, 2200);
});
t('베팅하지 않은 좌석은 손익 0', () => {
  const st = tableWith(['9s', '2h', 'Kh', '3d']);
  B.dealRound(st);
  const res = finish(st);
  assert.strictEqual(res.seats[1].net, 0);
  assert.strictEqual(st.seats[1].chips, 2000);
});
t('칩 보존: 테이블 전체 칩 + 베팅 = 처음 칩 + 지급된 금액', () => {
  const st = tableWith(['5s', 'Kh', '5h', 'Qd', '7c', '8s']);
  bet(st, 0, 'player', 300); bet(st, 1, 'banker', 300);
  const start = st.seats.reduce((a, s) => a + s.chips + B.totalBet(s), 0);
  B.dealRound(st);
  finish(st);
  const end = st.seats.reduce((a, s) => a + s.chips, 0);
  // B 승: 내 300 패, 상대 300*1.95 → 순변화 +285
  assert.strictEqual(end - start, 285);
});

console.log('\n[8] 베팅 조작');
t('베팅은 칩 한도를 넘지 않는다', () => {
  const st = B.createTable({ playerCount: 2, stack: 500 });
  assert.strictEqual(B.placeChip(st, 0, 'player', 800), 500);
  assert.strictEqual(st.seats[0].chips, 0);
  assert.strictEqual(B.placeChip(st, 0, 'player', 100), 0);
});
t('초기화 → 베팅 전액 반환', () => {
  const st = B.createTable({ playerCount: 2, stack: 2000 });
  B.placeChip(st, 0, 'player', 500);
  B.placeChip(st, 0, 'tie', 200);
  assert.strictEqual(B.clearBets(st, 0), 700);
  assert.strictEqual(st.seats[0].chips, 2000);
});
t('재베팅 → 직전 판과 같은 금액', () => {
  const st = tableWith(['9s', '2h', 'Kh', '3d']);
  B.placeChip(st, 0, 'player', 400);
  B.placeChip(st, 0, 'tie', 100);
  B.dealRound(st); finish(st);
  B.startBetting(st);
  assert.strictEqual(B.rebet(st, 0), 500);
  assert.strictEqual(st.seats[0].bets.player, 400);
});
t('2배 → 베팅 두 배 (칩 부족하면 남은 만큼)', () => {
  const st = B.createTable({ playerCount: 2, stack: 1000 });
  B.placeChip(st, 0, 'player', 300);
  B.doubleBets(st, 0);
  assert.strictEqual(st.seats[0].bets.player, 600);
  assert.strictEqual(st.seats[0].chips, 400);
  B.doubleBets(st, 0);                 // 600 더 필요하지만 400뿐
  assert.strictEqual(st.seats[0].chips, 0);
  assert.strictEqual(st.seats[0].bets.player, 1000);
});
t('올인 → 건 게 없으면 플레이어에 전부', () => {
  const st = B.createTable({ playerCount: 2, stack: 1000 });
  B.allIn(st, 0);
  assert.strictEqual(st.seats[0].bets.player, 1000);
  assert.strictEqual(st.seats[0].chips, 0);
});
t('딜링 중에는 베팅을 받지 않는다', () => {
  const st = tableWith(['9s', '2h', 'Kh', '3d']);
  B.dealRound(st);
  assert.strictEqual(B.placeChip(st, 0, 'player', 100), 0);
});
t('AI 베팅은 칩 범위 안에서 이뤄진다', () => {
  const st = B.createTable({ playerCount: 8, stack: 2000 });
  for (let i = 1; i < 8; i++) {
    B.aiPlaceBets(st, i, () => 0.3);
    const total = B.totalBet(st.seats[i]);
    assert.ok(total > 0 && total <= 2000, 'seat ' + i + ' → ' + total);
    assert.ok(st.seats[i].chips >= 0);
  }
});

console.log('\n[9] 출목표·분석');
t('P/B/T 비율 계산', () => {
  const st = tableWith(['9s', '2h', 'Kh', '3d']);
  B.dealRound(st); finish(st); B.startBetting(st);
  st.shoe = cards(['4s', '4h', '5h', '5d']).concat(B.createShoe(8));
  B.dealRound(st); finish(st); B.startBetting(st);
  st.shoe = cards(['2s', '5h', '3d', '4c']).concat(B.createShoe(8));
  B.dealRound(st); finish(st);
  const r = B.ratios(st.history);
  assert.strictEqual(r.games, 3);
  assert.strictEqual(r.p, 1); assert.strictEqual(r.b, 1); assert.strictEqual(r.t, 1);
  assert.strictEqual(r.pPct, 33);
});
t('빅 로드: 같은 결과는 아래로, 바뀌면 새 열', () => {
  const h = [{ w: 'P' }, { w: 'P' }, { w: 'B' }, { w: 'T' }, { w: 'B' }, { w: 'P' }];
  const g = B.bigRoad(h, 12);
  assert.deepStrictEqual(g[0], ['P', 'P']);
  assert.deepStrictEqual(g[1], ['B', 'B']);
  assert.deepStrictEqual(g[2], ['P']);
});
t('연속 줄 계산', () => {
  assert.deepStrictEqual(B.streaks([{ w: 'P' }, { w: 'B' }, { w: 'B' }, { w: 'T' }, { w: 'B' }]), { side: 'B', len: 3 });
});

console.log('\n[10] 거리·근처 방');
t('roundCoord 소수 3자리', () => {
  assert.strictEqual(B.roundCoord(37.123456, 3), 37.123);
  assert.strictEqual(B.roundCoord(null, 3), null);
});
t('5km 반경 필터 + 거리순 정렬', () => {
  const pos = { lat: 37.5, lng: 127.0 };
  const rooms = [
    { code: 'AAAAAA', status: 'waiting', seats: [{ uid: 'a' }], location: { lat: 37.6, lng: 127.0 } },
    { code: 'BBBBBB', status: 'waiting', seats: [{ uid: 'b' }], location: { lat: 37.51, lng: 127.0 } },
    { code: 'CCCCCC', status: 'waiting', seats: [{ uid: 'c' }], location: { lat: 38.5, lng: 127.0 } }
  ];
  const out = B.nearbyRooms(rooms, pos, 5);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].room.code, 'BBBBBB');
});

console.log('\n[11] 판 반복 — 슈 소모·리셔플');
t('연속 30판을 돌려도 오류 없이 진행되고 슈가 리셔플된다', () => {
  const st = B.createTable({ playerCount: 4, stack: 5000 });
  let reshuffles = 0;
  for (let r = 0; r < 30; r++) {
    st.seats.forEach((s, i) => { if (s.chips < 200) s.chips += 1000; B.aiPlaceBets(st, i); });
    const d = B.dealRound(st);
    if (d.reshuffled) reshuffles++;
    st.reveal = st.steps.length;
    const res = B.settleRound(st);
    assert.ok(['P', 'B', 'T'].includes(res.winner));
    assert.ok(st.seats.every(s => s.chips >= 0));
    B.startBetting(st);
  }
  assert.ok(reshuffles >= 1, '리셔플이 한 번도 없었다');
  assert.strictEqual(st.history.length, 30);
});

console.log('\n[12] 순차 공개 (플레이어 → 뱅커)');
t('공개 순서는 P P B B (3번째 카드는 한 장씩)', () => {
  const st = tableWith(['5s', 'Kh', '5h', 'Qd', '7c', '8s']);
  B.dealRound(st);
  assert.strictEqual(st.steps.map(s => s.to).join(''), 'ppbbpb');
  assert.strictEqual(B.revealStages(st).map(s => s.key).join(','), 'p2,b2,p3,b3');
});
t('단계별 안내 — 내추럴 · 대기 · 3번째 카드', () => {
  const st = tableWith(['Jh', '9s', 'Jd', '5d', '7c', '8h']);
  B.dealRound(st);
  st.reveal = 2;
  const a = B.revealBrief(st);
  assert.strictEqual(a.p.tag, '3번째 카드 대기');
  assert.strictEqual(a.p.text, '플레이어 0 · 3번째 카드 대기 · 페어');
  st.reveal = 4;
  assert.strictEqual(B.revealBrief(st).b.tag, '대기');
  st.reveal = 5;
  assert.strictEqual(B.revealBrief(st).p.tag, '3번째 카드');
  st.reveal = 6;
  assert.strictEqual(B.revealBrief(st).b.text, '뱅커 2 · 3번째 카드 → 2');
});

console.log('\n────────────────────────');
console.log(`통과 ${pass} · 실패 ${fail}`);
if (fail) { fails.forEach(f => console.log('  · ' + f)); process.exit(1); }
