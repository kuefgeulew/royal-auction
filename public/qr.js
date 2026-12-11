/*
 * Minimal QR Code encoder (byte mode, error-correction level M, versions 1–10, up to ~210 bytes).
 * Written for Party Arena so the app needs no third-party libraries or internet.
 * Works in browsers (window.QR) and Node (module.exports) for testing.
 */
(function (root) {
  'use strict';
  // [ecCodewordsPerBlock, [blocks, dataCodewordsPerBlock], [blocks, dataCodewordsPerBlock]?] for level M
  var M_TABLE = [null,
    [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]],
    [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]]];
  var ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  var FORMAT_M = 0; // EC level M format bits

  function gfMul(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; }
    return z & 0xFF;
  }
  function rsDivisor(degree) {
    var r = []; for (var i = 0; i < degree; i++) r.push(0);
    r[degree - 1] = 1; var root = 1;
    for (i = 0; i < degree; i++) {
      for (var j = 0; j < r.length; j++) { r[j] = gfMul(r[j], root); if (j + 1 < r.length) r[j] ^= r[j + 1]; }
      root = gfMul(root, 0x02);
    }
    return r;
  }
  function rsRemainder(data, divisor) {
    var r = divisor.map(function () { return 0; });
    data.forEach(function (b) {
      var f = b ^ r.shift(); r.push(0);
      divisor.forEach(function (c, i) { r[i] ^= gfMul(c, f); });
    });
    return r;
  }
  function utf8(str) {
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(str));
    return Array.from(Buffer.from(str, 'utf8'));
  }
  function dataCapacity(v) { var t = M_TABLE[v]; var n = t[1][0] * t[1][1]; if (t[2]) n += t[2][0] * t[2][1]; return n; }

  function encode(text, forceMask) {
    var bytes = utf8(text), version = 0;
    for (var v = 1; v <= 10; v++) {
      var ccBits = v < 10 ? 8 : 16;
      if (4 + ccBits + bytes.length * 8 <= dataCapacity(v) * 8) { version = v; break; }
    }
    if (!version) throw new Error('Text too long for QR (max about 210 bytes)');
    var cap = dataCapacity(version), bits = [];
    function put(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    put(4, 4); put(bytes.length, version < 10 ? 8 : 16);
    bytes.forEach(function (b) { put(b, 8); });
    put(0, Math.min(4, cap * 8 - bits.length));
    put(0, (8 - bits.length % 8) % 8);
    var data = [];
    for (var i = 0; i < bits.length; i += 8) { var b = 0; for (var k = 0; k < 8; k++) b = (b << 1) | bits[i + k]; data.push(b); }
    for (var pad = 0xEC; data.length < cap; pad ^= 0xEC ^ 0x11) data.push(pad);

    // Split into blocks, add error correction, interleave.
    var t = M_TABLE[version], ecLen = t[0], blocks = [], pos = 0, div = rsDivisor(ecLen);
    [t[1], t[2]].forEach(function (g) {
      if (!g) return;
      for (var n = 0; n < g[0]; n++) { var d = data.slice(pos, pos + g[1]); pos += g[1]; blocks.push({ d: d, e: rsRemainder(d, div) }); }
    });
    var out = [], maxD = Math.max.apply(null, blocks.map(function (x) { return x.d.length; }));
    for (i = 0; i < maxD; i++) blocks.forEach(function (x) { if (i < x.d.length) out.push(x.d[i]); });
    for (i = 0; i < ecLen; i++) blocks.forEach(function (x) { out.push(x.e[i]); });

    var size = version * 4 + 17;
    var mods = [], fn = [];
    for (i = 0; i < size; i++) { mods.push(new Array(size).fill(false)); fn.push(new Array(size).fill(false)); }
    function setF(x, y, dark) { mods[y][x] = dark; fn[y][x] = true; }

    for (i = 0; i < size; i++) { setF(6, i, i % 2 === 0); setF(i, 6, i % 2 === 0); }
    [[3, 3], [size - 4, 3], [3, size - 4]].forEach(function (c) {
      for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) {
        var x = c[0] + dx, y = c[1] + dy, dist = Math.max(Math.abs(dx), Math.abs(dy));
        if (x >= 0 && x < size && y >= 0 && y < size) setF(x, y, dist !== 2 && dist !== 4);
      }
    });
    var al = ALIGN[version], last = al.length - 1;
    for (i = 0; i < al.length; i++) for (var j = 0; j < al.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (var dy2 = -2; dy2 <= 2; dy2++) for (var dx2 = -2; dx2 <= 2; dx2++) setF(al[i] + dx2, al[j] + dy2, Math.max(Math.abs(dx2), Math.abs(dy2)) !== 1);
    }
    function drawFormat(mask) {
      var d = (FORMAT_M << 3) | mask, rem = d;
      for (var q = 0; q < 10; q++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      var fb = ((d << 10) | rem) ^ 0x5412;
      var bit = function (n) { return ((fb >>> n) & 1) !== 0; };
      for (q = 0; q <= 5; q++) setF(8, q, bit(q));
      setF(8, 7, bit(6)); setF(8, 8, bit(7)); setF(7, 8, bit(8));
      for (q = 9; q < 15; q++) setF(14 - q, 8, bit(q));
      for (q = 0; q < 8; q++) setF(size - 1 - q, 8, bit(q));
      for (q = 8; q < 15; q++) setF(8, size - 15 + q, bit(q));
      setF(8, size - 8, true);
    }
    drawFormat(0);
    if (version >= 7) {
      var rem = version;
      for (i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
      var vb = (version << 12) | rem;
      for (i = 0; i < 18; i++) {
        var bt = ((vb >>> i) & 1) !== 0, a = size - 11 + (i % 3), bb = Math.floor(i / 3);
        setF(a, bb, bt); setF(bb, a, bt);
      }
    }
    // Place data bits in the zig-zag pattern.
    var idx = 0, total = out.length * 8;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) for (j = 0; j < 2; j++) {
        var x = right - j, up = ((right + 1) & 2) === 0, y = up ? size - 1 - vert : vert;
        if (!fn[y][x] && idx < total) { mods[y][x] = ((out[idx >>> 3] >>> (7 - (idx & 7))) & 1) !== 0; idx++; }
      }
    }
    function maskFn(m, x, y) {
      switch (m) {
        case 0: return (x + y) % 2 === 0; case 1: return y % 2 === 0; case 2: return x % 3 === 0; case 3: return (x + y) % 3 === 0;
        case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; case 5: return (x * y) % 2 + (x * y) % 3 === 0;
        case 6: return ((x * y) % 2 + (x * y) % 3) % 2 === 0; default: return ((x + y) % 2 + (x * y) % 3) % 2 === 0;
      }
    }
    function applyMask(m) { for (var y = 0; y < size; y++) for (var x = 0; x < size; x++) if (!fn[y][x] && maskFn(m, x, y)) mods[y][x] = !mods[y][x]; }
    function penalty() {
      var p = 0, y, x, run, dark = 0;
      var pat1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], pat2 = pat1.slice().reverse();
      function lineScore(get) {
        var s = 0, r = 1;
        for (var q = 1; q < size; q++) { if (get(q) === get(q - 1)) { r++; } else { if (r >= 5) s += r - 2; r = 1; } }
        if (r >= 5) s += r - 2;
        for (q = 0; q + 11 <= size; q++) {
          var m1 = true, m2 = true;
          for (var w = 0; w < 11; w++) { var val = get(q + w) ? 1 : 0; if (val !== pat1[w]) m1 = false; if (val !== pat2[w]) m2 = false; }
          if (m1) s += 40; if (m2) s += 40;
        }
        return s;
      }
      for (y = 0; y < size; y++) p += lineScore(function (q) { return mods[y][q]; });
      for (x = 0; x < size; x++) p += lineScore(function (q) { return mods[q][x]; });
      for (y = 0; y < size - 1; y++) for (x = 0; x < size - 1; x++) {
        var c = mods[y][x]; if (c === mods[y][x + 1] && c === mods[y + 1][x] && c === mods[y + 1][x + 1]) p += 3;
      }
      for (y = 0; y < size; y++) for (x = 0; x < size; x++) if (mods[y][x]) dark++;
      var tot = size * size;
      p += Math.floor(Math.abs(dark * 20 - tot * 10) / tot) * 10;
      return p;
    }
    var best = 0, bestP = Infinity;
    if (forceMask === undefined) {
      for (var mm = 0; mm < 8; mm++) {
        applyMask(mm); drawFormat(mm);
        var pen = penalty(); if (pen < bestP) { bestP = pen; best = mm; }
        applyMask(mm);
      }
    } else best = forceMask;
    applyMask(best); drawFormat(best);
    return { version: version, size: size, mask: best, modules: mods };
  }

  /** SVG markup for the code (border in modules). */
  function toSvg(text, border) {
    border = border === undefined ? 4 : border;
    var q = encode(text), n = q.size + border * 2, d = [];
    for (var y = 0; y < q.size; y++) for (var x = 0; x < q.size; x++) if (q.modules[y][x]) d.push('M' + (x + border) + ',' + (y + border) + 'h1v1h-1z');
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + n + ' ' + n + '" shape-rendering="crispEdges" role="img" aria-label="QR code">' +
      '<rect width="100%" height="100%" fill="#fff"/><path d="' + d.join('') + '" fill="#000"/></svg>';
  }

  var api = { encode: encode, toSvg: toSvg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.QR = api;
})(typeof window !== 'undefined' ? window : this);
