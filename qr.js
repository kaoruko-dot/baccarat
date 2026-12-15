/* QR 코드 생성기 — 외부 서버·라이브러리 없이 브라우저에서 직접 만든다.
 *  · 바이트 모드, 오류정정 M, 버전 1~10 자동 선택, 마스크 8종 중 벌점 최소 선택
 *  · window.BaccQR.matrix(text)  → boolean[][] (true = 검은 칸)
 *  · window.BaccQR.svg(text, {…}) → '<svg …>' 문자열 (조용한 여백 4칸 포함)
 */
(function (global) {
  'use strict';

  /* 버전별 블록 구성 (오류정정 M): [블록 수, 블록당 데이터 코드워드, 블록당 ECC 코드워드] */
  var BLOCKS = {
    1: [[1, 16, 10]],
    2: [[1, 28, 16]],
    3: [[1, 44, 26]],
    4: [[2, 32, 18]],
    5: [[2, 43, 24]],
    6: [[4, 27, 16]],
    7: [[4, 31, 18]],
    8: [[2, 38, 22], [2, 39, 22]],
    9: [[3, 36, 22], [2, 37, 22]],
    10: [[4, 43, 26], [1, 44, 26]]
  };
  /* 정렬 패턴 중심 좌표 */
  var ALIGN = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
    7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
  };
  /* 형식 정보 15비트 (오류정정 M, 마스크 0~7) */
  var FORMAT_M = [0x5412, 0x5125, 0x5E7C, 0x5B4B, 0x45F9, 0x40CE, 0x4F97, 0x4AA0];
  /* 버전 정보 18비트 (버전 7 이상) */
  var VERSION_INFO = { 7: 0x07C94, 8: 0x085BC, 9: 0x09A99, 10: 0x0A4D3 };

  /* ---- GF(256) ---- */
  var EXP = [], LOG = [];
  (function () {
    var x = 1;
    for (var i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (var j = 255; j < 512; j++) EXP[j] = EXP[j - 255];
  })();
  function gmul(a, b) { return (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]]; }
  function rsPoly(n) {
    var p = [1];
    for (var i = 0; i < n; i++) {
      var np = new Array(p.length + 1);
      for (var k = 0; k < np.length; k++) np[k] = 0;
      for (var m = 0; m < p.length; m++) {
        np[m] ^= p[m];
        np[m + 1] ^= gmul(p[m], EXP[i]);
      }
      p = np;
    }
    return p;
  }
  function rsEcc(data, n) {
    var gen = rsPoly(n);
    var res = [];
    for (var i = 0; i < n; i++) res.push(0);
    for (var d = 0; d < data.length; d++) {
      var factor = data[d] ^ res[0];
      res.shift();
      res.push(0);
      for (var j = 0; j < n; j++) res[j] ^= gmul(gen[j + 1], factor);
    }
    return res;
  }

  function dataCapacity(version) {
    var out = 0;
    BLOCKS[version].forEach(function (g) { out += g[0] * g[1]; });
    return out;
  }
  function utf8(s) {
    var bytes = [];
    var str = unescape(encodeURIComponent(String(s == null ? '' : s)));
    for (var i = 0; i < str.length; i++) bytes.push(str.charCodeAt(i) & 0xff);
    return bytes;
  }

  function pickVersion(byteLen) {
    for (var v = 1; v <= 10; v++) {
      // 모드 4비트 + 글자수(버전 1~9: 8비트, 10: 16비트)
      var countBits = v <= 9 ? 8 : 16;
      var capBits = dataCapacity(v) * 8;
      if (4 + countBits + byteLen * 8 <= capBits) return v;
    }
    return 0;
  }

  function codewords(bytes, version) {
    var bits = [];
    function put(v, n) { for (var i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); }
    put(4, 4);
    put(bytes.length, version <= 9 ? 8 : 16);
    for (var i = 0; i < bytes.length; i++) put(bytes[i], 8);
    var capBits = dataCapacity(version) * 8;
    for (var t = 0; t < 4 && bits.length < capBits; t++) bits.push(0);
    while (bits.length % 8) bits.push(0);
    var cw = [];
    for (var k = 0; k < bits.length; k += 8) {
      var b = 0;
      for (var j = 0; j < 8; j++) b = (b << 1) | bits[k + j];
      cw.push(b);
    }
    var pad = [0xEC, 0x11], p = 0;
    while (cw.length < dataCapacity(version)) cw.push(pad[p++ % 2]);
    return cw;
  }

  function interleave(cw, version) {
    var groups = BLOCKS[version];
    var blocks = [], off = 0;
    groups.forEach(function (g) {
      for (var i = 0; i < g[0]; i++) {
        var data = cw.slice(off, off + g[1]);
        off += g[1];
        blocks.push({ data: data, ecc: rsEcc(data, g[2]) });
      }
    });
    var maxData = 0, maxEcc = 0;
    blocks.forEach(function (b) {
      if (b.data.length > maxData) maxData = b.data.length;
      if (b.ecc.length > maxEcc) maxEcc = b.ecc.length;
    });
    var out = [];
    for (var i = 0; i < maxData; i++) {
      blocks.forEach(function (b) { if (i < b.data.length) out.push(b.data[i]); });
    }
    for (var j = 0; j < maxEcc; j++) {
      blocks.forEach(function (b) { if (j < b.ecc.length) out.push(b.ecc[j]); });
    }
    return out;
  }

  function maskBit(kind, y, x) {
    switch (kind) {
      case 0: return (y + x) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (y + x) % 3 === 0;
      case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
      case 5: return ((y * x) % 2) + ((y * x) % 3) === 0;
      case 6: return (((y * x) % 2) + ((y * x) % 3)) % 2 === 0;
      default: return (((y + x) % 2) + ((y * x) % 3)) % 2 === 0;
    }
  }

  function build(version, data, mask) {
    var size = version * 4 + 17;
    var mods = [], fixed = [];
    for (var i = 0; i < size; i++) {
      var a = [], b = [];
      for (var j = 0; j < size; j++) { a.push(false); b.push(false); }
      mods.push(a); fixed.push(b);
    }
    function setFixed(x, y, dark) { mods[y][x] = !!dark; fixed[y][x] = true; }

    // 파인더 패턴 + 분리 여백
    [[0, 0], [size - 7, 0], [0, size - 7]].forEach(function (p) {
      var ox = p[0], oy = p[1];
      for (var y = -1; y <= 7; y++) {
        for (var x = -1; x <= 7; x++) {
          var px = ox + x, py = oy + y;
          if (px < 0 || py < 0 || px >= size || py >= size) continue;
          var inRing = (x >= 0 && x <= 6 && (y === 0 || y === 6)) || (y >= 0 && y <= 6 && (x === 0 || x === 6));
          var inCore = x >= 2 && x <= 4 && y >= 2 && y <= 4;
          setFixed(px, py, inRing || inCore);
        }
      }
    });
    // 타이밍 패턴
    for (var t = 8; t < size - 8; t++) {
      setFixed(t, 6, t % 2 === 0);
      setFixed(6, t, t % 2 === 0);
    }
    // 정렬 패턴
    var pos = ALIGN[version] || [];
    pos.forEach(function (cy) {
      pos.forEach(function (cx) {
        if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) return;
        for (var y = -2; y <= 2; y++) {
          for (var x = -2; x <= 2; x++) {
            var dark = Math.max(Math.abs(x), Math.abs(y)) !== 1;
            setFixed(cx + x, cy + y, dark);
          }
        }
      });
    });
    // 형식 정보 자리 (내용은 마스크 확정 뒤)
    for (var f = 0; f < 9; f++) {
      if (!fixed[8][f]) setFixed(f, 8, false);
      if (!fixed[f][8]) setFixed(8, f, false);
    }
    for (var g = 0; g < 8; g++) {
      if (!fixed[8][size - 1 - g]) setFixed(size - 1 - g, 8, false);
      if (!fixed[size - 1 - g][8]) setFixed(8, size - 1 - g, false);
    }
    setFixed(8, size - 8, true);   // 검은 모듈

    // 버전 정보 (7 이상)
    if (version >= 7) {
      var vb = VERSION_INFO[version];
      for (var vi = 0; vi < 18; vi++) {
        var on = ((vb >> vi) & 1) === 1;
        var a2 = size - 11 + (vi % 3), b2 = Math.floor(vi / 3);
        setFixed(a2, b2, on);
        setFixed(b2, a2, on);
      }
    }

    // 데이터 배치 (오른쪽 아래에서 지그재그)
    var inc = -1, row = size - 1, bit = 7, idx = 0;
    for (var col = size - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (;;) {
        for (var c = 0; c < 2; c++) {
          var x2 = col - c;
          if (!fixed[row][x2]) {
            var dark2 = false;
            if (idx < data.length) dark2 = ((data[idx] >>> bit) & 1) === 1;
            if (maskBit(mask, row, x2)) dark2 = !dark2;
            mods[row][x2] = dark2;
            bit--;
            if (bit === -1) { idx++; bit = 7; }
          }
        }
        row += inc;
        if (row < 0 || row >= size) { row -= inc; inc = -inc; break; }
      }
    }

    // 형식 정보 배치
    var fbits = FORMAT_M[mask];
    for (var k = 0; k < 15; k++) {
      var m = ((fbits >> k) & 1) === 1;
      if (k < 6) mods[k][8] = m;
      else if (k < 8) mods[k + 1][8] = m;
      else mods[size - 15 + k][8] = m;
      if (k < 8) mods[8][size - k - 1] = m;
      else if (k < 9) mods[8][15 - k] = m;
      else mods[8][15 - k - 1] = m;
    }
    mods[size - 8][8] = true;
    return mods;
  }

  /* 벌점(마스크 선택) — 규칙 1·2·3·4 */
  function penalty(mods) {
    var size = mods.length, score = 0, y, x, run, dark = 0;
    for (y = 0; y < size; y++) {
      run = 1;
      for (x = 1; x < size; x++) {
        if (mods[y][x] === mods[y][x - 1]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (x = 0; x < size; x++) {
      run = 1;
      for (y = 1; y < size; y++) {
        if (mods[y][x] === mods[y - 1][x]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (y = 0; y < size - 1; y++) {
      for (x = 0; x < size - 1; x++) {
        var v = mods[y][x];
        if (v === mods[y][x + 1] && v === mods[y + 1][x] && v === mods[y + 1][x + 1]) score += 3;
      }
    }
    function hasPattern(get) {
      var n = 0, s = '';
      for (var i = 0; i < size; i++) s += get(i) ? '1' : '0';
      ['10111010000', '00001011101'].forEach(function (p) {
        var at = s.indexOf(p);
        while (at >= 0) { n++; at = s.indexOf(p, at + 1); }
      });
      return n;
    }
    for (y = 0; y < size; y++) score += 40 * hasPattern(function (i) { return mods[y][i]; });
    for (x = 0; x < size; x++) score += 40 * hasPattern(function (i) { return mods[i][x]; });
    for (y = 0; y < size; y++) for (x = 0; x < size; x++) if (mods[y][x]) dark++;
    var ratio = Math.abs((dark * 100) / (size * size) - 50);
    score += 10 * Math.floor(ratio / 5);
    return score;
  }

  function matrix(text, opts) {
    opts = opts || {};
    var bytes = utf8(text);
    var version = pickVersion(bytes.length);
    if (!version) throw new Error('QR_TOO_LONG');
    var data = interleave(codewords(bytes, version), version);
    var best = null, bestScore = Infinity;
    var masks = opts.mask == null ? [0, 1, 2, 3, 4, 5, 6, 7] : [opts.mask & 7];
    masks.forEach(function (mk) {
      var m = build(version, data, mk);
      var sc = penalty(m);
      if (sc < bestScore) { bestScore = sc; best = { mods: m, mask: mk, version: version, score: sc }; }
    });
    return best.mods;
  }

  function svg(text, opts) {
    opts = opts || {};
    var mods = matrix(text, opts);
    var n = mods.length;
    var quiet = opts.quiet == null ? 4 : opts.quiet;
    var dim = n + quiet * 2;
    var dark = opts.dark || '#07110d';
    var light = opts.light || '#ffffff';
    var path = '';
    for (var y = 0; y < n; y++) {
      for (var x = 0; x < n; x++) {
        if (!mods[y][x]) continue;
        path += 'M' + (x + quiet) + ' ' + (y + quiet) + 'h1v1h-1z';
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim + '" width="' + dim + '" height="' + dim +
      '" shape-rendering="crispEdges" role="img" aria-label="방 초대 QR 코드">' +
      '<rect x="0" y="0" width="' + dim + '" height="' + dim + '" fill="' + light + '"/>' +
      '<path d="' + path + '" fill="' + dark + '"/></svg>';
  }

  global.BaccQR = { matrix: matrix, svg: svg, version: function (t) { return pickVersion(utf8(t).length); } };
})(typeof globalThis !== 'undefined' ? globalThis : this);
