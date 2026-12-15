/* 바카라 엔진 단위 테스트 — 브라우저에서 실행 (engine-tests.html)
 *  결과는 window.__testResults = { pass, fail, fails, log } 로 남는다. */
(function () {
  'use strict';
  var B = window.Bacc;
  var pass = 0, fail = 0, fails = [], log = [];
  function t(name, fn) {
    try { fn(); pass++; log.push('✓ ' + name); }
    catch (e) { fail++; fails.push(name + ' — ' + (e && e.message)); log.push('✗ ' + name + ' — ' + (e && e.message)); }
  }
  function assert(cond, msg) { if (!cond) throw new Error(msg || '조건 실패'); }
  function eq(a, b, msg) {
    if (a !== b) throw new Error((msg ? msg + ' — ' : '') + '기대 ' + JSON.stringify(b) + ', 실제 ' + JSON.stringify(a));
  }
  function deepEq(a, b, msg) {
    var x = JSON.stringify(a), y = JSON.stringify(b);
    if (x !== y) throw new Error((msg ? msg + ' — ' : '') + '기대 ' + y + ', 실제 ' + x);
  }
  function C(str) {
    var rk = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, T: 10, J: 11, Q: 12, K: 13, A: 14 };
    return { r: rk[str[0]], s: str[1] };
  }
  function cards(list) { return list.map(C); }
  function tableWith(seatCards, opts) {
    opts = opts || {};
    var st = B.createTable({ playerCount: opts.players || 2, stack: 2000 });
    var filler = B.createShoe(8);
    st.shoe = cards(seatCards).concat(filler);
    st.seats.forEach(function (s) { s.chips = 2000; s.bets = B.emptyBets(); });
    return st;
  }
  function bet(st, i, zone, amt) { return B.placeChip(st, i, zone, amt); }
  function finish(st) { st.reveal = st.steps.length; return B.settleRound(st); }

  /* ---------- 1. 카드 점수 ---------- */
  t('A=1, 2~9=숫자, 10/J/Q/K=0', function () {
    eq(B.cardValue(C('As')), 1); eq(B.cardValue(C('5h')), 5); eq(B.cardValue(C('9d')), 9);
    eq(B.cardValue(C('Tc')), 0); eq(B.cardValue(C('Jc')), 0); eq(B.cardValue(C('Qc')), 0); eq(B.cardValue(C('Kc')), 0);
  });
  t('합계의 일의 자리 (9+9=18→8, 7+8=15→5, K+9=9)', function () {
    eq(B.handScore(cards(['9s', '9h'])), 8);
    eq(B.handScore(cards(['7s', '8h'])), 5);
    eq(B.handScore(cards(['Ks', '9h'])), 9);
    eq(B.handScore(cards(['As', 'Kh'])), 1);
    eq(B.handScore(cards(['5s', '6h', '9c'])), 0);
  });
  t('내추럴 = 첫 두 장 8 또는 9', function () {
    assert(B.isNatural(cards(['9s', 'Kh'])));
    assert(B.isNatural(cards(['8s', 'Kd'])));
    assert(!B.isNatural(cards(['7s', 'Kh'])));
    assert(!B.isNatural(cards(['8s', 'Kd', '2c'])));
  });
  t('페어 = 첫 두 장 랭크 동일 (10·J는 서로 다른 랭크)', function () {
    assert(B.isPair(cards(['Ts', 'Th'])));
    assert(B.isPair(cards(['As', 'Ah'])));
    assert(!B.isPair(cards(['Ts', 'Jh'])));
    assert(!B.isPair(cards(['Ks', 'Qh'])));
  });

  /* ---------- 2. 슈 ---------- */
  t('8덱 = 416장, 각 카드 8장씩', function () {
    var shoe = B.createShoe();
    eq(shoe.length, 416);
    var cnt = {};
    shoe.forEach(function (c) { var k = B.cardId(c); cnt[k] = (cnt[k] || 0) + 1; });
    eq(Object.keys(cnt).length, 52);
    Object.keys(cnt).forEach(function (k) { eq(cnt[k], 8, k); });
  });
  t('남은 카드 20장 미만이면 새 슈로 교체', function () {
    var st = B.createTable({ playerCount: 2, stack: 2000 });
    st.shoe = st.shoe.slice(0, 10);
    assert(B.ensureShoe(st));
    eq(st.shoe.length, 416);
  });
  t('셔플 결과가 매번 같지 않다', function () {
    var a = B.shuffle(B.createShoe()).map(B.cardId).join('');
    var b = B.shuffle(B.createShoe()).map(B.cardId).join('');
    assert(a !== b);
  });

  /* ---------- 3. 플레이어 3번째 카드 ---------- */
  t('플레이어 0~5 히트', function () { [0, 1, 2, 3, 4, 5].forEach(function (s) { assert(B.playerShouldDraw(s), 'score ' + s); }); });
  t('플레이어 6~7 스탠드', function () { [6, 7].forEach(function (s) { assert(!B.playerShouldDraw(s), 'score ' + s); }); });

  /* ---------- 4. 뱅커 3번째 카드 (전수) ---------- */
  var BANKER_TABLE = {
    0: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    1: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    2: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
    3: [1, 1, 1, 1, 1, 1, 1, 1, 0, 1],
    4: [0, 0, 1, 1, 1, 1, 1, 1, 0, 0],
    5: [0, 0, 0, 0, 1, 1, 1, 1, 0, 0],
    6: [0, 0, 0, 0, 0, 0, 1, 1, 0, 0],
    7: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
  };
  t('표준 테이블 8점수 × 10장 = 80가지 모두 일치', function () {
    for (var bs = 0; bs <= 7; bs++) {
      for (var p3 = 0; p3 <= 9; p3++) {
        eq(B.bankerShouldDraw(bs, true, p3) ? 1 : 0, BANKER_TABLE[bs][p3], '뱅커 ' + bs + ' · P3 ' + p3);
      }
    }
  });
  t('플레이어 스탠드 시: 뱅커 0~5 히트 / 6~7 스탠드', function () {
    for (var bs = 0; bs <= 5; bs++) assert(B.bankerShouldDraw(bs, false, null), 'banker ' + bs);
    [6, 7].forEach(function (s) { assert(!B.bankerShouldDraw(s, false, null), 'banker ' + s); });
  });

  /* ---------- 5. 내추럴 ---------- */
  t('플레이어 9 내추럴 → 양쪽 스탠드 (4장)', function () {
    var st = tableWith(['9s', '5h', 'Kh', '3d']);
    B.dealRound(st);
    eq(st.steps.length, 4);
    assert(st.naturalP);
    eq(st.pScore, 9);
    var res = finish(st);
    eq(res.winner, 'P');
    assert(/내추럴/.test(res.reasons[0]));
  });
  t('9 대 9 → 타이 내추럴, 4장', function () {
    var st = tableWith(['4s', '6h', '5h', '3d']);
    B.dealRound(st);
    eq(st.pScore, 9); eq(st.bScore, 9);
    eq(st.steps.length, 4);
    eq(finish(st).winner, 'T');
  });
  t('내추럴 8 대 7 → 플레이어 승 · 4장에서 종료', function () {
    var st = tableWith(['8s', '2h', 'Kh', '5d']);
    B.dealRound(st);
    assert(st.naturalP && !st.naturalB);
    eq(st.steps.length, 4);
    eq(B.settleRound(st).winner, 'P');
  });

  /* ---------- 6. 3번째 카드 ---------- */
  t('플레이어 7 → 스탠드 (내추럴 아님, 4장)', function () {
    var st = tableWith(['2s', '3h', '5h', '6d']);
    // P = 2+5 = 7, B = 3+6 = 9 → 뱅커 내추럴
    B.dealRound(st);
    eq(st.steps.length, 4);
    eq(st.pScore, 7);
  });
  t('플레이어 0 · 뱅커 0 → 둘 다 히트 (6장)', function () {
    var st = tableWith(['5s', 'Kh', '5h', 'Qd', '7c', '8s']);
    B.dealRound(st);
    eq(st.steps.length, 6);
    eq(st.pScore, 7);
    eq(st.bScore, 8);
    var res = finish(st);
    eq(res.winner, 'B');
    assert(res.playerDrew && res.bankerDrew);
  });
  t('플레이어 6 스탠드 → 뱅커 4는 히트 (5장)', function () {
    var st = tableWith(['6s', '4h', 'Kh', 'Qd', '9c']);
    B.dealRound(st);
    eq(st.playerDrew, false);
    eq(st.bankerDrew, true);
    eq(st.steps.length, 5);
    eq(st.bScore, 3);
    eq(finish(st).winner, 'P');
  });
  t('뱅커 3 · P3=8 → 스탠드', function () {
    var st = tableWith(['2s', '3h', '3h', 'Kd', '8c']);
    B.dealRound(st);
    eq(st.p3, 8);
    eq(st.bScore, 3);
    eq(st.bankerDrew, false);
    eq(st.steps.length, 5);
  });
  t('뱅커 3 · P3=7 → 히트', function () {
    var st = tableWith(['2s', '3h', '3h', 'Kd', '7c', '9s']);
    B.dealRound(st);
    eq(st.bankerDrew, true);
    eq(st.steps.length, 6);
  });
  t('뱅커 6 · P3=5 → 스탠드 / P3=6 → 히트', function () {
    var a = tableWith(['2s', '4h', '3h', '2d', '5c']);
    B.dealRound(a);
    eq(a.bScore, 6); eq(a.p3, 5); eq(a.bankerDrew, false); eq(a.steps.length, 5);
    var b = tableWith(['2s', '4h', '3h', '2d', '6c', '9s']);
    B.dealRound(b);
    eq(b.p3, 6); eq(b.bankerDrew, true); eq(b.steps.length, 6);
  });

  /* ---------- 7. 정산 ---------- */
  t('플레이어 1:1 (1,000 → +1,000)', function () {
    var st = tableWith(['9s', '2h', 'Kh', '3d']);
    bet(st, 0, 'player', 1000);
    B.dealRound(st);
    var res = finish(st);
    eq(res.winner, 'P');
    eq(res.seats[0].net, 1000);
    eq(st.seats[0].chips, 3000);
  });
  t('뱅커 1:0.95 — 1,000 → +950', function () {
    var st = tableWith(['2s', '5h', '3d', '4c']);
    bet(st, 0, 'banker', 1000);
    B.dealRound(st);
    var res = finish(st);
    eq(res.winner, 'B');
    eq(res.seats[0].net, 950);
    eq(st.seats[0].chips, 2950);
    eq(res.seats[0].detail[0].commission, 50);
  });
  t('뱅커 커미션 칩 단위 내림 — 150 → +142', function () {
    var st = tableWith(['2s', '5h', '3d', '4c']);
    bet(st, 0, 'banker', 150);
    B.dealRound(st);
    var res = finish(st);
    eq(res.seats[0].net, 142);
    eq(st.seats[0].chips, 2142);
  });
  t('타이 → 플레이어·뱅커 베팅 원금 반환', function () {
    var st = tableWith(['4s', '4h', '5h', '5d']);
    bet(st, 0, 'player', 500);
    bet(st, 0, 'banker', 300);
    B.dealRound(st);
    var res = finish(st);
    eq(res.winner, 'T');
    eq(res.seats[0].net, 0);
    eq(st.seats[0].chips, 2000);
  });
  t('타이 8:1 — 100 → +800', function () {
    var st = tableWith(['4s', '4h', '5h', '5d']);
    bet(st, 0, 'tie', 100);
    B.dealRound(st);
    var res = finish(st);
    eq(res.seats[0].net, 800);
    eq(st.seats[0].chips, 2800);
  });
  t('타이 베팅은 타이가 아니면 잃는다', function () {
    var st = tableWith(['9s', '2h', 'Kh', '3d']);
    bet(st, 0, 'tie', 400);
    B.dealRound(st);
    eq(finish(st).seats[0].net, -400);
  });
  t('플레이어 페어 11:1 — 100 → +1,100', function () {
    var st = tableWith(['7s', '2h', '7h', '3d', '9c', 'Kc']);
    bet(st, 0, 'pPair', 100);
    B.dealRound(st);
    var res = finish(st);
    assert(res.pPair);
    eq(res.winner, 'B');
    eq(res.seats[0].net, 1100);
    eq(st.seats[0].chips, 3100);
  });
  t('뱅커 페어 11:1 — 100 → +1,100', function () {
    var st = tableWith(['2s', 'Ks', '3h', 'Kd', '9c', '2c']);
    bet(st, 0, 'bPair', 100);
    B.dealRound(st);
    var res = finish(st);
    assert(res.bPair);
    eq(res.seats[0].net, 1100);
  });
  t('페어가 아니면 페어 베팅은 잃는다', function () {
    var st = tableWith(['9s', '2h', 'Kh', '3d']);
    bet(st, 0, 'pPair', 200);
    bet(st, 0, 'bPair', 200);
    B.dealRound(st);
    eq(finish(st).seats[0].net, -400);
  });
  t('여러 구역 동시 베팅 손익 합산', function () {
    var st = tableWith(['9s', '2h', 'Kh', '3d']);
    bet(st, 0, 'player', 1000);
    bet(st, 0, 'banker', 500);
    bet(st, 0, 'tie', 200);
    bet(st, 0, 'pPair', 100);
    B.dealRound(st);
    var res = finish(st);
    eq(res.seats[0].net, 200);
    eq(st.seats[0].chips, 2200);
  });
  t('베팅하지 않은 좌석은 손익 0', function () {
    var st = tableWith(['9s', '2h', 'Kh', '3d']);
    B.dealRound(st);
    var res = finish(st);
    eq(res.seats[1].net, 0);
    eq(st.seats[1].chips, 2000);
  });
  t('칩 보존: 전체 칩 변화 = 지급된 금액', function () {
    var st = tableWith(['5s', 'Kh', '5h', 'Qd', '7c', '8s']);
    bet(st, 0, 'player', 300); bet(st, 1, 'banker', 300);
    var start = st.seats.reduce(function (a, s) { return a + s.chips + B.totalBet(s); }, 0);
    B.dealRound(st);
    finish(st);
    var end = st.seats.reduce(function (a, s) { return a + s.chips; }, 0);
    eq(end - start, -15);   // 내 300 패 · 상대 뱅커 300 → +285
  });

  /* ---------- 8. 베팅 조작 ---------- */
  t('베팅은 칩 한도를 넘지 않는다', function () {
    var st = B.createTable({ playerCount: 2, stack: 500 });
    eq(B.placeChip(st, 0, 'player', 800), 500);
    eq(st.seats[0].chips, 0);
    eq(B.placeChip(st, 0, 'player', 100), 0);
  });
  t('초기화 → 베팅 전액 반환', function () {
    var st = B.createTable({ playerCount: 2, stack: 2000 });
    B.placeChip(st, 0, 'player', 500);
    B.placeChip(st, 0, 'tie', 200);
    eq(B.clearBets(st, 0), 700);
    eq(st.seats[0].chips, 2000);
  });
  t('재베팅 → 직전 판과 같은 금액', function () {
    var st = tableWith(['9s', '2h', 'Kh', '3d']);
    B.placeChip(st, 0, 'player', 400);
    B.placeChip(st, 0, 'tie', 100);
    B.dealRound(st); finish(st);
    B.startBetting(st);
    eq(B.rebet(st, 0), 500);
    eq(st.seats[0].bets.player, 400);
  });
  t('2배 → 베팅 두 배 (칩 부족하면 남은 만큼)', function () {
    var st = B.createTable({ playerCount: 2, stack: 1000 });
    B.placeChip(st, 0, 'player', 300);
    B.doubleBets(st, 0);
    eq(st.seats[0].bets.player, 600);
    eq(st.seats[0].chips, 400);
    B.doubleBets(st, 0);
    eq(st.seats[0].chips, 0);
    eq(st.seats[0].bets.player, 1000);
  });
  t('올인 → 건 게 없으면 플레이어에 전부', function () {
    var st = B.createTable({ playerCount: 2, stack: 1000 });
    B.allIn(st, 0);
    eq(st.seats[0].bets.player, 1000);
    eq(st.seats[0].chips, 0);
  });
  t('딜링 중에는 베팅을 받지 않는다', function () {
    var st = tableWith(['9s', '2h', 'Kh', '3d']);
    B.dealRound(st);
    eq(B.placeChip(st, 0, 'player', 100), 0);
  });
  t('AI 베팅은 칩 범위 안에서 이뤄진다', function () {
    var st = B.createTable({ playerCount: 8, stack: 2000 });
    for (var i = 1; i < 8; i++) {
      B.aiPlaceBets(st, i, function () { return 0.3; });
      var total = B.totalBet(st.seats[i]);
      assert(total > 0 && total <= 2000, 'seat ' + i + ' → ' + total);
      assert(st.seats[i].chips >= 0);
    }
  });

  /* ---------- 9. 출목표 ---------- */
  t('P/B/T 비율 계산', function () {
    var st = tableWith(['9s', '2h', 'Kh', '3d']);
    B.dealRound(st); finish(st); B.startBetting(st);
    st.shoe = cards(['4s', '4h', '5h', '5d']).concat(B.createShoe(8));
    B.dealRound(st); finish(st); B.startBetting(st);
    st.shoe = cards(['2s', '5h', '3d', '4c']).concat(B.createShoe(8));
    B.dealRound(st); finish(st);
    var r = B.ratios(st.history);
    eq(r.games, 3);
    eq(r.p, 1); eq(r.b, 1); eq(r.t, 1);
    eq(r.pPct, 33);
  });
  t('빅 로드: 같은 결과는 아래로, 바뀌면 새 열', function () {
    var h = [{ w: 'P' }, { w: 'P' }, { w: 'B' }, { w: 'T' }, { w: 'B' }, { w: 'P' }];
    var g = B.bigRoad(h, 12);
    deepEq(g[0], ['P', 'P']);
    deepEq(g[1], ['B', 'B']);
    deepEq(g[2], ['P']);
  });
  t('연속 줄 계산', function () {
    deepEq(B.streaks([{ w: 'P' }, { w: 'B' }, { w: 'B' }, { w: 'T' }, { w: 'B' }]), { side: 'B', len: 3 });
  });

  /* ---------- 10. 거리 ---------- */
  t('roundCoord 소수 3자리', function () {
    eq(B.roundCoord(37.123456, 3), 37.123);
    eq(B.roundCoord(null, 3), null);
  });
  t('5km 반경 필터 (거리순)', function () {
    var pos = { lat: 37.5, lng: 127.0 };
    var rooms = [
      { code: 'AAAAAA', status: 'waiting', seats: [{ uid: 'a' }], location: { lat: 37.6, lng: 127.0 } },
      { code: 'BBBBBB', status: 'waiting', seats: [{ uid: 'b' }], location: { lat: 37.51, lng: 127.0 } },
      { code: 'CCCCCC', status: 'waiting', seats: [{ uid: 'c' }], location: { lat: 38.5, lng: 127.0 } }
    ];
    var out = B.nearbyRooms(rooms, pos, 5);
    eq(out.length, 1);
    eq(out[0].room.code, 'BBBBBB');
  });

  /* ---------- 11. 순차 공개 (플레이어 → 뱅커) ---------- */
  function sides(st) { return st.steps.map(function (s) { return s.to; }).join(''); }
  function keys(st) { return B.revealStages(st).map(function (s) { return s.key; }).join(','); }
  t('공개 순서: P1 P2 B1 B2 (내추럴 4장)', function () {
    var st = tableWith(['9s', '5h', 'Kh', '3d']);
    B.dealRound(st);
    eq(sides(st), 'ppbb');
    eq(st.steps.map(function (s) { return s.n; }).join(''), '0101');
    eq(keys(st), 'p2,b2');
  });
  t('공개 순서: 플레이어 스탠드 · 뱅커 히트 5장 → p2,b2,b3', function () {
    var st = tableWith(['6s', '4h', 'Kh', 'Qd', '9c']);
    B.dealRound(st);
    eq(sides(st), 'ppbbb');
    eq(keys(st), 'p2,b2,b3');
  });
  t('공개 순서: 6장 → p2,b2,p3,b3', function () {
    var st = tableWith(['5s', 'Kh', '5h', 'Qd', '7c', '8s']);
    B.dealRound(st);
    eq(sides(st), 'ppbbpb');
    eq(keys(st), 'p2,b2,p3,b3');
  });
  t('단계 안내: 플레이어 8 내추럴 → 뱅커 8 내추럴', function () {
    var st = tableWith(['8s', '2h', 'Kh', '6d']);
    B.dealRound(st);
    st.reveal = 2;
    var a = B.revealBrief(st);
    eq(a.stage.key, 'p2');
    eq(a.p.score, 8);
    eq(a.p.tag, '내추럴');
    eq(a.p.text, '플레이어 8 · 내추럴 8!');
    eq(a.b.cards, 0);
    eq(a.hint, '플레이어 8 · 내추럴 8!');
    st.reveal = 4;
    var b = B.revealBrief(st);
    eq(b.stage.key, 'b2');
    eq(b.b.tag, '내추럴');
    eq(b.b.text, '뱅커 8 · 내추럴 8!');
    eq(b.hint, '뱅커 8 · 내추럴 8!');
  });
  t('단계 안내: 플레이어 7 스탠드 (뱅커 내추럴)', function () {
    var st = tableWith(['2s', '9h', '5h', 'Kd']);
    B.dealRound(st);
    eq(st.steps.length, 4);
    st.reveal = 2;
    var a = B.revealBrief(st);
    eq(a.p.score, 7);
    eq(a.p.tag, '스탠드');
    eq(a.p.text, '플레이어 7 · 스탠드');
  });
  t('단계 안내: 플레이어 0 페어 → 3번째 카드 대기 → 뱅커 대기 → 결정', function () {
    var st = tableWith(['Jh', '9s', 'Jd', '5d', '7c', '8h']);
    B.dealRound(st);
    eq(sides(st), 'ppbbpb');
    st.reveal = 2;
    var a = B.revealBrief(st);
    eq(a.p.score, 0);
    assert(a.p.pair);
    eq(a.p.tag, '3번째 카드 대기');
    eq(a.p.text, '플레이어 0 · 3번째 카드 대기 · 페어');
    st.reveal = 4;
    var b = B.revealBrief(st);
    eq(b.stage.key, 'b2');
    eq(b.b.score, 4);
    eq(b.b.tag, '대기');
    assert(!b.b.pair);
    st.reveal = 5;
    var c = B.revealBrief(st);
    eq(c.stage.key, 'p3');
    eq(c.p.score, 7);
    eq(c.p.tag, '3번째 카드');
    eq(c.b.tag, '3번째 카드 대기');
    eq(c.hint, '플레이어 7 · 3번째 카드 → 7 · 페어');
    st.reveal = 6;
    var d = B.revealBrief(st);
    eq(d.stage.key, 'b3');
    eq(d.b.score, 2);
    eq(d.b.tag, '3번째 카드');
  });
  t('단계 안내: 플레이어 4 · 뱅커 내추럴 — 공개 전엔 3번째 대기, 뱅커가 열리면 스탠드', function () {
    var st = tableWith(['4s', '9h', 'Kh', 'Kd']);   // P 4 / B 9 내추럴
    B.dealRound(st);
    eq(st.steps.length, 4);
    eq(st.playerDrew, false);
    st.reveal = 2;
    var a = B.revealBrief(st);
    eq(a.p.tag, '3번째 카드 대기');                  // 뱅커 내추럴을 미리 흘리지 않는다
    eq(a.p.text, '플레이어 4 · 3번째 카드 대기');
    st.reveal = 4;
    var b = B.revealBrief(st);
    eq(b.p.tag, '스탠드');
    eq(b.b.tag, '내추럴');
  });
  t('단계 안내: 뱅커 7 스탠드', function () {
    var st = tableWith(['6s', '2h', 'Kh', '5d']);   // P 6 스탠드 / B 7 스탠드
    B.dealRound(st);
    eq(st.steps.length, 4);
    st.reveal = 4;
    var a = B.revealBrief(st);
    eq(a.p.tag, '스탠드');
    eq(a.b.tag, '스탠드');
    eq(a.b.text, '뱅커 7 · 스탠드');
  });
  t('참가자 화면(view)에서도 같은 순서·안내', function () {
    var view = {
      stepCount: 6, reveal: 4, playerDrew: true, bankerDrew: true,
      seq: ['p', 'p', 'b', 'b', 'p', 'b'],
      steps: [
        { to: 'p', card: C('Jh') }, { to: 'p', card: C('Jd') },
        { to: 'b', card: C('9s') }, { to: 'b', card: C('5d') }
      ]
    };
    var b = B.revealBrief(view);
    eq(b.stage.key, 'b2');
    eq(b.p.score, 0);
    eq(b.b.score, 4);
    eq(b.b.tag, '대기');
    eq(b.total, 6);
    eq(B.revealStages(view).length, 4);
  });
  t('공개가 끝나면 두 손 모두 최종 점수·조합', function () {
    var st = tableWith(['5s', 'Kh', '5h', 'Qd', '7c', '8s']);
    B.dealRound(st);
    st.reveal = st.steps.length;
    var b = B.revealBrief(st);
    eq(b.p.score, 7);
    eq(b.b.score, 8);
    eq(b.p.tag, '3번째 카드');
    eq(b.b.tag, '3번째 카드');
  });

  /* ---------- 12. 반복 ---------- */
  t('연속 100판 진행 — 오류 없음 + 리셔플 발생', function () {
    var st = B.createTable({ playerCount: 4, stack: 5000 });
    var reshuffles = 0;
    for (var r = 0; r < 100; r++) {
      st.seats.forEach(function (s, i) { if (s.chips < 200) s.chips += 1000; B.aiPlaceBets(st, i); });
      var d = B.dealRound(st);
      if (d.reshuffled) reshuffles++;
      st.reveal = st.steps.length;
      var res = B.settleRound(st);
      assert(['P', 'B', 'T'].indexOf(res.winner) >= 0, 'winner ' + res.winner);
      assert(st.seats.every(function (s) { return s.chips >= 0; }));
      assert(st.steps.length >= 4 && st.steps.length <= 6, 'steps ' + st.steps.length);
      B.startBetting(st);
    }
    assert(reshuffles >= 1, '리셔플이 한 번도 없었다');
    eq(st.history.length, 100);
  });

  window.__testResults = { pass: pass, fail: fail, fails: fails, log: log };
  var sum = document.getElementById('summary');
  if (sum) sum.textContent = '통과 ' + pass + ' · 실패 ' + fail;
  var out = document.getElementById('out');
  if (out) log.forEach(function (l) {
    var li = document.createElement('li');
    li.className = l[0] === '✓' ? 'pass' : 'fail';
    li.textContent = l;
    out.appendChild(li);
  });
})();
