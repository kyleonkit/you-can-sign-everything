// Field detection for You Can Sign Everything.
// Finds places on a page that can accept data:
//   1. real PDF form fields (AcroForm widgets)
//   2. blank boxes and table cells (pairs of horizontal rules joined by verticals)
//   3. small square check boxes
//   4. blank "fill-in" lines (drawn rules or ______ underscores) with empty space above
// Each field gets a label from nearby text and a guessed type (signature / initial / date / check / text).
/* global pdfjsLib */
(function () {
  const DETECT_SCALE = 2; // px per PDF point used for the offscreen scan

  async function detectPageFields(page) {
    const viewport = page.getViewport({ scale: DETECT_SCALE });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // annotationMode 0 = don't paint form widgets, so empty form boxes don't look "inked"
    await page.render({ canvasContext: ctx, viewport, annotationMode: 0 }).promise;

    const [annots, text] = await Promise.all([page.getAnnotations(), page.getTextContent()]);
    const items = textItems(text, viewport);
    const W = canvas.width, H = canvas.height;
    const px = ctx.getImageData(0, 0, W, H).data;
    const ink = new Uint8Array(W * H);
    for (let i = 0, j = 0; j < ink.length; i += 4, j++) {
      const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      ink[j] = lum < 170 ? 1 : 0;
    }
    const u = DETECT_SCALE;
    const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : ink[y * W + x]);

    // ---- horizontal segments ----
    const long = horizontalSegments(ink, W, H, Math.round(36 * u), Math.round(W * 0.93), Math.round(2 * u));
    const short = horizontalSegments(ink, W, H, Math.round(6 * u), Math.round(24 * u), 1);
    const maxThick = 4 * u;
    const longSegs = long.filter((s) => s.y2 - s.y1 + 1 <= maxThick);
    const shortSegs = short.filter((s) => s.y2 - s.y1 + 1 <= 2.5 * u);

    const colFrac = (x, ya, yb) => {
      let n = 0, d = 0;
      for (let y = ya; y <= yb; y++) {
        n++;
        if (at(x, y) || at(x - 1, y) || at(x + 1, y)) d++;
      }
      return n ? d / n : 0;
    };
    // Longest run of ink-free columns inside a region → the blank part a value can go into.
    const blankSpan = (x1, x2, ya, yb) => {
      let best = null, start = -1;
      for (let x = x1; x <= x2 + 1; x++) {
        let has = x > x2;
        if (!has) for (let y = ya; y <= yb; y++) if (ink[y * W + x]) { has = true; break; }
        if (!has && start < 0) start = x;
        if (has && start >= 0) {
          if (!best || x - start > best.b - best.a) best = { a: start, b: x - 1 };
          start = -1;
        }
      }
      return best;
    };

    const found = []; // css-free, in detect px: {x1,y1,x2,y2,kind}
    const usedLong = new Set();

    // ---- boxes / table rows (split into cells by inner verticals) ----
    const byY = longSegs.slice().sort((a, b) => a.y1 - b.y1);
    for (let i = 0; i < byY.length; i++) {
      const A = byY[i];
      for (let j = i + 1; j < byY.length; j++) {
        const B = byY[j];
        const gap = B.y1 - A.y2;
        if (gap < 9 * u) continue;
        if (gap > 70 * u) break;
        if (Math.abs(A.x1 - B.x1) > 4 * u || Math.abs(A.x2 - B.x2) > 4 * u) continue;
        const ya = A.y2 + 1, yb = B.y1 - 1;
        const lx = Math.max(A.x1, B.x1), rx = Math.min(A.x2, B.x2);
        if (colFrac(lx + 1, ya, yb) < 0.85 || colFrac(rx - 1, ya, yb) < 0.85) continue;
        usedLong.add(A); usedLong.add(B);
        // inner vertical separators
        const cuts = [lx];
        let inV = false;
        for (let x = lx + 3 * u; x < rx - 3 * u; x++) {
          const v = colFrac(x, ya, yb) >= 0.92;
          if (v && !inV) { cuts.push(x); inV = true; } else if (!v && inV) { cuts[cuts.length - 1] = (cuts[cuts.length - 1] + x) / 2 | 0; inV = false; }
        }
        cuts.push(rx);
        for (let c = 0; c < cuts.length - 1; c++) {
          const cx1 = cuts[c] + Math.round(2 * u), cx2 = cuts[c + 1] - Math.round(2 * u);
          if (cx2 - cx1 < 18 * u) continue;
          const iy1 = ya + Math.round(1.5 * u), iy2 = yb - Math.round(1.5 * u);
          const span = blankSpan(cx1, cx2, iy1, iy2);
          if (!span || span.b - span.a < Math.max(18 * u, 0.4 * (cx2 - cx1))) continue;
          if (span.a > cx1 + 2 || span.b < cx2 - 2) {
            const inside = items.filter((it) => it.x1 < cx2 && it.x2 > cx1 && it.y2 > iy1 && it.y1 < iy2);
            if (inside.length && !inside.some((it) => /[:#]\s*$/.test(it.str))) continue;
          }
          found.push({ x1: span.a === cx1 ? cx1 : span.a + 2 * u, y1: ya + u, x2: span.b, y2: yb - u, kind: 'box' });
        }
        break; // A pairs with the nearest matching B only
      }
    }

    // ---- small square check boxes ----
    const sq = shortSegs.slice().sort((a, b) => a.y1 - b.y1);
    for (let i = 0; i < sq.length; i++) {
      const A = sq[i];
      const w = A.x2 - A.x1;
      for (let j = i + 1; j < sq.length; j++) {
        const B = sq[j];
        const gap = B.y1 - A.y2;
        if (gap > w * 1.3) break;
        if (gap < w * 0.7) continue;
        if (Math.abs(A.x1 - B.x1) > 1.5 * u || Math.abs(A.x2 - B.x2) > 1.5 * u) continue;
        const ya = A.y2 + 1, yb = B.y1 - 1;
        if (colFrac(A.x1, ya, yb) < 0.9 || colFrac(A.x2, ya, yb) < 0.9) continue;
        const span = blankSpan(A.x1 + 2, A.x2 - 2, ya + 1, yb - 1);
        if (!span || span.b - span.a < (A.x2 - A.x1) * 0.6) continue;
        found.push({ x1: A.x1, y1: A.y1, x2: A.x2, y2: B.y2, kind: 'check' });
        break;
      }
    }

    // ---- fill-in lines ----
    const lineH = Math.round(16 * u);
    for (const s of longSegs) {
      if (usedLong.has(s)) continue;
      // skip lines that are the edge of a check box / sit inside a found box
      if (found.some((f) => s.y1 >= f.y1 - 2 * u && s.y1 <= f.y2 + 2 * u && s.x1 >= f.x1 - 3 * u && s.x2 <= f.x2 + 3 * u)) continue;
      const ya = Math.max(0, s.y1 - lineH), yb = s.y1 - Math.round(1.5 * u);
      const span = blankSpan(s.x1, s.x2, ya, yb);
      const len = s.x2 - s.x1;
      if (!span || span.b - span.a < Math.max(30 * u, 0.45 * len)) continue; // underlined text, not a blank
      // a run inside/just under a text line = glyph strokes or an underline, not a blank
      const under = items.some((it) => s.y1 > it.y1 - 2 * u && s.y1 < it.y2 + 4 * u &&
        Math.min(it.x2, span.b) - Math.max(it.x1, span.a) > 0.2 * (span.b - span.a));
      if (under) continue;
      found.push({ x1: span.a, y1: s.y1 - lineH, x2: span.b, y2: s.y1, kind: 'line' });
    }

    // ---- to PDF space ----
    const toPdf = (r) => {
      const a = viewport.convertToPdfPoint(r.x1, r.y2);
      const b = viewport.convertToPdfPoint(r.x2, r.y1);
      return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
    };
    let fields = found.map((r) => ({ kind: r.kind, rect: toPdf(r), vp: r }));

    // ---- AcroForm widgets win over pixel guesses ----
    const forms = [];
    for (const a of annots) {
      if (a.subtype !== 'Widget' || !a.rect) continue;
      const ft = a.fieldType;
      if (ft === 'Btn' && a.pushButton) continue;
      if (ft === 'Btn' && a.radioButton) continue;
      const vr = viewport.convertToViewportRectangle(a.rect);
      const vp = { x1: Math.min(vr[0], vr[2]), y1: Math.min(vr[1], vr[3]), x2: Math.max(vr[0], vr[2]), y2: Math.max(vr[1], vr[3]) };
      forms.push({
        kind: ft === 'Sig' ? 'form-sig' : ft === 'Btn' ? 'check' : 'form',
        rect: [Math.min(a.rect[0], a.rect[2]), Math.min(a.rect[1], a.rect[3]), Math.max(a.rect[0], a.rect[2]), Math.max(a.rect[1], a.rect[3])],
        vp,
        formName: a.fieldName || '',
        formLabel: a.alternativeText || '',
        fieldType: ft,
      });
    }
    fields = fields.filter((f) => !forms.some((g) => overlap(f.vp, g.vp) > 0.4));
    fields = forms.concat(fields);
    fields = dedupe(fields);

    // ---- labels + type guess ----
    for (const f of fields) {
      f.label = f.formLabel || labelFor(f.vp, items, u) || prettyName(f.formName);
      f.guess = guessType(f);
    }
    fields.sort((a, b) => a.vp.y1 - b.vp.y1 || a.vp.x1 - b.vp.x1);
    return fields.map(({ kind, rect, label, guess, formName }) => ({ kind, rect, label, guess, formName }));
  }

  function horizontalSegments(ink, W, H, minLen, maxLen, gapTol) {
    const done = [];
    let active = [];
    for (let y = 0; y < H; y++) {
      const runs = [];
      let start = -1, lastInk = -1;
      const row = y * W;
      for (let x = 0; x <= W; x++) {
        const v = x < W && ink[row + x];
        if (v) {
          if (start < 0) start = x;
          lastInk = x;
        } else if (start >= 0 && (x - lastInk > gapTol || x === W)) {
          const len = lastInk - start + 1;
          if (len >= minLen && len <= maxLen) runs.push([start, lastInk]);
          start = -1;
        }
      }
      const next = [];
      for (const [a, b] of runs) {
        const seg = active.find((s) => Math.abs(s.x1 - a) <= 3 && Math.abs(s.x2 - b) <= 3);
        if (seg) {
          seg.y2 = y; seg.x1 = Math.min(seg.x1, a); seg.x2 = Math.max(seg.x2, b);
          next.push(seg);
        } else next.push({ x1: a, x2: b, y1: y, y2: y });
      }
      for (const s of active) if (!next.includes(s)) done.push(s);
      active = next;
    }
    return done.concat(active);
  }

  function overlap(a, b) {
    const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const area = Math.min((a.x2 - a.x1) * (a.y2 - a.y1), (b.x2 - b.x1) * (b.y2 - b.y1)) || 1;
    return (ix * iy) / area;
  }

  function dedupe(fields) {
    const out = [];
    for (const f of fields) if (!out.some((g) => overlap(f.vp, g.vp) > 0.6)) out.push(f);
    return out;
  }

  function textItems(text, viewport) {
    const out = [];
    for (const it of text.items) {
      if (!it.str || !it.str.trim()) continue;
      const t = pdfjsLib.Util.transform(viewport.transform, it.transform);
      const h = Math.hypot(t[2], t[3]) || 10;
      const x = t[4], base = t[5];
      const w = it.width * viewport.scale, n = it.str.length || 1;
      // split "Address: ______" into its words so the blank part isn't treated as text
      const re = /[^_]+/g;
      let m;
      while ((m = re.exec(it.str))) {
        if (!m[0].trim()) continue;
        out.push({ str: m[0].trim(), x1: x + (m.index / n) * w, x2: x + ((m.index + m[0].length) / n) * w, y1: base - h, y2: base });
      }
    }
    return out;
  }

  function clean(s) {
    return s.replace(/_{2,}/g, ' ').replace(/\s+/g, ' ').replace(/[:\s]+$/, '').trim();
  }

  function labelFor(r, items, u) {
    const cy = r.y2;
    // 1) text to the left on the same row
    let best = null, bd = 1e9;
    for (const it of items) {
      if (it.x2 > r.x1 + 6 * u || it.x2 < r.x1 - 160 * u) continue;
      if (it.y2 < r.y1 - 4 * u || it.y1 > cy + 4 * u) continue;
      const d = r.x1 - it.x2;
      if (d < bd && clean(it.str)) { bd = d; best = it; }
    }
    if (best) return clean(best.str);
    // 2) caption just below the line ("Signature", "Date")
    for (const it of items) {
      if (it.y1 < cy - 1 * u || it.y1 > cy + 16 * u) continue;
      if (it.x2 < r.x1 || it.x1 > r.x2) continue;
      if (clean(it.str)) return clean(it.str);
    }
    // 3) text inside or just above the box
    for (const it of items) {
      if (it.y2 < r.y1 - 14 * u || it.y1 > r.y2) continue;
      if (it.x2 < r.x1 || it.x1 > r.x2) continue;
      if (clean(it.str)) return clean(it.str);
    }
    // 4) caption to the right on the same row (check boxes)
    for (const it of items) {
      if (it.x1 < r.x2 - 2 * u || it.x1 > r.x2 + 24 * u) continue;
      if (it.y2 < r.y1 || it.y1 > r.y2 + 2 * u) continue;
      if (clean(it.str)) return clean(it.str);
    }
    return '';
  }

  function prettyName(n) {
    if (!n) return '';
    const last = n.split('.').pop();
    return last.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  }

  function guessType(f) {
    const l = (f.label || '') + ' ' + (f.formName || '');
    if (f.kind === 'check') return 'check';
    if (f.kind === 'form-sig') return 'signature';
    if (/initial/i.test(l)) return 'initial';
    if (/sign(ature|ed by)?\b|signature/i.test(l) && !/design|assign/i.test(l)) return 'signature';
    if (/\bdate\b|dated/i.test(l)) return 'date';
    return 'text';
  }

  window.GeniusDetect = { detectPageFields };
})();
