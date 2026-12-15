/* 바카라 — UI/흐름 제어 */
(function () {
  'use strict';
  var B = window.Bacc;
  var $ = function (id) { return document.getElementById(id); };
  var money = function (n) { return (n || 0).toLocaleString('ko-KR'); };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, Math.max(0, ms * (S.tempo || 1) / (S.speed || 1))); }); };
  var TEMPO = { slow: 1.55, normal: 1, fast: 0.55 };
  var ZONES = ['player', 'banker', 'tie', 'pPair', 'bPair'];
  var ZONE_KO = { player: '플레이어', banker: '뱅커', tie: '타이', pPair: 'P 페어', bPair: 'B 페어' };

  function mySeatIdx() { return (typeof S.mySeat === 'number' && S.mySeat >= 0) ? S.mySeat : 0; }
  function mySeatObj() { return S.table ? S.table.seats[mySeatIdx()] : null; }

  var S = {
    table: null,
    mySeat: 0,
    mode: 'single',
    count: 4, stack: 2000,
    matchHands: 10,
    anim: true,
    sound: true,
    tempoKey: 'normal',
    tempo: 1,
    speed: 1,
    betLimitOn: true,
    betLimitMs: 30000,
    betDeadline: 0,
    betTimerInterval: null,
    chipSel: 1000,
    guideStep: 0,
    deals: 0,                // 지금 판에서 화면에 그린 카드 수
    dealRound: -1,
    stage: null,             // 지금 공개 중인 단계 (p2 · b2 · p3 · b3)
    roundBase: null,
    walletApplied: 0,
    stats: {},
    matchDone: false,
    inRound: false,
    quick: false,
    quickBaseWallet: 0,
    quickCreditedGain: 0,
    quickHands: 10,
    lastResult: null,
    roadOpen: false,
    busy: false,
    hooks: {},
    helperOn: true,
    resultShownRound: -1,
    loopToken: 0,
    nextHandler: null,
    actionHandler: null,
    onlineRefill: null,
    posMySeat: -1,
    posCount: 0
  };

  /* ---------------- 설정 저장 ---------------- */
  var SET_KEY = 'baccarat_settings';
  function loadSettings() {
    try {
      var raw = localStorage.getItem(SET_KEY);
      if (!raw) { S.stack = 2000; return; }
      var o = JSON.parse(raw);
      if (o.count) S.count = Math.max(2, Math.min(8, o.count));
      if (o.stack) S.stack = o.stack;
      if (typeof o.anim === 'boolean') S.anim = o.anim;
      if (typeof o.sound === 'boolean') S.sound = o.sound;
      if (typeof o.betLimitOn === 'boolean') S.betLimitOn = o.betLimitOn;
      if (typeof o.matchHands === 'number' && o.matchHands >= 0) S.matchHands = o.matchHands;
      if (o.tempo && TEMPO[o.tempo]) S.tempoKey = o.tempo;
    } catch (e) { /* ignore */ }
  }
  function saveSettings() {
    try {
      localStorage.setItem(SET_KEY, JSON.stringify({
        count: S.count, stack: S.stack, anim: S.anim, sound: S.sound,
        betLimitOn: S.betLimitOn, tempo: S.tempoKey, matchHands: S.matchHands
      }));
    } catch (e) { /* ignore */ }
  }
  function applyAnim() { document.body.classList.toggle('no-anim', !S.anim); }
  function applyTempo() {
    S.tempo = TEMPO[S.tempoKey] || 1;
    document.body.dataset.tempo = S.tempoKey;
  }

  /* ---------------- 사운드 (짧은 합성음) ---------------- */
  var audioCtx = null;
  function sfx(kind) {
    if (!S.sound) return;
    try {
      if (!audioCtx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        audioCtx = new AC();
      }
      if (audioCtx.state === 'suspended') audioCtx.resume();
      var t = audioCtx.currentTime;
      var o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.connect(g); g.connect(audioCtx.destination);
      var cfg = {
        card: { f: 520, f2: 300, dur: 0.06, type: 'triangle', vol: 0.05 },
        chip: { f: 880, f2: 760, dur: 0.05, type: 'square', vol: 0.04 },
        win: { f: 620, f2: 990, dur: 0.22, type: 'sine', vol: 0.07 },
        lose: { f: 300, f2: 180, dur: 0.22, type: 'sine', vol: 0.06 },
        tie: { f: 420, f2: 420, dur: 0.16, type: 'sine', vol: 0.05 },
        shuffle: { f: 240, f2: 700, dur: 0.16, type: 'sawtooth', vol: 0.035 }
      }[kind];
      if (!cfg) return;
      o.type = cfg.type;
      o.frequency.setValueAtTime(cfg.f, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(40, cfg.f2), t + cfg.dur);
      g.gain.setValueAtTime(cfg.vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + cfg.dur);
      o.start(t); o.stop(t + cfg.dur + 0.02);
    } catch (e) { /* 소리는 실패해도 게임 진행 */ }
  }

  /* ---------------- 카드 DOM ---------------- */
  function cardEl(card, opts) {
    opts = opts || {};
    var slot = document.createElement('div');
    slot.className = 'card-slot';
    var el = document.createElement('div');
    el.className = 'card';
    slot.appendChild(el);
    if (opts.placeholder) { el.classList.add('placeholder'); slot.classList.add('placeholder'); return slot; }
    var front = document.createElement('div'); front.className = 'cf';
    var back = document.createElement('div'); back.className = 'cb';
    el.appendChild(front); el.appendChild(back);
    if (opts.faceDown) el.classList.add('down');
    if (card) {
      el.classList.add(card.s === 'h' || card.s === 'd' ? 'red' : 'black');
      var r = document.createElement('span'); r.className = 'r'; r.textContent = B.rankLabel(card.r);
      var s = document.createElement('span'); s.className = 's'; s.textContent = B.SUIT_SYMBOL[card.s];
      front.appendChild(r); front.appendChild(s);
      el.dataset.card = B.cardId(card);
    }
    if (opts.deal) {
      slot.classList.add('dealing');
      slot.style.setProperty('--dx', Math.round(opts.deal.dx) + 'px');
      slot.style.setProperty('--dy', Math.round(opts.deal.dy) + 'px');
      slot.style.setProperty('--rot', (opts.deal.rot || 0) + 'deg');
      slot.style.setProperty('--deal-delay', Math.max(0, opts.deal.delay || 0) + 'ms');
    }
    if (opts.flip != null) {
      el.classList.add('revealing');
      el.style.setProperty('--flip-delay', Math.max(0, opts.flip) + 'ms');
    }
    return slot;
  }
  // 슈(상단 왼쪽) → 손까지의 이동 벡터
  function dealVec(toEl) {
    var wrap = $('tableWrap');
    var shoe = $('shoePill');
    if (!wrap || !toEl || !shoe) return { dx: 0, dy: 0 };
    var w = wrap.getBoundingClientRect(), a = shoe.getBoundingClientRect(), b = toEl.getBoundingClientRect();
    return {
      dx: (a.left + a.width / 2) - (b.left + b.width / 2),
      dy: (a.top + a.height / 2) - (b.top + b.height / 2)
    };
  }
  function avatarChar(name) {
    var s = String(name == null ? '' : name).trim();
    if (!s) return '?';
    var ch = Array.from(s)[0] || '?';
    return ch.toUpperCase();
  }

  /* ---------------- 화면에 보이는 카드 ---------------- */
  function stepsOf(st) { return (st && st.steps) ? st.steps : []; }
  function shownCount(st) {
    if (!st) return 0;
    if (st.phase === 'betting') return 0;
    var n = (typeof st.reveal === 'number') ? st.reveal : stepsOf(st).length;
    return Math.max(0, Math.min(n, stepsOf(st).length));
  }
  // 화면에 보이는 손 (공개된 카드만)
  function handCards(st, side) {
    if (!st) return [];
    var steps = stepsOf(st);
    if (!steps.length) {
      var all = (side === 'p' ? st.player : st.banker) || [];
      return all;
    }
    var n = shownCount(st);
    var out = [];
    for (var i = 0; i < n; i++) if (steps[i].to === side) out.push(steps[i].card);
    return out;
  }
  function scoreOf(cards) { return (cards && cards.length >= 2) ? B.handScore(cards) : null; }
  function shoeLeft(st) {
    if (!st) return 0;
    if (typeof st.shoeLeft === 'number') return st.shoeLeft;
    return (st.shoe || []).length;
  }

  /* ---------------- 렌더 ---------------- */
  function render() {
    var st = S.table;
    if (!st) return;
    var me = st.seats[mySeatIdx()] || { chips: 0, bets: B.emptyBets() };

    var myEl = $('myChips');
    if (myEl) myEl.innerHTML = '<span>내 칩</span><b>' + money(me.chips) + '</b>';

    var isBetting = st.phase === 'betting';
    var roundNo = st.roundNo || (st.phase === 'betting' ? (S.completedRounds || 0) + 1 : 0);

    var shoeEl = $('shoePill');
    if (shoeEl) shoeEl.innerHTML = '🂠 <b>' + money(shoeLeft(st)) + '</b>';
    var rp = $('roundPill'); if (rp) rp.textContent = (st.roundNo || 1) + '판';
    var phaseTxt = isBetting ? '베팅' : (st.phase === 'dealing' ? '딜링' : '결과');
    var matchOn = S.mode !== 'online' && matchLimit() > 0 && (st.roundNo || 0) > 0;
    var pp = $('phasePill');
    if (pp) pp.textContent = phaseTxt + (matchOn ? ' · ' + Math.min(st.roundNo, matchLimit()) + '/' + matchLimit() : '');

    // 손
    drawHands(st);

    // 점수·페어·승자 표시
    var pCards = handCards(st, 'p'), bCards = handCards(st, 'b');
    var pS = scoreOf(pCards), bS = scoreOf(bCards);
    var res = st.result || null;
    var done = !!res && st.phase === 'result';
    var pScoreEl = $('pScore'), bScoreEl = $('bScore');
    if (pScoreEl) {
      pScoreEl.textContent = (done ? res.pScore : (pS == null ? '—' : pS));
      pScoreEl.classList.toggle('dim', !done && pS == null);
      pScoreEl.classList.toggle('win', done && res.winner === 'P');
    }
    if (bScoreEl) {
      bScoreEl.textContent = (done ? res.bScore : (bS == null ? '—' : bS));
      bScoreEl.classList.toggle('dim', !done && bS == null);
      bScoreEl.classList.toggle('win', done && res.winner === 'B');
    }
    // 순차 공개 — 손별 점수·조합 배지와 지금 공개 중인 손
    var brief = (st.phase === 'dealing' || st.phase === 'result') ? B.revealBrief(st) : null;
    var stageSide = (brief && brief.stage && st.phase === 'dealing') ? brief.stage.to : '';
    var curBrief = (brief && brief.stage) ? (brief.stage.to === 'b' ? brief.b : brief.p) : null;
    var pCombo = $('pCombo'), bCombo = $('bCombo');
    if (pCombo) setCombo(pCombo, brief && brief.p);
    if (bCombo) setCombo(bCombo, brief && brief.b);
    var pSideEl = $('playerSide'), bSideEl = $('bankerSide');
    if (pSideEl) pSideEl.classList.toggle('active', stageSide === 'p');
    if (bSideEl) bSideEl.classList.toggle('active', stageSide === 'b');

    var ppT = $('pPairTag'), bpT = $('bPairTag');
    if (ppT) ppT.hidden = !(brief && brief.p.cards >= 2 && brief.p.pair);
    if (bpT) bpT.hidden = !(brief && brief.b.cards >= 2 && brief.b.pair);

    var mmTop = $('mmTop');
    if (mmTop) mmTop.textContent = stageSide ? (stageSide === 'p' ? '플레이어' : '뱅커') : 'PUNTO';

    var mid = $('midResult');
    if (mid) {
      mid.className = 'mm-res' + (done ? (res.winner === 'P' ? ' win-p' : res.winner === 'B' ? ' win-b' : ' win-t')
        : (stageSide ? (stageSide === 'p' ? ' win-p' : ' win-b') : ''));
      mid.textContent = done ? (res.winner === 'P' ? '플레이어 승' : res.winner === 'B' ? '뱅커 승' : '타이')
        : (!stageSide ? 'BANCO' : (curBrief && curBrief.score != null ? String(curBrief.score) : '—'));
    }
    var mroad = $('mmRoad');
    if (mroad) {
      var hist = (st.history || []).slice(-11);
      var sigM = hist.map(function (e) { return e.w; }).join('') + (done ? 'x' : '');
      if (mroad.dataset.sig !== sigM) {
        mroad.dataset.sig = sigM;
        mroad.innerHTML = hist.map(function (e, k) {
          return '<i class="' + (e.w === 'P' ? 'p' : e.w === 'B' ? 'b' : 't') + (done && k === hist.length - 1 ? ' mine' : '') + '"></i>';
        }).join('') || '<i style="background:rgba(255,255,255,.10)"></i>';
      }
    }
    var msub = $('midSub');
    if (msub) {
      msub.textContent = done
        ? (res.naturalP || res.naturalB ? '내추럴 · 스탠드' : (res.playerDrew && res.bankerDrew ? '3번째 카드 2장' : '3번째 카드 1장'))
        : (stageSide && curBrief ? (curBrief.desc || '카드 공개')
          : (shoeLeft(st) <= B.RESHUFFLE_AT ? '슈가 얼마 남지 않았어요' : '8덱 슈 · 커미션 5%'));
    }

    // 베팅 구역
    var grid = $('betGrid');
    if (grid) grid.classList.toggle('locked', !isBetting);
    ZONES.forEach(function (z) {
      var el = grid && grid.querySelector('[data-zone="' + z + '"]');
      var amt = (me.bets && me.bets[z]) || 0;
      if (el) {
        el.classList.toggle('has-bet', amt > 0);
        el.disabled = !isBetting;
      }
      var a = grid && grid.querySelector('[data-amt="' + z + '"]');
      if (a) {
        a.textContent = amt > 0 ? money(amt) : '0';
        a.dataset.zero = amt > 0 ? '0' : '1';
      }
    });
    setText('betSum', money(B.totalBet(me)));
    var total = B.totalBet(me);
    var dbl = $('btnDouble'), allin = $('btnAllin'), clr = $('btnClear'), reb = $('btnRebet');
    if (dbl) dbl.disabled = !isBetting || total <= 0;
    if (allin) allin.disabled = !isBetting || me.chips <= 0;
    if (clr) clr.disabled = !isBetting || total <= 0;
    if (reb) reb.disabled = !isBetting;

    renderSeats(st);
    renderHelper(st, brief);
    renderRoad(st);
    renderActions(st);
    updateBetTimer(st);
  }

  // 손별 조합 배지 (내추럴 · 스탠드 · 3번째 카드 대기 …)
  function comboKind(b, tag) {
    if (tag === '내추럴') return ' natural';
    if (tag === '스탠드') return ' stand';
    if (tag.indexOf('3번째') === 0) return ' draw';
    return '';
  }
  function setCombo(el, b) {
    var tag = (b && b.cards >= 2) ? b.tag : '';
    el.className = 'combo-tag' + comboKind(b, tag);
    el.textContent = tag;
    el.hidden = !tag;
  }
  function comboHtml(b) {
    if (!b || !b.cards) return '';
    return '<b>' + b.name + '</b> ' + b.score + (b.desc ? ' · ' + esc(b.desc) : '') + (b.pair ? ' · 페어' : '');
  }

  function setText(id, unused, txt) {
    var el = $(id);
    if (!el) return;
    if (txt == null) return;
    if (el.textContent !== String(txt)) el.textContent = String(txt);
  }

  function drawHands(st) {
    var pCards = handCards(st, 'p'), bCards = handCards(st, 'b');
    var steps = stepsOf(st);
    var n = shownCount(st);
    var sameRound = S.dealRound === (st.roundNo || 0);
    var prev = sameRound ? S.deals : 0;
    var anim = S.anim && document.body.dataset.animReady !== '0';

    // 단계별 순번 (지연 계산용)
    var stepIdx = { p: [], b: [] };
    for (var i = 0; i < n; i++) stepIdx[steps[i].to === 'p' ? 'p' : 'b'].push(i);

    drawOne($('pCards'), pCards, stepIdx.p, prev, anim, 'p');
    drawOne($('bCards'), bCards, stepIdx.b, prev, anim, 'b');
    S.deals = n;
    S.dealRound = st.roundNo || 0;
  }
  function drawOne(box, cards, idxs, prev, anim, side) {
    if (!box) return;
    var sig = cards.map(B.cardId).join('') + '|' + (idxs.join(',')) + '|' + (anim ? 'a' : 'n');
    if (box.dataset.sig === sig) return;
    box.innerHTML = '';
    var dv = anim ? dealVec(box) : { dx: 0, dy: 0 };
    cards.forEach(function (c, k) {
      var o = {};
      var si = idxs[k] == null ? k : idxs[k];
      if (anim && si >= prev) {
        var delay = Math.round((si - prev) * 130 * (S.tempo || 1));
        o.deal = { dx: dv.dx, dy: dv.dy, rot: side === 'p' ? -7 : 7, delay: delay };
        o.flip = delay + Math.round(150 * (S.tempo || 1));
      }
      box.appendChild(cardEl(c, o));
    });
    box.dataset.sig = sig;
  }

  function renderSeats(st) {
    var box = $('seats');
    if (!box) return;
    var sig = (st.roundNo || 0) + '|' + st.phase + '|' + st.seats.map(function (s) {
      return s.name + ':' + s.chips + ':' + B.totalBet(s) + ':' + (s.net || 0) + ':' + (s.left ? 1 : 0);
    }).join(',');
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    box.innerHTML = st.seats.map(function (s, i) {
      var me = i === mySeatIdx();
      var bets = B.totalBet(s);
      var win = (s.net || 0) > 0;
      return '<span class="bseat' + (me ? ' me' : '') + (win ? ' win' : '') + (s.left ? ' left' : '') + '">' +
        '<span class="av">' + esc(avatarChar(s.name)) + '</span>' +
        '<span>' + esc(me ? '나' : s.name) + '</span>' +
        '<b>' + money(s.chips) + '</b>' +
        (bets > 0 ? '<span class="bmini">· ' + money(bets) + '</span>' : '') +
        '</span>';
    }).join('');
  }

  function renderHelper(st, brief) {
    var help = $('helper');
    if (!help) return;
    help.classList.toggle('on', S.helperOn !== false);
    var r = B.ratios(st.history || []);
    var sk = B.streaks(st.history || []);
    var hand = $('helperHand');
    if (hand) {
      if (!r.games) hand.textContent = '아직 판이 없어요';
      else hand.textContent = 'P ' + r.pPct + '% · B ' + r.bPct + '% · T ' + r.tPct + '%';
    }
    var bar = $('strengthBar');
    if (bar) bar.style.width = Math.max(4, r.bPct) + '%';
    setText('strengthVal', null, r.games ? r.games + '판' : '—');
    var strong = $('helperStrong');
    if (strong) {
      strong.hidden = !(sk.len >= 3);
      if (sk.len >= 3) strong.textContent = '🔥 ' + (sk.side === 'P' ? '플레이어' : '뱅커') + ' ' + sk.len + '연속';
    }
    var hint = $('helperHint');
    if (!hint) return;
    if (st.phase === 'betting') {
      hint.innerHTML = '구역을 눌러 칩을 올리고 <b>딜</b>을 누르면 시작해요 · 남은 슈 <b>' + money(shoeLeft(st)) + '</b>장';
    } else if (st.phase === 'dealing') {
      if (brief && brief.current && brief.current.cards >= 2) {
        hint.innerHTML = comboHtml(brief.current);
      } else {
        hint.innerHTML = '플레이어 카드부터 차례로 공개해요. 3번째 카드는 규칙에 따라 자동으로 뽑아요.';
      }
    } else if (st.result) {
      var lr = st.result;
      hint.innerHTML = '<b>' + (lr.winner === 'P' ? '플레이어' : lr.winner === 'B' ? '뱅커' : '타이') + '</b> · ' +
        'P ' + lr.pScore + ' : B ' + lr.bScore + ' · 내 손익 <b>' + netTxt(myNet(st)) + '</b>';
    }
  }

  function myNet(st) {
    var me = st.seats[mySeatIdx()];
    return me ? (me.net || 0) : 0;
  }

  function renderRoad(st) {
    var hist = st.history || [];
    // 비드 플레이트
    var bead = $('beadPlate');
    if (bead) {
      var cells = hist.slice(-42);
      var sig = cells.map(function (e) { return e.w + e.p + e.b; }).join('');
      if (bead.dataset.sig !== sig) {
        bead.dataset.sig = sig;
        var html = cells.map(function (e) {
          return '<i class="' + (e.w === 'P' ? 'p' : e.w === 'B' ? 'b' : 't') + '" title="' + e.p + ':' + e.b + '">' + (e.w === 'T' ? 'T' : e.p) + '</i>';
        }).join('');
        var min = 24;
        var pad = Math.max(0, min - cells.length);
        for (var i = 0; i < pad; i++) html += '<i class="empty"></i>';
        bead.innerHTML = html;
      }
    }
    setText('beadCount', null, hist.length + '판');
    // 빅 로드
    var road = $('bigRoad');
    if (road) {
      var grid = B.bigRoad(hist, 14);
      var sig2 = JSON.stringify(grid);
      if (road.dataset.sig !== sig2) {
        road.dataset.sig = sig2;
        road.innerHTML = grid.map(function (col) {
          return '<div class="bcol">' + col.map(function (w) {
            return '<i class="' + (w === 'P' ? 'p' : 'b') + '"></i>';
          }).join('') + '</div>';
        }).join('') || '<span class="an-empty">아직 기록이 없어요.</span>';
      }
    }
    // 비율
    var bars = $('ratioBars');
    if (bars) {
      var r = B.ratios(hist);
      var sig3 = [r.p, r.b, r.t].join(',');
      if (bars.dataset.sig !== sig3) {
        bars.dataset.sig = sig3;
        bars.innerHTML = [['p', 'P', r.pPct], ['b', 'B', r.bPct], ['t', 'T', r.tPct]].map(function (x) {
          return '<div class="rb ' + x[0] + '"><span class="rbl">' + x[1] + '</span>' +
            '<span class="rbbar"><i style="width:' + x[2] + '%"></i></span>' +
            '<span class="rbpct">' + x[2] + '%</span></div>';
        }).join('');
      }
    }
    setText('ratioGames', null, B.ratios(hist).games + '판');
    var shoe = $('shoeLine');
    if (shoe) shoe.innerHTML = '슈 남은 카드 <b>' + money(shoeLeft(st)) + '</b> / ' + B.SHOE_SIZE + '장';
    // 지난 판 상세
    var last = $('lastDetail');
    var lr = st.result || (st.history && st.history.length ? null : null);
    setText('lastRound', null, lr ? (lr.roundNo || st.roundNo) + '판' : (st.roundNo ? st.roundNo + '판' : '—'));
    if (last && lr) {
      var sigL = (lr.roundNo || '') + '|' + lr.pScore + lr.bScore + '|' + (lr.reasons || []).join('');
      if (last.dataset.sig !== sigL) {
        last.dataset.sig = sigL;
        last.innerHTML =
          '<div class="ld-head"><span class="ld-badge ' + (lr.winner === 'P' ? 'p' : lr.winner === 'B' ? 'b' : 't') + '">' +
          (lr.winner === 'P' ? '플레이어' : lr.winner === 'B' ? '뱅커' : '타이') + '</span>' +
          '<span class="ld-scores">P ' + lr.pScore + ' : B ' + lr.bScore + '</span></div>' +
          '<div class="ld-cards">' + (lr.player || []).map(function (c) {
            return '<span>' + B.rankLabel(c.r) + B.SUIT_SYMBOL[c.s] + '</span>';
          }).join('') + '<span style="opacity:.4">vs</span>' + (lr.banker || []).map(function (c) {
            return '<span>' + B.rankLabel(c.r) + B.SUIT_SYMBOL[c.s] + '</span>';
          }).join('') + '</div>' +
          '<ul class="ld-reason">' + (lr.reasons || []).map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>';
      }
    }
    // 구역별 손익
    var zn = $('zoneNets');
    if (zn && lr) {
      var mine = (lr.seats || []).filter(function (x) { return x.i === mySeatIdx(); })[0];
      var details = mine ? mine.detail : [];
      var sigZ = JSON.stringify(details);
      if (zn.dataset.sig !== sigZ) {
        zn.dataset.sig = sigZ;
        zn.innerHTML = details.length
          ? details.map(function (d) {
            var cls = d.win > 0 ? 'plus' : (d.win < 0 ? 'minus' : 'zero');
            return '<div class="zn"><span class="znl">' + ZONE_KO[d.zone] + '<small style="color:#8ea396"> · ' + money(d.bet) +
              '</small></span><span class="znv ' + cls + '">' + netTxt(d.win) + (d.push ? ' (반환)' : '') + '</span></div>';
          }).join('')
          : '<p class="an-empty">이번 판에 건 베팅이 없었어요.</p>';
      }
    }
  }

  function renderActions(st) {
    var btn = $('btnDeal');
    if (!btn) return;
    var online = S.mode === 'online';
    var host = !online || (window.Online && window.Online.O && window.Online.O.isHost);
    if (online && !host) {
      btn.textContent = '베팅 확정';
      btn.disabled = st.phase !== 'betting';
    } else {
      btn.textContent = st.phase === 'betting' ? '딜' : (st.phase === 'dealing' ? '딜링…' : '다음 판');
      btn.disabled = st.phase === 'dealing' || (online && !host);
    }
    updateLeaveBtn();
  }

  /* ---------------- 베팅 타이머 ---------------- */
  function startBetTimer() {
    stopBetTimer();
    var st = S.table;
    if (!st || st.phase !== 'betting') return;
    if (S.mode === 'online') {
      // 방장이 만든 마감시각을 그대로 표시한다
      if (!S.betLimitOn) { S.betDeadline = 0; return; }
      if (!S.betDeadline) S.betDeadline = Date.now() + S.betLimitMs;
    } else {
      if (!S.betLimitOn) { S.betDeadline = 0; return; }
      S.betDeadline = Date.now() + S.betLimitMs;
    }
    S.betTimerInterval = setInterval(tickBetTimer, 250);
    tickBetTimer();
  }
  function stopBetTimer() {
    if (S.betTimerInterval) { clearInterval(S.betTimerInterval); S.betTimerInterval = null; }
    var el = $('betTimer');
    if (el) el.hidden = true;
  }
  function updateBetTimer(st) {
    var el = $('betTimer');
    if (!el) return;
    if (st.phase !== 'betting' || !S.betDeadline) { el.hidden = true; return; }
    el.hidden = false;
    var left = Math.max(0, Math.ceil((S.betDeadline - Date.now()) / 1000));
    var b = el.querySelector('b');
    if (b) b.textContent = String(left);
  }
  function tickBetTimer() {
    var st = S.table;
    if (!st || st.phase !== 'betting') { stopBetTimer(); return; }
    updateBetTimer(st);
    if (!S.betDeadline) return;
    var left = S.betDeadline - Date.now();
    if (left > 0) return;
    stopBetTimer();
    var online = S.mode === 'online';
    var host = !online || (window.Online && window.Online.O && window.Online.O.isHost);
    if (!host) return;                       // 참가자는 방장의 딜을 기다린다
    if (S.busy) return;
    toast('베팅 시간이 끝나 자동으로 딜했어요');
    dealNow();
  }

  /* ---------------- 게임 시작·한 판 ---------------- */
  function startGame(opts) {
    opts = opts || {};
    var quick = !!opts.quick;
    if (S.table && (S.table.roundNo || 0) > 0) { syncWallet(); flushWallet(); }
    S.mode = 'single';
    S.mySeat = 0;
    S.actionHandler = null;
    var buy;
    if (quick) {
      S.quick = true;
      S.quickBaseWallet = walletChips();
      S.quickCreditedGain = 0;
      S.quickHands = S.matchHands > 0 ? S.matchHands : 10;
      S.count = 8;
      buy = QUICK_STACK;
    } else {
      if (S.quick) S.table = null;
      resetQuick();
      var bal = walletChips();
      if (bal <= 0) { openNeedChips(); return; }
      buy = Math.min(bal, S.stack > 0 ? S.stack : QUICK_STACK);
    }
    S.table = B.createTable({ playerCount: S.count, stack: buy, bettingLimit: Math.round(S.betLimitMs / 1000) });
    S.table.stack = buy;
    S.stats = {};
    S.matchDone = false;
    S.lastResult = null;
    S.deals = 0;
    S.dealRound = -1;
    S.stage = null;
    S.loopToken++;
    S.busy = false;
    S.roundBase = null;
    S.walletApplied = 0;
    S.chipSel = 1000;
    closeRoad();
    closeHome();
    closeModal('settingsModal');
    closeModal('guideModal');
    closeModal('resultModal');
    closeModal('matchModal');
    render();
    startRound();
  }

  function matchLimit() { return S.quick ? (S.quickHands || 10) : S.matchHands; }

  function startRound() {
    var st = S.table;
    if (!st) return;
    if (S.matchDone) return;
    if (st.phase === 'result') B.startBetting(st);
    if (st.phase !== 'betting') return;
    S.inRound = true;
    S.lastResultShown = false;
    S.stage = null;
    S.roundBase = st.seats.map(function (s) { return (s.chips || 0) + B.totalBet(s); });
    S.walletApplied = 0;
    // AI 베팅
    st.seats.forEach(function (s, i) {
      if (i === mySeatIdx()) return;
      if (S.mode === 'online' && !s.isBot) return;
      if (s.chips > 0) B.aiPlaceBets(st, i);
    });
    if (st.seats[mySeatIdx()].chips <= 0 && B.totalBet(st.seats[mySeatIdx()]) === 0) {
      // 파산 — 이번 판은 구경만 (딜은 가능)
    }
    S.betDeadline = 0;
    render();
    startBetTimer();
    syncWallet();
  }

  function placeAt(zone) {
    var st = S.table;
    if (!st || st.phase !== 'betting') return;
    if (S.mode === 'online' && window.Online && window.Online.placeBet) {
      var ok = window.Online.placeBet(zone, S.chipSel);
      if (ok) { render(); }
      return;
    }
    var me = st.seats[mySeatIdx()];
    if (!me || me.chips <= 0) { toast('칩이 없어요 · 쿠폰을 쓰거나 빠른 대전에서 벌어오세요'); return; }
    var put = B.placeChip(st, mySeatIdx(), zone, S.chipSel);
    if (put > 0) {
      sfx('chip');
      var el = $('betGrid') && $('betGrid').querySelector('[data-zone="' + zone + '"]');
      if (el) { el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse'); }
      render();
    } else if (S.chipSel > me.chips) {
      toast('가진 칩보다 많이 걸 수 없어요');
    }
  }

  function dealNow() {
    if (S.busy) return;
    var st = S.table;
    if (!st) return;
    if (S.mode === 'online' && window.Online && window.Online.requestDeal && !S.hostLocalDeal) {
      window.Online.requestDeal();
      return;
    }
    dealCore();
  }

  function dealCore() {
    if (S.busy) return;
    var st = S.table;
    if (!st) return;
    if (st.phase !== 'betting') return;
    stopBetTimer();
    S.betDeadline = 0;
    var me = st.seats[mySeatIdx()];
    if (me && B.totalBet(me) === 0 && me.chips > 0) {
      // 베팅 없이 딜해도 된다 (관전) — 다만 한 번 알려 준다
      toast('베팅 없이 진행해요 · 이번 판은 구경만 해요');
    }
    var d = B.dealRound(st);
    if (!d) return;
    S.busy = true;
    var token = ++S.loopToken;
    render();
    playDeal(token, d);
  }

  var STAGE_GAP = { p2: 950, b2: 850, p3: 1000, b3: 800 };

  async function playDeal(token, d) {
    var st = S.table;
    if (d.reshuffled) { sfx('shuffle'); toast('남은 카드가 적어 새 슈(8덱)로 셔플했어요'); await sleep(420); }
    // 공개는 한 사람씩: 플레이어 두 장 → 뱅커 두 장 → 플레이어 3번째 → 뱅커 3번째
    var stages = B.revealStages(st);
    if (!stages.length) stages = [{ key: 'all', to: 'p', upto: (d.steps || []).length }];
    st.reveal = 0;
    S.stage = null;
    render();
    await sleep(320);
    var shown = 0;
    for (var k = 0; k < stages.length; k++) {
      if (token !== S.loopToken || S.table !== st) return;
      var sg = stages[k];
      var added = Math.max(1, sg.upto - shown);
      st.reveal = sg.upto;
      shown = sg.upto;
      S.stage = sg.key;
      render();                                       // 이 손의 점수·조합 안내까지 함께
      for (var c = 0; c < added; c++) {
        setTimeout(function () { sfx('card'); }, c * 90);
      }
      if (S.hooks.onReveal) S.hooks.onReveal(st, st.reveal);
      await sleep(STAGE_GAP[sg.key] || 900);
    }
    if (token !== S.loopToken || S.table !== st) return;
    await sleep(420);                                 // 두 손이 다 열린 뒤 잠깐 쉬고 결과로
    var res = B.settleRound(st);
    S.busy = false;
    S.lastResult = res;
    render();
    if (S.hooks.onSettle) S.hooks.onSettle(st, res);
    sfx(res.winner === 'T' ? 'tie' : (myNet(st) > 0 ? 'win' : 'lose'));
    flyWinnings(st, res);
    syncWallet();
    await sleep(760);
    if (token !== S.loopToken || S.table !== st) return;
    showResult(res);
    if (window.Online && window.Online.onRoundDone && S.mode === 'online') window.Online.onRoundDone(res);
  }

  function flyWinnings(st, res) {
    if (!S.anim) return;
    var wrap = $('tableWrap');
    var seatsBox = $('seats');
    if (!wrap || !seatsBox) return;
    (res.seats || []).forEach(function (r) {
      if (!(r.net > 0)) return;
      var el = seatsBox.children[r.i];
      if (!el) return;
      var w = wrap.getBoundingClientRect(), b = el.getBoundingClientRect();
      var chip = document.createElement('span');
      chip.className = 'chip-fly big';
      chip.textContent = '+' + money(r.net);
      chip.style.left = (b.left + b.width / 2 - w.left) + 'px';
      chip.style.top = (b.top + b.height / 2 - w.top) + 'px';
      wrap.appendChild(chip);
      setTimeout(function () {
        chip.style.transform = 'translateY(-26px) scale(1.05)';
        chip.style.opacity = '0';
      }, 40 + r.i * 60);
      setTimeout(function () { if (chip.isConnected) chip.remove(); }, 1100 + r.i * 60);
    });
  }

  /* ---------------- 결과 창 ---------------- */
  function netTxt(n) {
    if (!n) return '0';
    return (n > 0 ? '+' : '-') + money(Math.abs(n));
  }

  function showResult(res) {
    var st = S.table;
    if (!st || !res) return;
    S.lastResultShown = true;
    var title = res.winner === 'P' ? '플레이어 승!' : res.winner === 'B' ? '뱅커 승!' : '타이 (무승부)';
    var tEl = $('resultTitle');
    if (tEl) tEl.textContent = title;

    var mine = (res.seats || []).filter(function (x) { return x.i === mySeatIdx(); })[0] || { net: 0, detail: [] };
    var net = mine.net || 0;
    var zoneRows = (mine.detail || []).map(function (d) {
      var cls = d.win > 0 ? 'plus' : (d.win < 0 ? 'minus' : 'zero');
      var odds = d.zone === 'banker' ? (d.win > 0 ? '0.95:1' : '0.95:1')
        : d.zone === 'tie' ? '8:1' : (d.zone === 'pPair' || d.zone === 'bPair') ? '11:1' : '1:1';
      return '<tr><td>' + ZONE_KO[d.zone] + '</td><td>' + money(d.bet) + '</td><td>' + odds + '</td>' +
        '<td class="' + cls + '">' + (d.push ? '반환' : netTxt(d.win)) + '</td></tr>';
    }).join('');

    var body = $('resultBody');
    if (body) {
      var pCards = (res.player || []).map(function (c) { return '<span>' + B.rankLabel(c.r) + B.SUIT_SYMBOL[c.s] + '</span>'; }).join('');
      var bCards = (res.banker || []).map(function (c) { return '<span>' + B.rankLabel(c.r) + B.SUIT_SYMBOL[c.s] + '</span>'; }).join('');
      body.innerHTML =
        '<div class="res-winner">' +
          '<span class="res-side p">플레이어 ' + res.pScore + '</span>' +
          (res.pPair ? '<span class="pair-tag">P 페어</span>' : '') +
          '<span style="font-size:11px;color:#93a89c">vs</span>' +
          '<span class="res-side b">뱅커 ' + res.bScore + '</span>' +
          (res.bPair ? '<span class="pair-tag">B 페어</span>' : '') +
        '</div>' +
        '<div class="res-line" style="margin-top:6px"><span class="mini-cards">' + pCards + '</span>' +
          '<span style="color:#93a89c">|</span><span class="mini-cards">' + bCards + '</span></div>' +
        '<div style="text-align:center;margin:10px 0 2px">' +
          '<div style="font-size:11px;color:#93a89c">내 손익</div>' +
          '<div style="font-size:24px;font-weight:900;color:' + (net > 0 ? '#8ee0a8' : net < 0 ? '#ff9d8a' : '#cfe0d6') + '">' + netTxt(net) + ' 칩</div>' +
        '</div>' +
        (zoneRows
          ? '<table class="res-zone-table"><thead><tr><th>구역</th><th>베팅</th><th>배당</th><th>손익</th></tr></thead><tbody>' + zoneRows + '</tbody></table>'
          : '<p class="res-note" style="text-align:center">이번 판에 건 베팅이 없었어요.</p>') +
        '<ul class="res-reasons" style="margin-top:8px">' + (res.reasons || []).map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>' +
        '<p class="res-note" style="margin-top:7px">' + (st.seats.length > 1 ? '다른 참가자: ' + (res.seats || []).filter(function (x) { return x.i !== mySeatIdx(); }).map(function (x) {
          return esc(x.name) + ' ' + netTxt(x.net);
        }).join(' · ') : '') + '</p>' +
        '<p class="res-note">뱅커 승리는 5% 커미션(칩 단위 내림)을 뺀 0.95배를 지급하고, 타이에서는 플레이어·뱅커 베팅 원금을 돌려드려요.</p>';
    }
    var btn = $('btnNextHand');
    if (btn) {
      var online = S.mode === 'online';
      var host = !online || (window.Online && window.Online.O && window.Online.O.isHost);
      btn.disabled = !!online && !host;
      btn.textContent = online && !host ? '방장이 다음 판을 시작해요' : (matchReached() ? '매치 결산 보기' : '다음 판');
    }
    openModal('resultModal');
  }

  function matchReached() {
    var st = S.table;
    if (!st) return false;
    if (S.mode === 'online') return false;
    if (!(matchLimit() > 0)) return false;
    return (st.roundNo || 0) >= matchLimit();
  }

  function nextRound() {
    closeModal('resultModal');
    if (S.nextHandler) { S.nextHandler(); return; }
    var st = S.table;
    if (!st) return;
    if (S.mode !== 'online' && matchLimit() > 0 && (st.roundNo || 0) >= matchLimit()) {
      showMatchEnd('hands');
      return;
    }
    if (st.seats[mySeatIdx()].chips <= 0) { openNeedChips(); return; }
    if (S.quick) {
      if ((st.roundNo || 0) >= (S.quickHands || 10)) { showMatchEnd('hands'); return; }
    }
    startRound();
  }

  /* ---------------- 매치 결산 ---------------- */
  function matchStandings(st) {
    return st.seats.map(function (s, i) {
      return {
        i: i, name: s.isHuman ? '나' : s.name,
        chips: Math.max(0, s.chips || 0), net: (s.chips || 0) - (st.stack || S.stack),
        wins: s.wins || 0, rounds: s.rounds || 0, me: i === mySeatIdx()
      };
    }).sort(function (a, b) {
      return (b.chips - a.chips) || (b.net - a.net) || (b.wins - a.wins) || (a.i - b.i);
    });
  }

  function showMatchEnd(reason) {
    var st = S.table;
    if (!st) return;
    S.matchDone = true;
    S.inRound = false;
    syncWallet();
    flushWallet();
    var rows = matchStandings(st);
    var meRow = rows.filter(function (r) { return r.me; })[0] || null;
    var champ = rows[0] || null;
    var rounds = Math.min(st.roundNo || 0, matchLimit() || st.roundNo || 0);
    setText('matchTitle', null, matchLimit() + '판 매치 결과');
    setText('matchSub', null, {
      hands: rounds + '판을 모두 마쳤어요',
      bust: '칩을 모두 잃어 매치가 끝났어요'
    }[reason] || (rounds + '판 매치가 끝났어요'));

    var hero = $('matchHero');
    if (hero && champ) {
      hero.className = 'res-hero' + (champ.me ? ' mine' : '');
      hero.innerHTML = '<div class="res-crown">' + (champ.me ? '🏆' : '👑') + '</div>' +
        '<div class="res-winner">' + esc(champ.name) + (champ.me ? '<b class="match-champ">우승!</b>' : '') + '</div>' +
        '<div class="res-prize">' + money(champ.chips) + ' 칩</div>' +
        '<div class="res-split">최종 보유 칩 · ' + netTxt(champ.net) + ' 손익</div>';
    }
    var box = $('matchRanks');
    if (box) {
      box.innerHTML = '<div class="res-rhead"><span>순위</span><span>플레이어</span><span>최종 칩</span><span>손익</span></div>' +
        rows.map(function (r, k) {
          var cls = r.net > 0 ? 'plus' : (r.net < 0 ? 'minus' : 'zero');
          return '<div class="res-row' + (r.me ? ' me' : '') + (k === 0 ? ' won' : '') + '">' +
            '<span class="rno">' + (k + 1) + '위</span>' +
            '<span class="rname">' + esc(r.name) + (r.me ? '<b class="me-tag">나</b>' : '') +
            '<i class="match-wins">' + r.wins + '승</i></span>' +
            '<span class="rhand">' + money(r.chips) + '</span>' +
            '<span class="rnet ' + cls + '">' + netTxt(r.net) + '</span></div>';
        }).join('');
    }
    var meEl = $('matchMe');
    if (meEl && meRow) {
      meEl.innerHTML = '내 최종 순위 <b>' + (rows.indexOf(meRow) + 1) + '위</b> · ' + rounds + '판 합산 <b>' +
        netTxt(meRow.net) + '칩</b> · <b>' + meRow.wins + '승</b>';
    }
    var again = $('btnMatchAgain');
    if (again) again.textContent = matchLimit() > 0 ? ('다시 ' + matchLimit() + '판 하기') : '한 판 더 하기';
    openModal('matchModal');
  }

  /* ---------------- 지갑 (칩 자산) ---------------- */
  var WALLET_KEY = 'baccarat_chips';
  var WALLET_BACKUP_KEY = 'baccarat_chips_backup';
  var START_CHIPS = 2000;
  var QUICK_STACK = 2000;

  function guestChips() {
    try {
      var v = localStorage.getItem(WALLET_KEY);
      if (v == null || v === '' || !isFinite(Number(v))) return START_CHIPS;
      return Math.max(0, Math.floor(Number(v)));
    } catch (e) { return START_CHIPS; }
  }
  function writeChipsBackup(n) {
    try { localStorage.setItem(WALLET_BACKUP_KEY, JSON.stringify({ chips: Math.max(0, Math.floor(n || 0)), at: Date.now() })); } catch (e) { /* ignore */ }
  }
  function onlineState() { return (window.Online && window.Online.O) ? window.Online.O : null; }
  function walletChips() {
    var O = onlineState();
    if (O && O.user && O.profile) return Math.max(0, Math.floor(O.profile.chips || 0));
    return guestChips();
  }
  function walletSet(n) {
    n = Math.max(0, Math.floor(Number(n) || 0));
    var O = onlineState();
    if (O && O.user && O.profile) {
      writeChipsBackup(n);
      if (Math.floor(O.profile.chips || 0) !== n) {
        O.profile.chips = n;
        if (window.Online && window.Online.queueChips) window.Online.queueChips(n);
        else if (window.Online && window.Online.saveProfile) window.Online.saveProfile({ chips: n });
      }
      return n;
    }
    try { localStorage.setItem(WALLET_KEY, String(n)); } catch (e) { /* ignore */ }
    return n;
  }
  function walletAdd(delta) {
    if (!delta || !isFinite(delta)) return walletChips();
    return walletSet(walletChips() + Math.round(delta));
  }
  function flushWallet() {
    var O = onlineState();
    if (O && O.user && O.profile && window.Online) {
      if (window.Online.flushChips) window.Online.flushChips();
      else if (window.Online.saveProfile) window.Online.saveProfile({ chips: Math.floor(O.profile.chips || 0) });
    }
  }

  // 판 시작 시점(칩 + 베팅) 대비 현재 칩의 차이를 자산에 반영 — 여러 번 불러도 중복 정산 없음
  function syncWallet(st) {
    st = st || S.table;
    if (!st || !st.seats) return 0;
    if (S.quick) return syncQuickWallet(st);
    var i = mySeatIdx();
    var me = st.seats[i];
    if (!me || !S.roundBase || S.roundBase[i] == null) return 0;
    var want = (me.chips || 0) - S.roundBase[i];
    var d = want - (S.walletApplied || 0);
    if (!d) return 0;
    S.walletApplied = want;
    walletAdd(d);
    paintHome();
    return d;
  }

  function resetQuick() {
    S.quick = false;
    S.quickBaseWallet = 0;
    S.quickCreditedGain = 0;
  }
  function syncQuickWallet(st) {
    st = st || S.table;
    if (!st || !st.seats) return 0;
    var me = st.seats[mySeatIdx()];
    if (!me) return 0;
    var gain = Math.max(0, (me.chips || 0) - QUICK_STACK);
    var d = gain - (S.quickCreditedGain || 0);
    if (!d) return 0;
    S.quickCreditedGain = gain;
    walletAdd(d);
    paintHome();
    return d;
  }
  function endQuickSession() {
    if (!S.quick) return;
    if (S.table) syncQuickWallet(S.table);
    flushWallet();
    resetQuick();
  }
  // 베팅만 남기고 정산 없이 접을 때 — 건 칩은 돌려준다
  function settleLeave() {
    var st = S.table;
    if (st && st.phase === 'betting') {
      if (S.mode !== 'online') B.clearBets(st, mySeatIdx());
      else if (window.Online && window.Online.clearMyBets) window.Online.clearMyBets();
    }
    syncWallet(st);
    flushWallet();
  }

  /* ---------------- 쿠폰 ---------------- */
  var COUPONS = {
    'WELCOME': 2000,
    'CHUNSAM777': 5000,
    'LUCKY2026': 3000,
    'BACCARAT10000': 10000,
    'ROYAL5000': 5000,
    'FLUSH5000': 5000,
    'ALLIN5000': 5000,
    'WINTER5000': 5000,
    'ACE5000': 5000
  };
  var USED_COUPON_KEY = 'baccarat_used_coupons';

  function usedCoupons() {
    var O = onlineState();
    if (O && O.user && O.profile) {
      var list = O.profile.usedCoupons || O.profile.used_coupons || [];
      return Array.isArray(list) ? list.slice() : [];
    }
    try {
      var v = JSON.parse(localStorage.getItem(USED_COUPON_KEY) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function addUsedCoupon(code) {
    var list = usedCoupons();
    if (list.indexOf(code) < 0) list.push(code);
    var O = onlineState();
    if (O && O.user && O.profile) {
      O.profile.usedCoupons = list;
      if (window.Online && window.Online.saveProfile) window.Online.saveProfile({ usedCoupons: list });
    } else {
      try { localStorage.setItem(USED_COUPON_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ }
    }
    return list;
  }
  function normalizeCoupon(v) { return String(v == null ? '' : v).replace(/\s+/g, '').toUpperCase(); }

  function useCoupon(raw) {
    var code = normalizeCoupon(raw);
    if (!code) return { ok: false, msg: '쿠폰 코드를 입력해 주세요.' };
    if (!Object.prototype.hasOwnProperty.call(COUPONS, code)) {
      return { ok: false, msg: '사용할 수 없는 쿠폰이에요. 코드를 다시 확인해 주세요.' };
    }
    if (usedCoupons().indexOf(code) >= 0) return { ok: false, msg: '이미 사용한 쿠폰이에요. 한 쿠폰은 한 번만 쓸 수 있어요.' };
    var amount = COUPONS[code];
    addUsedCoupon(code);
    var next = walletAdd(amount);
    var st = S.table;
    if (st && S.mode !== 'online' && st.seats[mySeatIdx()]) {
      st.seats[mySeatIdx()].chips = (st.seats[mySeatIdx()].chips || 0) + amount;
      if (S.roundBase) S.roundBase[mySeatIdx()] += amount;   // 자산 반영 기준도 같이 올린다
      if ((st.roundNo || 0) > 0) render();
    }
    paintHome();
    return { ok: true, amount: amount, code: code, balance: next, msg: '🎉 ' + money(amount) + ' 칩을 받았어요!' };
  }

  function paintCouponBox() {
    setText('couponBalance', null, money(walletChips()));
    var list = usedCoupons();
    var box = $('couponUsed');
    if (box) {
      box.innerHTML = list.length
        ? list.map(function (c) { return '<span class="cp-chip">' + esc(c) + '</span>'; }).join('')
        : '<span class="cp-none">아직 사용한 쿠폰이 없어요</span>';
    }
    var dot = $('couponDot');
    if (dot) dot.hidden = list.length > 0;
  }

  function openCoupons() {
    paintCouponBox();
    var msg = $('couponMsg');
    if (msg) { msg.textContent = ''; msg.className = 'coupon-msg'; }
    var input = $('couponCode');
    if (input) input.value = '';
    openModal('couponModal');
    setTimeout(function () { var el = $('couponCode'); if (el && !isWide()) el.focus(); }, 80);
  }

  function openQr() {
    var box = $('qrBody');
    var url = (window.Online && window.Online.inviteUrl) ? window.Online.inviteUrl() : (location.origin + location.pathname);
    var svg = (window.Online && window.Online.qrSvg) ? window.Online.qrSvg() : '';
    if (box) {
      box.innerHTML = '<div class="qr-box big">' + svg + '</div>' +
        '<p class="qr-cap">옆에 있는 친구가 폰 카메라로 이 QR을 찍으면 코드 입력 없이 바로 들어와요.</p>' +
        '<code class="qr-url">' + esc(url) + '</code>' +
        '<button class="btn primary block" type="button" data-qr-copy="1">주소 복사</button>';
    }
    openModal('qrModal');
  }

  function myRecord() {
    var O = onlineState();
    if (O && O.user && O.profile) {
      return { wins: O.profile.handsWon || 0, hands: O.profile.handsPlayed || 0 };
    }
    var w = 0, h = 0;
    (S.table ? S.table.seats : []).forEach(function (s, i) {
      if (i !== mySeatIdx()) return;
      w = s.wins || 0; h = s.rounds || 0;
    });
    return { wins: w, hands: h };
  }

  function homeUrl() {
    var O = onlineState();
    var base = location.origin + location.pathname;
    if (O && O.room) return base + '?room=' + (O.room.code || O.roomId || '');
    return base;
  }

  /* ---------------- 홈 / 로비 ---------------- */
  function openRooms() {
    var O = onlineState();
    if (!O || !O.lobby || !O.lobby.length) return [];
    var now = Date.now();
    return O.lobby.filter(function (r) {
      if (!r || (r.status && r.status !== 'waiting')) return false;
      if (O.roomId && (r.code === O.roomId || r.id === O.roomId)) return false;
      var seats = (r.seats || []).filter(function (s) { return !s.left; });
      if (!seats.length || seats.length >= (r.maxPlayers || 8)) return false;
      var last = Math.max(stampMs(r.updatedAt), stampMs(r.createdAt));
      var pres = r.presence || {};
      Object.keys(pres).forEach(function (k) { last = Math.max(last, stampMs(pres[k])); });
      return (now - last) < 10 * 60 * 1000;
    }).sort(function (a, b) { return stampMs(b.updatedAt) - stampMs(a.updatedAt); }).slice(0, 8);
  }
  function stampMs(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v === 'object') {
      if (typeof v.seconds === 'number') return v.seconds * 1000;
      if (typeof v.toMillis === 'function') { try { return v.toMillis(); } catch (e) { /* ignore */ } }
    }
    return 0;
  }
  function lobbyRow(room) {
    var seats = (room.seats || []).filter(function (s) { return !s.left; });
    var max = room.maxPlayers || 8;
    var code = room.code || room.id || '';
    var host = room.hostName || (seats[0] && seats[0].name) || '방장';
    return '<div class="lrow">' +
      '<span class="lav">' + esc(String(host).slice(0, 1).toUpperCase()) + '</span>' +
      '<span class="lmeta"><b>' + esc(room.name || (host + '의 방')) + '</b>' +
      '<span>' + esc(code) + ' · ' + seats.length + '/' + max + '명 · ' + money(room.stack || 2000) + '칩 시작</span></span>' +
      '<button class="ljoin" type="button" data-join="' + esc(code) + '">입장</button></div>';
  }
  function codeRowHtml() {
    return '<div class="lc-code"><input id="homeCode" maxlength="6" placeholder="방 코드 6자리" ' +
      'inputmode="text" autocapitalize="characters" autocomplete="off" spellcheck="false">' +
      '<button type="button" data-join-input="1">입장</button></div>';
  }
  function lobbyBodyHtml() {
    var O = onlineState();
    var rooms = openRooms();
    setText('lobbyTitle', null, O && O.room ? '현재 열린 방' : '온라인 로비');
    setText('lobbyCount', null, String(rooms.length + (O && O.room ? 1 : 0)));
    if (!O) return '<div class="lc-note">온라인 기능을 불러오는 중이에요…</div>';
    if (!O.user) {
      return '<div class="lc-note">로그인하면 친구가 연 방이 여기에 바로 보여요.</div>' +
        '<button class="lc-primary" type="button" data-home="account">로그인 / 계정 만들기</button>' + codeRowHtml();
    }
    var out = '';
    if (O.room) {
      var code = O.room.code || O.roomId || '';
      var seats = (O.room.seats || []).filter(function (s) { return !s.left; });
      var playing = O.phase === 'playing';
      out += '<div class="lroom">' +
        '<div class="lr-top"><b>' + esc(code) + '</b><span class="lr-state">' + (playing ? '게임 중' : '대기 중') + '</span></div>' +
        '<div class="lr-meta">' + esc(O.room.name || '내 방') + ' · ' + seats.length + '/' + (O.room.maxPlayers || 8) + '명' + (O.isHost ? ' · 방장' : '') + '</div>' +
        (playing
          ? '<button class="lc-primary" type="button" data-room-act="table">테이블로 돌아가기</button>'
          : '<button class="lc-primary" type="button" data-room-act="waiting">대기실 열기</button>') +
        '<button class="lc-ghost" type="button" data-room-act="qr">📱 QR로 초대</button>' +
        '<button class="lc-ghost" type="button" data-room-act="leave">방 나가기</button>' +
        '</div>';
    }
    if (O.nearbyMode) {
      out += '<div class="near-head"><b>📍 내 주변 ' + ((window.Online && window.Online.nearbyRadiusKm) || 5) + 'km</b>' +
        '<button type="button" class="near-toggle" data-nearby="off">전체 방 보기</button></div>' +
        ((window.Online && window.Online.nearbyRowsHtml) ? window.Online.nearbyRowsHtml() : '');
    } else {
      if (O.lobbyState === 'loading' || O.lobbyState === 'idle') {
        out += '<div class="lc-note">열린 방을 찾는 중…</div>';
      } else if (O.lobbyState === 'error') {
        out += '<div class="lc-note">방 목록을 불러오지 못했어요. 코드로 입장하거나 새 방을 만들어 주세요.</div>';
      } else if (!rooms.length) {
        out += '<div class="lc-note">지금 열린 방이 없어요. 새 방을 열고 친구를 초대해 보세요.</div>';
      } else {
        out += rooms.map(lobbyRow).join('');
      }
      out += '<button class="lc-ghost near-btn" type="button" data-nearby="on">📍 근처 방 찾기</button>';
    }
    return out + codeRowHtml() + '<button class="lc-ghost" type="button" data-create="1">새 방 만들기</button>';
  }
  function paintLobby(html) {
    var el = $('lobbyBody');
    if (!el || el.dataset.sig === html) return;
    var codeEl = $('homeCode');
    var keep = codeEl ? codeEl.value : '';
    var focused = !!(codeEl && document.activeElement === codeEl);
    el.dataset.sig = html;
    el.innerHTML = html;
    if (keep) {
      var c = $('homeCode');
      if (c) {
        c.value = keep;
        if (focused) { try { c.focus(); c.setSelectionRange(keep.length, keep.length); } catch (e) { /* ignore */ } }
      }
    }
  }

  function paintHome() {
    var homeEl = $('home');
    if (!homeEl) return;
    var O = onlineState();
    var u = O && O.user;
    var p = O && O.profile;
    var nick = u ? ((p && p.nickname) || '나') : '';
    setText('homeNickName', null, u ? nick : '로그인');
    setText('homeNickAv', null, u ? avatarChar(nick) : '?');
    var chip = $('homeNick');
    if (chip) chip.classList.toggle('on', !!u);
    var live = !!(u && O.sdk === 'ready');
    var retry = live && O && O.net === 'retry';
    var liveEl = $('homeLive');
    if (liveEl) { liveEl.classList.toggle('off', !live); liveEl.classList.toggle('retry', !!retry); }
    setText('homeLiveText', null, !live ? '오프라인' : (retry ? '연결 재시도 중…' : '실시간 연결됨'));

    var rec = myRecord();
    setText('homeRecordText', null, rec.hands ? '전적 ' + Math.round((rec.wins / rec.hands) * 100) + '%' : '전적 —');
    var bal = myChipBalance();
    setText('chipsValue', null, money(bal));
    setText('chipsTag', null, u ? '계정' : '연습');
    setText('chipsRecord', null, rec.wins + '승 ' + Math.max(0, rec.hands - rec.wins) + '패');
    setText('chipsManageText', null, bal <= 0 ? '칩 얻기' : (u ? '칩 관리' : '계정 연동'));

    var inRoom = !!(O && O.room);
    var soloLive = !!(S.table && (S.table.roundNo || 0) > 0 && S.mode !== 'online');
    if (inRoom && O.phase === 'playing') {
      setText('quickTag', null, '이어하기');
      setText('quickTitle', null, '온라인 방으로');
      setText('quickSub', null, (O.room.code || '') + ' · ' + (S.table ? S.table.seats.length : 0) + '인 테이블');
    } else if (soloLive) {
      setText('quickTag', null, '이어하기');
      setText('quickTitle', null, '이어하기');
      setText('quickSub', null, S.table.seats.length + '인 테이블 · ' + S.table.roundNo + '판째');
    } else {
      setText('quickTag', null, '손해 없음');
      setText('quickTitle', null, '빠른 8인 대전');
      setText('quickSub', null, '2,000칩 시작 · 딴 만큼만 적립');
    }
    setText('soloSub', null, S.matchHands > 0 ? ('2~8명 AI와 ' + S.matchHands + '판 매치') : '2~8명 AI와 자유롭게 연습');
    setText('inviteUrl', null, homeUrl().replace(/^https?:\/\//, ''));
    paintCouponBox();
    paintLobby(lobbyBodyHtml());
  }

  function myChipBalance() {
    var O = onlineState();
    if (O && O.user && O.profile) return Math.max(0, O.profile.chips || 0);
    return guestChips();
  }

  function openHome() {
    var h = $('home');
    if (!h) return;
    paintHome();
    h.hidden = false;
    document.body.classList.add('on-home');
    updateLeaveBtn();
    closeRoad();
    closeModal('settingsModal');
    closeModal('guideModal');
    closeModal('resultModal');
    closeModal('refillModal');
    closeModal('matchModal');
  }
  function closeHome() {
    var h = $('home');
    if (h) h.hidden = true;
    document.body.classList.remove('on-home');
    updateLeaveBtn();
  }
  function onHome() { var h = $('home'); return !!(h && !h.hidden); }

  /* ---------------- 나가기 ---------------- */
  function inOnlineRoom() {
    var O = onlineState();
    return !!(O && O.roomId);
  }
  function updateLeaveBtn() {
    var b = $('btnLeave');
    if (!b) return;
    var st = S.table;
    var inGame = !!(st && (st.roundNo > 0 || st.phase === 'betting' || st.phase === 'dealing' || st.phase === 'result')) || inOnlineRoom();
    b.hidden = !inGame || onHome();
  }
  function clearTableForHome() {
    endQuickSession();
    S.table = null;
    S.mode = 'single';
    S.mySeat = 0;
    S.inRound = false;
    S.roundBase = null;
    S.walletApplied = 0;
    S.matchDone = false;
    S.deals = 0;
    S.dealRound = -1;
    S.stage = null;
    S.betDeadline = 0;
    S.lastResult = null;
    S.loopToken++;
    S.busy = false;
    stopBetTimer();
    closeModal('resultModal');
    closeModal('refillModal');
  }
  function leaveToHome() {
    closeModal('leaveModal');
    if (inOnlineRoom()) {
      if (window.Online) {
        window.Online.leaveRoom(false);
        toast('방에서 나왔어요');
      }
      clearTableForHome();
    } else {
      settleLeave();
      toast('홈으로 돌아왔어요 · 이어하기로 이어서 할 수 있어요');
    }
    openHome();
    updateLeaveBtn();
  }

  /* ---------------- 출목표 패널 ---------------- */
  function isWide() { return window.innerWidth >= 900; }
  function openRoad() {
    var panel = $('roadPanel');
    if (!panel) return;
    S.roadOpen = true;
    panel.classList.add('open');
    var bd = $('anBackdrop'); if (bd) bd.hidden = false;
    var btn = $('btnAnalysis'); if (btn) btn.setAttribute('aria-pressed', 'true');
    renderRoad(S.table || { history: [] });
  }
  function closeRoad() {
    var panel = $('roadPanel');
    if (!panel) return;
    S.roadOpen = false;
    panel.classList.remove('open');
    var bd = $('anBackdrop'); if (bd) bd.hidden = true;
    var btn = $('btnAnalysis'); if (btn) btn.setAttribute('aria-pressed', 'false');
  }

  /* ---------------- 모달 공통 ---------------- */
  function openModal(id) {
    var m = $(id);
    if (m) m.hidden = false;
    if (id !== 'onlineModal' && !isWide() && id !== 'roadPanel') closeRoad();
  }
  function closeModal(id) { var m = $(id); if (m) m.hidden = true; }
  function modalOpen() { return !!document.querySelector('.modal:not([hidden])'); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function toast(msg) {
    var el = $('toast');
    if (!el) return;
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2200);
  }
  var toastTimer = null;

  /* ---------------- 설정 ---------------- */
  function syncSegs() {
    var set = function (id, fn) {
      var seg = $(id);
      if (!seg) return;
      Array.prototype.forEach.call(seg.children, function (b) { b.classList.toggle('sel', fn(b)); });
    };
    set('countSeg', function (b) { return Number(b.dataset.n) === S.count; });
    set('stackSeg', function (b) { return Number(b.dataset.v) === S.stack; });
    set('animSeg', function (b) { return (b.dataset.v === '1') === !!S.anim; });
    set('soundSeg', function (b) { return (b.dataset.v === '1') === !!S.sound; });
    set('betSeg', function (b) { return (b.dataset.v === '1') === !!S.betLimitOn; });
    set('tempoSeg', function (b) { return b.dataset.v === S.tempoKey; });
    set('matchSeg', function (b) { return Number(b.dataset.v) === S.matchHands; });
  }
  function openSettings(title) {
    setText('settingsTitle', null, title || '게임 설정');
    syncSegs();
    openModal('settingsModal');
  }
  function setMode(m) {
    Array.prototype.forEach.call($('modeSeg').children, function (b) {
      var on = b.dataset.mode === m;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    S.mode = m;
    if (m === 'online') {
      if (window.Online) window.Online.enter();
      else toast('온라인 기능을 불러오지 못했어요.');
    } else if (window.Online) {
      window.Online.exitToSingle();
    }
  }
  function openNeedChips() { openModal('refillModal'); }
  function goQuickFromNeedChips() {
    closeModal('refillModal');
    var O = onlineState();
    if (O && O.room && window.Online) window.Online.leaveRoom(false);
    clearTableForHome();
    openHome();
    startGame({ quick: true });
  }

  /* ---------------- 튜토리얼 ---------------- */
  function mc(txt, cls) { return '<span class="mc ' + (cls || '') + '">' + txt + '</span>'; }
  function mcCard(rank, suit) {
    var red = suit === '♥' || suit === '♦';
    return '<span class="mc' + (red ? ' red' : '') + '">' + rank + '<small>' + suit + '</small></span>';
  }

  var SLIDES = [
    {
      title: '① 바카라는 두 손의 점수 싸움',
      html: function () {
        return '<p>딜러가 <b>플레이어</b>와 <b>뱅커</b> 두 손에 카드를 2장씩 나눠 줘요. 점수가 <b>9에 가까운 쪽</b>이 이깁니다. 나는 어느 쪽이 이길지에 칩을 거는 거예요.</p>' +
          '<div class="demo"><div class="demo-row">' + mcCard('9', '♠') + mcCard('K', '♥') + '<span class="arrow">→</span><b style="color:#efcb83">플레이어 9</b>' +
          '<span class="arrow">vs</span>' + mcCard('7', '♦') + mcCard('J', '♣') + '<span class="arrow">→</span><b style="color:#ffb5a4">뱅커 7</b></div>' +
          '<div class="demo-cap">9 &gt; 7 → 이 판은 <b>플레이어 승</b></div></div>' +
          '<p>8덱(416장)을 한 슈로 쓰고, 남은 카드가 적어지면 자동으로 새 슈로 셔플해요. 실제 돈은 쓰지 않고 전부 가상 칩으로만 즐깁니다.</p>';
      }
    },
    {
      title: '② 점수 계산은 일의 자리',
      html: function () {
        return '<p>카드 점수는 <b>A=1</b>, <b>2~9=숫자 그대로</b>, <b>10·J·Q·K=0</b>이에요. 두 장을 더한 값의 <b>일의 자리</b>가 그 손의 점수가 됩니다.</p>' +
          '<div class="demo"><div class="steps">' +
          '<div class="step-item">' + mcCard('9', '♠') + mcCard('9', '♥') + ' → 9+9=18 → <b style="color:#efcb83">8</b></div>' +
          '<div class="step-item">' + mcCard('7', '♠') + mcCard('8', '♥') + ' → 7+8=15 → <b style="color:#efcb83">5</b></div>' +
          '<div class="step-item">' + mcCard('K', '♠') + mcCard('Q', '♥') + ' → 0+0=0 → <b style="color:#efcb83">0 (바카라)</b></div>' +
          '<div class="step-item">' + mcCard('A', '♠') + mcCard('9', '♥') + ' → 1+9=10 → <b style="color:#efcb83">0</b></div>' +
          '</div></div>' +
          '<p>첫 두 장으로 <b>8 또는 9</b>가 나오면 <b>내추럴</b>이라고 해서 양쪽 모두 카드를 더 받지 않아요.</p>';
      }
    },
    {
      title: '③ 베팅 구역과 배당',
      html: function () {
        return '<p>칩을 올릴 곳은 다섯 구역이에요. 어느 구역이든 원하는 만큼 나눠 걸 수 있습니다.</p>' +
          '<div class="demo"><div class="steps">' +
          '<div class="step-item"><span class="kbd" style="color:#9fc6ff">플레이어</span> 플레이어가 이기면 <b>1:1</b> (2배로 돌려받음)</div>' +
          '<div class="step-item"><span class="kbd" style="color:#ffb5a4">뱅커</span> 뱅커가 이기면 <b>1:0.95</b> — 5% 커미션, 칩 단위 내림</div>' +
          '<div class="step-item"><span class="kbd" style="color:#a8e8b0">타이</span> 두 손 점수가 같으면 <b>8:1</b></div>' +
          '<div class="step-item"><span class="kbd">P 페어 / B 페어</span> 그 손의 <b>첫 두 장 랭크가 같으면</b> <b>11:1</b></div>' +
          '</div></div>' +
          '<p><b>타이</b>일 때 플레이어·뱅커에 건 칩은 <b>원금만 돌려받아요</b>(이기지도 지지도 않음). 페어는 10·J·Q·K가 서로 다른 랭크예요.</p>';
      }
    },
    {
      title: '④ 3번째 카드는 규칙이 정해요',
      html: function () {
        return '<p>2장씩 받은 뒤 점수가 낮으면 한 장을 더 받는데, <b>내 선택이 아니라 규칙</b>이 정합니다.</p>' +
          '<div class="demo"><div class="steps">' +
          '<div class="step-item"><span class="kbd">플레이어</span> 점수 <b>0~5</b> → 히트 · <b>6~7</b> → 스탠드</div>' +
          '<div class="step-item"><span class="kbd">뱅커</span> 플레이어가 스탠드했으면 <b>0~5 히트 / 6~7 스탠드</b></div>' +
          '<div class="step-item"><span class="kbd">뱅커</span> 플레이어가 3번째를 뽑았으면 <b>뱅커 드로우 표</b>를 그대로 따라요</div>' +
          '</div></div>' +
          '<p>표는 <b>📋 규칙표</b> 버튼에서 언제든 볼 수 있어요. 판이 끝나면 <b>왜 그 카드를 뽑았는지</b>도 결과 창과 출목표에 적어 드립니다.</p>';
      }
    },
    {
      title: '⑤ 칩 올리고 딜 누르기',
      html: function () {
        return '<p>아래 <b>칩 버튼</b>(100 · 500 · 1천 · 5천)으로 금액을 고르고, 테이블의 <b>베팅 구역을 톡</b> 누르면 그 구역에 칩이 쌓여요.</p>' +
          '<div class="demo"><div class="demo-row"><span class="kbd">1천 선택</span><span class="arrow">→</span><span class="kbd">뱅커 구역 탭</span><span class="arrow">→</span><span class="kbd">딜</span></div></div>' +
          '<ul><li><b>초기화</b> — 이번 판 베팅을 모두 되돌려요.</li>' +
          '<li><b>재베팅</b> — 지난 판과 같은 금액을 한 번에 다시 걸어요.</li>' +
          '<li><b>2배</b> — 지금 건 베팅을 두 배로 (칩이 모자라면 남은 만큼).</li>' +
          '<li><b>올인</b> — 남은 칩 전부를 가장 많이 건 구역에 (건 게 없으면 플레이어).</li></ul>';
      }
    },
    {
      title: '⑥ 출목표 읽는 법',
      html: function () {
        return '<p>📊 <b>출목표</b>를 열면 지난 판 기록이 보여요.</p>' +
          '<div class="demo"><div class="steps">' +
          '<div class="step-item"><span class="kbd" style="color:#8fbaff">비드 플레이트</span> 한 판씩 동그라미로 — 파랑 P · 빨강 B · 초록 T</div>' +
          '<div class="step-item"><span class="kbd">빅 로드</span> 같은 결과는 아래로, 바뀌면 새 줄로 이어져요</div>' +
          '<div class="step-item"><span class="kbd">P / B / T 비율</span> 이번 슈에서 누가 얼마나 나왔는지</div>' +
          '<div class="step-item"><span class="kbd">지난 판 상세</span> 3번째 카드를 왜 뽑았는지, 내 구역별 손익</div>' +
          '</div></div>' +
          '<p>출목표는 <b>참고용</b>이에요. 다음 판 결과를 미리 알려 주지는 않습니다.</p>';
      }
    },
    {
      title: '⑦ 친구와 온라인 방 · 칩 관리',
      html: function () {
        return '<p>상단 <b>온라인</b>에서 친구와 같은 테이블에 앉을 수 있어요. 최대 8명까지 들어옵니다.</p>' +
          '<ul><li><b>방 만들기</b> — 6자리 코드가 생기고 링크·QR로 초대해요.</li>' +
          '<li><b>코드로 입장</b> — 받은 코드나 <b>?room=코드</b> 링크로 들어와요.</li>' +
          '<li><b>베팅 확정</b> — 각자 베팅을 보내면 방장이 카드를 돌려요. 30초가 지나면 자동으로 딜.</li></ul>' +
          '<p>파산하면 칩이 자동으로 채워지지 않아요. <b>🎟 쿠폰함</b>에서 쿠폰을 쓰거나 <b>⚡ 빠른 8인 대전</b>에서 칩을 벌어오세요.</p>';
      }
    }
  ];

  function renderGuide() {
    var s = SLIDES[S.guideStep];
    $('guideBody').innerHTML = '<h3>' + s.title + '</h3>' + s.html();
    var dots = $('guideDots');
    dots.innerHTML = '';
    SLIDES.forEach(function (_, i) {
      var d = document.createElement('i');
      if (i === S.guideStep) d.className = 'on';
      dots.appendChild(d);
    });
    $('guidePrev').style.visibility = S.guideStep === 0 ? 'hidden' : 'visible';
    $('guideNext').textContent = S.guideStep === SLIDES.length - 1 ? '시작하기' : '다음';
    $('guideBody').scrollTop = 0;
  }
  function openGuide(step) {
    S.guideStep = step || 0;
    renderGuide();
    openModal('guideModal');
  }

  /* ---------------- 규칙표 ---------------- */
  function renderRules() {
    var box = $('rulesList');
    if (!box) return;
    var third = [
      ['0', '히트', '히트'], ['1', '히트', '히트'], ['2', '히트', '히트'],
      ['3', '히트', 'P3≠8이면 히트'], ['4', '히트', 'P3 2~7이면 히트'],
      ['5', '히트', 'P3 4~7이면 히트'], ['6', '스탠드', 'P3 6·7이면 히트'],
      ['7', '스탠드', '스탠드']
    ];
    box.innerHTML =
      '<div class="rule-block"><h3>배당</h3><table class="rule-table"><thead><tr><th>구역</th><th>배당</th><th>설명</th></tr></thead><tbody>' +
      '<tr><td>플레이어</td><td>1:1</td><td>플레이어가 이기면 베팅만큼 이익</td></tr>' +
      '<tr><td>뱅커</td><td>1:0.95</td><td>5% 커미션 — 칩 단위로 내림해서 지급</td></tr>' +
      '<tr><td>타이</td><td>8:1</td><td>두 손 점수가 같을 때</td></tr>' +
      '<tr><td>P 페어</td><td>11:1</td><td>플레이어 첫 두 장 랭크가 같을 때</td></tr>' +
      '<tr><td>B 페어</td><td>11:1</td><td>뱅커 첫 두 장 랭크가 같을 때</td></tr>' +
      '</tbody></table>' +
      '<p class="an-note">타이일 때 플레이어·뱅커 베팅은 <b>원금 반환</b>(이익 없음)입니다. 페어는 랭크 기준이라 10과 J는 다른 랭크예요.</p></div>' +
      '<div class="rule-block"><h3>3번째 카드 규칙</h3><table class="rule-table"><thead><tr><th>점수</th><th>플레이어</th><th>뱅커 (플레이어가 3번째를 뽑았을 때)</th></tr></thead><tbody>' +
      third.map(function (r) { return '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td><td>' + r[2] + '</td></tr>'; }).join('') +
      '</tbody></table>' +
      '<p class="an-note">플레이어가 3번째를 뽑지 않았을 때 뱅커는 <b>0~5 히트 / 6~7 스탠드</b>예요. 8·9(내추럴)는 양쪽 모두 스탠드.</p></div>' +
      '<div class="rule-block"><h3>점수 계산</h3><div class="rule-grid">' +
      '<div class="rule-cell">A = <b>1</b></div><div class="rule-cell">10 · J · Q · K = <b>0</b></div>' +
      '<div class="rule-cell">2~9 = <b>숫자 그대로</b></div><div class="rule-cell">합계의 <b>일의 자리</b> (9+9=18→8)</div>' +
      '</div></div>';
  }

  /* ---------------- 이벤트 연결 ---------------- */
  function bind() {
    $('modeSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      setMode(b.dataset.mode);
    });
    $('btnAccount').addEventListener('click', function () {
      if (window.Online) window.Online.openAccount();
      else toast('계정 기능을 불러오지 못했어요.');
    });
    $('btnGuide').addEventListener('click', function () { openGuide(0); });
    $('btnOpenGuide').addEventListener('click', function () { openGuide(0); });
    $('btnRules').addEventListener('click', function () { renderRules(); openModal('rulesModal'); });

    // 홈
    $('btnHome').addEventListener('click', openHome);
    $('btnHome').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openHome(); }
    });
    $('homeSolo').addEventListener('click', function () {
      closeHome();
      if (S.table && (S.table.roundNo || 0) > 0 && S.mode !== 'online' && !S.quick) { render(); return; }
      openSettings('게임 설정');
      syncSegs();
    });
    $('homeOnline').addEventListener('click', function () { openOnlineLobby('create'); });
    $('homeJoin').addEventListener('click', function () { openOnlineLobby('join'); });
    $('homeQuick').addEventListener('click', function () {
      var O = onlineState();
      if (O && O.room) {
        closeHome();
        if (O.phase === 'playing') { render(); return; }
        if (window.Online) window.Online.openLobby();
        return;
      }
      closeHome();
      if (S.table && (S.table.roundNo || 0) > 0 && S.mode !== 'online') { render(); return; }
      S.count = 8; syncSegs(); saveSettings(); startGame({ quick: true });
    });
    $('chipsManage').addEventListener('click', function () {
      if (walletChips() <= 0) { openNeedChips(); return; }
      if (window.Online) window.Online.openAccount();
      else toast('계정 기능을 불러오지 못했어요.');
    });
    $('homeSettings').addEventListener('click', function () { openSettings('게임 설정'); syncSegs(); });
    var cpBtn = $('homeCoupons');
    if (cpBtn) cpBtn.addEventListener('click', openCoupons);
    var cpForm = $('couponForm');
    if (cpForm) {
      cpForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var res = useCoupon($('couponCode') ? $('couponCode').value : '');
        var msg = $('couponMsg');
        if (msg) {
          msg.textContent = res.msg;
          msg.className = 'coupon-msg ' + (res.ok ? 'ok' : 'bad');
        }
        if (res.ok) {
          if ($('couponCode')) $('couponCode').value = '';
          paintCouponBox();
          toast(res.msg);
          var balEl = $('couponBalance');
          if (balEl) { balEl.classList.remove('bump'); void balEl.offsetWidth; balEl.classList.add('bump'); }
        }
      });
    }
    $('inviteCopy').addEventListener('click', function () {
      if (window.Online && window.Online.copyInvite) window.Online.copyInvite();
      else toast('복사하지 못했어요');
    });
    var iq = $('inviteQr');
    if (iq) iq.addEventListener('click', openQr);
    document.addEventListener('click', function (e) {
      if (!e.target.closest('[data-qr-copy]')) return;
      if (window.Online && window.Online.copyInvite) window.Online.copyInvite();
      else toast('복사하지 못했어요');
    });
    $('home').addEventListener('click', function (e) {
      var joinBtn = e.target.closest('[data-join]');
      if (joinBtn) {
        if (window.Online) window.Online.joinByCode(joinBtn.dataset.join);
        return;
      }
      if (e.target.closest('[data-join-input]')) {
        var codeEl = $('homeCode');
        if (window.Online) window.Online.joinByCode(codeEl ? codeEl.value : '');
        return;
      }
      if (e.target.closest('[data-create]')) { openOnlineLobby('create'); return; }
      var nearBtn = e.target.closest('[data-nearby]');
      if (nearBtn) {
        if (!window.Online) return;
        if (nearBtn.dataset.nearby === 'off') window.Online.hideNearby();
        else window.Online.findNearby();
        return;
      }
      var roomBtn = e.target.closest('[data-room-act]');
      if (roomBtn) {
        var act = roomBtn.dataset.roomAct;
        if (act === 'leave' && window.Online) { window.Online.leaveRoom(false); toast('방에서 나왔어요'); }
        else if (act === 'table') closeHome();
        else if (act === 'waiting' && window.Online) window.Online.openLobby();
        else if (act === 'qr') openQr();
        return;
      }
      var b = e.target.closest('[data-home]');
      if (!b) return;
      var what = b.dataset.home;
      if (what === 'guide') openGuide(0);
      else if (what === 'rules') { renderRules(); openModal('rulesModal'); }
      else if (what === 'account') {
        if (window.Online) window.Online.openAccount();
      }
    });
    $('home').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.target.id !== 'homeCode') return;
      e.preventDefault();
      if (window.Online) window.Online.joinByCode(e.target.value);
    });

    // 출목표 패널
    $('btnAnalysis').addEventListener('click', function () {
      if (onHome()) return;
      if (S.roadOpen) closeRoad();
      else openRoad();
    });
    $('anClose').addEventListener('click', closeRoad);
    $('anBackdrop').addEventListener('click', closeRoad);
    var helperEl = $('helper');
    helperEl.addEventListener('click', function () { if (!onHome()) openRoad(); });
    helperEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRoad(); }
    });

    $('btnSettings').addEventListener('click', function () {
      if (S.mode === 'online') { toast('온라인 방에서는 방장이 진행해요'); return; }
      openSettings('게임 설정');
    });
    $('btnNew').addEventListener('click', function () {
      if (S.mode === 'online') { toast('온라인 방을 나가려면 방 나가기를 눌러 주세요'); return; }
      openSettings('새 게임');
    });
    $('btnLeave').addEventListener('click', function () {
      if (inOnlineRoom()) { openModal('leaveModal'); return; }
      leaveToHome();
    });
    $('btnLeaveCancel').addEventListener('click', function () { closeModal('leaveModal'); });
    $('btnLeaveConfirm').addEventListener('click', function () { leaveToHome(); });
    $('btnHelper').addEventListener('click', function (e) {
      S.helperOn = !(S.helperOn !== false);
      $('helper').classList.toggle('on', S.helperOn);
      e.currentTarget.classList.toggle('on', S.helperOn);
      e.currentTarget.setAttribute('aria-pressed', String(S.helperOn));
      e.currentTarget.innerHTML = S.helperOn ? '💡 도우미' : '💡 도우미 꺼짐';
      saveSettings();
    });

    // 모달 닫기 — ✕ · 배경 탭 · Esc 모두 확실하게
    document.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (b.dataset.close) closeModal(b.dataset.close);
      });
    });
    ['settingsModal', 'guideModal', 'rulesModal', 'leaveModal', 'onlineModal', 'authModal', 'couponModal', 'qrModal'].forEach(function (id) {
      var m = $(id);
      if (!m) return;
      m.addEventListener('click', function (e) { if (e.target === m) closeModal(id); });
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' && e.key !== 'Esc') return;
      var order = ['qrModal', 'couponModal', 'authModal', 'onlineModal', 'rulesModal', 'guideModal', 'leaveModal', 'settingsModal'];
      for (var i = 0; i < order.length; i++) {
        var m = $(order[i]);
        if (m && !m.hidden) { closeModal(order[i]); return; }
      }
      if (S.roadOpen && !isWide()) closeRoad();
    });

    // 설정 세그먼트
    $('countSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S.count = Number(b.dataset.n); syncSegs();
    });
    $('stackSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S.stack = Number(b.dataset.v); syncSegs();
    });
    $('animSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S.anim = b.dataset.v === '1';
      applyAnim(); syncSegs(); saveSettings();
      toast(S.anim ? '애니메이션을 켰어요' : '애니메이션을 껐어요 (빠르게 진행)');
    });
    $('soundSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S.sound = b.dataset.v === '1';
      syncSegs(); saveSettings();
      if (S.sound) sfx('chip');
      toast(S.sound ? '사운드·효과를 켰어요' : '사운드·효과를 껐어요');
    });
    $('betSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S.betLimitOn = b.dataset.v === '1';
      S.betDeadline = 0;
      syncSegs(); saveSettings();
      if (S.table && S.table.phase === 'betting') startBetTimer();
      toast(S.betLimitOn ? '베팅 제한 30초를 켰어요' : '베팅 제한시간을 껐어요');
    });
    $('tempoSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S.tempoKey = b.dataset.v;
      applyTempo(); syncSegs(); saveSettings();
      toast({ slow: '느리게 — 한 장씩 차분히 진행할게요', normal: '보통 — 여유로운 템포로 진행할게요', fast: '빠르게 — 짧게짧게 넘어갈게요' }[S.tempoKey] || '진행 속도를 바꿨어요');
    });
    $('matchSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      S.matchHands = Number(b.dataset.v) || 0;
      syncSegs(); saveSettings(); paintHome();
      toast(S.matchHands > 0 ? (S.matchHands + '판 매치로 진행해요') : '매치 판수 제한 없이 연습해요');
    });
    $('btnStart').addEventListener('click', function () { saveSettings(); startGame(); });

    // 튜토리얼
    $('guidePrev').addEventListener('click', function () {
      if (S.guideStep > 0) { S.guideStep--; renderGuide(); }
    });
    $('guideNext').addEventListener('click', function () {
      if (S.guideStep < SLIDES.length - 1) { S.guideStep++; renderGuide(); }
      else {
        try { localStorage.setItem('baccarat_tutorial_seen', '1'); } catch (e) { /* ignore */ }
        closeModal('guideModal');
      }
    });

    // 칩 · 베팅
    $('chipBar').addEventListener('click', function (e) {
      var b = e.target.closest('[data-chip]'); if (!b) return;
      S.chipSel = Number(b.dataset.chip);
      Array.prototype.forEach.call($('chipBar').querySelectorAll('.chip'), function (x) {
        x.classList.toggle('on', x === b);
      });
      sfx('chip');
    });
    $('betGrid').addEventListener('click', function (e) {
      var z = e.target.closest('[data-zone]');
      if (!z) return;
      placeAt(z.dataset.zone);
    });
    $('btnClear').addEventListener('click', function () {
      var st = S.table;
      if (!st || st.phase !== 'betting') return;
      if (S.mode === 'online' && window.Online && window.Online.clearMyBets) {
        window.Online.clearMyBets(); render(); return;
      }
      var back = B.clearBets(st, mySeatIdx());
      if (back) { sfx('chip'); toast('베팅을 초기화했어요'); render(); }
    });
    $('btnRebet').addEventListener('click', function () {
      var st = S.table;
      if (!st || st.phase !== 'betting') return;
      if (S.mode === 'online' && window.Online && window.Online.rebet) { window.Online.rebet(); return; }
      var v = B.rebet(st, mySeatIdx());
      if (v) { sfx('chip'); render(); }
      else toast('다시 걸 지난 베팅이 없어요');
    });
    $('btnDouble').addEventListener('click', function () {
      var st = S.table;
      if (!st || st.phase !== 'betting') return;
      if (S.mode === 'online' && window.Online && window.Online.doubleBet) { window.Online.doubleBet(); return; }
      var v = B.doubleBets(st, mySeatIdx());
      if (v) { sfx('chip'); render(); }
    });
    $('btnAllin').addEventListener('click', function () {
      var st = S.table;
      if (!st || st.phase !== 'betting') return;
      if (S.mode === 'online' && window.Online && window.Online.allIn) { window.Online.allIn(); return; }
      var v = B.allIn(st, mySeatIdx());
      if (v) { sfx('chip'); render(); }
    });
    $('btnDeal').addEventListener('click', function () {
      var st = S.table;
      if (!st) return;
      if (S.mode === 'online' && window.Online) {
        if (window.Online.O && !window.Online.O.isHost) { window.Online.confirmBet(); return; }
        dealNow();
        return;
      }
      if (st.phase === 'betting') dealNow();
      else if (st.phase === 'result') nextRound();
    });

    // 결과/매치
    $('btnNextHand').addEventListener('click', function () {
      closeModal('resultModal');
      if (S.nextHandler) { S.nextHandler(); return; }
      nextRound();
    });
    $('btnMatchAgain').addEventListener('click', function () {
      var wasQuick = S.quick;
      closeModal('matchModal');
      S.matchDone = false;
      startGame({ quick: wasQuick });
    });
    $('btnMatchHome').addEventListener('click', function () {
      closeModal('matchModal');
      clearTableForHome();
      openHome();
    });
    $('btnGoQuick').addEventListener('click', goQuickFromNeedChips);
    $('btnGoCoupon').addEventListener('click', function () {
      closeModal('refillModal');
      openHome();
      openCoupons();
    });
    $('btnGoHome').addEventListener('click', function () { closeModal('refillModal'); openHome(); });

    window.addEventListener('resize', function () { render(); });
    if (window.visualViewport) window.visualViewport.addEventListener('resize', function () { render(); });

    function settleAndFlush() {
      var st = S.table;
      if (st && st.phase === 'betting') {
        // 베팅 중에 앱을 닫으면 건 칩을 돌려놓고 나간다
        if (S.mode !== 'online') B.clearBets(st, mySeatIdx());
      }
      if (st && (st.roundNo || 0) > 0 && !S.matchDone) syncWallet(st);
      flushWallet();
    }
    window.addEventListener('pagehide', settleAndFlush);
    window.addEventListener('beforeunload', settleAndFlush);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') settleAndFlush();
    });
  }

  function openOnlineLobby(tab) {
    if (window.Online) window.Online.openLobby(tab);
    else toast('온라인 기능을 불러오지 못했어요.');
  }

  /* ---------------- 시작 ---------------- */
  function init() {
    loadSettings();
    applyAnim();
    applyTempo();
    S.helperOn = true;
    $('helper').classList.toggle('on', true);
    bind();
    syncSegs();
    renderRules();

    window.__bacc = {
      get state() { return S.table; },
      get S() { return S; },
      api: B,
      get brief() { return S.table ? B.revealBrief(S.table) : null; },
      get stage() { return S.stage; },
      startGame: startGame,
      startRound: startRound,
      deal: dealNow,
      place: placeAt,
      next: nextRound,
      render: render,
      setAnim: function (v) { S.anim = !!v; applyAnim(); },
      setTempo: function (k) { if (TEMPO[k]) { S.tempoKey = k; applyTempo(); syncSegs(); saveSettings(); } return S.tempo; },
      setSpeed: function (v) { S.speed = v || 1; },
      setBetLimit: function (on) { S.betLimitOn = !!on; syncSegs(); },
      openRoad: openRoad,
      closeRoad: closeRoad,
      openHome: openHome,
      closeHome: closeHome,
      openGuide: openGuide,
      openRules: function () { renderRules(); openModal('rulesModal'); },
      openCoupons: openCoupons,
      useCoupon: useCoupon,
      showMatchEnd: showMatchEnd
    };

    window.BaccApp = {
      S: S, B: B, money: money, toast: toast, sleep: sleep,
      render: render, openModal: openModal, closeModal: closeModal,
      showResult: showResult, mySeatIdx: mySeatIdx, setMode: setMode,
      walletChips: walletChips, walletAdd: walletAdd, walletSet: walletSet,
      avatarChar: avatarChar, useCoupon: useCoupon, openCoupons: openCoupons,
      settleLeave: settleLeave, settleNow: function () { return syncWallet(S.table); },
      flushWallet: flushWallet, paintHome: paintHome,
      openHome: openHome, closeHome: closeHome, openLeaveConfirm: function () { openModal('leaveModal'); },
      openSettings: openSettings, openGuide: openGuide, openRoad: openRoad, closeRoad: closeRoad,
      openRules: function () { renderRules(); openModal('rulesModal'); }, syncSegs: syncSegs,
      leaveToHome: leaveToHome, openQr: openQr, openNeedChips: openNeedChips,
      startGame: startGame, startRound: startRound, dealNow: dealNow, dealCore: dealCore,
      matchLimit: matchLimit, showMatchEnd: showMatchEnd,
      matchStandings: function () { return S.table ? matchStandings(S.table) : []; },
      quickInfo: function () { return { quick: S.quick, base: S.quickBaseWallet, credited: S.quickCreditedGain, rounds: S.quickHands }; },
      setMySeat: function (i) { S.mySeat = i; },
      setActionHandler: function (fn) { S.actionHandler = fn || null; },
      setNextHandler: function (fn) { S.nextHandler = fn || null; },
      setOnlineRefill: function (fn) { S.onlineRefill = fn || null; },
      setHooks: function (h) { S.hooks = h || {}; },
      resetLoop: function () { S.loopToken++; S.busy = false; },
      hideResult: function () { closeModal('resultModal'); },
      setModeUI: function (m) {
        Array.prototype.forEach.call($('modeSeg').children, function (b) {
          var on = b.dataset.mode === m;
          b.classList.toggle('on', on);
          b.setAttribute('aria-selected', String(on));
        });
        S.mode = m;
      },
      // 온라인 참가자 화면: 방 상태(view)를 그대로 테이블로 사용한다
      setTable: function (view) {
        S.table = view;
        if (S.deals > (view.reveal == null ? 0 : view.reveal)) { S.deals = 0; S.dealRound = -1; S.stage = null; }
        render();
      },
      showResultIfNew: function (view) {
        if (!view || !view.result) return;
        if (S.resultShownRound === view.roundNo) return;
        S.resultShownRound = view.roundNo;
        showResult(view.result);
      },
      clearResultFlag: function () { S.resultShownRound = -1; },
      setBetDeadline: function (ms) { S.betDeadline = ms || 0; if (ms) startBetTimer(); else stopBetTimer(); render(); },
      setBetting: function () { stopBetTimer(); S.betDeadline = 0; },
      clearLocalBets: function () {
        var st = S.table;
        if (st && st.phase === 'betting') {
          st.seats[mySeatIdx()].bets = B.emptyBets();
          render();
        }
      },
      roundBaseFrom: function (seatIndex) {
        var st = S.table;
        if (!st) return;
        S.roundBase = st.seats.map(function (s) { return (s.chips || 0) + B.totalBet(s); });
        S.walletApplied = 0;
        S.mySeat = seatIndex;
      },
      syncWalletFromTable: function () { return syncWallet(S.table); }
    };

    openHome();
    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
