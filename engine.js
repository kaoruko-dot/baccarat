/*! 바카라(Punto Banco) 엔진 v1.0 — 순수 로직 (DOM 없음)
 *  카드: {r: 2..14, s: 's'|'h'|'d'|'c'}   (r: 11=J, 12=Q, 13=K, 14=A)
 *  노드/브라우저 양쪽에서 쓸 수 있게 글로벌 Bacc 으로 노출.
 *
 *  규칙 요약
 *   · 8덱(416장) 슈, 카드 점수 A=1 · 2~9=숫자 · 10/J/Q/K=0, 합계의 일의 자리가 점수
 *   · 처음 두 장으로 8·9(내추럴)면 양쪽 모두 스탠드
 *   · 플레이어: 0~5 히트, 6~7 스탠드
 *   · 뱅커: 플레이어가 스탠드했으면 0~5 히트 / 플레이어가 3번째를 뽑았으면 표준 드로우 테이블
 *   · 배당: 플레이어 1:1 · 뱅커 1:0.95(5% 커미션, 칩 단위 내림) · 타이 8:1 · 페어 11:1
 *     타이일 때 플레이어·뱅커 베팅은 원금 반환(push)
 */
(function (global) {
  'use strict';

  var RANK_CHARS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
  var SUITS = ['s', 'h', 'd', 'c'];
  var SUIT_SYMBOL = { s: '♠', h: '♥', d: '♦', c: '♣' };
  var SUIT_NAME = { s: '스페이드', h: '하트', d: '다이아', c: '클럽' };

  var DECKS = 8;                 // 8덱 슈
  var SHOE_SIZE = DECKS * 52;    // 416장
  var RESHUFFLE_AT = 20;         // 남은 카드가 이보다 적으면 다음 판 전에 새 슈
  var ZONES = ['player', 'banker', 'tie', 'pPair', 'bPair'];
  var ZONE_NAME = {
    player: '플레이어', banker: '뱅커', tie: '타이', pPair: '플레이어 페어', bPair: '뱅커 페어'
  };
  var ZONE_ODDS = { player: '1:1', banker: '1:0.95', tie: '8:1', pPair: '11:1', bPair: '11:1' };
  var CHIP_STEPS = [100, 500, 1000, 5000];
  var AI_NAMES = ['레오', '미나', '하진', '도윤', '유리', '건우', '소라', '태오', '나비', '지후', '아린', '서준'];

  /* ---------- 카드 ---------- */
  function createDeck() {
    var d = [];
    for (var si = 0; si < SUITS.length; si++) {
      for (var r = 2; r <= 14; r++) d.push({ r: r, s: SUITS[si] });
    }
    return d;
  }
  function createShoe(decks) {
    var out = [];
    var n = decks || DECKS;
    for (var i = 0; i < n; i++) out = out.concat(createDeck());
    return out;
  }
  function cardId(c) { return RANK_CHARS[c.r - 2] + c.s; }
  function parseCard(id) {
    var s = String(id || '').trim();
    var r = RANK_CHARS.indexOf(s[0]) + 2;
    return (r >= 2 && s.length > 1) ? { r: r, s: s[1] } : null;
  }
  function rankLabel(r) {
    return r === 14 ? 'A' : r === 13 ? 'K' : r === 12 ? 'Q' : r === 11 ? 'J' : r === 10 ? '10' : String(r);
  }
  // 바카라 점수 — 10·J·Q·K 는 0, A 는 1
  function cardValue(c) {
    var r = (typeof c === 'number') ? c : (c && c.r);
    if (r == null) return 0;
    if (r === 14) return 1;          // A = 1
    if (r >= 10) return 0;           // 10 · J · Q · K = 0
    return r;
  }
  function suitSymbol(c) { return SUIT_SYMBOL[c.s]; }
  function shuffle(deck, rng) {
    rng = rng || Math.random;
    for (var i = deck.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = deck[i]; deck[i] = deck[j]; deck[j] = t;
    }
    return deck;
  }

  /* ---------- 점수 · 판정 ---------- */
  function handScore(cards) {
    var n = 0;
    (cards || []).forEach(function (c) { n += cardValue(c); });
    return n % 10;
  }
  function isNatural(cards) {
    return (cards || []).length === 2 && handScore(cards) >= 8;
  }
  // 페어: 처음 두 장의 '랭크'가 같을 때 (10·J·Q·K 는 서로 다른 랭크)
  function isPair(cards) {
    return (cards || []).length >= 2 && cards[0].r === cards[1].r;
  }

  /* 플레이어 3번째 카드 규칙: 0~5 히트, 6~7 스탠드 */
  function playerShouldDraw(score) { return score <= 5; }

  /* 뱅커 3번째 카드 규칙
   *  playerDrew=false → 뱅커 0~5 히트, 6~7 스탠드
   *  playerDrew=true  → 표준 드로우 테이블 (p3 = 플레이어 3번째 카드의 점수)
   */
  function bankerShouldDraw(bankerScore, playerDrew, p3) {
    if (bankerScore >= 7) return false;
    if (!playerDrew) return bankerScore <= 5;
    var v = Number(p3);
    switch (bankerScore) {
      case 0: case 1: case 2: return true;
      case 3: return v !== 8;
      case 4: return v >= 2 && v <= 7;
      case 5: return v >= 4 && v <= 7;
      case 6: return v === 6 || v === 7;
      default: return false;
    }
  }
  // 왜 뽑았는지 / 왜 안 뽑았는지 (튜토리얼·결과 설명용)
  function bankerRuleText(bankerScore, playerDrew, p3) {
    if (bankerScore >= 7) return '뱅커 ' + bankerScore + ' → 스탠드 (7 이상)';
    if (!playerDrew) {
      return bankerScore <= 5
        ? '플레이어가 스탠드 → 뱅커 ' + bankerScore + '은 0~5라 히트'
        : '플레이어가 스탠드 → 뱅커 ' + bankerScore + '은 6~7이라 스탠드';
    }
    var t = {
      0: '0~2는 무조건 히트', 1: '0~2는 무조건 히트', 2: '0~2는 무조건 히트',
      3: '3은 플레이어 3번째 카드가 8이 아니면 히트',
      4: '4는 플레이어 3번째 카드가 2~7이면 히트',
      5: '5는 플레이어 3번째 카드가 4~7이면 히트',
      6: '6은 플레이어 3번째 카드가 6·7이면 히트'
    }[bankerScore] || '';
    var draw = bankerShouldDraw(bankerScore, true, p3);
    return '뱅커 ' + bankerScore + ' · 플레이어 3번째 카드 ' + p3 + ' → ' + (draw ? '히트' : '스탠드') + ' (' + t + ')';
  }

  /* ---------- 순차 공개 (플레이어 → 뱅커) ----------
   *  카드는 실제 딜링 순서(P,B,P,B,(P3),(B3))로 뽑지만, 화면에는 손 단위로 공개한다.
   *  플레이어 두 장 → 뱅커 두 장 → 플레이어 3번째 → 뱅커 3번째
   */
  var STAGE_DEFS = [
    { key: 'p2', to: 'p', upto: 2, label: '플레이어 두 장' },
    { key: 'b2', to: 'b', upto: 4, label: '뱅커 두 장' },
    { key: 'p3', to: 'p', upto: 5, label: '플레이어 3번째 카드' },
    { key: 'b3', to: 'b', upto: 6, label: '뱅커 3번째 카드' }
  ];
  function totalSteps(st) {
    if (!st) return 0;
    if (typeof st.stepCount === 'number') return st.stepCount;
    return (st.steps || []).length;
  }
  /* 이 판에서 공개할 단계 목록 ([p2, b2] 또는 +p3 +b3)
   *  앞 두 장은 플레이어·뱅커 각각 한 단계, 3번째 카드는 한 장씩 한 단계
   */
  function seqOf(st) {
    if (!st) return [];
    if (st.seq && st.seq.length) return st.seq.slice();
    return (st.steps || []).map(function (s) { return s.to; });
  }
  function revealStages(st, total) {
    var n = (total == null) ? totalSteps(st) : total;
    if (n < 4) return [];
    var sides = seqOf(st).slice(0, n);
    if (sides.length < n) return [];            // 공개 순서를 아직 모를 때
    var out = [
      { key: 'p2', to: 'p', upto: 2, label: '플레이어 두 장' },
      { key: 'b2', to: 'b', upto: 4, label: '뱅커 두 장' }
    ];
    for (var i = 4; i < n; i++) {
      var to = sides[i] === 'b' ? 'b' : 'p';
      out.push({ key: to === 'p' ? 'p3' : 'b3', to: to, upto: i + 1, label: to === 'p' ? '플레이어 3번째 카드' : '뱅커 3번째 카드' });
    }
    return out;
  }
  /* 지금 화면에 보이는 마지막 단계 (없으면 null) */
  function stageFor(st, shown) {
    var n = (shown == null) ? ((st && st.reveal) || 0) : shown;
    var list = revealStages(st);
    var out = null;
    for (var i = 0; i < list.length; i++) if (n >= list[i].upto) out = list[i];
    return out;
  }

  /* 손 하나의 현재 점수·조합 안내
   *  opts.side        'p' | 'b'
   *  opts.drewThird   이 손이 3번째 카드를 받을 예정(아직 공개 전)
   *  opts.stand       이 손이 3번째 카드 없이 스탠드
   *  opts.waiting     뱅커처럼 상대 카드를 봐야 결정되는 상태
   */
  function handBrief(cards, opts) {
    opts = opts || {};
    var side = opts.side === 'b' ? 'b' : 'p';
    var name = side === 'b' ? '뱅커' : '플레이어';
    var list = cards || [];
    var n = list.length;
    var score = n ? handScore(list) : null;
    var pair = n >= 2 ? isPair(list) : false;
    var tag = '', desc = '', final = false;
    if (n < 2) {
      if (n === 1) { tag = '한 장'; desc = '카드 더 받는 중'; }
    } else if (n === 2 && score >= 8) {
      tag = '내추럴'; desc = '내추럴 ' + score + '!'; final = true;
    } else if (n >= 3) {
      tag = '3번째 카드'; desc = '3번째 카드 → ' + score; final = true;
    } else if (opts.drewThird) {
      tag = '3번째 카드 대기'; desc = '3번째 카드 대기';
    } else if (opts.waiting) {
      tag = '대기'; desc = '플레이어 카드 확인 후 결정';
    } else {
      tag = '스탠드'; desc = '스탠드'; final = true;
    }
    return {
      side: side, name: name, cards: n, score: score, pair: pair,
      tag: tag, desc: desc, final: final,
      text: n ? (name + ' ' + score + (desc ? ' · ' + desc : '') + (pair ? ' · 페어' : '')) : ''
    };
  }

  /* 공개된 카드만 보고 두 손의 상태와 지금 막 공개된 손을 알려 준다
   *  · 아직 안 열린 카드(상대 카드)의 정보는 쓰지 않는다 — 공개 전 내추럴이 새지 않도록
   *  (엔진 상태와 온라인 참가자 화면(view) 모두에 쓸 수 있다)
   */
  function revealBrief(st) {
    st = st || {};
    var steps = st.steps || [];
    var total = totalSteps(st);
    var shown = (typeof st.reveal === 'number') ? st.reveal : Math.min(total, steps.length);
    shown = Math.max(0, Math.min(shown, steps.length));
    var p = [], b = [];
    for (var i = 0; i < shown; i++) (steps[i].to === 'p' ? p : b).push(steps[i].card);
    var pScore = p.length >= 2 ? handScore(p) : null;
    var bScore = b.length >= 2 ? handScore(b) : null;
    var naturalSeen = (pScore != null && pScore >= 8) || (bScore != null && bScore >= 8);
    var pDraw3 = false, bDraw3 = false, bWait = false;
    if (!naturalSeen) {
      if (pScore != null && pScore <= 5) pDraw3 = true;               // 플레이어: 0~5는 히트
      if (bScore != null) {
        if (p.length >= 3) bDraw3 = bankerShouldDraw(bScore, true, cardValue(p[2]));
        else if (pDraw3) bWait = true;                               // 플레이어 3번째 카드를 봐야 결정
        else bDraw3 = bankerShouldDraw(bScore, false, null);
      }
    }
    var pB = handBrief(p, { side: 'p', drewThird: pDraw3 && p.length < 3 });
    var bB = handBrief(b, { side: 'b', drewThird: bDraw3 && b.length < 3, waiting: bWait && b.length < 3 });
    var stage = stageFor(st, shown);
    var cur = stage ? (stage.to === 'b' ? bB : pB) : null;
    return {
      shown: shown, total: total, p: pB, b: bB,
      stage: stage, current: cur, hint: cur ? cur.text : '',
      pDraw3: pDraw3, bDraw3: bDraw3,
      pDrew: (typeof st.playerDrew === 'boolean') ? !!st.playerDrew : total >= 5,
      bDrew: (typeof st.bankerDrew === 'boolean') ? !!st.bankerDrew : total >= 6
    };
  }

  /* ---------- 슈 ---------- */
  function shuffleShoe(st, rng) {
    st.shoe = shuffle(createShoe(DECKS), rng);
    st.shoeSize = SHOE_SIZE;
    st.shoeShuffledAt = st.roundNo || 0;
    return st.shoe;
  }
  function ensureShoe(st, rng) {
    if (!st.shoe || !st.shoe.length) { shuffleShoe(st, rng); return true; }
    if (st.shoe.length < RESHUFFLE_AT) { shuffleShoe(st, rng); return true; }
    return false;
  }
  function drawCard(st) {
    if (!st.shoe.length) shuffleShoe(st);
    return st.shoe.shift();
  }

  /* ---------- 테이블 · 좌석 ---------- */
  function emptyBets() { return { player: 0, banker: 0, tie: 0, pPair: 0, bPair: 0 }; }
  function makeSeat(def, i) {
    return {
      i: i,
      name: def.name || ('플레이어 ' + (i + 1)),
      isHuman: !!def.isHuman,
      isBot: !!def.isBot,
      uid: def.uid || null,
      chips: Math.max(0, Math.floor(def.chips || 0)),
      bets: emptyBets(),
      lastBets: emptyBets(),
      net: 0,
      wins: 0,
      rounds: 0,
      left: false
    };
  }
  function createTableFromSeats(defs, opts) {
    opts = opts || {};
    var st = {
      seats: (defs || []).map(function (d, i) { return makeSeat(d, i); }),
      stack: opts.stack || 2000,
      roundNo: 0,
      phase: 'betting',          // betting | dealing | result | settled
      shoe: [],
      shoeSize: SHOE_SIZE,
      player: [],
      banker: [],
      steps: [],                 // [{to:'p'|'b', card:{…}, n:몇번째}]
      reveal: 0,                 // 지금까지 공개한 카드 수
      result: null,
      history: [],               // 판별 결과 (로드맵)
      bettingLimit: opts.bettingLimit || 30,
      bettingDeadline: null,
      legacy: []                 // 이전 판 상세 (최근 30판)
    };
    shuffleShoe(st);
    return st;
  }
  function createTable(opts) {
    opts = opts || {};
    var n = Math.max(2, Math.min(8, opts.playerCount || 4));
    var stack = Math.max(100, opts.stack || 2000);
    var names = AI_NAMES.slice();
    var defs = [];
    for (var i = 0; i < n; i++) defs.push({ name: i === 0 ? '나' : names[(i - 1) % names.length], isHuman: i === 0, isBot: i > 0, chips: stack, uid: null });
    var st = createTableFromSeats(defs, { stack: stack, bettingLimit: opts.bettingLimit });
    st.sb = opts.sb; st.bb = opts.bb;   // (설정 호환용 — 바카라에서는 쓰지 않는다)
    return st;
  }
  function totalBet(seat) {
    if (!seat || !seat.bets) return 0;
    return ZONES.reduce(function (a, z) { return a + (seat.bets[z] || 0); }, 0);
  }
  function tableTotalBets(st) {
    return (st.seats || []).reduce(function (a, s) { return a + totalBet(s); }, 0);
  }
  function zoneVisible(st, zone) {
    if (zone === 'pPair' || zone === 'bPair') return st.phase !== 'dealing' || st.reveal >= 2;
    return true;
  }

  /* ---------- 베팅 ---------- */
  function placeChip(st, i, zone, amount) {
    var seat = st.seats[i];
    if (!seat || ZONES.indexOf(zone) < 0) return 0;
    if (st.phase !== 'betting') return 0;
    var amt = Math.floor(Number(amount) || 0);
    if (amt <= 0) return 0;
    amt = Math.min(amt, seat.chips);
    if (amt <= 0) return 0;
    seat.chips -= amt;
    seat.bets[zone] = (seat.bets[zone] || 0) + amt;
    return amt;
  }
  function clearBets(st, i) {
    var seat = st.seats[i];
    if (!seat || st.phase !== 'betting') return 0;
    var back = totalBet(seat);
    seat.bets = emptyBets();
    seat.chips += back;
    return back;
  }
  function rebet(st, i) {
    var seat = st.seats[i];
    if (!seat || st.phase !== 'betting') return 0;
    clearBets(st, i);
    var want = ZONES.reduce(function (a, z) { return a + (seat.lastBets[z] || 0); }, 0);
    if (!want) return 0;
    // 칩이 모자라면 비율을 유지하며 줄인다
    var scale = seat.chips < want ? (seat.chips / want) : 1;
    ZONES.forEach(function (z) {
      var a = Math.floor((seat.lastBets[z] || 0) * scale);
      if (a > 0) { seat.chips -= a; seat.bets[z] = a; }
    });
    return totalBet(seat);
  }
  function doubleBets(st, i) {
    var seat = st.seats[i];
    if (!seat || st.phase !== 'betting') return 0;
    var need = totalBet(seat);
    if (!need) return 0;
    var add = Math.min(need, seat.chips);
    if (add <= 0) return 0;
    var parts = {}, used = 0;
    ZONES.forEach(function (z) {
      var a = Math.floor((seat.bets[z] || 0) * add / need);
      parts[z] = a; used += a;
    });
    // 내림으로 남은 칩은 가장 많이 건 구역에 더한다
    if (add - used > 0) {
      var big = ZONES.slice().sort(function (a, b) { return (seat.bets[b] || 0) - (seat.bets[a] || 0); })[0];
      parts[big] = (parts[big] || 0) + (add - used);
    }
    ZONES.forEach(function (z) {
      if (parts[z] > 0) { seat.bets[z] += parts[z]; seat.chips -= parts[z]; }
    });
    return totalBet(seat);
  }
  function allIn(st, i) {
    var seat = st.seats[i];
    if (!seat || st.phase !== 'betting') return 0;
    var amt = seat.chips;
    if (amt <= 0) return 0;
    var zone = ZONES.slice().sort(function (a, b) { return (seat.bets[b] || 0) - (seat.bets[a] || 0); })[0];
    if (totalBet(seat) === 0) zone = 'player';
    placeChip(st, i, zone, amt);
    return totalBet(seat);
  }
  function lockBets(st) {
    (st.seats || []).forEach(function (s) {
      s.lastBets = Object.assign(emptyBets(), s.bets);
      s.betTotal = totalBet(s);
    });
  }

  /* ---------- 한 판 진행 ---------- */
  /* 카드를 모두 뽑아 두고, 공개 순서(steps)를 만든다. 앱은 st.reveal 을 하나씩 늘려 애니메이션한다. */
  function dealRound(st, rng) {
    if (st.phase !== 'betting') return null;
    var reshuffled = ensureShoe(st, rng);
    st.roundNo = (st.roundNo || 0) + 1;
    st.player = [];
    st.banker = [];
    st.steps = [];
    st.reveal = 0;
    st.result = null;
    st.phase = 'dealing';
    st.reshuffled = reshuffled;
    lockBets(st);

    function deal(to) {
      var c = drawCard(st);
      var hand = to === 'p' ? st.player : st.banker;
      hand.push(c);
      var step = { to: to, card: c, n: hand.length - 1 };
      st.steps.push(step);
      return c;
    }
    deal('p'); deal('b'); deal('p'); deal('b');

    var pScore = handScore(st.player);
    var bScore = handScore(st.banker);
    st.playerDrew = false;
    st.bankerDrew = false;
    st.p3 = null;
    st.naturalP = isNatural(st.player);
    st.naturalB = isNatural(st.banker);
    st.notes = [];

    if (st.naturalP || st.naturalB) {
      st.notes.push('내추럴 ' + Math.max(pScore, bScore) + ' — 양쪽 모두 스탠드');
    } else {
      if (playerShouldDraw(pScore)) {
        var c3 = deal('p');
        st.playerDrew = true;
        st.p3 = cardValue(c3);
        st.notes.push('플레이어 ' + pScore + ' → 3번째 카드 (0~5는 히트)');
      } else {
        st.notes.push('플레이어 ' + pScore + ' → 스탠드 (6~7은 스탠드)');
      }
      if (bankerShouldDraw(bScore, st.playerDrew, st.p3)) {
        deal('b');
        st.bankerDrew = true;
      }
      st.notes.push(bankerRuleText(bScore, st.playerDrew, st.p3));
    }
    // 화면 공개 순서: 플레이어 두 장 → 뱅커 두 장 → 플레이어 3번째 → 뱅커 3번째
    // (앞 두 장을 먼저, 그다음 3번째 카드 — 같은 묶음 안에서는 플레이어가 먼저)
    st.steps.sort(function (a, b) {
      var ga = a.n >= 2 ? 1 : 0, gb = b.n >= 2 ? 1 : 0;
      return (ga - gb) || (a.to === b.to ? 0 : (a.to === 'p' ? -1 : 1)) || (a.n - b.n);
    });
    st.playerDrew = !!st.playerDrew;
    st.bankerDrew = !!st.bankerDrew;
    st.pScore = handScore(st.player);
    st.bScore = handScore(st.banker);
    st.pPair = isPair(st.player);
    st.bPair = isPair(st.banker);
    st.phase = 'dealing';
    return {
      roundNo: st.roundNo, reshuffled: reshuffled,
      player: st.player.slice(), banker: st.banker.slice(), steps: st.steps.slice()
    };
  }

  function settleRound(st) {
    if (st.result) return st.result;
    if (st.phase !== 'dealing') return null;
    var p = handScore(st.player), b = handScore(st.banker);
    var winner = p > b ? 'P' : (b > p ? 'B' : 'T');
    var pPair = isPair(st.player), bPair = isPair(st.banker);
    var results = [];

    st.seats.forEach(function (seat) {
      var bets = seat.bets || emptyBets();
      var before = seat.chips + totalBet(seat);
      var paid = 0;
      var detail = [];
      if ((bets.player || 0) > 0) {
        var bp = bets.player;
        if (winner === 'P') { paid += bp * 2; detail.push({ zone: 'player', bet: bp, win: bp }); }
        else if (winner === 'T') { paid += bp; detail.push({ zone: 'player', bet: bp, win: 0, push: true }); }
        else detail.push({ zone: 'player', bet: bp, win: -bp });
      }
      if ((bets.banker || 0) > 0) {
        var bb = bets.banker;
        if (winner === 'B') {
          var profit = Math.floor(bb * 0.95);       // 5% 커미션 — 칩 단위 내림
          paid += bb + profit;
          detail.push({ zone: 'banker', bet: bb, win: profit, commission: bb - profit });
        } else if (winner === 'T') { paid += bb; detail.push({ zone: 'banker', bet: bb, win: 0, push: true }); }
        else detail.push({ zone: 'banker', bet: bb, win: -bb });
      }
      if ((bets.tie || 0) > 0) {
        var bt = bets.tie;
        if (winner === 'T') { paid += bt * 9; detail.push({ zone: 'tie', bet: bt, win: bt * 8 }); }
        else detail.push({ zone: 'tie', bet: bt, win: -bt });
      }
      if ((bets.pPair || 0) > 0) {
        var bpp = bets.pPair;
        if (pPair) { paid += bpp * 12; detail.push({ zone: 'pPair', bet: bpp, win: bpp * 11 }); }
        else detail.push({ zone: 'pPair', bet: bpp, win: -bpp });
      }
      if ((bets.bPair || 0) > 0) {
        var bbp = bets.bPair;
        if (bPair) { paid += bbp * 12; detail.push({ zone: 'bPair', bet: bbp, win: bbp * 11 }); }
        else detail.push({ zone: 'bPair', bet: bbp, win: -bbp });
      }
      seat.chips += paid;
      var net = seat.chips - before;
      seat.net = net;
      seat.rounds = (seat.rounds || 0) + 1;
      if (net > 0) seat.wins = (seat.wins || 0) + 1;
      results.push({ i: seat.i, name: seat.name, bets: Object.assign({}, bets), paid: paid, net: net, detail: detail, chips: seat.chips });
      seat.bets = emptyBets();
    });

    var reasons = [];
    if (st.naturalP || st.naturalB) {
      reasons.push((st.naturalP ? '플레이어' : '뱅커') + ' 내추럴 ' + Math.max(st.pScore, st.bScore) + ' — 양쪽 모두 스탠드');
    } else {
      reasons = (st.notes || []).slice();
    }
    var summary = '플레이어 ' + st.pScore + ' · 뱅커 ' + st.bScore + ' → ' +
      (winner === 'P' ? '플레이어 승' : winner === 'B' ? '뱅커 승' : '타이 (무승부)');

    var entry = {
      round: st.roundNo, p: st.pScore, b: st.bScore, w: winner,
      pPair: pPair, bPair: bPair,
      pDrew: !!st.playerDrew, bDrew: !!st.bankerDrew,
      pNatural: !!st.naturalP || (st.player.length === 2 && st.pScore >= 8),
      bNatural: !!st.naturalB || (st.banker.length === 2 && st.bScore >= 8),
      at: Date.now()
    };
    st.history.push(entry);
    if (st.history.length > 120) st.history.shift();

    var result = {
      winner: winner, pScore: st.pScore, bScore: st.bScore,
      player: st.player.slice(), banker: st.banker.slice(),
      pPair: pPair, bPair: bPair,
      playerDrew: !!st.playerDrew, bankerDrew: !!st.bankerDrew,
      p3: st.p3, naturalP: !!entry.pNatural, naturalB: !!entry.bNatural,
      reasons: reasons, summary: summary, seats: results,
      totalBet: 0, shoeLeft: st.shoe.length, roundNo: st.roundNo, at: Date.now()
    };
    st.legacy.push(result);
    if (st.legacy.length > 30) st.legacy.shift();
    st.result = result;
    st.phase = 'result';
    // 다음 판을 위한 상태 정리 (다음 베팅에서 phase='betting')
    return result;
  }

  function startBetting(st) {
    st.phase = 'betting';
    st.player = []; st.banker = []; st.steps = []; st.reveal = 0;
    st.playerDrew = false; st.bankerDrew = false; st.p3 = null;
    st.pScore = 0; st.bScore = 0; st.pPair = false; st.bPair = false;
    st.result = null;
    st.seats.forEach(function (s) { s.bets = emptyBets(); s.net = 0; });
  }

  /* ---------- AI ---------- */
  var AI_STYLES = [
    { key: 'banker', label: '뱅커파', banker: 0.72, player: 0.24, tie: 0.02, pair: 0.02, size: 0.10 },
    { key: 'player', label: '플레이어파', banker: 0.26, player: 0.70, tie: 0.02, pair: 0.02, size: 0.12 },
    { key: 'balanced', label: '균형형', banker: 0.46, player: 0.46, tie: 0.04, pair: 0.04, size: 0.08 },
    { key: 'streak', label: '줄타기', banker: 0.5, player: 0.5, tie: 0.03, pair: 0.02, size: 0.14 },
    { key: 'tie', label: '타이 사냥꾼', banker: 0.4, player: 0.42, tie: 0.13, pair: 0.05, size: 0.06 },
    { key: 'pair', label: '페어 사냥꾼', banker: 0.42, player: 0.42, tie: 0.02, pair: 0.14, size: 0.07 }
  ];
  function styleOf(i) { return AI_STYLES[Math.abs(i * 7 + 3) % AI_STYLES.length]; }

  /* AI 베팅: 성향 확률로 구역을 고르고, 칩의 6~14% 를 100 단위로 건다 */
  function aiPlaceBets(st, i, rng) {
    rng = rng || Math.random;
    var seat = st.seats[i];
    if (!seat || seat.chips <= 0) return 0;
    var style = styleOf(i);
    var want = style;
    // 줄타기: 최근 3판에서 이긴 쪽을 따라간다
    if (style.key === 'streak' && st.history.length) {
      var last3 = st.history.slice(-3);
      var p = last3.filter(function (h) { return h.w === 'P'; }).length;
      var b = last3.filter(function (h) { return h.w === 'B'; }).length;
      want = Object.assign({}, style, { player: p >= b ? 0.62 : 0.3, banker: p >= b ? 0.3 : 0.62 });
    }
    var r = rng();
    var zone = 'player';
    if (r < want.banker) zone = 'banker';
    else if (r < want.banker + want.player) zone = 'player';
    else if (r < want.banker + want.player + want.tie) zone = 'tie';
    else zone = rng() < 0.5 ? 'pPair' : 'bPair';
    var base = Math.max(100, Math.round((seat.chips * style.size) / 100) * 100);
    var amount = Math.min(seat.chips, base);
    // 가끔 두 배로
    if (rng() < 0.22) amount = Math.min(seat.chips, amount * 2);
    placeChip(st, i, zone, amount);
    // 페어 성향은 페어에도 조금
    if (style.key === 'pair' && seat.chips >= 100) placeChip(st, i, 'bPair', 100);
    return totalBet(seat);
  }

  /* ---------- 출목표/분석 ---------- */
  function ratios(history) {
    var h = history || [];
    var p = 0, b = 0, t = 0;
    h.forEach(function (e) { if (e.w === 'P') p++; else if (e.w === 'B') b++; else t++; });
    var n = h.length || 1;
    return {
      games: h.length, p: p, b: b, t: t,
      pPct: Math.round((p / n) * 100), bPct: Math.round((b / n) * 100), tPct: Math.round((t / n) * 100)
    };
  }
  // 연속 줄 (플레이어/뱅커 연속, 타이는 따로)
  function streaks(history) {
    var h = (history || []).filter(function (e) { return e.w !== 'T'; });
    if (!h.length) return { side: '', len: 0 };
    var side = h[h.length - 1].w, len = 0;
    for (var i = h.length - 1; i >= 0; i--) { if (h[i].w === side) len++; else break; }
    return { side: side, len: len };
  }
  function bigRoad(history, cols) {
    // 빅 로드: 같은 결과는 아래로, 바뀌면 오른쪽 새 열로 (타이는 표시만)
    var limit = cols || 12;
    var grid = [], col = -1, last = '', row = 0;
    (history || []).forEach(function (e) {
      if (e.w === 'T') { e.tie = true; return; }
      if (e.w !== last) { col++; row = 0; last = e.w; }
      else row++;
      if (!grid[col]) grid[col] = [];
      grid[col][row] = e.w;
    });
    return grid.slice(-limit);
  }

  /* ---------- 위치/거리 (온라인 근처 방) ---------- */
  var EARTH_M = 6371000;
  function toRad(d) { return d * Math.PI / 180; }
  function haversine(a, b) {
    if (!a || !b) return Infinity;
    var lat1 = Number(a.lat), lng1 = Number(a.lng), lat2 = Number(b.lat), lng2 = Number(b.lng);
    if (!isFinite(lat1) || !isFinite(lng1) || !isFinite(lat2) || !isFinite(lng2)) return Infinity;
    if (Math.abs(lat1) > 90 || Math.abs(lat2) > 90) return Infinity;
    var dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
    var h = Math.pow(Math.sin(dLat / 2), 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.pow(Math.sin(dLng / 2), 2);
    return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function roundCoord(v, digits) {
    if (v == null || v === '') return null;
    var n = Number(v);
    if (!isFinite(n)) return null;
    var f = Math.pow(10, digits == null ? 3 : digits);
    return Math.round(n * f) / f;
  }
  function distLabel(meters) {
    var m = Number(meters);
    if (!isFinite(m)) return '';
    if (m < 1000) return '약 ' + Math.max(10, Math.round(m / 10) * 10) + 'm 앞';
    return '약 ' + (Math.round(m / 100) / 10).toFixed(1) + 'km 앞';
  }
  function nearbyRooms(rooms, pos, radiusKm, opts) {
    opts = opts || {};
    var limit = (radiusKm == null ? 5 : radiusKm) * 1000;
    var needPos = opts.requirePosition !== false;
    if (needPos && !pos) return [];
    var out = [];
    (rooms || []).forEach(function (r) {
      if (!r || !r.location) return;
      if (r.status && r.status !== 'waiting') return;
      if (opts.excludeId && (r.code === opts.excludeId || r.id === opts.excludeId)) return;
      var seats = (r.seats || []).filter(function (s) { return s && !s.left; });
      if (!seats.length) return;
      if (seats.length >= (r.maxPlayers || 8)) return;
      var d = pos ? haversine(pos, r.location) : 0;
      if (!isFinite(d) || d > limit) return;
      out.push({ room: r, dist: d, label: distLabel(d) });
    });
    out.sort(function (a, b) { return a.dist - b.dist; });
    return out;
  }

  var api = {
    DECKS: DECKS, SHOE_SIZE: SHOE_SIZE, RESHUFFLE_AT: RESHUFFLE_AT,
    ZONES: ZONES, ZONE_NAME: ZONE_NAME, ZONE_ODDS: ZONE_ODDS, CHIP_STEPS: CHIP_STEPS,
    createDeck: createDeck, createShoe: createShoe, shuffle: shuffle,
    cardId: cardId, parseCard: parseCard, rankLabel: rankLabel, cardValue: cardValue,
    suitSymbol: suitSymbol, SUITS: SUITS, SUIT_SYMBOL: SUIT_SYMBOL, SUIT_NAME: SUIT_NAME,
    handScore: handScore, isNatural: isNatural, isPair: isPair,
    playerShouldDraw: playerShouldDraw, bankerShouldDraw: bankerShouldDraw, bankerRuleText: bankerRuleText,
    shuffleShoe: shuffleShoe, ensureShoe: ensureShoe, drawCard: drawCard,
    emptyBets: emptyBets, createTable: createTable, createTableFromSeats: createTableFromSeats,
    totalBet: totalBet, tableTotalBets: tableTotalBets, zoneVisible: zoneVisible,
    placeChip: placeChip, clearBets: clearBets, rebet: rebet, doubleBets: doubleBets, allIn: allIn,
    lockBets: lockBets, dealRound: dealRound, settleRound: settleRound, startBetting: startBetting,
    STAGE_DEFS: STAGE_DEFS, totalSteps: totalSteps, seqOf: seqOf, revealStages: revealStages, stageFor: stageFor,
    handBrief: handBrief, revealBrief: revealBrief,
    AI_STYLES: AI_STYLES, AI_NAMES: AI_NAMES, styleOf: styleOf, aiPlaceBets: aiPlaceBets,
    ratios: ratios, streaks: streaks, bigRoad: bigRoad,
    haversine: haversine, roundCoord: roundCoord, distLabel: distLabel, nearbyRooms: nearbyRooms
  };
  global.Bacc = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
