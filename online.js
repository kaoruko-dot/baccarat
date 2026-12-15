/* 온라인 방 + Firebase 계정 — 방장 권한 방식(host-authoritative) 실시간 바카라
 *  · baccarat_users/{uid}      : 닉네임, 칩 잔액, 전적
 *  · baccarat_rooms/{roomId}   : 방 정보 + 공개 게임 상태(좌석/베팅/카드/결과/출목표)
 *  바카라는 모두가 같은 테이블 카드를 보므로 비공개 서브컬렉션이 없다.
 */
(function () {
  'use strict';
  var B = window.Bacc;
  var App = null;
  var $ = function (id) { return document.getElementById(id); };
  function money(n) { return (App || window.BaccApp).money(n); }
  function sleep(ms) { return (App || window.BaccApp).sleep(ms); }

  var CONFIG = {
    apiKey: 'AIzaSyDBDWeDGqlFmGuOkOkpeRsq7orHPSMKeaE',
    authDomain: 'allowance-planner.firebaseapp.com',
    projectId: 'allowance-planner',
    storageBucket: 'allowance-planner.firebasestorage.app',
    messagingSenderId: '366450620967',
    appId: '1:366450620967:web:176aa3f39e0227af626c02'
  };
  var ID_DOMAIN = 'allowance.app';
  var MOCK = /[?&]mock=1/.test(location.search);
  var BET_LIMIT_MS = 30000;        // 베팅 제한시간 (연결 중)
  var AWAY_LIMIT_MS = 60000;       // 연결이 끊긴 사람을 기다리는 시간
  var AWAY_STALE_MS = 22000;
  var HOST_STALE_MS = 15000;       // 방장 하트비트가 끊기면 다음 사람이 이어받는다
  var HOST_TICK_MS = 2500;
  var BET_TRIES = 4;
  var BET_BACKOFF = [300, 700, 1500, 3000];
  var BET_CONFIRM_MS = 4000;
  var NEARBY_RADIUS_KM = 5;

  var RULES_TEXT = "match /baccarat_users/{uid} {\n" +
    "  allow read, write: if request.auth != null && request.auth.uid == uid;\n" +
    "}\n" +
    "match /baccarat_rooms/{roomId} {\n" +
    "  allow read, create, update, delete: if request.auth != null;\n" +
    "}";

  var O = {
    sdk: 'idle', fbFailed: false, auth: null, db: null, user: null, profile: null, profileUnsub: null,
    backend: null, uid: null,
    roomId: null, room: null, isHost: false, myRoomSeat: -1, mySeat: -1, order: null,
    unsubRoom: null,
    phase: 'none',                 // none | lobby | waiting | playing
    error: '', rulesNeeded: false, busy: false,
    engine: null, loopToken: 0,
    presenceTimer: null, watchdogTimer: null,
    net: 'ok', resyncTries: 0, resubTimer: null,
    betDeadline: null, betTimer: null,
    myBets: null,                  // 참가자 화면의 내 베팅(서버 반영 전 포함)
    betRound: -1,
    betSeq: 0, lastBetSeq: 0, pendingBetSent: null, confirmTimer: null,
    sentBetKey: '',
    resultShownRound: -1, resultTimer: null,
    lastPendingApplied: '',
    hostClaim: 0, stallKey: '', stallAt: 0, resultPendingAt: 0,
    handEndedRound: -1,
    nearbyMode: false, nearbyState: 'idle', myPos: null, geoError: '',
    newRoomNearby: true, newRoomCount: 6,
    authMode: 'login', authErr: '', authBusy: false,
    pendingJoin: null,
    lobby: null, lobbyState: 'idle', lobbyUnsub: null,
    pendingChips: null, chipsDirty: false, chipsTimer: null,
    autoNextTimer: null,
    sentRound: -1,
    lastResultRound: -1
  };

  /* ================= Firebase 로딩 / 인증 ================= */
  var FB = { loading: null, failed: false };
  function loadFirebase() {
    if (window.firebase && window.firebase.auth && window.firebase.firestore) return Promise.resolve(true);
    if (FB.loading) return FB.loading;
    FB.loading = new Promise(function (resolve) {
      var urls = ['firebase-app-compat.js', 'firebase-auth-compat.js', 'firebase-firestore-compat.js'];
      var i = 0;
      (function next() {
        if (i >= urls.length) { resolve(true); return; }
        var s = document.createElement('script');
        s.src = 'https://www.gstatic.com/firebasejs/10.14.1/' + urls[i++];
        s.async = false;
        s.onload = next;
        s.onerror = function () { resolve(false); };
        document.head.appendChild(s);
      })();
    });
    return FB.loading;
  }

  function initFirebase() {
    if (MOCK) { initMock(); return; }
    if (O.sdk === 'loading' || O.sdk === 'ready') return;
    O.sdk = 'loading';
    loadFirebase().then(function (ok) {
      if (!ok) { O.sdk = 'failed'; FB.failed = true; paintAccount(); paintOnline(); return; }
      try {
        if (!firebase.apps || !firebase.apps.length) firebase.initializeApp(CONFIG);
        O.auth = firebase.auth();
        O.db = firebase.firestore();
        try { O.auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL); } catch (e) { /* ignore */ }
        O.sdk = 'ready';
        O.auth.onAuthStateChanged(function (u) { onUser(u); });
      } catch (e) {
        O.sdk = 'failed'; FB.failed = true;
        paintAccount(); paintOnline();
      }
    });
  }

  function initMock() {
    if (O.mockInit) return;                 // 같은 탭에서는 신원을 유지한다
    O.mockInit = true;
    O.sdk = 'ready';
    O.auth = { currentUser: null };
    var saved = null;
    try { saved = JSON.parse(sessionStorage.getItem('baccarat_mock_user') || 'null'); } catch (e) { /* ignore */ }
    if (!saved || !saved.uid) {
      saved = { uid: 'mock-' + Math.random().toString(36).slice(2, 8), email: 'practice@allowance.app', mock: true };
      try { sessionStorage.setItem('baccarat_mock_user', JSON.stringify(saved)); } catch (e) { /* ignore */ }
    }
    O.backend = new HttpBackend('/__mock');
    setTimeout(function () { onUser(saved); }, 30);
  }

  function nickFromEmail(email) {
    var e = String(email || '').toLowerCase();
    return e.indexOf('@') > 0 ? e.split('@')[0] : e;
  }

  function onUser(u) {
    O.user = u || null;
    if (O.profileUnsub) { try { O.profileUnsub(); } catch (e) { /* ignore */ } O.profileUnsub = null; }
    if (!u) {
      O.profile = null; O.uid = null;
      O.pendingChips = null; O.chipsDirty = false;
      if (O.chipsTimer) { clearTimeout(O.chipsTimer); O.chipsTimer = null; }
      try { localStorage.removeItem('baccarat_chips_backup'); } catch (e) { /* ignore */ }
      stopLobbyWatch();
      O.lobby = null; O.lobbyState = 'idle';
      paintAccount(); paintOnline();
      return;
    }
    O.uid = u.uid;
    if (!O.backend) O.backend = new FirestoreBackend();
    var nickname = nickFromEmail(u.email);
    O.profile = { nickname: nickname, chips: 2000, handsPlayed: 0, handsWon: 0 };
    if (MOCK || O.db) startLobbyWatch();
    if (O.pendingJoin) {
      var wanted = O.pendingJoin;
      O.pendingJoin = null;
      setTimeout(function () { if (O.user) joinByCode(wanted); }, 700);
    }
    var ref = O.db ? O.db.collection('baccarat_users').doc(u.uid) : null;
    if (!ref) { paintAccount(); paintOnline(); return; }
    ref.get().then(function (snap) {
      if (snap && snap.exists) {
        var saved = snap.data() || {};
        O.profile = Object.assign(O.profile, saved);
        if (!O.profile.nickname) O.profile.nickname = nickname;
        var bk = readChipsBackup();
        if (bk && bk.chips !== Math.floor(O.profile.chips || 0) && bk.at > (Number(saved.updatedAt) || 0)) {
          O.profile.chips = bk.chips;
          queueChips(bk.chips);
        }
      } else {
        return ref.set(O.profile, { merge: true }).catch(function (err) { handleErr(err, '계정 정보 저장'); });
      }
      paintAccount(); paintOnline();
    }).catch(function (err) {
      handleErr(err, '계정 정보');
      paintAccount(); paintOnline();
    });
    try {
      O.profileUnsub = ref.onSnapshot(function (snap) {
        if (!snap || !snap.exists) return;
        var data = snap.data() || {};
        if (O.chipsDirty || O.pendingChips != null) delete data.chips;
        O.profile = Object.assign({ nickname: nickname, chips: (O.profile && typeof O.profile.chips === 'number') ? O.profile.chips : 2000 }, data);
        paintAccount();
      }, function () { /* 권한 없음 → 로컬 값 유지 */ });
    } catch (e) { /* ignore */ }
    if (O.phase === 'none') paintOnline();
  }

  function authEmail(raw) {
    var v = String(raw == null ? '' : raw).trim().toLowerCase();
    if (!v) return '';
    return v.indexOf('@') >= 0 ? v : v + '@' + ID_DOMAIN;
  }
  function authErrText(err) {
    var code = String((err && err.code) || '');
    if (code === 'auth/email-already-in-use') return '이미 쓰고 있는 아이디예요. 로그인으로 바꿔 주세요.';
    if (code === 'auth/invalid-email') return '아이디에 쓸 수 없는 글자가 있어요. 영문·숫자로 해주세요.';
    if (code === 'auth/weak-password') return '비밀번호는 6자 이상으로 해주세요.';
    if (code === 'auth/wrong-password' || code === 'auth/user-not-found' || code === 'auth/invalid-credential' || code === 'auth/invalid-login-credentials') return '아이디 또는 비밀번호가 맞지 않아요.';
    if (code === 'auth/too-many-requests') return '시도가 너무 많았어요. 잠깐 뒤에 다시 해주세요.';
    if (code === 'auth/network-request-failed') return '인터넷 연결을 확인해 주세요.';
    if (code === 'auth/operation-not-allowed') return '지금은 아이디 로그인을 쓸 수 없어요.';
    return '잠깐 문제가 생겼어요. 다시 해주세요.';
  }
  function permDenied(err) {
    return /permission-denied|insufficient/i.test(String((err && (err.code || err.message)) || err || ''));
  }
  function handleErr(err, what) {
    var code = String((err && (err.code || err.message)) || err || '');
    if (permDenied(err)) {
      O.rulesNeeded = true;
      O.error = 'Firestore 권한이 없어요. 콘솔에서 baccarat 규칙을 게시하면 ' + (what || '온라인 기능') + '이(가) 동작해요.';
    } else if (/unavailable|network|failed/i.test(code)) {
      O.error = '서버에 연결하지 못했어요. 인터넷을 확인해 주세요.';
    } else if (/NOT_FOUND/.test(code)) {
      O.error = '그 방을 찾을 수 없어요. 코드를 확인해 주세요.';
    } else if (/FULL/.test(code)) {
      O.error = '방이 가득 찼어요.';
    } else if (/MID_GAME/.test(code)) {
      O.error = '지금 게임이 진행 중인 방이에요. 한 판이 끝나고 다시 들어와 주세요.';
    } else if (/NOT_LOGGED_IN/.test(code)) {
      O.error = '로그인이 필요해요.';
    } else {
      O.error = (what ? what + '에 실패했어요. ' : '문제가 생겼어요. ') + '잠시 뒤에 다시 해주세요.';
    }
    paintOnline(); paintAccount();
  }

  /* ================= 백엔드 ================= */
  function FirestoreBackend() { }
  FirestoreBackend.prototype.ref = function (path) { return O.db.doc(path); };
  FirestoreBackend.prototype.get = function (path) {
    return this.ref(path).get().then(function (s) { return s.exists ? s.data() : null; });
  };
  FirestoreBackend.prototype.set = function (path, data) { return this.ref(path).set(data); };
  FirestoreBackend.prototype.merge = function (path, data) { return this.ref(path).set(data, { merge: true }); };
  FirestoreBackend.prototype.update = function (path, data) { return this.ref(path).update(data); };
  FirestoreBackend.prototype.watch = function (path, cb, err) {
    return this.ref(path).onSnapshot(function (s) { cb(s.exists ? s.data() : null); }, err);
  };
  FirestoreBackend.prototype.tx = function (path, fn) {
    var db = O.db;
    return db.runTransaction(function (tx) {
      var ref = db.doc(path);
      return tx.get(ref).then(function (snap) {
        var data = snap.exists ? (snap.data() || {}) : null;
        var patch = fn(data);
        if (!patch) return { skipped: true };
        var rev = Number((data && data._rev) || 0) + 1;
        var out = Object.assign({}, patch, { _rev: rev });
        if (snap.exists) tx.update(ref, out);
        else tx.set(ref, out);
        return { rev: rev };
      });
    });
  };
  FirestoreBackend.prototype.join = function (path, seat) {
    var db = O.db;
    return db.runTransaction(function (tx) {
      var ref = db.doc(path);
      return tx.get(ref).then(function (snap) {
        if (!snap.exists) throw new Error('NOT_FOUND');
        var data = snap.data() || {};
        var seats = data.seats || [];
        if (seats.some(function (s) { return s.uid === seat.uid; })) return data;
        if (data.status === 'playing') throw new Error('MID_GAME');
        if (seats.length >= (data.maxPlayers || 8)) throw new Error('FULL');
        var used = seats.map(function (s) { return s.seat; });
        var free = 0;
        while (used.indexOf(free) >= 0) free++;
        var next = seats.concat([Object.assign({}, seat, { seat: free })]);
        tx.update(ref, { seats: next, updatedAt: Date.now() });
        data.seats = next;
        return data;
      });
    });
  };
  FirestoreBackend.prototype.leave = function (path, uid) {
    var db = O.db;
    return db.runTransaction(function (tx) {
      var ref = db.doc(path);
      return tx.get(ref).then(function (snap) {
        if (!snap.exists) return null;
        var data = snap.data() || {};
        var seats = (data.seats || []).filter(function (s) { return s.uid !== uid; });
        var patch = { seats: seats, updatedAt: Date.now() };
        var humans = seats.filter(function (s) { return !s.isBot; });
        if (data.hostUid === uid && humans.length) { patch.hostUid = humans[0].uid; patch.hostName = humans[0].name; }
        if (!humans.length) { patch.status = 'ended'; }
        tx.update(ref, patch);
        data.seats = seats;
        return data;
      });
    });
  };
  FirestoreBackend.prototype.list = function (coll, field, value, cb, err) {
    if (!O.db) { if (err) err(new Error('no-db')); return function () { }; }
    var unsub = O.db.collection(coll).where(field, '==', value).limit(30).onSnapshot(function (snap) {
      var out = [];
      snap.forEach(function (d) {
        var o = d.data() || {};
        o.id = d.id;
        if (!o.code) o.code = d.id;
        out.push(o);
      });
      cb(out);
    }, function (e) { if (err) err(e); });
    return function () { try { unsub(); } catch (e) { /* ignore */ } };
  };

  function HttpBackend(base) { this.base = base; this.timers = {}; }
  HttpBackend.prototype._fetch = function (url, opts) {
    return fetch(this.base + url, Object.assign({ headers: { 'Content-Type': 'application/json', 'X-Uid': O.uid || '' } }, opts || {}))
      .then(function (r) { return r.json().then(function (j) { if (!r.ok || j.error) throw new Error(j.error || ('HTTP ' + r.status)); return j; }); });
  };
  HttpBackend.prototype.get = function (path) { return this._fetch('/get?path=' + encodeURIComponent(path)).then(function (j) { return j.data; }); };
  HttpBackend.prototype.set = function (path, data) { return this._fetch('/set', { method: 'POST', body: JSON.stringify({ path: path, data: data }) }); };
  HttpBackend.prototype.merge = function (path, data) { return this._fetch('/merge', { method: 'POST', body: JSON.stringify({ path: path, data: data }) }); };
  HttpBackend.prototype.update = function (path, data) { return this._fetch('/update', { method: 'POST', body: JSON.stringify({ path: path, data: data }) }); };
  HttpBackend.prototype.watch = function (path, cb, err) {
    var self = this, v = -1, stop = false, lastErr = 0;
    function loop() {
      if (stop) return;
      self._fetch('/doc?path=' + encodeURIComponent(path) + '&v=' + v + '&uid=' + encodeURIComponent(O.uid || ''))
        .then(function (j) {
          netOk();
          if (j.v !== v) { v = j.v; cb(j.data); }
          if (!stop) setTimeout(loop, 120);
        }).catch(function (e) {
          netRetry();
          var now = Date.now();
          if (err && now - lastErr > 5000) { lastErr = now; err(e); }
          if (!stop) setTimeout(loop, 800);
        });
    }
    loop();
    return function () { stop = true; };
  };
  HttpBackend.prototype.tx = function (path, fn) {
    var self = this, tries = 0;
    function attempt() {
      return self._fetch('/get?path=' + encodeURIComponent(path)).then(function (j) {
        var patch = fn(j.data == null ? null : j.data);
        if (!patch) return { skipped: true };
        return self._fetch('/cas', {
          method: 'POST',
          body: JSON.stringify({ path: path, v: (j.v == null ? -1 : j.v), data: patch })
        }).then(function (r) { return { rev: r.v }; });
      }).catch(function (e) {
        var msg = String((e && e.message) || e);
        if (msg.indexOf('CONFLICT') >= 0 && tries < 8) {
          tries++;
          return sleep(25 * tries).then(attempt);
        }
        throw e;
      });
    }
    return attempt();
  };
  HttpBackend.prototype.join = function (path, seat) {
    return this._fetch('/join', { method: 'POST', body: JSON.stringify({ path: path, seat: seat }) }).then(function (j) { return j.data; });
  };
  HttpBackend.prototype.leave = function (path, uid) {
    return this._fetch('/leave', { method: 'POST', body: JSON.stringify({ path: path, uid: uid }) }).then(function (j) { return j.data; });
  };
  HttpBackend.prototype.list = function (coll, field, value, cb, err) {
    var self = this, stop = false, reported = false;
    function loop() {
      if (stop) return;
      self._fetch('/list?coll=' + encodeURIComponent(coll) + '&field=' + encodeURIComponent(field) + '&value=' + encodeURIComponent(value))
        .then(function (j) { cb(j.data || []); })
        .catch(function (e) { if (!reported && err) { reported = true; err(e); } })
        .then(function () { if (!stop) setTimeout(loop, 2500); });
    }
    loop();
    return function () { stop = true; };
  };

  /* ================= 유틸 ================= */
  function genCode() {
    var abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', out = '';
    for (var i = 0; i < 6; i++) out += abc[Math.floor(Math.random() * abc.length)];
    return out;
  }
  function parseCard(id) { return B.parseCard(id); }
  function nick() {
    var n = (O.profile && O.profile.nickname) || (O.user ? nickFromEmail(O.user.email) : '나');
    return String(n || '').replace(/[<>]/g, '');
  }
  function roomPath() { return 'baccarat_rooms/' + O.roomId; }
  function roomCode() { return O.room && O.room.code ? O.room.code : O.roomId; }
  function toast(m) { App.toast(m); }
  function copyText(txt, okMsg) {
    var done = function () { toast(okMsg || '복사했어요'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(done, function () { fallbackCopy(txt, done); });
    } else fallbackCopy(txt, done);
  }
  function fallbackCopy(txt, done) {
    var ta = document.createElement('textarea');
    ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('복사하지 못했어요'); }
    document.body.removeChild(ta);
  }
  function inviteLink() { return location.origin + location.pathname + '?room=' + roomCode(); }
  function copyInvite() {
    var url = location.origin + location.pathname + (O.room ? '?room=' + roomCode() : '');
    copyText(url, '초대 주소를 복사했어요');
  }
  function inviteQrSvg() {
    var url = location.origin + location.pathname + (O.room ? '?room=' + roomCode() : '');
    try {
      if (window.BaccQR) return window.BaccQR.svg(url, { quiet: 3 });
    } catch (e) { /* 너무 길면 QR 없이 */ }
    return '';
  }

  /* ================= 연결 상태 · 재동기화 ================= */
  function netOk() {
    if (O.net === 'ok') return;
    O.net = 'ok'; O.resyncTries = 0;
    paintOnline(); paintAccount();
    if (O.roomId) updateRoomBar();
  }
  function netRetry() {
    if (O.net === 'retry') return;
    O.net = 'retry';
    paintOnline(); paintAccount();
    if (O.roomId) updateRoomBar();
  }
  function scheduleResync() {
    if (O.resubTimer || !O.roomId) return;
    var wait = Math.min(8000, 500 * Math.pow(2, O.resyncTries || 0));
    O.resyncTries = (O.resyncTries || 0) + 1;
    O.resubTimer = setTimeout(function () { O.resubTimer = null; resync(); }, wait);
  }
  function resync() {
    if (!O.roomId || !O.backend || !O.user) return Promise.resolve();
    return O.backend.get(roomPath()).then(function (room) {
      if (!room) { if (O.roomId) { toast('방이 닫혔어요'); leaveRoom(true); } return; }
      onRoom(room);
      netOk();
      pingPresence();
      if (!O.unsubRoom) subscribeRoom();
      if (O.phase === 'playing' && !O.isHost) renderGuest();
    }).catch(function () { netRetry(); scheduleResync(); });
  }

  /* ================= 위치 ================= */
  function geoApi() {
    return (navigator.geolocation && typeof navigator.geolocation.getCurrentPosition === 'function') ? navigator.geolocation : null;
  }
  function requestPosition(timeoutMs) {
    return new Promise(function (resolve) {
      var geo = geoApi();
      if (!geo) { O.geoError = 'unsupported'; resolve(null); return; }
      var done = false;
      var limit = timeoutMs || 5000;
      var timer = setTimeout(function () {
        if (done) return;
        done = true; O.geoError = 'timeout'; resolve(null);
      }, limit + 500);
      try {
        geo.getCurrentPosition(function (pos) {
          if (done) return;
          done = true; clearTimeout(timer); O.geoError = '';
          resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, acc: pos.coords.accuracy });
        }, function (err) {
          if (done) return;
          done = true; clearTimeout(timer);
          O.geoError = (err && err.code === 1) ? 'denied' : 'error';
          resolve(null);
        }, { enableHighAccuracy: false, timeout: limit, maximumAge: 60000 });
      } catch (e) {
        clearTimeout(timer); O.geoError = 'error'; resolve(null);
      }
    });
  }
  function findNearby() {
    if (!O.user) { toast('로그인하면 근처 방을 찾을 수 있어요'); openAccount(); return; }
    O.nearbyMode = true;
    if (!geoApi()) { O.nearbyState = 'unsupported'; paintOnline(); App.paintHome(); return; }
    O.nearbyState = 'loading';
    paintOnline(); App.paintHome();
    requestPosition(6000).then(function (pos) {
      if (!O.nearbyMode) return;
      if (!pos) { O.nearbyState = (O.geoError === 'denied') ? 'denied' : 'error'; }
      else { O.myPos = pos; O.nearbyState = 'ready'; }
      paintOnline(); App.paintHome();
    });
  }
  function hideNearby() {
    O.nearbyMode = false; O.nearbyState = 'idle';
    paintOnline(); App.paintHome();
  }
  function nearbyList() {
    if (!O.nearbyMode || O.nearbyState !== 'ready' || !O.myPos) return [];
    return B.nearbyRooms(O.lobby || [], O.myPos, NEARBY_RADIUS_KM, { excludeId: O.roomId });
  }
  function nearbyRowsHtml() {
    if (O.nearbyState === 'loading') return '<div class="lc-note">내 위치를 확인하는 중…</div>';
    if (O.nearbyState === 'denied') return '<div class="lc-note">위치 권한이 꺼져 있어요. 주소창에서 위치를 허용하면 근처 방이 자동으로 떠요. 그동안 코드·QR로 입장할 수 있어요.</div>';
    if (O.nearbyState === 'unsupported') return '<div class="lc-note">이 브라우저에서는 위치를 쓸 수 없어요. 코드나 QR로 입장해 주세요.</div>';
    if (O.nearbyState === 'error') return '<div class="lc-note">위치를 확인하지 못했어요. 잠시 뒤 다시 찾거나 코드·QR로 입장해 주세요.</div>';
    var items = nearbyList();
    if (!items.length) return '<div class="lc-note">반경 ' + NEARBY_RADIUS_KM + 'km 안에 열린 방이 없어요. 방을 만들 때 <b>📍 근처 방 공개</b>를 켜 두면 여기에 떠요.</div>';
    return items.map(function (it) {
      var room = it.room;
      var seats = (room.seats || []).filter(function (s) { return s && !s.left; });
      var code = room.code || room.id || '';
      var host = room.hostName || (seats[0] && seats[0].name) || '방장';
      return '<div class="lrow near">' +
        '<span class="lav">' + esc(String(host).slice(0, 1).toUpperCase()) + '</span>' +
        '<span class="lmeta"><b>' + esc(room.name || (host + '의 방')) + '</b>' +
        '<span><i class="ndist">' + esc(it.label) + '</i> · ' + seats.length + '/' + (room.maxPlayers || 8) + '명</span></span>' +
        '<button class="ljoin" type="button" data-join="' + esc(code) + '">입장</button></div>';
    }).join('');
  }

  function commitFields(patch, what, attempt) {
    if (!O.roomId || !O.backend) return Promise.resolve(null);
    var tries = attempt || 0;
    return O.backend.update(roomPath(), patch).then(function () {
      netOk();
      return true;
    }).catch(function (err) {
      var code = String((err && (err.code || err.message)) || err);
      var transient = /CONFLICT|precondition|unavailable|network|failed to fetch|timeout|deadline|HTTP 5|internal|aborted/i.test(code);
      if (transient && tries < BET_BACKOFF.length) {
        netRetry();
        return sleep(BET_BACKOFF[Math.min(tries, BET_BACKOFF.length - 1)])
          .then(function () { return commitFields(patch, what, tries + 1); });
      }
      netRetry();
      if (!transient) handleErr(err, what || '저장');
      return null;
    });
  }
  function commitRoom(fn, what) {
    if (!O.roomId || !O.backend) return Promise.resolve(null);
    return O.backend.tx(roomPath(), fn).then(function (res) {
      netOk();
      return res;
    }).catch(function (err) {
      var code = String((err && (err.code || err.message)) || err);
      if (code.indexOf('HOST_LOST') >= 0) {
        dropHostEngine();
        toast('방장 권한이 다른 사람에게 넘어갔어요');
        return null;
      }
      netRetry();
      if (/CONFLICT|precondition|aborted|unavailable|network|failed to fetch|timeout|deadline|HTTP 5|internal/i.test(code)) { scheduleResync(); return null; }
      handleErr(err, what || '저장');
      return null;
    });
  }

  /* ================= 대시보드 로비 ================= */
  function startLobbyWatch() {
    stopLobbyWatch();
    if (!O.user || !O.backend) return;
    O.lobbyState = 'loading';
    var reported = false;
    try {
      O.lobbyUnsub = O.backend.list('baccarat_rooms', 'status', 'waiting', function (rooms) {
        O.lobby = rooms || [];
        O.lobbyState = 'ready';
        if (App && App.paintHome) App.paintHome();
      }, function (e) {
        if (permDenied(e)) O.rulesNeeded = true;
        if (!reported) { reported = true; O.lobbyState = 'error'; if (App && App.paintHome) App.paintHome(); }
      });
    } catch (e) {
      O.lobbyState = 'error';
    }
    if (App && App.paintHome) App.paintHome();
  }
  function stopLobbyWatch() {
    if (O.lobbyUnsub) { try { O.lobbyUnsub(); } catch (e) { /* ignore */ } O.lobbyUnsub = null; }
  }

  function openLobby(tab) {
    initFirebase();
    App.setModeUI('online');
    if (O.phase === 'playing' && O.room) {
      App.closeModal('onlineModal');
      updateRoomBar();
      return;
    }
    O.phase = O.room ? O.phase : 'lobby';
    paintOnline();
    App.openModal('onlineModal');
    setTimeout(function () {
      var el = tab === 'join' ? $('joinCode') : tab === 'create' ? $('roomName') : null;
      if (el) { try { el.focus(); el.scrollIntoView({ block: 'center' }); } catch (e) { /* ignore */ } }
    }, 80);
  }

  function joinByCode(code) {
    var c = String(code == null ? '' : code).trim().toUpperCase();
    if (!c) { toast('방 코드를 넣어 주세요'); return; }
    if (c.length !== 6) { toast('방 코드는 6자리예요'); return; }
    initFirebase();
    if (!O.user) {
      O.pendingJoin = c;
      openAccount();
      toast('로그인하면 ' + c + ' 방으로 들어갈게요');
      return;
    }
    joinRoom(c);
  }

  function refill() {
    if (App && App.openNeedChips) { App.openNeedChips(); return; }
    if (App && App.openCoupons) App.openCoupons();
  }

  /* ================= 방 만들기 / 입장 / 나가기 ================= */
  function requireLogin() {
    if (!O.user) { O.error = '온라인은 로그인이 필요해요.'; paintOnline(); return false; }
    if (!O.db && !MOCK) { O.error = FB.failed ? '로그인 기능을 불러오지 못했어요. 인터넷을 확인해 주세요.' : '잠시만 기다려 주세요…'; paintOnline(); initFirebase(); return false; }
    return true;
  }

  function createRoom() {
    if (!requireLogin()) return;
    var nameEl = $('roomName');
    var name = (nameEl && nameEl.value.trim()) || (nick() + '의 방');
    var maxPlayers = O.newRoomCount || 6;
    var stack = 2000;
    var chips = Math.floor(O.profile.chips || 0);
    if (chips <= 0) { O.error = '보유 칩이 없어요. 쿠폰을 쓰거나 ⚡ 빠른 8인 대전에서 칩을 벌어온 뒤 다시 시도해 주세요.'; paintOnline(); return; }
    var myChips = Math.min(chips, stack);
    var wantNearby = O.newRoomNearby !== false;
    O.busy = true; O.error = ''; paintOnline();
    (async function () {
      var loc = null;
      if (wantNearby) {
        loc = await requestPosition(4000);
        if (!loc && O.geoError === 'denied') toast('위치 권한이 꺼져 있어 근처 방 목록에는 안 떠요');
        else if (!loc && O.geoError === 'unsupported') toast('이 브라우저는 위치를 못 써서 근처 방 목록에는 안 떠요');
      }
      var code = genCode();
      O.roomId = code;
      var doc = {
        code: code, name: name, hostUid: O.uid, hostName: nick(),
        maxPlayers: maxPlayers, stack: stack,
        status: 'waiting', seats: [{ seat: 0, uid: O.uid, name: nick(), chips: myChips, isBot: false }],
        game: null, nearby: !!wantNearby, createdAt: Date.now(), updatedAt: Date.now()
      };
      if (loc) doc.location = { lat: B.roundCoord(loc.lat, 3), lng: B.roundCoord(loc.lng, 3), at: Date.now() };
      for (var attempt = 0; attempt < 4; attempt++) {
        try {
          var exists = await O.backend.get(roomPath());
          if (exists) {
            code = genCode(); O.roomId = code; doc.code = code;
            continue;
          }
        } catch (e) { /* 조회 실패 시 그대로 시도 */ }
        await O.backend.set(roomPath(), doc);
        return code;
      }
      throw new Error('CODE_COLLISION');
    })().then(function () {
      O.busy = false; O.isHost = true; O.myRoomSeat = 0; O.phase = 'waiting';
      subscribeRoom();
      try { history.replaceState(null, '', location.pathname + '?room=' + O.roomId); } catch (e) { /* ignore */ }
      paintOnline();
    }).catch(function (err) { O.busy = false; O.roomId = null; handleErr(err, '방 만들기'); });
  }

  function joinRoom(codeArg) {
    if (!requireLogin()) return;
    var el = $('joinCode');
    var code = String(codeArg || (el && el.value) || '').trim().toUpperCase();
    if (code.length !== 6) { O.error = '방 코드는 6자리예요.'; paintOnline(); return; }
    if ((O.profile && O.profile.chips || 0) <= 0) { O.error = '보유 칩이 없어요. 쿠폰을 쓰거나 ⚡ 빠른 8인 대전에서 칩을 벌어온 뒤 다시 시도해 주세요.'; paintOnline(); return; }
    O.busy = true; O.error = ''; paintOnline();
    O.roomId = code;
    O.backend.join(roomPath(), { uid: O.uid, name: nick(), chips: Math.min(O.profile.chips || 2000, 2000), isBot: false })
      .then(function (room) {
        O.busy = false; O.room = room; O.phase = room && room.status === 'playing' ? 'playing' : 'waiting';
        O.isHost = !!(room && room.hostUid === O.uid);
        O.nearbyMode = false; O.nearbyState = 'idle';
        var mine = (room.seats || []).filter(function (s) { return s.uid === O.uid; })[0];
        O.myRoomSeat = mine ? mine.seat : -1;
        subscribeRoom();
        try { history.replaceState(null, '', location.pathname + '?room=' + code); } catch (e) { /* ignore */ }
        paintOnline();
        App.openModal('onlineModal');
      }).catch(function (err) { O.busy = false; O.roomId = null; handleErr(err, '방 입장'); });
  }

  function subscribeRoom() {
    if (O.unsubRoom) { try { O.unsubRoom(); } catch (e) { /* ignore */ } O.unsubRoom = null; }
    O.unsubRoom = O.backend.watch(roomPath(), function (room) {
      netOk();
      onRoom(room);
    }, function (err) {
      if (permDenied(err)) { O.rulesNeeded = true; paintOnline(); return; }
      netRetry();
      if (O.unsubRoom) { try { O.unsubRoom(); } catch (e) { /* ignore */ } O.unsubRoom = null; }
      scheduleResync();
    });
    startPresence();
    startWatchdog();
  }

  function leaveRoom(silent) {
    var id = O.roomId;
    var uid = O.uid;
    if (App && App.settleLeave) App.settleLeave();
    if (O.autoNextTimer) { clearTimeout(O.autoNextTimer); O.autoNextTimer = null; }
    if (O.betTimer) { clearTimeout(O.betTimer); O.betTimer = null; }
    if (O.confirmTimer) { clearTimeout(O.confirmTimer); O.confirmTimer = null; }
    if (O.resubTimer) { clearTimeout(O.resubTimer); O.resubTimer = null; }
    if (O.resultTimer) { clearTimeout(O.resultTimer); O.resultTimer = null; }
    O.betDeadline = null;
    stopPresence();
    stopWatchdog();
    O.loopToken++;
    if (O.unsubRoom) { try { O.unsubRoom(); } catch (e) { /* ignore */ } O.unsubRoom = null; }
    O.room = null; O.roomId = null; O.phase = 'none'; O.isHost = false; O.myRoomSeat = -1; O.mySeat = -1;
    O.engine = null; O.myBets = null; O.error = '';
    O.sentRound = -1; O.resultShownRound = -1;
    $('roomBar').hidden = true;
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
    if (id && uid && O.backend && !silent) {
      O.backend.leave('baccarat_rooms/' + id, uid).catch(function () { /* ignore */ });
    }
    App.setHooks(null);
    App.setNextHandler(null);
    if (App.hideResult) App.hideResult();
    if (!silent) {
      App.setModeUI('single');
      if (!App.S.table || App.S.table.phase === 'betting') App.openSettings('게임 설정');
    }
    paintOnline();
  }

  function onRoom(room) {
    if (!room) {
      if (O.roomId) { toast('방이 닫혔어요'); leaveRoom(true); }
      return;
    }
    var wasHost = O.isHost;
    O.room = room;
    O.isHost = room.hostUid === O.uid;
    if (room.status === 'playing') App.closeHome();
    var mine = (room.seats || []).filter(function (s) { return s.uid === O.uid; })[0];
    if (mine) O.myRoomSeat = mine.seat;
    if (room.status === 'ended') { toast('방장이 방을 닫았어요'); leaveRoom(true); return; }

    if (wasHost && !O.isHost) {
      dropHostEngine();
      toast('방장이 ' + (room.hostName || '다른 사람') + '님으로 바뀌었어요');
    }
    if (!wasHost && O.isHost) adoptHostRole(room);

    if (room.status === 'waiting') {
      O.phase = 'waiting';
      $('roomBar').hidden = true;
      paintOnline();
      return;
    }
    O.phase = 'playing';
    updateRoomBar();
    var om = $('onlineModal');
    if (om && !om.hidden) App.closeModal('onlineModal');
    if (O.isHost) {
      var pa = room.game && room.game.pendingBet;
      if (pa) handlePendingBet(pa);
      paintOnline();
      return;
    }
    renderGuest();
    paintOnline();
  }

  function dropHostEngine() {
    if (!O.engine) return;
    O.loopToken++;
    O.engine = null;
    O.mySeat = -1;
    O.sentRound = -1;
    App.setHooks(null);
    App.setNextHandler(null);
    App.resetLoop();
  }

  /* 방장 권한을 넘겨받으면: 방 상태로 새 엔진을 만들고, 진행 중이던 판은 베팅을 돌려주고 새로 시작 */
  function adoptHostRole(room) {
    var seats = (room.seats || []).filter(function (s) { return s && !s.left; })
      .slice().sort(function (a, b) { return a.seat - b.seat; });
    if (!seats.length) return;
    var g = room.game || {};
    var prev = g.seats || [];
    var playing = room.status === 'playing';
    var defs = seats.map(function (s, i) {
      var src = prev[i];
      var chips = Number(s.chips || 0);
      var refund = 0;
      if (playing && src && src.bets) refund = B.totalBet({ bets: src.bets });
      return { name: s.name || '플레이어', isBot: !!s.isBot, uid: s.uid || null, chips: Math.max(0, chips + refund) };
    });
    var st = B.createTableFromSeats(defs, { stack: room.stack || 2000, bettingLimit: Math.round(BET_LIMIT_MS / 1000) });
    O.engine = st;
    O.order = seats.map(function (s) { return s.seat; });
    O.mySeat = O.order.indexOf(O.myRoomSeat);
    O.sentRound = -1;
    O.myBets = null;
    App.setMySeat(O.mySeat);
    App.roundBaseFrom(O.mySeat);
    App.setTable(st);
    App.setModeUI('online');
    $('roomBar').hidden = false;
    if (!playing) {
      O.phase = 'waiting';
      O.engine = null;
      toast('방장 권한을 이어받았어요. 게임을 시작할 수 있어요');
      paintOnline();
      return;
    }
    App.closeHome();
    App.closeModal('onlineModal');
    toast((g.roundNo || 0) > 0 ? '방장이 끊겨 이어받았어요. 이번 판은 무효(베팅 반환)하고 새로 시작해요' : '방장 권한을 이어받아 게임을 이어가요');
    O.phase = 'playing';
    hostNewRound();
  }

  /* ================= 방장: 게임 진행 ================= */
  function startGame() {
    if (!O.isHost || !O.room) return;
    var seats = (O.room.seats || []).slice().sort(function (a, b) { return a.seat - b.seat; });
    if (!seats.length) { O.error = '참가자가 있어야 시작할 수 있어요.'; paintOnline(); return; }
    O.order = seats.map(function (s) { return s.seat; });
    O.sentRound = -1;
    O.myBets = null;
    var defs = seats.map(function (s) {
      return { name: s.name, isBot: !!s.isBot, uid: s.uid || null, chips: s.chips || O.room.stack || 2000 };
    });
    O.engine = B.createTableFromSeats(defs, { stack: O.room.stack || 2000, bettingLimit: Math.round(BET_LIMIT_MS / 1000) });
    O.mySeat = O.order.indexOf(O.myRoomSeat);
    App.setMySeat(O.mySeat);
    App.setHooks({ onReveal: hostOnReveal, onSettle: hostOnSettle });
    App.setNextHandler(startNextRound);
    App.roundBaseFrom(O.mySeat);
    App.setTable(O.engine);
    App.setModeUI('online');
    $('roomBar').hidden = false;
    updateRoomBar();
    App.closeModal('onlineModal');
    App.closeHome();
    hostNewRound();
  }

  function hostNewRound() {
    if (!O.isHost) return;
    if (!O.engine) {
      // 아직 엔진이 없으면 방 멤버로 만든다
      if (!syncHostSeats()) return;
    } else if (!syncHostSeats()) return;
    if (O.autoNextTimer) { clearTimeout(O.autoNextTimer); O.autoNextTimer = null; }
    if (O.betTimer) { clearTimeout(O.betTimer); O.betTimer = null; }
    O.handEndedRound = -1;
    O.resultPendingAt = 0;
    O.stallKey = '';
    O.sentRound = -1;
    O.myBets = null;
    // 칩이 0인 AI만 다시 채운다 (사람은 파산 상태로 둔다)
    O.engine.seats.forEach(function (s) {
      if ((s.chips || 0) <= 0 && s.isBot) s.chips = O.room.stack || 2000;
    });
    App.setTable(O.engine);
    App.resetLoop();
    App.roundBaseFrom(O.mySeat);
    App.startRound();                    // AI 베팅 + 화면 + 타이머
    var st = O.engine;
    var deadline = 0;
    var limit = betLimitForRound();
    if (st.phase === 'betting') {
      if (App.S.betLimitOn) deadline = Date.now() + limit;
      App.setBetDeadline(deadline);
    }
    O.betDeadline = deadline || null;
    O.betLimit = limit;
    writePublic();
    if (deadline) {
      O.betTimer = setTimeout(function () {
        if (!O.isHost || !O.engine || O.engine.phase !== 'betting') return;
        hostDeal();
      }, limit + 300);
    }
  }

  /* 베팅 제한시간: 연결이 끊긴 참가자가 있으면 복귀를 60초까지 기다린다 */
  function betLimitForRound() {
    var pres = (O.room && O.room.presence) || {};
    var now = Date.now();
    var away = (O.room && O.room.seats || []).some(function (rs) {
      if (!rs || rs.isBot || !rs.uid || rs.uid === O.uid) return false;
      var seen = Number(pres[rs.uid] || 0);
      return seen && (now - seen > AWAY_STALE_MS);
    });
    return away ? AWAY_LIMIT_MS : BET_LIMIT_MS;
  }

  function startNextRound() {
    if (!O.isHost) { toast('방장이 다음 판을 시작해요'); return; }
    App.hideResult();
    App.clearResultFlag();
    hostNewRound();
  }

  function hostDeal() {
    if (!O.isHost || !O.engine || O.engine.phase !== 'betting') return;
    if (O.betTimer) { clearTimeout(O.betTimer); O.betTimer = null; }
    O.betRoundDealt = O.engine.roundNo;
    App.dealCore();
  }

  // 공개 상태 (참가자 화면용)
  function publicState() {
    var st = O.engine;
    if (!st) return null;
    var reveal = (typeof st.reveal === 'number') ? st.reveal : 0;
    var steps = st.steps || [];
    var pCards = [], bCards = [];
    steps.forEach(function (s, i) {
      if (i >= reveal) return;
      if (s.to === 'p') pCards.push(B.cardId(s.card));
      else bCards.push(B.cardId(s.card));
    });
    if (st.phase === 'result') {
      pCards = st.player.map(B.cardId);
      bCards = st.banker.map(B.cardId);
    }
    var res = st.result || null;
    return {
      roundNo: st.roundNo,
      phase: st.phase === 'betting' ? 'betting' : (st.phase === 'dealing' ? 'dealing' : 'result'),
      reveal: st.phase === 'result' ? steps.length : reveal,
      stepCount: steps.length,
      // 공개 순서(P,P,B,B,(P),(B)) — 참가자 화면이 같은 순서로 카드를 쌓는다
      seq: steps.map(function (s) { return s.to; }),
      pDrew: !!st.playerDrew, bDrew: !!st.bankerDrew,
      player: pCards, banker: bCards,
      pScore: pCards.length >= 2 ? B.handScore(pCards.map(parseCard)) : 0,
      bScore: bCards.length >= 2 ? B.handScore(bCards.map(parseCard)) : 0,
      shoeLeft: st.shoe.length,
      bettingDeadline: O.betDeadline || 0,
      bettingLimit: Math.round((O.betLimit || BET_LIMIT_MS) / 1000),
      seats: st.seats.map(function (s) {
        return {
          name: s.name, chips: s.chips, bets: Object.assign({}, s.bets), net: s.net || 0,
          isBot: !!s.isBot, left: !!s.left
        };
      }),
      history: (st.history || []).slice(-60).map(function (e) {
        return { r: e.round, p: e.p, b: e.b, w: e.w, pp: e.pPair ? 1 : 0, bp: e.bPair ? 1 : 0 };
      }),
      result: res ? {
        roundNo: res.roundNo, winner: res.winner, pScore: res.pScore, bScore: res.bScore,
        player: res.player.map(B.cardId), banker: res.banker.map(B.cardId),
        pPair: res.pPair, bPair: res.bPair, naturalP: res.naturalP, naturalB: res.naturalB,
        playerDrew: res.playerDrew, bankerDrew: res.bankerDrew, p3: res.p3,
        reasons: res.reasons, summary: res.summary,
        seats: res.seats.map(function (x) {
          return { i: x.i, name: x.name, bets: x.bets, paid: x.paid, net: x.net, detail: x.detail };
        })
      } : null,
      pendingBet: null,
      updatedAt: Date.now()
    };
  }

  function writePublic() {
    if (!O.roomId || !O.engine) return Promise.resolve();
    if (O.room && O.room.hostUid && O.room.hostUid !== O.uid) { dropHostEngine(); return Promise.resolve(); }
    var g = publicState();
    var patch = { status: 'playing', order: O.order, seatsChips: null, updatedAt: Date.now() };
    delete patch.seatsChips;
    Object.keys(g).forEach(function (k) {
      if (k === 'pendingBet') return;
      patch['game.' + k] = g[k];
    });
    // 좌석 명단(seats)은 입장·나가기만 바꾼다. 게임 상태 저장이 덮어쓰면
    // 방금 나간 사람이 되살아나므로 여기서는 건드리지 않는다 (칩은 game.seats 가 진실).
    if (!O.seatsSynced) {
      var seatsPatch = maybeSeatsPatch();
      if (seatsPatch) { patch.seats = seatsPatch; O.seatsSynced = true; }
    }
    return commitFields(patch, '게임 상태 저장');
  }

  // 방 멤버 목록과 엔진 좌석 구성이 같을 때만, 각자의 칩을 갱신한 좌석 배열을 돌려준다
  function maybeSeatsPatch() {
    var roomSeats = (O.room && O.room.seats) || [];
    var st = O.engine;
    if (!st || roomSeats.length !== st.seats.length) return null;
    var order = O.order || [];
    var same = st.seats.every(function (s, i) {
      var rs = null;
      roomSeats.forEach(function (x) { if (x && x.seat === order[i]) rs = x; });
      return rs && (rs.uid || null) === (s.uid || null);
    });
    if (!same) return null;
    return roomSeats.map(function (rs) {
      var idx = -1;
      st.seats.forEach(function (s, i) { if (order[i] === rs.seat) idx = i; });
      return {
        seat: rs.seat, uid: rs.uid || null, name: rs.name, isBot: !!rs.isBot,
        chips: idx >= 0 ? st.seats[idx].chips : (rs.chips || 0), left: false
      };
    });
  }

  // (참고) 방 멤버 목록은 그대로 두고, 각자의 칩만 엔진 값으로 맞춘다
  function roomSeatsWithChips() {
    var roomSeats = (O.room && O.room.seats) || [];
    var st = O.engine;
    return roomSeats.map(function (rs) {
      var idx = -1;
      if (st) {
        st.seats.forEach(function (s, i) {
          if (idx >= 0) return;
          if (rs.uid && s.uid && rs.uid === s.uid) idx = i;
          else if (!rs.uid && (O.order ? O.order[i] : i) === rs.seat) idx = i;
        });
      }
      return {
        seat: rs.seat, uid: rs.uid || null, name: rs.name, isBot: !!rs.isBot,
        chips: idx >= 0 ? st.seats[idx].chips : (rs.chips || 0), left: false
      };
    });
  }

  // 방 인원이 바뀌었으면(나가기·새 입장) 엔진 좌석을 방 멤버에 맞춰 다시 만든다
  function syncHostSeats() {
    var seats = (O.room && O.room.seats || []).filter(function (s) { return s && !s.left; })
      .slice().sort(function (a, b) { return a.seat - b.seat; });
    if (!seats.length) return false;
    var cur = O.engine ? O.engine.seats : null;
    var same = cur && cur.length === seats.length && seats.every(function (rs, i) {
      return (rs.uid || null) === (cur[i].uid || null) && rs.name === cur[i].name;
    });
    if (same) return true;
    var defs = seats.map(function (rs) {
      var chips = rs.chips || 0;
      if (cur) {
        cur.forEach(function (s) {
          if ((s.uid || null) === (rs.uid || null) && s.name === rs.name) chips = s.chips;
        });
      }
      return { name: rs.name, isBot: !!rs.isBot, uid: rs.uid || null, chips: chips };
    });
    var st = B.createTableFromSeats(defs, { stack: (O.room && O.room.stack) || 2000, bettingLimit: Math.round(BET_LIMIT_MS / 1000) });
    O.engine = st;
    O.order = seats.map(function (s) { return s.seat; });
    O.mySeat = O.order.indexOf(O.myRoomSeat);
    App.setMySeat(O.mySeat);
    App.setTable(st);
    return true;
  }

  function hostOnReveal(st, n) {
    if (!O.isHost) return;
    writePublic();
  }
  function hostOnSettle(st, res) {
    if (!O.isHost) return;
    O.handEndedRound = st.roundNo;
    writePublic();
    saveProfile({ handsPlayed: (O.profile.handsPlayed || 0) + 1, handsWon: (O.profile.handsWon || 0) + ((res.seats[O.mySeat] && res.seats[O.mySeat].net > 0) ? 1 : 0), lastPlayedAt: Date.now() });
    App.syncWalletFromTable();
    // 다음 판을 자동으로 이어간다 (결과 창을 닫으면 바로)
    O.autoNextTimer = setTimeout(function () {
      O.autoNextTimer = null;
      if (!O.isHost || !O.engine) return;
      var m = $('resultModal');
      if (m && !m.hidden) return;      // 결과 창을 보고 있으면 기다린다
      App.clearResultFlag();
      hostNewRound();
    }, 9000);
  }

  // 참가자가 보낸 베팅을 방장이 반영한다
  function handlePendingBet(pa) {
    if (!O.isHost || !O.engine) return;
    var stamp = String(pa.seq != null ? pa.seq : pa.at || '');
    if (stamp && stamp === O.lastPendingApplied) return;
    var st = O.engine;
    if (st.phase !== 'betting') { O.lastPendingApplied = stamp; clearPendingIfSame(pa); return; }
    if (pa.roundNo !== st.roundNo) { O.lastPendingApplied = stamp; clearPendingIfSame(pa); return; }
    var seatIdx = -1;
    (O.order || []).forEach(function (seatNo, i) { if (seatNo === pa.seat) seatIdx = i; });
    if (seatIdx < 0 || !st.seats[seatIdx] || st.seats[seatIdx].uid && pa.uid && st.seats[seatIdx].uid !== pa.uid) {
      // uid 정보가 없으면(구버전) 좌석 번호만 본다
      if (seatIdx < 0) { O.lastPendingApplied = stamp; clearPendingIfSame(pa); return; }
    }
    O.lastPendingApplied = stamp;
    applyBetsToSeat(st, seatIdx, pa.bets || B.emptyBets());
    App.render();
    writePublic();
    clearPendingIfSame(pa);
  }
  function applyBetsToSeat(st, seatIdx, bets) {
    var seat = st.seats[seatIdx];
    if (!seat) return;
    var cur = B.totalBet(seat);
    seat.chips += cur;
    seat.bets = B.emptyBets();
    B.ZONES.forEach(function (z) {
      var v = Math.floor(Number(bets[z]) || 0);
      if (v > 0) B.placeChip(st, seatIdx, z, v);
    });
  }
  function clearPendingIfSame(pa) {
    commitRoom(function (data) {
      var cur = data && data.game && data.game.pendingBet;
      if (!cur) return null;
      if (String(cur.seq) !== String(pa.seq)) return null;
      return { 'game.pendingBet': null };
    }, '베팅 정리');
  }

  /* ================= 하트비트 · 워치독 ================= */
  function pingPresence() {
    if (!O.roomId || !O.uid || !O.backend) return;
    var patch = {};
    patch['presence.' + O.uid] = Date.now();
    if (O.isHost) patch.hostBeat = Date.now();
    O.backend.update(roomPath(), patch).then(function () { netOk(); }).catch(function () {
      netRetry();
      scheduleResync();
    });
  }
  function startPresence() {
    stopPresence();
    if (!O.roomId || !O.uid) return;
    pingPresence();
    O.presenceTimer = setInterval(pingPresence, 8000);
  }
  function stopPresence() {
    if (O.presenceTimer) { clearInterval(O.presenceTimer); O.presenceTimer = null; }
  }
  function startWatchdog() {
    stopWatchdog();
    O.watchdogTimer = setInterval(watchdogTick, HOST_TICK_MS);
  }
  function stopWatchdog() {
    if (O.watchdogTimer) { clearInterval(O.watchdogTimer); O.watchdogTimer = null; }
    O.hostClaim = 0; O.stallKey = ''; O.stallAt = 0; O.resultPendingAt = 0;
  }
  function watchdogTick() {
    if (!O.roomId || !O.room) return;
    if (O.net === 'retry') return;
    if (O.isHost) hostWatchdog();
    else maybeTakeover();
  }
  function hostWatchdog() {
    var st = O.engine;
    if (!st || !O.isHost) return;
    var now = Date.now();
    if (st.phase === 'result' || st.phase === 'dealing') return;
    if (st.phase !== 'betting') return;
    var key = 'bet|' + st.roundNo;
    if (key !== O.stallKey) { O.stallKey = key; O.stallAt = now; return; }
    if (O.betDeadline && now - O.betDeadline > 6000) {
      O.stallAt = now;
      hostDeal();
    }
  }
  function hostCandidates(data) {
    var seats = (data.seats || []).slice().sort(function (a, b) { return a.seat - b.seat; });
    var hostIdx = -1;
    seats.forEach(function (s, i) { if (s.uid && s.uid === data.hostUid) hostIdx = i; });
    var pres = data.presence || {};
    var now = Date.now();
    var fresh = [], any = [];
    for (var k = 1; k <= seats.length; k++) {
      var s = seats[(hostIdx + k + seats.length) % seats.length];
      if (!s || !s.uid || s.isBot || s.uid === data.hostUid) continue;
      any.push(s.uid);
      var seen = Number(pres[s.uid] || 0);
      if (seen && now - seen < HOST_STALE_MS) fresh.push(s.uid);
    }
    return fresh.length ? fresh : any;
  }
  function maybeTakeover() {
    var room = O.room;
    if (!room || !O.uid) return;
    if (!room.hostUid || room.hostUid === O.uid) return;
    if (room.status !== 'waiting' && room.status !== 'playing') return;
    var pres = room.presence || {};
    var seen = Number(pres[room.hostUid] || 0);
    if (seen && Date.now() - seen < HOST_STALE_MS) return;
    if (!seen) {
      var born = Number(room.createdAt || 0);
      if (born && Date.now() - born < HOST_STALE_MS) return;
    }
    var cands = hostCandidates(room);
    if (!cands.length || cands[0] !== O.uid) return;
    if (O.hostClaim && Date.now() - O.hostClaim < 4000) return;
    O.hostClaim = Date.now();
    O.backend.tx(roomPath(), function (data) {
      if (!data) return null;
      if (data.hostUid === O.uid) return null;
      if (data.status !== 'waiting' && data.status !== 'playing') return null;
      var p = data.presence || {};
      var beat = Number(p[data.hostUid] || 0);
      if (beat && Date.now() - beat < HOST_STALE_MS) return null;
      var list = hostCandidates(data);
      if (!list.length || list[0] !== O.uid) return null;
      return {
        hostUid: O.uid, hostName: nick(), hostChangedAt: Date.now(), prevHostUid: data.hostUid,
        'game.pendingBet': null
      };
    }).then(function (res) {
      if (!res || res.skipped) return;
      netOk();
    }).catch(function () { /* 다음 주기에 다시 시도 */ });
  }

  /* ================= 참가자: 화면 ================= */
  function myRoomSeatObj() {
    return (O.room.seats || []).filter(function (s) { return s.uid === O.uid; })[0] || null;
  }
  function emptyBetsLocal() { return B.emptyBets(); }

  function buildView() {
    var room = O.room, g = room && room.game;
    if (!g) return null;
    var order = room.order || (room.seats || []).slice().sort(function (a, b) { return a.seat - b.seat; }).map(function (x) { return x.seat; });
    var myRoom = myRoomSeatObj();
    var mySeat = myRoom ? order.indexOf(myRoom.seat) : -1;
    if (mySeat < 0 && O.mySeat >= 0) mySeat = O.mySeat;
    if (O.betRound !== g.roundNo) {
      O.betRound = g.roundNo;
      O.myBets = null;
      O.sentRound = -1;
      O.lastBetSeq = Number(g.lastBetSeq || 0);
    }
    var seats = (g.seats || []).map(function (s, k) {
      var bets = Object.assign({}, s.bets || {});
      var chips = s.chips;
      if (k === mySeat && g.phase === 'betting') {
        var hostTotal = B.totalBet({ bets: bets });
        var localTotal = O.myBets ? B.totalBet({ bets: O.myBets }) : 0;
        if (localTotal > hostTotal) {
          bets = Object.assign({}, O.myBets);
          chips = Math.max(0, chips - (localTotal - hostTotal));
        } else if (O.myBets) {
          O.myBets = Object.assign({}, bets);   // 서버가 따라잡음
        }
      }
      return {
        i: k, name: s.name, chips: chips, bets: bets,
        net: s.net || 0, isBot: !!s.isBot, left: !!s.left, detail: []
      };
    });
    var steps = [];
    var stepCount = Number(g.stepCount || 0);
    var reveal = Number(g.reveal || 0);
    if (g.phase === 'result') reveal = stepCount || reveal;
    reveal = Math.max(0, Math.min(reveal, stepCount || reveal));
    // 공개 순서 복원: 방장이 저장한 seq(플레이어 두 장 → 뱅커 두 장 → 3번째 카드)를 그대로 따른다
    var pAll = g.player || [], bAll = g.banker || [];
    var seq = (g.seq && g.seq.length) ? g.seq : null;
    var pi = 0, bi = 0;
    for (var i = 0; i < reveal; i++) {
      var to = seq ? seq[i] : (i % 2 === 0 ? 'p' : 'b');   // 옛 방 상태는 P,B,P,B 순서로 가정
      if (to === 'p') {
        if (pi < pAll.length) steps.push({ to: 'p', card: parseCard(pAll[pi++]), n: 0 });
      } else if (bi < bAll.length) {
        steps.push({ to: 'b', card: parseCard(bAll[bi++]), n: 0 });
      }
    }
    var history = (g.history || []).map(function (e) {
      return { round: e.r, p: e.p, b: e.b, w: e.w, pPair: !!e.pp, bPair: !!e.bp };
    });
    var result = g.result ? {
      winner: g.result.winner, pScore: g.result.pScore, bScore: g.result.bScore,
      player: (g.result.player || []).map(parseCard), banker: (g.result.banker || []).map(parseCard),
      pPair: !!g.result.pPair, bPair: !!g.result.bPair, naturalP: !!g.result.naturalP, naturalB: !!g.result.naturalB,
      playerDrew: !!g.result.playerDrew, bankerDrew: !!g.result.bankerDrew, p3: g.result.p3,
      reasons: g.result.reasons || [], summary: g.result.summary || '',
      roundNo: g.result.roundNo,
      seats: (g.result.seats || []).map(function (x) {
        return { i: x.i, name: x.name, bets: x.bets || {}, paid: x.paid || 0, net: x.net || 0, detail: x.detail || [] };
      })
    } : null;
    O.mySeat = mySeat;
    return {
      roundNo: g.roundNo, phase: g.phase === 'betting' ? 'betting' : (g.phase === 'dealing' ? 'dealing' : 'result'),
      steps: steps, reveal: steps.length, stepCount: stepCount || steps.length,
      seq: seq || steps.map(function (s) { return s.to; }),
      playerDrew: !!g.pDrew, bankerDrew: !!g.bDrew,
      player: [], banker: [],
      shoeLeft: g.shoeLeft, history: history, result: result,
      seats: seats, mySeat: mySeat,
      bettingDeadline: g.bettingDeadline || 0
    };
  }

  function renderGuest() {
    var view = buildView();
    if (!view) return;
    App.setModeUI('online');
    App.setMySeat(O.mySeat);
    App.setNextHandler(function () { toast('방장이 다음 판을 시작해요'); });
    App.setHooks(null);
    App.setTable(view);
    if (view.phase === 'betting') {
      App.setBetDeadline(view.bettingDeadline || (App.S.betLimitOn ? Date.now() + BET_LIMIT_MS : 0));
    } else {
      App.setBetting();
    }
    updateRoomBar();
    if (view.result && view.roundNo !== O.resultShownRound && (view.phase === 'result')) {
      O.resultShownRound = view.roundNo;
      if (O.resultTimer) { clearTimeout(O.resultTimer); O.resultTimer = null; }
      O.resultTimer = setTimeout(function () {
        O.resultTimer = null;
        if (!O.room || !O.room.game || O.room.game.roundNo !== view.roundNo) return;
        App.showResult(view.result);
        App.syncWalletFromTable();
        var btn = $('btnNextHand');
        if (btn) { btn.disabled = true; btn.textContent = '방장이 다음 판을 시작해요'; }
      }, 700);
    }
    if (view.phase === 'betting' && O.resultShownRound !== view.roundNo) App.hideResult();
  }

  /* ================= 참가자: 베팅 ================= */
  function myViewSeat() {
    var st = App.S.table;
    if (!st) return null;
    return st.seats[O.mySeat] || null;
  }
  function placeBet(zone, amount) {
    if (O.isHost) {
      // 방장은 자기 엔진에 바로 건다
      var me = O.engine;
      if (!me || me.phase !== 'betting') return false;
      var put = B.placeChip(me, O.mySeat, zone, amount);
      if (put > 0) { App.render(); writePublic(); }
      return put > 0;
    }
    var st = App.S.table;
    if (!st || st.phase !== 'betting') return false;
    if (!B.ZONES.includes(zone)) return false;
    var seat = myViewSeat();
    if (!seat) return false;
    if (!O.myBets) O.myBets = Object.assign({}, seat.bets || emptyBetsLocal());
    var total = B.totalBet({ bets: O.myBets });
    var wallet = (seat.chips || 0) + (B.totalBet({ bets: seat.bets || {} })) - total;
    var amt = Math.min(Math.floor(amount) || 0, Math.max(0, seat.chips + (B.totalBet({ bets: seat.bets || {} }) - total)));
    if (amt <= 0) { toast('칩이 부족해요'); return false; }
    O.myBets[zone] = (O.myBets[zone] || 0) + amt;
    sendBet();
    return true;
  }
  function clearMyBets() {
    if (O.isHost) {
      var st = O.engine;
      if (st && st.phase === 'betting') { B.clearBets(st, O.mySeat); App.render(); writePublic(); }
      return;
    }
    O.myBets = emptyBetsLocal();
    sendBet();
    App.render();
  }
  function rebet() {
    if (O.isHost) {
      var st = O.engine;
      if (st && st.phase === 'betting') { B.rebet(st, O.mySeat); App.render(); writePublic(); }
      return;
    }
    var st2 = App.S.table;
    if (!st2) return;
    var seat = myViewSeat();
    if (!seat || !seat.lastBets) { toast('다시 걸 지난 베팅이 없어요'); return; }
    O.myBets = Object.assign({}, seat.lastBets);
    sendBet();
    App.render();
  }
  function doubleBet() {
    if (O.isHost) {
      var st = O.engine;
      if (st && st.phase === 'betting') { B.doubleBets(st, O.mySeat); App.render(); writePublic(); }
      return;
    }
    if (!O.myBets) return;
    var seat = myViewSeat();
    if (!seat) return;
    var total = B.totalBet({ bets: O.myBets });
    var add = Math.min(total, seat.chips);
    if (add <= 0) return;
    B.ZONES.forEach(function (z) {
      var part = Math.floor((O.myBets[z] || 0) * add / total);
      O.myBets[z] = (O.myBets[z] || 0) + part;
    });
    sendBet();
    App.render();
  }
  function allIn() {
    if (O.isHost) {
      var st = O.engine;
      if (st && st.phase === 'betting') { B.allIn(st, O.mySeat); App.render(); writePublic(); }
      return;
    }
    var seat = myViewSeat();
    if (!seat) return;
    if (!O.myBets) O.myBets = emptyBetsLocal();
    var zone = B.ZONES.slice().sort(function (a, b) { return (O.myBets[b] || 0) - (O.myBets[a] || 0); })[0];
    if (B.totalBet({ bets: O.myBets }) === 0) zone = 'player';
    O.myBets[zone] = (O.myBets[zone] || 0) + seat.chips;
    sendBet();
    App.render();
  }

  function myEngineBets() {
    var st = O.engine;
    if (!st || !st.seats[O.mySeat]) return emptyBetsLocal();
    return Object.assign({}, st.seats[O.mySeat].bets);
  }

  function sendBet(attempt) {
    if (!O.roomId || O.isHost) return;
    var st = App.S.table;
    if (!st || st.phase !== 'betting') return;
    var g = (O.room && O.room.game) || {};
    var bets = O.myBets || emptyBetsLocal();
    var key = JSON.stringify(bets) + '|' + (g.roundNo || 0);
    O.betSeq = Math.max((O.betSeq || 0) + 1, Number(g.lastBetSeq || 0) + 1);
    O.pendingBetSent = {
      seat: O.order ? O.order[O.mySeat] : O.mySeat,
      uid: O.uid,
      bets: bets,
      roundNo: g.roundNo || st.roundNo,
      seq: O.betSeq,
      at: Date.now()
    };
    commitFields({ 'game.pendingBet': O.pendingBetSent, 'game.lastBetSeq': O.betSeq }, '베팅 전송').then(function (ok) {
      if (ok === null && attempt < BET_TRIES - 1) {
        setTimeout(function () { sendBet((attempt || 0) + 1); }, BET_BACKOFF[Math.min(attempt || 0, BET_BACKOFF.length - 1)]);
      }
    });
  }

  function confirmBet() {
    if (O.isHost) { hostDeal(); return; }
    var st = App.S.table;
    if (!st || st.phase !== 'betting') { toast('지금은 베팅 시간이 아니에요'); return; }
    sendBet(0);
    toast('베팅을 보냈어요 · 방장이 카드를 돌려요');
  }

  function requestDeal() {
    if (O.isHost) { hostDeal(); return; }
    toast('방장이 딜을 시작해요');
  }

  function onRoundDone(res) {
    if (!O.isHost) return;
    // 이미 hostOnSettle 에서 공개 상태를 썼다
    writePublic();
  }

  /* ================= 계정 UI ================= */
  function paintAccount() {
    var label = $('acctLabel'), pill = $('btnAccount');
    if (App && App.paintHome) App.paintHome();
    if (!label) return;
    if (O.user) {
      label.textContent = nick();
      pill.classList.add('on');
      $('acctDot').style.background = '#7ad3a1';
    } else {
      label.textContent = '로그인';
      pill.classList.remove('on');
      $('acctDot').style.background = '#6b7a71';
    }
    if ($('authModal') && !$('authModal').hidden) renderAuthBody();
  }

  function openAccount() {
    initFirebase();
    paintAccount();
    renderAuthBody();
    App.openModal('authModal');
  }

  function renderAuthBody() {
    var body = $('authBody');
    if (!body) return;
    var p = O.profile;
    var rulesBlock = O.rulesNeeded ? '<div class="warn">계정·방 정보를 저장하려면 Firestore 규칙이 필요해요. 아래 규칙을 Firebase 콘솔 → Firestore → 규칙에 추가해 주세요.</div><div class="rules-box">' + esc(RULES_TEXT) + '</div><button class="btn ghost block" data-act="copy-rules">규칙 복사</button>' : '';
    if (O.user) {
      body.innerHTML =
        '<div class="hero"><div class="av">' + esc(firstChar(p && p.nickname)) + '</div>' +
        '<div class="meta"><b>@' + esc(p ? p.nickname : nick()) + '</b><span>' + (MOCK ? '연습 모드' : 'allowance.app 계정') + '</span></div></div>' +
        '<div class="stat-row"><div class="stat"><b>' + money(p ? p.chips : 0) + '</b><span>보유 칩</span></div>' +
        '<div class="stat"><b>' + (p && p.handsPlayed || 0) + '</b><span>플레이</span></div>' +
        '<div class="stat"><b>' + (p && p.handsWon || 0) + '</b><span>이긴 판</span></div></div>' +
        ((p && p.chips <= 0) ? '<div class="warn">보유 칩이 0이에요. 쿠폰을 쓰거나 ⚡ 빠른 8인 대전에서 칩을 벌어온 뒤 다시 시작해 주세요.</div>' : '') +
        '<div class="field-mini">닉네임 <span style="color:#8ea396">방·테이블에서 이 이름으로 보여요</span></div>' +
        '<div class="row"><input class="input" id="nickInput" maxlength="12" value="' + esc(p ? p.nickname : nick()) + '">' +
        '<button class="btn ghost" data-act="save-nick">저장</button></div>' +
        '<button class="btn primary block" data-act="enter-online">온라인 방 열기</button>' +
        rulesBlock +
        '<button class="btn ghost block" data-act="signout">로그아웃</button>' +
        '<div class="note">닉네임은 2~12자로 바꿀 수 있고, 이미 들어간 방에는 다음 입장부터 적용돼요. 칩은 온라인 방에서 쓰이고, 실제 돈은 오가지 않아요.</div>';
      return;
    }
    var head = O.sdk === 'failed'
      ? '<div class="warn">로그인 기능을 불러오지 못했어요. 인터넷 연결을 확인해 주세요. 싱글 플레이는 그대로 즐길 수 있어요.</div>'
      : '';
    body.innerHTML = head +
      '<div class="seg" id="authTabs" style="margin-bottom:4px">' +
      '<button type="button" data-act="tab" data-v="login" class="' + (O.authMode === 'login' ? 'sel' : '') + '">로그인</button>' +
      '<button type="button" data-act="tab" data-v="signup" class="' + (O.authMode === 'signup' ? 'sel' : '') + '">새 계정</button></div>' +
      (O.authErr ? '<div class="warn">' + esc(O.authErr) + '</div>' : '') +
      '<div class="field-mini">아이디</div>' +
      '<input class="input" id="authId" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="예: sion87">' +
      '<div class="field-mini">비밀번호 (6자 이상)</div>' +
      '<input class="input" id="authPw" type="password" autocomplete="' + (O.authMode === 'signup' ? 'new-password' : 'current-password') + '" placeholder="••••••">' +
      '<button class="btn primary block" data-act="submit"' + (O.authBusy ? ' disabled' : '') + '>' + (O.authBusy ? '잠시만…' : (O.authMode === 'signup' ? '계정 만들기' : '로그인')) + '</button>' +
      '<div class="note">아이디는 <b>@' + ID_DOMAIN + '</b> 주소로 만들어져요. 용돈 플래너·공부 플래너·홀덤과 같은 계정이에요. 로그인 없이도 싱글 플레이·튜토리얼·규칙표는 그대로 쓸 수 있어요.</div>' +
      rulesBlock;
  }

  function doAuth() {
    if (!O.auth || O.sdk !== 'ready' || MOCK) { toast('지금은 로그인을 쓸 수 없어요'); return; }
    var idEl = $('authId'), pwEl = $('authPw');
    var rawId = idEl ? idEl.value.trim() : '';
    var pw = pwEl ? pwEl.value : '';
    if (!rawId) { O.authErr = '아이디를 넣어 주세요.'; renderAuthBody(); return; }
    if (!pw || pw.length < 6) { O.authErr = '비밀번호는 6자 이상으로 넣어 주세요.'; renderAuthBody(); return; }
    O.authBusy = true; O.authErr = ''; renderAuthBody();
    var email = authEmail(rawId);
    var p = O.authMode === 'signup'
      ? O.auth.createUserWithEmailAndPassword(email, pw)
      : O.auth.signInWithEmailAndPassword(email, pw);
    p.then(function () {
      O.authBusy = false;
      toast(O.authMode === 'signup' ? '계정을 만들었어요!' : '로그인했어요');
      renderAuthBody();
    }).catch(function (err) {
      O.authBusy = false;
      O.authErr = authErrText(err);
      renderAuthBody();
    });
  }

  function saveProfile(patch) {
    O.profile = Object.assign({}, O.profile || {}, patch);
    paintAccount();
    if (!O.uid || !O.db) return Promise.resolve();
    return O.db.collection('baccarat_users').doc(O.uid)
      .set(Object.assign({ nickname: nick() }, O.profile, { updatedAt: Date.now() }), { merge: true })
      .catch(function (err) { if (permDenied(err)) { O.rulesNeeded = true; paintAccount(); } });
  }

  function queueChips(n) {
    O.pendingChips = Math.max(0, Math.floor(Number(n) || 0));
    O.chipsDirty = true;
    if (O.chipsTimer) clearTimeout(O.chipsTimer);
    O.chipsTimer = setTimeout(function () { O.chipsTimer = null; flushChips(); }, 600);
  }
  function flushChips() {
    if (O.chipsTimer) { clearTimeout(O.chipsTimer); O.chipsTimer = null; }
    if (O.pendingChips == null) return Promise.resolve();
    var n = O.pendingChips;
    O.pendingChips = null;
    if (!O.uid || !O.backend) { O.chipsDirty = false; return Promise.resolve(); }
    return Promise.resolve(O.backend.merge('baccarat_users/' + O.uid, { nickname: nick(), chips: n, updatedAt: Date.now() }))
      .then(function () { O.chipsDirty = false; })
      .catch(function (err) {
        O.chipsDirty = false;
        if (permDenied(err)) { O.rulesNeeded = true; paintAccount(); }
      });
  }
  function readChipsBackup() {
    try {
      var v = JSON.parse(localStorage.getItem('baccarat_chips_backup') || 'null');
      if (!v || !isFinite(Number(v.chips))) return null;
      return { chips: Math.max(0, Math.floor(Number(v.chips))), at: Number(v.at) || 0 };
    } catch (e) { return null; }
  }

  /* ================= 온라인 UI ================= */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function firstChar(name) {
    var t = String(name == null ? '' : name).trim();
    if (!t) return '?';
    var ch = Array.from(t)[0] || '?';
    return ch.toUpperCase();
  }

  function enter() {
    initFirebase();
    App.setModeUI('online');
    if (O.phase === 'playing' && O.room) {
      App.closeModal('onlineModal');
      updateRoomBar();
      return;
    }
    O.phase = O.room ? O.phase : 'lobby';
    paintOnline();
    App.openModal('onlineModal');
  }
  function exitToSingle() {
    if (O.room) leaveRoom(false);
    App.closeModal('onlineModal');
    $('roomBar').hidden = true;
    if (!App.S.table || App.S.table.phase === 'betting') App.openSettings('게임 설정');
  }
  function renderBody(html) {
    var body = $('onlineBody');
    if (!body) return;
    if (body.dataset.sig === html) return;
    var keep = {};
    Array.prototype.forEach.call(body.querySelectorAll('input'), function (el) {
      if (el.id) keep[el.id] = el.value;
    });
    var focusId = document.activeElement && document.activeElement.id;
    body.innerHTML = html;
    body.dataset.sig = html;
    Object.keys(keep).forEach(function (id) {
      var el = $(id);
      if (el && keep[id] && !el.value) el.value = keep[id];
    });
    if (focusId && $(focusId)) { try { $(focusId).focus(); } catch (e) { /* ignore */ } }
  }
  function paintOnline() {
    if (App && App.paintHome) App.paintHome();
    var body = $('onlineBody');
    if (!body) return;
    var title = $('onlineTitle');
    if (!O.user) {
      if (title) title.textContent = '온라인 방';
      renderBody('<div class="warn">온라인 방은 계정이 필요해요. 로그인하면 친구와 같은 테이블에서 즐길 수 있어요. 싱글 플레이와 튜토리얼은 로그인 없이도 그대로 즐길 수 있어요.</div>' +
        '<button class="btn primary block" data-act="open-account">로그인 / 계정 만들기</button>' +
        '<div class="note">아이디는 @' + ID_DOMAIN + ' 계정으로 만들어지고, 용돈 플래너·공부 플래너·홀덤과 같은 계정을 써요.</div>' +
        rulesBlockHtml());
      return;
    }
    if (O.phase === 'waiting' && O.room) { if (title) title.textContent = '대기실'; renderBody(waitingHtml()); return; }
    if (O.phase === 'playing' && O.room) { if (title) title.textContent = '게임 진행 중'; renderBody(playingHtml()); return; }
    if (title) title.textContent = '온라인 방';
    renderBody(lobbyHtml());
  }
  function rulesBlockHtml() {
    if (!O.rulesNeeded) return '';
    return '<div class="warn">Firestore 규칙이 아직 게시되지 않아 온라인 저장이 막혀 있어요. Firebase 콘솔 → Firestore Database → 규칙에 아래를 추가해 주세요.</div>' +
      '<div class="rules-box">' + esc(RULES_TEXT) + '</div>' +
      '<button class="btn ghost block" data-act="copy-rules">규칙 복사</button>';
  }
  function lobbyHtml() {
    var p = O.profile || {};
    var count = O.newRoomCount || 6;
    var counts = [2, 3, 4, 5, 6, 7, 8].map(function (n) {
      return '<button type="button" data-act="count" data-v="' + n + '" class="' + (n === count ? 'sel' : '') + '">' + n + '</button>';
    }).join('');
    var nearOn = O.newRoomNearby !== false;
    return '<div class="hero"><div class="av">' + esc(firstChar(p.nickname)) + '</div>' +
      '<div class="meta"><b>@' + esc(p.nickname || nick()) + '</b><span>보유 칩 ' + money(p.chips || 0) + (O.rulesNeeded ? ' · 저장 안 됨' : ' · 동기화됨') +
      (O.net === 'retry' ? ' · 연결 재시도 중…' : '') + '</span></div></div>' +
      (O.error ? '<div class="warn">' + esc(O.error) + '</div>' : '') +
      '<div class="seg-card"><h3>방 만들기 <span>최대 8명 · 방장이 진행</span></h3>' +
      '<input class="input" id="roomName" placeholder="방 이름 (예: 시온의 방)" maxlength="20">' +
      '<div class="field-mini">최대 인원</div><div class="seg">' + counts + '</div>' +
      '<div class="field-mini">시작 칩</div><div class="note" style="margin:2px 0 0">모두 <b>2,000칩</b>으로 시작해요 (내 보유 칩에서 차감).</div>' +
      '<button type="button" class="near-switch' + (nearOn ? ' on' : '') + '" data-act="nearby-switch" aria-pressed="' + (nearOn ? 'true' : 'false') + '">' +
        '<span class="ns-box" aria-hidden="true">' + (nearOn ? '✓' : '') + '</span>' +
        '<span class="ns-txt"><b>📍 근처 방 공개</b><span>반경 ' + NEARBY_RADIUS_KM + 'km 안의 친구 로비에 거리순으로 떠요 (대략 위치만 저장)</span></span></button>' +
      '<div style="height:8px"></div>' +
      '<button class="btn primary block" data-act="create"' + (O.busy ? ' disabled' : '') + '>' + (O.busy ? '만드는 중…' : '방 만들기') + '</button></div>' +
      '<div class="seg-card"><h3>📍 근처 방 찾기 <span>반경 ' + NEARBY_RADIUS_KM + 'km · 거리순</span></h3>' +
        (O.nearbyMode
          ? '<div class="near-head"><b>내 주변</b><button type="button" class="near-toggle" data-act="nearby-off">전체 방 보기</button></div>' + nearbyRowsHtml()
          : '<button type="button" class="btn ghost block" data-act="nearby-on">📍 근처 방 찾기</button>' +
            '<div class="note">누르면 내 위치로 반경 ' + NEARBY_RADIUS_KM + 'km 안의 방을 가까운 순으로 보여줘요.</div>') +
        '</div>' +
      '<div class="seg-card"><h3>코드로 입장</h3>' +
      '<div class="row"><input class="input code-input" id="joinCode" maxlength="6" placeholder="ABC123" inputmode="text" autocapitalize="characters">' +
      '<button class="btn primary" data-act="join"' + (O.busy ? ' disabled' : '') + '>입장</button></div></div>' +
      rulesBlockHtml() +
      '<div class="note">방 코드·링크·QR을 친구에게 보내면 같이 즐길 수 있어요. 테이블 카드는 모두 함께 보고, 베팅은 각자 해요.</div>';
  }
  function waitingHtml() {
    var room = O.room;
    var seats = room.seats || [];
    var slots = '';
    for (var k = 0; k < (room.maxPlayers || 8); k++) {
      var s = seats.filter(function (x) { return x.seat === k; })[0];
      if (s) {
        slots += '<div class="oseat filled' + (s.uid === room.hostUid ? ' host' : '') + '">' +
          '<span class="who">' + esc(s.name) + '</span>' +
          '<span class="sub">' + money(s.chips) + '</span>' +
          (s.isBot ? '<span class="tag">AI</span>' : (s.uid === room.hostUid ? '<span class="tag">방장</span>' : '')) +
          '</div>';
      } else {
        slots += '<div class="oseat"><span class="sub">빈 자리</span></div>';
      }
    }
    var iAmHost = room.hostUid === O.uid;
    var bots = seats.filter(function (s) { return s.isBot; }).length;
    var qr = inviteQrSvg();
    var nearNote = room.location
      ? '📍 근처 방 공개 중 · 반경 ' + NEARBY_RADIUS_KM + 'km 안 친구의 로비에 <b>' + esc(room.name || '이 방') + '</b>이 거리와 함께 떠요'
      : '📍 근처 방 공개가 꺼져 있어요(위치를 못 받았거나 직접 껐어요). 코드·QR로는 그대로 들어올 수 있어요';
    return '<div class="room-code-big">' + esc(room.code || O.roomId) + '</div>' +
      '<div class="row"><button class="mini-btn" data-act="copy-code">코드 복사</button>' +
      '<button class="mini-btn" data-act="copy-link">링크 복사</button>' +
      '<span class="note" style="margin-left:auto">' + seats.length + '/' + (room.maxPlayers || 8) + '명</span></div>' +
      '<div class="seats-grid">' + slots + '</div>' +
      '<div class="qr-card" id="waitQr">' +
        '<div class="qr-box">' + qr + '</div>' +
        '<div class="qr-meta"><b>📱 QR로 바로 입장</b>' +
        '<span>바로 옆에 있는 친구가 폰 카메라로 이 QR을 찍으면 코드 입력 없이 바로 들어와요.</span>' +
        '<code class="qr-url">' + esc(inviteLink()) + '</code></div>' +
      '</div>' +
      '<div class="note near-note">' + nearNote + '</div>' +
      (O.error ? '<div class="warn">' + esc(O.error) + '</div>' : '') +
      '<div class="note">바카라는 <b>1명만 있어도</b> 시작할 수 있어요. 친구가 들어오면 같은 테이블에서 각자 베팅해요.</div>' +
      (iAmHost
        ? '<div class="row"><button class="btn ghost" data-act="add-bot">AI 추가</button>' +
          '<button class="btn ghost" data-act="remove-bot">AI 빼기</button></div>' +
          '<button class="btn primary block" data-act="start">게임 시작 (' + seats.length + '명 · AI ' + bots + ')</button>'
        : '<div class="note">방장이 시작하면 테이블이 열려요. 창을 닫지 말고 기다려 주세요.</div>') +
      '<button class="btn ghost block" data-act="leave">방 나가기</button>' +
      rulesBlockHtml();
  }
  function playingHtml() {
    var room = O.room;
    var seats = room.seats || [];
    var list = seats.map(function (s) {
      return '<div class="res-live"><b>' + esc(s.name) + '</b><span>' + money(s.chips) + (s.isBot ? ' · AI' : '') + '</span></div>';
    }).join('');
    return '<div class="room-code-big" style="font-size:18px">' + esc(room.code) + ' · ' + esc(room.name || '') + '</div>' +
      '<div class="note">게임이 진행 중이에요. 테이블로 돌아가려면 이 창을 닫아 주세요.</div>' + list +
      '<button class="btn ghost block" data-act="copy-link">링크 복사</button>' +
      '<button class="btn ghost block" data-act="leave">방 나가기</button>';
  }
  function updateRoomBar() {
    var bar = $('roomBar');
    if (!bar || !O.room) { if (bar) bar.hidden = true; return; }
    bar.hidden = false;
    $('roomCode').textContent = roomCode();
    var g = O.room.game;
    var mine = '';
    if (g) {
      if (g.phase === 'betting') mine = '베팅 중';
      else if (g.phase === 'dealing') mine = '카드 딜링';
      else if (g.phase === 'result') mine = '결과';
    }
    var st = $('roomStatus');
    var netTag = O.net === 'retry' ? ' · 연결 재시도 중…' : '';
    st.textContent = (O.isHost ? '방장' : '참가자') + (mine ? ' · ' + mine : '') + netTag + (O.rulesNeeded ? ' · 저장 안 됨' : '');
    st.classList.toggle('err', !!O.rulesNeeded || O.net === 'retry');
  }
  function addBot() {
    if (!O.isHost || !O.room) return;
    var stack = O.room.stack || 2000;
    var maxPlayers = O.room.maxPlayers || 8;
    var usedNames = (O.room.seats || []).map(function (s) { return s.name; });
    var pool = B.AI_NAMES.filter(function (n) { return usedNames.indexOf(n) < 0; });
    var name = pool.length ? pool[0] : '봇' + ((O.room.seats || []).length + 1);
    commitRoom(function (data) {
      if (!data) return null;
      if (data.hostUid && data.hostUid !== O.uid) throw new Error('HOST_LOST');
      var seats = (data.seats || []).slice();
      if (seats.length >= (data.maxPlayers || maxPlayers)) return null;
      var used = seats.map(function (s) { return s.seat; });
      var free = 0;
      while (used.indexOf(free) >= 0) free++;
      seats.push({ seat: free, uid: null, name: name, chips: stack, isBot: true });
      seats.sort(function (a, b) { return a.seat - b.seat; });
      return { seats: seats, updatedAt: Date.now() };
    }, 'AI 추가');
  }
  function removeBot() {
    if (!O.isHost || !O.room) return;
    commitRoom(function (data) {
      if (!data) return null;
      if (data.hostUid && data.hostUid !== O.uid) throw new Error('HOST_LOST');
      var seats = (data.seats || []).filter(function (s) { return !s.isBot; });
      if (seats.length === (data.seats || []).length) return null;
      return { seats: seats, updatedAt: Date.now() };
    }, 'AI 빼기');
  }

  /* ================= 이벤트 ================= */
  function bindOnline() {
    $('onlineBody').addEventListener('click', function (e) {
      var jb = e.target.closest('[data-join]');
      if (jb) { joinByCode(jb.dataset.join); return; }
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var act = b.dataset.act;
      if (act === 'open-account') { openAccount(); return; }
      if (act === 'count') { O.newRoomCount = Number(b.dataset.v); paintOnline(); return; }
      if (act === 'nearby-switch') { O.newRoomNearby = (O.newRoomNearby === false); paintOnline(); return; }
      if (act === 'nearby-on') { findNearby(); return; }
      if (act === 'nearby-off') { hideNearby(); return; }
      if (act === 'create') { createRoom(); return; }
      if (act === 'join') { joinRoom(); return; }
      if (act === 'copy-code') { copyText(roomCode(), '방 코드를 복사했어요'); return; }
      if (act === 'copy-link') { copyText(inviteLink(), '초대 링크를 복사했어요'); return; }
      if (act === 'add-bot') { addBot(); return; }
      if (act === 'remove-bot') { removeBot(); return; }
      if (act === 'start') { startGame(); return; }
      if (act === 'leave') { leaveRoom(false); App.closeModal('onlineModal'); return; }
      if (act === 'copy-rules') { copyText(RULES_TEXT, '규칙을 복사했어요'); return; }
    });
    $('onlineBody').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      if (e.target.id === 'joinCode') joinRoom();
      if (e.target.id === 'roomName') createRoom();
    });
    $('authBody').addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) return;
      var act = b.dataset.act;
      if (act === 'tab') { O.authMode = b.dataset.v; O.authErr = ''; renderAuthBody(); return; }
      if (act === 'submit') { doAuth(); return; }
      if (act === 'signout') {
        if (O.auth) O.auth.signOut();
        else if (MOCK) { sessionStorage.removeItem('baccarat_mock_user'); location.reload(); }
        leaveRoom(true);
        App.closeModal('authModal');
        return;
      }
      if (act === 'save-nick') {
        var nEl = $('nickInput');
        var nv = nEl ? String(nEl.value || '').replace(/[<>&"']/g, '').trim() : '';
        if (nv.length < 2 || nv.length > 12) { toast('닉네임은 2~12자로 해주세요'); return; }
        saveProfile({ nickname: nv });
        toast('닉네임을 "' + nv + '" 로 바꿨어요');
        renderAuthBody();
        return;
      }
      if (act === 'enter-online') { App.closeModal('authModal'); enter(); return; }
      if (act === 'copy-rules') { copyText(RULES_TEXT, '규칙을 복사했어요'); return; }
    });
    $('authBody').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.target.id === 'authId' || e.target.id === 'authPw')) doAuth();
    });
    $('btnCopyRoom').addEventListener('click', function () { copyText(inviteLink(), '초대 링크를 복사했어요'); });
    $('btnLeaveRoom').addEventListener('click', function () {
      if (App && App.openLeaveConfirm) { App.openLeaveConfirm(); return; }
      leaveRoom(false);
      toast('방에서 나왔어요');
    });
  }

  /* ================= 시작 ================= */
  function init() {
    App = window.BaccApp;
    if (!App) { console.error('BaccApp 이 없습니다'); return; }
    bindOnline();
    initFirebase();
    window.addEventListener('offline', function () { netRetry(); });
    window.addEventListener('online', function () { O.resyncTries = 0; resync(); });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (!O.roomId) return;
      if (O.isHost && O.engine) { /* 방장은 스냅샷으로 이어간다 */ }
      else resync();
    });
    var q = /[?&]room=([A-Za-z0-9]{6})/.exec(location.search);
    if (q) O.pendingJoin = q[1].toUpperCase();
    setTimeout(function () {
      if (O.pendingJoin && O.user) { O.phase = 'lobby'; joinRoom(O.pendingJoin); O.pendingJoin = null; return; }
      if (!O.pendingJoin) return;
      var code = O.pendingJoin;
      // 초대 링크(?room=코드): 홈의 코드 칸을 채우고, 로그인 전이면 계정 창을 띄운다
      App.paintHome();
      var el = $('homeCode');
      if (el) el.value = code;
      var jc = $('joinCode');
      if (jc) jc.value = code;
      if (!O.user) {
        toast('초대 코드 ' + code + ' · 로그인하면 바로 들어가요');
        openAccount();
      }
    }, 700);
    window.Online = {
      O: O, enter: enter, exitToSingle: exitToSingle, openAccount: openAccount,
      createRoom: createRoom, joinRoom: joinRoom, leaveRoom: leaveRoom,
      startGame: startGame, paint: paintOnline, rules: RULES_TEXT,
      openLobby: openLobby, joinByCode: joinByCode, refill: refill, copyInvite: copyInvite,
      isMock: MOCK,
      findNearby: findNearby, hideNearby: hideNearby, nearbyList: nearbyList, nearbyRowsHtml: nearbyRowsHtml,
      nearbyRadiusKm: NEARBY_RADIUS_KM, requestPosition: requestPosition,
      qrSvg: inviteQrSvg, inviteUrl: function () { return location.origin + location.pathname + (O.room ? '?room=' + roomCode() : ''); },
      resync: resync, netState: function () { return O.net; },
      saveProfile: saveProfile, queueChips: queueChips, flushChips: flushChips,
      walletChips: function () { return O.profile ? Math.max(0, Math.floor(O.profile.chips || 0)) : 0; },
      // 참가자 베팅
      placeBet: placeBet, clearMyBets: clearMyBets, rebet: rebet, doubleBet: doubleBet, allIn: allIn,
      confirmBet: confirmBet, requestDeal: requestDeal, onRoundDone: onRoundDone,
      hostDeal: hostDeal, startNextRound: startNextRound,
      debug: {
        hostCandidates: hostCandidates, maybeTakeover: maybeTakeover, HOST_STALE: HOST_STALE_MS,
        BET: BET_LIMIT_MS, AWAY: AWAY_LIMIT_MS,
        publicState: publicState, buildView: buildView
      }
    };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
