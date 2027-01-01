/* BPOcr – offline recognition of seven-segment displays (blood pressure monitors).
 * No API key, no network: pure canvas/JS image analysis.
 *
 *   BPOcr.recognize(imageData) -> {
 *     systolic, diastolic, pulse,        // numbers or null
 *     year, month, day, hour, minute,    // numbers or null (only if shown on the display)
 *     confidence: 'high'|'medium'|'low'|'none',
 *     digits: [{x0,y0,x1,y1,digit,number,margin}],  // for drawing boxes on the photo
 *     attempts: [...]                    // debug info per binarization attempt
 *   }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BPOcr = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SEG_NAMES = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  var DIGIT_SEGS = ['abcdef', 'bc', 'abged', 'abgcd', 'fgbc', 'afgcd', 'afgecd', 'abc', 'abcdefg', 'abcdfg'];
  // sampling windows (relative to the digit bounding box): [rx0, rx1, ry0, ry1]
  var REGIONS = {
    a: [0.24, 0.76, 0.00, 0.14],
    g: [0.24, 0.76, 0.43, 0.57],
    d: [0.24, 0.76, 0.86, 1.00],
    f: [0.00, 0.26, 0.15, 0.41],
    b: [0.74, 1.00, 0.15, 0.41],
    e: [0.00, 0.26, 0.59, 0.82],
    c: [0.74, 1.00, 0.59, 0.82]
  };

  function grayFromImageData(img) {
    var d = img.data, w = img.width, h = img.height;
    var g = new Uint8Array(w * h);
    for (var i = 0, j = 0; i < w * h; i++, j += 4) {
      g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    }
    return g;
  }

  function integral(g, w, h) {
    var I = new Float64Array((w + 1) * (h + 1));
    var W = w + 1;
    for (var y = 0; y < h; y++) {
      var rowSum = 0, base = (y + 1) * W, prev = y * W;
      for (var x = 0; x < w; x++) {
        rowSum += g[y * w + x];
        I[base + x + 1] = I[prev + x + 1] + rowSum;
      }
    }
    return I;
  }

  function adaptiveMask(g, w, h, r, C, polarity) {
    var I = integral(g, w, h), W = w + 1;
    var m = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) {
      var y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
      for (var x = 0; x < w; x++) {
        var x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
        var area = (x1 - x0 + 1) * (y1 - y0 + 1);
        var sum = I[(y1 + 1) * W + (x1 + 1)] - I[y0 * W + (x1 + 1)] - I[(y1 + 1) * W + x0] + I[y0 * W + x0];
        var mean = sum / area;
        var v = g[y * w + x];
        if (polarity === 'light' ? (v > mean + C) : (v < mean - C)) m[y * w + x] = 1;
      }
    }
    return m;
  }

  function otsuMask(g, w, h, polarity) {
    var hist = new Uint32Array(256), total = w * h;
    for (var i = 0; i < total; i++) hist[g[i]]++;
    var sum = 0;
    for (var t = 0; t < 256; t++) sum += t * hist[t];
    var sumB = 0, wB = 0, best = 0, thr = 128;
    for (var t2 = 0; t2 < 256; t2++) {
      wB += hist[t2];
      if (!wB) continue;
      var wF = total - wB;
      if (!wF) break;
      sumB += t2 * hist[t2];
      var mB = sumB / wB, mF = (sum - sumB) / wF;
      var between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = t2; }
    }
    var m = new Uint8Array(total);
    for (var k = 0; k < total; k++) {
      var v = g[k];
      if (polarity === 'light' ? v > thr : v <= thr) m[k] = 1;
    }
    return m;
  }

  function components(mask, w, h, minArea) {
    var seen = new Uint8Array(w * h), stack = new Int32Array(w * h);
    var comps = [];
    var maxBoxArea = 0.35 * w * h;
    for (var i = 0; i < w * h; i++) {
      if (!mask[i] || seen[i]) continue;
      var sp = 0;
      stack[sp++] = i; seen[i] = 1;
      var x0 = w, y0 = h, x1 = -1, y1 = -1, area = 0;
      while (sp > 0) {
        var p = stack[--sp];
        var py = (p / w) | 0, px = p - py * w;
        area++;
        if (px < x0) x0 = px; if (px > x1) x1 = px;
        if (py < y0) y0 = py; if (py > y1) y1 = py;
        for (var dy = -1; dy <= 1; dy++) {
          var ny = py + dy; if (ny < 0 || ny >= h) continue;
          for (var dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            var nx = px + dx; if (nx < 0 || nx >= w) continue;
            var q = ny * w + nx;
            if (mask[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
          }
        }
      }
      if (area >= minArea) {
        var bw = x1 - x0 + 1, bh = y1 - y0 + 1;
        if (bw * bh > maxBoxArea) continue;        // frame lines, background blobs
        comps.push({ x0: x0, y0: y0, x1: x1, y1: y1, w: bw, h: bh, area: area });
      }
    }
    return comps;
  }

  function clusterParts(comps, W, H) {
    var n = comps.length;
    var parent = new Int32Array(n);
    for (var i = 0; i < n; i++) parent[i] = i;
    function find(a) { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; }
    function union(a, b) { a = find(a); b = find(b); if (a !== b) parent[b] = a; }
    function isElongated(c) {
      var lo = Math.min(c.w, c.h), hi = Math.max(c.w, c.h);
      return hi >= 2.3 * lo;
    }

    for (var i2 = 0; i2 < n; i2++) {
      var ci = comps[i2], si = Math.max(ci.w, ci.h), ei = isElongated(ci);
      if (si > 0.25 * H) continue;
      if (si < 6) continue;
      for (var j = i2 + 1; j < n; j++) {
        var cj = comps[j], sj = Math.max(cj.w, cj.h), ej = isElongated(cj);
        if (sj > 0.25 * H || sj < 6) continue;
        if (si / sj > 2.4 || sj / si > 2.4) continue;
        var ti = Math.min(ci.w, ci.h), tj = Math.min(cj.w, cj.h);
        if (ti / tj > 3.2 || tj / ti > 3.2) continue;
        var gx = Math.max(0, Math.max(cj.x0 - ci.x1, ci.x0 - cj.x1) - 1);
        var gy = Math.max(0, Math.max(cj.y0 - ci.y1, ci.y0 - cj.y1) - 1);
        var gap = Math.max(gx, gy);
        // separate segments of one digit may sit a bit apart; whole digits must stay apart
        var tol;
        if (ei && ej) tol = 0.20;
        else if (ei || ej) tol = 0.10;
        else tol = 0.04;
        tol *= Math.max(si, sj);
        if (gap <= tol) union(i2, j);
      }
    }

    var map = new Map();
    for (var k = 0; k < n; k++) {
      var r = find(k);
      var grp = map.get(r);
      if (!grp) { grp = { x0: comps[k].x0, y0: comps[k].y0, x1: comps[k].x1, y1: comps[k].y1, area: 0, parts: 0 }; map.set(r, grp); }
      var c = comps[k];
      grp.x0 = Math.min(grp.x0, c.x0); grp.y0 = Math.min(grp.y0, c.y0);
      grp.x1 = Math.max(grp.x1, c.x1); grp.y1 = Math.max(grp.y1, c.y1);
      grp.area += c.area; grp.parts++;
    }
    return Array.from(map.values());
  }

  function tightBox(mask, W, H, x0, y0, x1, y1) {
    var minX = x1 + 1, maxX = x0 - 1, minY = y1 + 1, maxY = y0 - 1, count = 0;
    for (var y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++) {
      for (var x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) {
        if (mask[y * W + x]) {
          count++;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
    if (count === 0) return null;
    return { x0: minX, y0: minY, x1: maxX, y1: maxY, area: count };
  }

  // A group can contain several touching digits: split it with a vertical projection.
  function splitToBoxes(mask, W, H, grp) {
    var bw = grp.x1 - grp.x0 + 1, bh = grp.y1 - grp.y0 + 1;
    var aspect = bw / bh;
    if (aspect <= 1.05) {
      return [tightBox(mask, W, H, grp.x0, grp.y0, grp.x1, grp.y1)].filter(Boolean);
    }
    var k = Math.max(1, Math.round(bw / (0.68 * bh)));
    if (k < 2) k = 2;
    var col = new Int32Array(bw);
    for (var x = grp.x0; x <= grp.x1; x++) {
      var c = 0;
      for (var y = grp.y0; y <= grp.y1; y++) if (mask[y * W + x]) c++;
      col[x - grp.x0] = c;
    }
    var cuts = [0];
    for (var i = 1; i < k; i++) {
      var center = Math.round(bw * i / k);
      var lo = Math.max(1, center - Math.round(0.20 * bw));
      var hi = Math.min(bw - 2, center + Math.round(0.20 * bw));
      var bestX = lo, bestV = Infinity;
      for (var xx = lo; xx <= hi; xx++) {
        if (col[xx] < bestV) { bestV = col[xx]; bestX = xx; }
      }
      cuts.push(bestX);
    }
    cuts.push(bw);
    var boxes = [];
    for (var j = 0; j < k; j++) {
      var bx = tightBox(mask, W, H, grp.x0 + cuts[j], grp.y0, grp.x0 + cuts[j + 1] - 1, grp.y1);
      if (bx) boxes.push(bx);
    }
    return boxes;
  }

  function classifyBox(mask, W, H, box, debug) {
    var bw = box.x1 - box.x0 + 1, bh = box.y1 - box.y0 + 1;
    var aspect = bw / bh;
    var fill = box.area / (bw * bh);
    function rej(r){ return null; }
    if (bh < Math.max(12, 0.012 * H) || bh > 0.5 * H) return rej({why:'size'});
    if (aspect > 1.05 || aspect < 0.04) return rej({why:'aspect'});
    // a cleanly drawn "1" is a solid bar and fills its box completely
    var solidOne = aspect >= 0.08 && aspect < 0.34;
    if (fill < 0.08 || (fill > 0.88 && !solidOne)) return rej({why:'fill'});

    // narrow, densely inked tall box -> "1"
    if (aspect < 0.34) {
      if (fill >= 0.30) return { digit: 1, margin: 0.3, onFrac: fill, offFrac: 0, narrow: true };
      return rej({why:'narrow'});
    }

    function occAtSlope(slope) {
      var occ = {};
      for (var s = 0; s < SEG_NAMES.length; s++) {
        var name = SEG_NAMES[s], R = REGIONS[name];
        var total = 0, on = 0;
        var ry0 = R[2], ry1 = R[3], rx0 = R[0], rx1 = R[1];
        var stepsY = Math.max(4, Math.round(bh * (ry1 - ry0) / 2));
        var stepsX = Math.max(4, Math.round(bw * (rx1 - rx0) / 2));
        for (var iy = 0; iy < stepsY; iy++) {
          var ry = ry0 + (ry1 - ry0) * (iy + 0.5) / stepsY;
          var shift = slope * bh * (0.5 - ry);
          for (var ix = 0; ix < stepsX; ix++) {
            var rx = rx0 + (rx1 - rx0) * (ix + 0.5) / stepsX;
            var px = Math.round(box.x0 + rx * bw + shift);
            var py = Math.round(box.y0 + ry * bh);
            if (px < 0 || px >= W || py < 0 || py >= H) continue;
            total++;
            if (mask[py * W + px]) on++;
          }
        }
        occ[name] = total ? on / total : 0;
      }
      return occ;
    }

    function bestPattern(occ) {
      var bestCost = 99, secondCost = 99, bestDigit = -1, bestOn = 0, bestOff = 0;
      for (var d = 0; d <= 9; d++) {
        var segs = DIGIT_SEGS[d];
        var onSum = 0, onCnt = 0, offSum = 0, offCnt = 0, costSum = 0;
        for (var q = 0; q < SEG_NAMES.length; q++) {
          var sn = SEG_NAMES[q], o = occ[sn];
          if (segs.indexOf(sn) >= 0) { onSum += o; onCnt++; costSum += (1 - o); }
          else { offSum += o; offCnt++; costSum += o; }
        }
        var cost = costSum / SEG_NAMES.length;
        if (cost < bestCost) {
          secondCost = bestCost; bestCost = cost; bestDigit = d;
          bestOn = onCnt ? onSum / onCnt : 0; bestOff = offCnt ? offSum / offCnt : 0;
        } else if (cost < secondCost) secondCost = cost;
      }
      return { digit: bestDigit, cost: bestCost, margin: secondCost - bestCost, onFrac: bestOn, offFrac: bestOff };
    }

    // Try several shear corrections (italic LCDs) and keep the best match.
    var slopes = [0, -0.06, 0.06, -0.12, 0.12, -0.2, 0.2];
    var bestP = null, occ = null;
    for (var si = 0; si < slopes.length; si++) {
      var occTry = occAtSlope(slopes[si]);
      var p = bestPattern(occTry);
      if (si > 0) p.cost += 0.002 * si;
      if (!bestP || p.cost < bestP.cost) { bestP = p; occ = occTry; }
      if (p.cost <= 0.12 && si === 0) break;
    }
    var bestDigit = bestP.digit, margin = bestP.margin, bestOn = bestP.onFrac, bestOff = bestP.offFrac;
    if (bestP.cost > 0.38 || margin < 0.06) return rej({digit:bestDigit, margin:margin, onFrac:bestOn, offFrac:bestOff, occ:occ});
    return { digit: bestDigit, margin: margin, onFrac: bestOn, offFrac: bestOff };
  }

  function analyzeMask(mask, W, H) {
    var minArea = Math.max(18, Math.round(W * H / 160000));
    var comps = components(mask, W, H, minArea);
    var groups = clusterParts(comps, W, H);
    var boxes = [];
    for (var i = 0; i < groups.length; i++) {
      var bs = splitToBoxes(mask, W, H, groups[i]);
      for (var b = 0; b < bs.length; b++) boxes.push(bs[b]);
    }

    // merge vertically stacked halves of one digit (e.g. a "0" split into top and bottom half)
    boxes.sort(function (a, b) { return a.y0 - b.y0; });
    var mergedFlags = new Array(boxes.length).fill(false);
    var extraBoxes = [];
    for (var p = 0; p < boxes.length; p++) {
      if (mergedFlags[p]) continue;
      var A = boxes[p];
      for (var q = 0; q < boxes.length; q++) {
        if (q === p || mergedFlags[q]) continue;
        var B = boxes[q];
        if (B.y0 <= A.y0) continue;
        var wA = A.x1 - A.x0 + 1, hA = A.y1 - A.y0 + 1;
        var wB = B.x1 - B.x0 + 1, hB = B.y1 - B.y0 + 1;
        var overlap = Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0) + 1;
        if (overlap < 0.75 * Math.min(wA, wB)) continue;
        if (Math.abs(wA - wB) > 0.4 * Math.max(wA, wB)) continue;
        var gapY = B.y0 - A.y1 - 1;
        if (gapY > 0.14 * Math.max(hA, hB) + 2) continue;
        var hr = Math.max(hA, hB) / Math.min(hA, hB);
        if (hr > 1.4) continue;
        var combW = Math.max(A.x1, B.x1) - Math.min(A.x0, B.x0) + 1;
        var combH = B.y1 - A.y0 + 1;
        var aspect = combW / combH;
        if (aspect < 0.36 || aspect > 1.05) continue;
        var comb = tightBox(mask, W, H, Math.min(A.x0, B.x0), A.y0, Math.max(A.x1, B.x1), B.y1);
        if (!comb) continue;
        var cA = classifyBox(mask, W, H, A), cB = classifyBox(mask, W, H, B), cC = classifyBox(mask, W, H, comb);
        if (cC && (!cA || !cB)) {
          mergedFlags[p] = mergedFlags[q] = true;
          extraBoxes.push(comb);
          break;
        }
      }
    }
    for (var e = 0; e < extraBoxes.length; e++) boxes.push(extraBoxes[e]);

    var digits = [];
    for (var bi = 0; bi < boxes.length; bi++) {
      if (mergedFlags[bi]) continue;
      var box = boxes[bi];
      var c = classifyBox(mask, W, H, box);
      if (!c) continue;
      var bw = box.x1 - box.x0 + 1, bh = box.y1 - box.y0 + 1;
      var cx = box.x0 + bw / 2, cy = box.y0 + bh / 2;
      // a "1" is drawn on the right column of its digit cell -> shift to the cell centre
      var cellCx = cx - ((c.digit === 1 && bw < 0.42 * bh) ? 0.20 * bh : 0);
      digits.push({
        x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1,
        w: bw, h: bh,
        cx: cx, cy: cy, cellCx: cellCx,
        digit: c.digit, margin: c.margin, score: c.onFrac - c.offFrac
      });
    }

    // ---- group digits into rows
    digits.sort(function (a, b) { return a.cy - b.cy; });
    var rows = [];
    for (var di = 0; di < digits.length; di++) {
      var d = digits[di], placed = false;
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r];
        if (Math.abs(d.cy - row.cy) <= 0.42 * Math.max(d.h, row.h) &&
            Math.abs(d.h - row.h) / Math.max(d.h, row.h) <= 0.45) {
          row.items.push(d);
          row.cy = (row.cy * (row.items.length - 1) + d.cy) / row.items.length;
          row.h = Math.max(row.h, d.h);
          placed = true; break;
        }
      }
      if (!placed) rows.push({ cy: d.cy, h: d.h, items: [d] });
    }
    rows.sort(function (a, b) { return a.cy - b.cy; });

    // ---- split rows into numbers
    var numbers = [];
    var rowsWithNumbers = [];
    rows.forEach(function (row, ri) {
      row.items.sort(function (a, b) { return a.cx - b.cx; });
      var cur = null, rowNums = [];
      row.items.forEach(function (it) {
        if (cur) {
          // digits of one number sit close together (centre-to-centre ~ 0.7 x digit height)
          var dx = it.cellCx - cur.lastCx;
          var refH = Math.max(cur.h, it.h);
          if (dx <= 0.86 * refH && Math.abs(cur.h - it.h) / refH <= 0.30) {
            cur.digits.push(it); cur.x1 = Math.max(cur.x1, it.x1);
            cur.y0 = Math.min(cur.y0, it.y0); cur.y1 = Math.max(cur.y1, it.y1);
            cur.h = Math.max(cur.h, it.h);
            cur.lastCx = it.cellCx;
            return;
          }
        }
        cur = { digits: [it], x0: it.x0, x1: it.x1, y0: it.y0, y1: it.y1, h: it.h, cy: it.cy, cx: it.cx, lastCx: it.cellCx, row: ri };
        rowNums.push(cur);
      });
      rowNums.forEach(function (num) {
        num.str = num.digits.map(function (d) { return d.digit; }).join('');
        num.value = parseInt(num.str, 10);
        num.margin = Math.min.apply(null, num.digits.map(function (d) { return d.margin; }));
        numbers.push(num);
      });
      if (rowNums.length) rowsWithNumbers.push({ row: row, nums: rowNums });
    });

    // ---- pick systolic / diastolic / pulse
    var best = null;
    for (var a = 0; a < numbers.length; a++) {
      var s = numbers[a];
      if (s.value < 60 || s.value > 300) continue;
      for (var b = 0; b < numbers.length; b++) {
        if (b === a) continue;
        var dia = numbers[b];
        if (dia.value < 30 || dia.value > 200 || dia.value >= s.value) continue;
        if (s.value - dia.value < 5 || s.value - dia.value > 180) continue;
        if (dia.h < 0.55 * s.h || dia.h > 1.12 * s.h) continue;
        if (dia.cy < s.cy - 0.3 * s.h) continue;
        if (Math.abs(dia.cy - s.cy) <= 0.3 * s.h && dia.x0 <= s.x1) continue;
        for (var c = 0; c < numbers.length; c++) {
          if (c === a || c === b) continue;
          var p = numbers[c];
          if (p.value < 25 || p.value > 220) continue;
          if (p.h < 0.35 * s.h || p.h > 1.05 * s.h) continue;
          if (p.cy < dia.cy - 0.3 * dia.h) continue;
          if (Math.abs(p.cy - dia.cy) <= 0.3 * dia.h && p.x0 <= dia.x1) continue;
          var pen = 0;
          pen += 100 * Math.abs(s.h - dia.h) / Math.max(s.h, dia.h);
          pen += 60 * Math.max(0, p.h / s.h - 1.05);
          pen += 40 * Math.abs(p.h - s.h) / Math.max(p.h, s.h);
          pen += (dia.cy - s.cy) / Math.max(s.h, 1) * 2;
          pen += (p.cy - dia.cy) / Math.max(s.h, 1) * 2;
          if (s.digits.length < 2) pen += 80;
          if (dia.digits.length < 2) pen += 80;
          if (p.digits.length < 2) pen += 40;
          pen -= 10 * (s.h / H);
          pen -= 20 * Math.min(s.margin, dia.margin, p.margin);
          if (!best || pen < best.pen) {
            best = { pen: pen, s: s, dia: dia, p: p };
          }
        }
      }
    }

    var result = { systolic: null, diastolic: null, pulse: null, year: null, month: null, day: null, hour: null, minute: null };
    if (best) {
      result.systolic = best.s.value; result.diastolic = best.dia.value; result.pulse = best.p.value;
      best.s.digits.forEach(function (d) { d.used = true; d.number = 'sys'; });
      best.dia.digits.forEach(function (d) { d.used = true; d.number = 'dia'; });
      best.p.digits.forEach(function (d) { d.used = true; d.number = 'pulse'; });
    }

    // ---- date / time from remaining rows (only when blood pressure values were found)
    var mainH = best ? Math.max(best.s.h, best.dia.h) : 0;
    var restRows = rowsWithNumbers.filter(function (rw) {
      return rw.nums.some(function (n) { return !n.digits[0].used; });
    });
    var foundDate = null, foundTime = null;
    if (best) restRows.forEach(function (rw) {
      var nums = rw.nums.filter(function (n) { return !n.digits[0].used; });
      var vals = nums.map(function (n) { return n.value; });
      var strs = nums.map(function (n) { return n.str; });
      var smallRow = !mainH || (rw.row.h <= 0.85 * mainH && rw.row.h >= 0.26 * mainH);
      if (mainH && rw.row.h < 0.26 * mainH) return;

      if (!foundDate && vals.length === 5 && vals[0] >= 1990 && vals[0] <= 2099 &&
          vals[1] >= 1 && vals[1] <= 12 && vals[2] >= 1 && vals[2] <= 31 &&
          vals[3] >= 0 && vals[3] <= 23 && vals[4] >= 0 && vals[4] <= 59) {
        foundDate = { year: vals[0], month: vals[1], day: vals[2] };
        foundTime = { hour: vals[3], minute: vals[4] };
        return;
      }
      if (!foundDate && vals.length === 3 && vals[0] >= 1990 && vals[0] <= 2099 &&
          vals[1] >= 1 && vals[1] <= 12 && vals[2] >= 1 && vals[2] <= 31) {
        foundDate = { year: vals[0], month: vals[1], day: vals[2] };
        return;
      }
      if (smallRow && !foundDate && vals.length === 4 &&
          vals[0] >= 1 && vals[0] <= 31 && vals[1] >= 1 && vals[1] <= 12 &&
          vals[2] >= 0 && vals[2] <= 23 && vals[3] >= 0 && vals[3] <= 59) {
        foundDate = { year: null, month: vals[1], day: vals[0] };
        foundTime = { hour: vals[2], minute: vals[3] };
        return;
      }
      if (smallRow && !foundTime && vals.length === 2 &&
          strs[0].length <= 2 && strs[1].length === 2 &&
          vals[0] >= 0 && vals[0] <= 23 && vals[1] >= 0 && vals[1] <= 59) {
        foundTime = { hour: vals[0], minute: vals[1] };
      }
    });
    if (foundDate) { result.year = foundDate.year; result.month = foundDate.month; result.day = foundDate.day; }
    if (foundTime) { result.hour = foundTime.hour; result.minute = foundTime.minute; }

    // ---- confidence
    var conf = 'none';
    if (best) {
      var m = Math.min(best.s.margin, best.dia.margin, best.p.margin);
      conf = m >= 0.15 ? 'high' : (m >= 0.09 ? 'medium' : 'low');
      if (best.s.digits.length < 2 || best.dia.digits.length < 2) conf = conf === 'high' ? 'medium' : conf;
    }

    return { result: result, confidence: conf, digits: digits, numbers: numbers, rows: rowsWithNumbers };
  }


  /* ---- enhanced path for low-contrast / reflective LCD photos ---- */
  function integralF(arr, w, h) {
    var I = new Float64Array((w + 1) * (h + 1)), W = w + 1;
    for (var y = 0; y < h; y++) {
      var rowSum = 0, base = (y + 1) * W, prev = y * W;
      for (var x = 0; x < w; x++) { rowSum += arr[y * w + x]; I[base + x + 1] = I[prev + x + 1] + rowSum; }
    }
    return I;
  }
  function boxMean(arr, I, w, h, r) {
    var out = new Float32Array(w * h), W = w + 1;
    for (var y = 0; y < h; y++) {
      var y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
      for (var x = 0; x < w; x++) {
        var x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
        var area = (x1 - x0 + 1) * (y1 - y0 + 1);
        out[y * w + x] = (I[(y1 + 1) * W + (x1 + 1)] - I[y0 * W + (x1 + 1)] - I[(y1 + 1) * W + x0] + I[y0 * W + x0]) / area;
      }
    }
    return out;
  }
  function sauvolaMask(g, w, h, r, k) {
    var sq = new Float32Array(w * h);
    for (var i = 0; i < w * h; i++) sq[i] = g[i] * g[i];
    var mean = boxMean(g, integralF(g, w, h), w, h, r);
    var mean2 = boxMean(sq, integralF(sq, w, h), w, h, r);
    var m = new Uint8Array(w * h);
    for (var j = 0; j < w * h; j++) {
      var sd = Math.sqrt(Math.max(mean2[j] - mean[j] * mean[j], 0));
      var T = mean[j] * (1 + k * (sd / 128 - 1));
      m[j] = g[j] < T ? 1 : 0;
    }
    return m;
  }
  // Sliding window over rows, then columns. hit(count, size) decides the output pixel.
  function slideMask(m, w, h, r, hit) {
    var t = new Uint8Array(w * h), o = new Uint8Array(w * h), x, y, n, size;
    for (y = 0; y < h; y++) {
      var row = y * w;
      n = 0;
      for (x = 0; x < Math.min(r, w); x++) n += m[row + x];
      for (x = 0; x < w; x++) {
        if (x + r < w) n += m[row + x + r];
        if (x - r - 1 >= 0) n -= m[row + x - r - 1];
        size = Math.min(w - 1, x + r) - Math.max(0, x - r) + 1;
        t[row + x] = hit(n, size) ? 1 : 0;
      }
    }
    var cols = new Int32Array(w);
    for (y = 0; y < Math.min(r, h); y++) for (x = 0; x < w; x++) cols[x] += t[y * w + x];
    for (y = 0; y < h; y++) {
      size = Math.min(h - 1, y + r) - Math.max(0, y - r) + 1;
      var add = y + r < h ? (y + r) * w : -1, sub = y - r - 1 >= 0 ? (y - r - 1) * w : -1;
      for (x = 0; x < w; x++) {
        if (add >= 0) cols[x] += t[add + x];
        if (sub >= 0) cols[x] -= t[sub + x];
        o[y * w + x] = hit(cols[x], size) ? 1 : 0;
      }
    }
    return o;
  }
  function dilateMask(m, w, h, r) { return slideMask(m, w, h, r, function (n) { return n > 0; }); }
  function erodeMask(m, w, h, r) { return slideMask(m, w, h, r, function (n, size) { return n === size; }); }
  function closeMask(m, w, h, r) { return r > 0 ? erodeMask(dilateMask(m, w, h, r), w, h, r) : m; }

  function classifyBox2(mask, W, H, box) {
    var bw = box.x1 - box.x0 + 1, bh = box.y1 - box.y0 + 1;
    var aspect = bw / bh;
    var fill = box.area / (bw * bh);
    function rej(r){ return null; }
    if (bh < Math.max(12, 0.012 * H) || bh > 0.5 * H) return rej({why:'size'});
    if (aspect > 1.05 || aspect < 0.04) return rej({why:'aspect'});
    // a cleanly drawn "1" is a solid bar and fills its box completely
    var solidOne = aspect >= 0.08 && aspect < 0.34;
    if (fill < 0.08 || (fill > 0.88 && !solidOne)) return rej({why:'fill'});

    // narrow, densely inked tall box -> "1"
    if (aspect < 0.40) {
      if (fill >= 0.30) return { digit: 1, margin: 0.3, cost: 0.04, onFrac: fill, offFrac: 0, narrow: true };
      return rej({why:'narrow'});
    }

    function occAtSlope(slope) {
      var occ = {};
      for (var s = 0; s < SEG_NAMES.length; s++) {
        var name = SEG_NAMES[s], R = REGIONS[name];
        var total = 0, on = 0;
        var ry0 = R[2], ry1 = R[3], rx0 = R[0], rx1 = R[1];
        var stepsY = Math.max(4, Math.round(bh * (ry1 - ry0) / 2));
        var stepsX = Math.max(4, Math.round(bw * (rx1 - rx0) / 2));
        for (var iy = 0; iy < stepsY; iy++) {
          var ry = ry0 + (ry1 - ry0) * (iy + 0.5) / stepsY;
          var shift = slope * bh * (0.5 - ry);
          for (var ix = 0; ix < stepsX; ix++) {
            var rx = rx0 + (rx1 - rx0) * (ix + 0.5) / stepsX;
            var px = Math.round(box.x0 + rx * bw + shift);
            var py = Math.round(box.y0 + ry * bh);
            if (px < 0 || px >= W || py < 0 || py >= H) continue;
            total++;
            if (mask[py * W + px]) on++;
          }
        }
        occ[name] = total ? on / total : 0;
      }
      return occ;
    }

    function bestPattern(occ) {
      var bestCost = 99, secondCost = 99, bestDigit = -1, bestOn = 0, bestOff = 0;
      var occN = {};
      for (var qn = 0; qn < SEG_NAMES.length; qn++) {
        var on0 = occ[SEG_NAMES[qn]];
        var v0 = (on0 - 0.15) / 0.40;
        occN[SEG_NAMES[qn]] = v0 < 0 ? 0 : (v0 > 1 ? 1 : v0);
      }
      for (var d = 0; d <= 9; d++) {
        var segs = DIGIT_SEGS[d];
        var onSum = 0, onCnt = 0, offSum = 0, offCnt = 0, costSum = 0;
        for (var q = 0; q < SEG_NAMES.length; q++) {
          var sn = SEG_NAMES[q], o = occN[sn];
          if (segs.indexOf(sn) >= 0) { onSum += o; onCnt++; costSum += (1 - o); }
          else { offSum += o; offCnt++; costSum += o; }
        }
        var cost = costSum / SEG_NAMES.length;
        if (cost < bestCost) {
          secondCost = bestCost; bestCost = cost; bestDigit = d;
          bestOn = onCnt ? onSum / onCnt : 0; bestOff = offCnt ? offSum / offCnt : 0;
        } else if (cost < secondCost) secondCost = cost;
      }
      return { digit: bestDigit, cost: bestCost, margin: secondCost - bestCost, onFrac: bestOn, offFrac: bestOff };
    }

    // Try several shear corrections (italic LCDs) and keep the best match.
    var slopes = [0, -0.06, 0.06, -0.12, 0.12, -0.2, 0.2];
    var bestP = null, occ = null;
    for (var si = 0; si < slopes.length; si++) {
      var occTry = occAtSlope(slopes[si]);
      var p = bestPattern(occTry);
      if (si > 0) p.cost += 0.002 * si;
      if (!bestP || p.cost < bestP.cost) { bestP = p; occ = occTry; }
      if (p.cost <= 0.12 && si === 0) break;
    }
    var bestDigit = bestP.digit, margin = bestP.margin, bestOn = bestP.onFrac, bestOff = bestP.offFrac;
    if (bestP.cost > 0.38 || margin < 0.06) return rej({digit:bestDigit, margin:margin, onFrac:bestOn, offFrac:bestOff, occ:occ});
    return { digit: bestDigit, margin: margin, cost: bestP.cost, onFrac: bestOn, offFrac: bestOff };
  }

  function analyzeMask2(mask, W, H) {
    var minArea = Math.max(18, Math.round(W * H / 160000));
    var comps = components(mask, W, H, minArea);
    var groups = clusterParts(comps, W, H);
    var boxes = [];
    for (var i = 0; i < groups.length; i++) {
      var bs = splitToBoxes(mask, W, H, groups[i]);
      for (var b = 0; b < bs.length; b++) boxes.push(bs[b]);
    }

    // merge fragments of one digit (vertically stacked halves, side-by-side halves)
    function tryMerge(A, B) {
      var wA = A.x1 - A.x0 + 1, hA = A.y1 - A.y0 + 1;
      var wB = B.x1 - B.x0 + 1, hB = B.y1 - B.y0 + 1;
      var overlapX = Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0) + 1;
      var overlapY = Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0) + 1;
      var vertical = B.y0 >= A.y0;   // stacked
      var gapX = Math.max(0, Math.max(A.x0 - B.x1, B.x0 - A.x1) - 1);
      var gapY = Math.max(0, Math.max(A.y0 - B.y1, B.y0 - A.y1) - 1);
      var comb, ok = false;
      if (overlapX >= 0.5 * Math.min(wA, wB) && gapY <= 0.2 * Math.max(hA, hB) + 2 &&
          Math.abs(wA - wB) <= 0.55 * Math.max(wA, wB) &&
          Math.max(hA, hB) / Math.min(hA, hB) <= 1.6) {
        var combWv = Math.max(A.x1, B.x1) - Math.min(A.x0, B.x0) + 1;
        var combHv = Math.max(A.y1, B.y1) - Math.min(A.y0, B.y0) + 1;
        var aspV = combWv / combHv;
        if (aspV >= 0.2 && aspV <= 1.05 && combHv <= 2.5 * Math.max(hA, hB)) ok = true;
      }
      if (!ok && overlapY >= 0.55 * Math.min(hA, hB) && gapX <= 0.18 * Math.max(hA, hB) + 2 &&
          Math.abs(hA - hB) <= 0.35 * Math.max(hA, hB)) {
        var combWx = Math.max(A.x1, B.x1) - Math.min(A.x0, B.x0) + 1;
        var combHx = Math.max(A.y1, B.y1) - Math.min(A.y0, B.y0) + 1;
        var aspX = combWx / combHx;
        if (aspX >= 0.35 && aspX <= 1.05) ok = true;
      }
      if (!ok) return null;
      comb = tightBox(mask, W, H, Math.min(A.x0, B.x0), Math.min(A.y0, B.y0), Math.max(A.x1, B.x1), Math.max(A.y1, B.y1));
      if (!comb) return null;
      var cA = classifyBox2(mask, W, H, A), cB = classifyBox2(mask, W, H, B), cC = classifyBox2(mask, W, H, comb);
      if (!cC) return null;
      var costA = cA && cA.cost !== undefined ? cA.cost : 9;
      var costB = cB && cB.cost !== undefined ? cB.cost : 9;
      if (cA && cB && cC.cost > Math.min(costA, costB) - 0.02) return null;
      return comb;
    }
    var mergedFlags = new Array(boxes.length).fill(false);
    for (var pass = 0; pass < 3; pass++) {
      var changed = false;
      var extraBoxes = [];
      for (var p2 = 0; p2 < boxes.length; p2++) {
        if (mergedFlags[p2]) continue;
        var A2 = boxes[p2];
        for (var q2 = 0; q2 < boxes.length; q2++) {
          if (q2 === p2 || mergedFlags[q2]) continue;
          var B2 = boxes[q2];
          var comb2 = tryMerge(A2, B2);
          if (comb2) {
            mergedFlags[p2] = mergedFlags[q2] = true;
            extraBoxes.push(comb2);
            changed = true;
            break;
          }
        }
      }
      for (var e2 = 0; e2 < extraBoxes.length; e2++) boxes.push(extraBoxes[e2]);
      mergedFlags = mergedFlags.concat(new Array(extraBoxes.length).fill(false));
      if (!changed) break;
    }

    // absorb nearby fragments into one digit (e.g. a "0" broken into corner pieces)
    (function () {
      var n0 = boxes.length;
      for (var i0 = 0; i0 < n0; i0++) {
        if (mergedFlags[i0]) continue;
        var A = boxes[i0];
        var wA = A.x1 - A.x0 + 1, hA = A.y1 - A.y0 + 1;
        if (wA / hA > 0.62) continue;
        var group = [i0], ux0 = A.x0, uy0 = A.y0, ux1 = A.x1, uy1 = A.y1;
        for (var j0 = 0; j0 < n0; j0++) {
          if (j0 === i0 || mergedFlags[j0]) continue;
          var B = boxes[j0];
          var wB = B.x1 - B.x0 + 1, hB = B.y1 - B.y0 + 1;
          var D = 0.20 * Math.max(hA, hB);
          var gx = Math.max(0, Math.max(A.x0 - B.x1, B.x0 - A.x1));
          var gy = Math.max(0, Math.max(A.y0 - B.y1, B.y0 - A.y1));
          if (Math.max(gx, gy) > D) continue;
          var nx0 = Math.min(ux0, B.x0), ny0 = Math.min(uy0, B.y0), nx1 = Math.max(ux1, B.x1), ny1 = Math.max(uy1, B.y1);
          var nw = nx1 - nx0 + 1, nh = ny1 - ny0 + 1;
          if (nw / nh > 1.05 || nw / nh < 0.2) continue;
          if (nh > 1.35 * Math.max(hA, hB)) continue;
          ux0 = nx0; uy0 = ny0; ux1 = nx1; uy1 = ny1;
          group.push(j0);
        }
        if (group.length < 2) continue;
        var comb = tightBox(mask, W, H, ux0, uy0, ux1, uy1);
        if (!comb) continue;
        var cC = classifyBox2(mask, W, H, comb);
        if (!cC) continue;
        var minCost = 9, anyValid = false;
        for (var g = 0; g < group.length; g++) {
          var ci = classifyBox2(mask, W, H, boxes[group[g]]);
          if (ci) { anyValid = true; if (ci.cost !== undefined && ci.cost < minCost) minCost = ci.cost; }
        }
        if (anyValid && cC.cost > minCost - 0.02) continue;
        for (var g2 = 0; g2 < group.length; g2++) mergedFlags[group[g2]] = true;
        boxes.push(comb);
        mergedFlags.push(false);
        n0 = boxes.length;
      }
    })();

    var digits = [];
    for (var bi = 0; bi < boxes.length; bi++) {
      if (mergedFlags[bi]) continue;
      var box = boxes[bi];
      var c = classifyBox2(mask, W, H, box);
      if (!c) continue;
      var bw = box.x1 - box.x0 + 1, bh = box.y1 - box.y0 + 1;
      var cx = box.x0 + bw / 2, cy = box.y0 + bh / 2;
      // a "1" is drawn on the right column of its digit cell -> shift to the cell centre
      var cellCx = cx - ((c.digit === 1 && bw < 0.42 * bh) ? 0.20 * bh : 0);
      digits.push({
        x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1,
        w: bw, h: bh,
        cx: cx, cy: cy, cellCx: cellCx,
        digit: c.digit, margin: c.margin, score: c.onFrac - c.offFrac
      });
    }

    // ---- group digits into rows
    digits.sort(function (a, b) { return a.cy - b.cy; });
    var rows = [];
    for (var di = 0; di < digits.length; di++) {
      var d = digits[di], placed = false;
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r];
        if (Math.abs(d.cy - row.cy) <= 0.42 * Math.max(d.h, row.h) &&
            Math.abs(d.h - row.h) / Math.max(d.h, row.h) <= 0.45) {
          row.items.push(d);
          row.cy = (row.cy * (row.items.length - 1) + d.cy) / row.items.length;
          row.h = Math.max(row.h, d.h);
          placed = true; break;
        }
      }
      if (!placed) rows.push({ cy: d.cy, h: d.h, items: [d] });
    }
    rows.sort(function (a, b) { return a.cy - b.cy; });

    // ---- split rows into numbers
    var numbers = [];
    var rowsWithNumbers = [];
    rows.forEach(function (row, ri) {
      row.items.sort(function (a, b) { return a.cx - b.cx; });
      var cur = null, rowNums = [];
      row.items.forEach(function (it) {
        if (cur) {
          // digits of one number sit close together: small gap between the boxes
          var gapX = Math.max(0, it.x0 - cur.x1);
          var dxC = it.cellCx - cur.lastCx;
          var refH = Math.max(cur.h, it.h);
          if ((gapX <= 0.35 * refH || dxC <= 0.86 * refH) && Math.abs(cur.h - it.h) / refH <= 0.30) {
            cur.digits.push(it); cur.x1 = Math.max(cur.x1, it.x1);
            cur.y0 = Math.min(cur.y0, it.y0); cur.y1 = Math.max(cur.y1, it.y1);
            cur.h = Math.max(cur.h, it.h);
            cur.lastCx = it.cellCx;
            return;
          }
        }
        cur = { digits: [it], x0: it.x0, x1: it.x1, y0: it.y0, y1: it.y1, h: it.h, cy: it.cy, cx: it.cx, lastCx: it.cellCx, row: ri };
        rowNums.push(cur);
      });
      rowNums.forEach(function (num) {
        num.str = num.digits.map(function (d) { return d.digit; }).join('');
        num.value = /^[0-9]+$/.test(num.str) ? parseInt(num.str, 10) : NaN;
        num.margin = Math.min.apply(null, num.digits.map(function (d) { return d.margin; }));
        numbers.push(num);
      });
      if (rowNums.length) rowsWithNumbers.push({ row: row, nums: rowNums });
    });

    // ---- pick systolic / diastolic / pulse
    var best = null;
    for (var a = 0; a < numbers.length; a++) {
      var s = numbers[a];
      if (!(s.value >= 60 && s.value <= 300)) continue;
      for (var b = 0; b < numbers.length; b++) {
        if (b === a) continue;
        var dia = numbers[b];
        if (!(dia.value >= 30 && dia.value <= 200) || dia.value >= s.value) continue;
        if (s.value - dia.value < 5 || s.value - dia.value > 180) continue;
        if (dia.h < 0.55 * s.h || dia.h > 1.12 * s.h) continue;
        if (dia.cy < s.cy - 0.3 * s.h) continue;
        if (Math.abs(dia.cy - s.cy) <= 0.3 * s.h && dia.x0 <= s.x1) continue;
        for (var c = 0; c < numbers.length; c++) {
          if (c === a || c === b) continue;
          var p = numbers[c];
          if (!(p.value >= 25 && p.value <= 220)) continue;
          if (p.h < 0.35 * s.h || p.h > 1.05 * s.h) continue;
          if (p.cy < dia.cy - 0.3 * dia.h) continue;
          if (Math.abs(p.cy - dia.cy) <= 0.3 * dia.h && p.x0 <= dia.x1) continue;
          var pen = 0;
          pen += 100 * Math.abs(s.h - dia.h) / Math.max(s.h, dia.h);
          pen += 60 * Math.max(0, p.h / s.h - 1.05);
          pen += 40 * Math.abs(p.h - s.h) / Math.max(p.h, s.h);
          pen += (dia.cy - s.cy) / Math.max(s.h, 1) * 2;
          pen += (p.cy - dia.cy) / Math.max(s.h, 1) * 2;
          if (s.digits.length < 2) pen += 80;
          if (dia.digits.length < 2) pen += 80;
          if (p.digits.length < 2) pen += 40;
          pen -= 10 * (s.h / H);
          pen -= 20 * Math.min(s.margin, dia.margin, p.margin);
          if (!best || pen < best.pen) {
            best = { pen: pen, s: s, dia: dia, p: p };
          }
        }
      }
    }

    var result = { systolic: null, diastolic: null, pulse: null, year: null, month: null, day: null, hour: null, minute: null };
    if (best) {
      result.systolic = best.s.value; result.diastolic = best.dia.value; result.pulse = best.p.value;
      best.s.digits.forEach(function (d) { d.used = true; d.number = 'sys'; });
      best.dia.digits.forEach(function (d) { d.used = true; d.number = 'dia'; });
      best.p.digits.forEach(function (d) { d.used = true; d.number = 'pulse'; });
    }

    // ---- date / time from remaining rows (only when blood pressure values were found)
    var mainH = best ? Math.max(best.s.h, best.dia.h) : 0;
    var restRows = rowsWithNumbers.filter(function (rw) {
      return rw.nums.some(function (n) { return !n.digits[0].used; });
    });
    var foundDate = null, foundTime = null;
    if (best) restRows.forEach(function (rw) {
      var nums = rw.nums.filter(function (n) { return !n.digits[0].used; });
      var vals = nums.map(function (n) { return n.value; });
      var strs = nums.map(function (n) { return n.str; });
      var smallRow = !mainH || (rw.row.h <= 0.85 * mainH && rw.row.h >= 0.26 * mainH);
      if (mainH && rw.row.h < 0.26 * mainH) return;

      if (!foundDate && vals.length === 5 && vals[0] >= 1990 && vals[0] <= 2099 &&
          vals[1] >= 1 && vals[1] <= 12 && vals[2] >= 1 && vals[2] <= 31 &&
          vals[3] >= 0 && vals[3] <= 23 && vals[4] >= 0 && vals[4] <= 59) {
        foundDate = { year: vals[0], month: vals[1], day: vals[2] };
        foundTime = { hour: vals[3], minute: vals[4] };
        return;
      }
      if (!foundDate && vals.length === 3 && vals[0] >= 1990 && vals[0] <= 2099 &&
          vals[1] >= 1 && vals[1] <= 12 && vals[2] >= 1 && vals[2] <= 31) {
        foundDate = { year: vals[0], month: vals[1], day: vals[2] };
        return;
      }
      if (smallRow && !foundDate && vals.length === 4 &&
          vals[0] >= 1 && vals[0] <= 31 && vals[1] >= 1 && vals[1] <= 12 &&
          vals[2] >= 0 && vals[2] <= 23 && vals[3] >= 0 && vals[3] <= 59) {
        foundDate = { year: null, month: vals[1], day: vals[0] };
        foundTime = { hour: vals[2], minute: vals[3] };
        return;
      }
      if (smallRow && !foundTime && vals.length === 2 &&
          strs[0].length <= 2 && strs[1].length === 2 &&
          vals[0] >= 0 && vals[0] <= 23 && vals[1] >= 0 && vals[1] <= 59) {
        foundTime = { hour: vals[0], minute: vals[1] };
      }
    });
    if (foundDate) { result.year = foundDate.year; result.month = foundDate.month; result.day = foundDate.day; }
    if (foundTime) { result.hour = foundTime.hour; result.minute = foundTime.minute; }

    // ---- confidence
    var conf = 'none';
    if (best) {
      var m = Math.min(best.s.margin, best.dia.margin, best.p.margin);
      conf = m >= 0.15 ? 'high' : (m >= 0.09 ? 'medium' : 'low');
      if (best.s.digits.length < 2 || best.dia.digits.length < 2) conf = conf === 'high' ? 'medium' : conf;
    }

    return { result: result, confidence: conf, digits: digits, numbers: numbers, rows: rowsWithNumbers };
  }

  function recognize(imageData) {
    var W = imageData.width, H = imageData.height;
    var gray = grayFromImageData(imageData);
    var r = Math.max(8, Math.round(Math.min(W, H) / 22));
    var attempts = [
      { name: 'adaptive-dark', make: function () { return adaptiveMask(gray, W, H, r, 28, 'dark'); } },
      { name: 'adaptive-light', make: function () { return adaptiveMask(gray, W, H, r, 28, 'light'); } },
      { name: 'otsu-dark', make: function () { return otsuMask(gray, W, H, 'dark'); } },
      { name: 'otsu-light', make: function () { return otsuMask(gray, W, H, 'light'); } }
    ];

    function scoreRun(run) {
      return (run.result.systolic != null ? 100 : 0) + (run.result.diastolic != null ? 50 : 0) +
        (run.result.pulse != null ? 30 : 0) + run.digits.length * 2 +
        (run.confidence === 'high' ? 40 : run.confidence === 'medium' ? 20 : 0) +
        (run.result.day != null ? 10 : 0);
    }
    function complete(run) {
      return run.result.systolic !== null && run.result.diastolic !== null && run.result.pulse !== null &&
        run.confidence !== 'low' && run.confidence !== 'none' && !leftover(run);
    }
    // A digit as large as the systolic ones that belongs to no number means that the
    // rows were probably assigned wrongly (e.g. 115 not read, 88 taken as systolic).
    function leftover(run) {
      var sysH = 0;
      run.digits.forEach(function (d) { if (d.number === 'sys') sysH = Math.max(sysH, d.y1 - d.y0); });
      return run.digits.some(function (d) {
        var h = d.y1 - d.y0;
        return !d.number && h >= 0.8 * sysH && h <= 1.25 * sysH;
      });
    }
    // true if `b` is `a` with leading digits missing (185/57/50 -> 85/57/50)
    function isTruncated(a, b) {
      var x = a.split('/'), y = b.split('/');
      return a !== b && x.every(function (v, k) { return v.slice(-y[k].length) === y[k]; });
    }

    var bestRun = null;
    var logs = [];
    var i, mask, run, score;
    for (i = 0; i < attempts.length; i++) {
      mask = attempts[i].make();
      run = analyzeMask(mask, W, H);
      logs.push({ name: attempts[i].name, confidence: run.confidence, result: run.result, nDigits: run.digits.length });
      score = scoreRun(run);
      if (!bestRun || score > bestRun.score) bestRun = { score: score, run: run, name: attempts[i].name };
      if (run.confidence === 'high' && complete(run)) break;
    }

    // Fallback for dark / reflective / low-contrast displays (e.g. phone photo of a
    // non-backlit LCD): local-contrast (Sauvola) binarization with a more tolerant
    // box/fragment analysis. Only runs when the standard attempts found no reading.
    var needFallback = !bestRun || !complete(bestRun.run);
    var votes = {};
    var castVote = function (r, name, weight) {
      var v = r.result;
      if (v.systolic === null || v.diastolic === null || v.pulse === null) return;
      var key = v.systolic + '/' + v.diastolic + '/' + v.pulse;
      var entry = votes[key] || (votes[key] = { n: 0, score: -1, run: null, name: '' });
      entry.n += weight;
      var sc = scoreRun(r);
      if (sc > entry.score) { entry.score = sc; entry.run = r; entry.name = name; }
    };
    if (needFallback) {
      if (bestRun.run.confidence !== 'low') castVote(bestRun.run, bestRun.name, leftover(bestRun.run) ? 1 : 3);
      var blurGray = (function () {
        var I = integral(gray, W, H), Wp = W + 1, o = new Uint8Array(W * H);
        for (var y = 0; y < H; y++) {
          var y0 = Math.max(0, y - 1), y1 = Math.min(H - 1, y + 1);
          for (var x = 0; x < W; x++) {
            var x0 = Math.max(0, x - 1), x1 = Math.min(W - 1, x + 1);
            var area = (x1 - x0 + 1) * (y1 - y0 + 1);
            o[y * W + x] = Math.round((I[(y1 + 1) * Wp + (x1 + 1)] - I[y0 * Wp + (x1 + 1)] - I[(y1 + 1) * Wp + x0] + I[y0 * Wp + x0]) / area);
          }
        }
        return o;
      })();
      var rs = Math.max(4, Math.round(Math.min(W, H) / 130));
      var cs = Math.max(2, Math.round(rs / 2.5));
      var extra = [
        { name: 'sauvola-12', make: function () { return closeMask(sauvolaMask(blurGray, W, H, rs, 0.12), W, H, cs); } },
        { name: 'sauvola-16', make: function () { return closeMask(sauvolaMask(blurGray, W, H, rs, 0.16), W, H, cs); } },
        { name: 'sauvola-20', make: function () { return closeMask(sauvolaMask(blurGray, W, H, rs, 0.20), W, H, cs); } }
      ];
      for (i = 0; i < extra.length; i++) {
        mask = extra[i].make();
        run = analyzeMask2(mask, W, H);
        logs.push({ name: extra[i].name, confidence: run.confidence, result: run.result, nDigits: run.digits.length });
        score = scoreRun(run);
        if (!bestRun || score > bestRun.score) bestRun = { score: score, run: run, name: extra[i].name };
        castVote(run, extra[i].name, 1);
      }
    }

    // Fallback for displays with visible gaps between the segments: the gaps split one
    // digit into several fragments, so they are closed first. The gap width is unknown,
    // hence several radii are tried. All fallback readings (including the ones above)
    // vote; if they contradict each other the reading is reported as 'low' so that the
    // app asks the user to check it. A wrong value is worse than no value.
    if (needFallback) {
      var base = Math.min(W, H);
      var radii = [0.003, 0.005, 0.0075, 0.010, 0.013].map(function (f) { return Math.max(1, Math.round(f * base)); })
        .filter(function (v, idx, arr) { return arr.indexOf(v) === idx; });
      for (i = 0; i < attempts.length; i++) {
        var open = attempts[i].make();
        for (var ri = 0; ri < radii.length; ri++) {
          mask = closeMask(open, W, H, radii[ri]);
          castVote(analyzeMask(mask, W, H), attempts[i].name + '-gap' + radii[ri], 1);
          castVote(analyzeMask2(mask, W, H), attempts[i].name + '-gap' + radii[ri], 1);
        }
      }
      // a lost leading digit is the typical error: the longer reading gets those votes
      Object.keys(votes).sort(function (a, b) { return a.length - b.length; }).forEach(function (shorter) {
        var longer = Object.keys(votes).filter(function (k) { return isTruncated(k, shorter); })
          .sort(function (a, b) { return votes[b].n - votes[a].n; })[0];
        if (!longer) return;
        votes[longer].n += votes[shorter].n;
        votes[longer].disputed = true;
        delete votes[shorter];
      });
      var ranking = Object.keys(votes).map(function (k) { return votes[k]; })
        .sort(function (a, b) { return b.n - a.n || b.score - a.score; });
      if (ranking.length) {
        var winner = ranking[0];
        var total = ranking.reduce(function (sum, e) { return sum + e.n; }, 0);
        if (winner.disputed || leftover(winner.run) || winner.n < 2 || winner.n < 0.75 * total) winner.run.confidence = 'low';
        else if (winner.run.confidence === 'high') winner.run.confidence = 'medium';
        logs.push({ name: winner.name, confidence: winner.run.confidence, result: winner.run.result, votes: winner.n, totalVotes: total });
        bestRun = winner;
      }
    }

    var out = bestRun.run.result;
    out.confidence = bestRun.run.confidence;
    out.digits = bestRun.run.digits.map(function (d) {
      return { x0: d.x0, y0: d.y0, x1: d.x1, y1: d.y1, digit: d.digit, number: d.number || null, margin: d.margin };
    });
    out.attempts = logs;
    out.usedAttempt = bestRun.name;
    return out;
  }

  return {
    recognize: recognize, analyzeMask: analyzeMask, analyzeMask2: analyzeMask2,
    adaptiveMask: adaptiveMask, otsuMask: otsuMask, sauvolaMask: sauvolaMask, closeMask: closeMask,
    grayFromImageData: grayFromImageData, components: components, clusterParts: clusterParts, classifyBox: classifyBox
  };
});
