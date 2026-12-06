/* global pdfjsLib, PDFLib, GeniusDetect, api */
pdfjsLib.GlobalWorkerOptions.workerSrc = '../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.js';

const $ = (s) => document.querySelector(s);
// phone / tablet build (android-api.js marks the page before this file loads)
const TOUCH_UI = document.documentElement.classList.contains('mobile-app');
const BASE_SCALE = 1.4;
const INK = '#0b1f66';

const state = {
  doc: null,
  bytes: null,
  name: '',
  zoom: 1,
  pages: [], // {num, page, viewport, el, overlay}
  fields: [], // {id, page, rect, kind, label, guess}
  placed: [], // {id, page, rect, type:'text'|'image'|'check', value, dataUrl, aspect, fontSize, fieldId}
  adopted: { signature: null, initial: null },
  activeField: null,
  detecting: false,
};
let uid = 1;

// ---------------- helpers ----------------
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}
const typeName = { text: 'Text', signature: 'Signature', initial: 'Initials', date: 'Date', check: 'Checkbox' };
function cssRect(p, rect) {
  const r = p.viewport.convertToViewportRectangle(rect);
  return { x: Math.min(r[0], r[2]), y: Math.min(r[1], r[3]), w: Math.abs(r[2] - r[0]), h: Math.abs(r[3] - r[1]) };
}
function pdfRect(p, x, y, w, h) {
  const a = p.viewport.convertToPdfPoint(x, y + h);
  const b = p.viewport.convertToPdfPoint(x + w, y);
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}
const scale = () => BASE_SCALE * state.zoom;

// ---------------- loading ----------------
async function loadPdf(name, data, saved) {
  try {
    const bytes = new Uint8Array(data);
    state.bytes = bytes.slice();
    state.name = name;
    state.doc = await pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  } catch (e) {
    toast('Could not open that PDF: ' + e.message, 5000);
    return;
  }
  state.fields = saved && saved.fields ? saved.fields : [];
  state.placed = saved && saved.placed ? saved.placed : [];
  uid = Math.max(uid, ...state.fields.map((f) => f.id + 1), ...state.placed.map((x) => x.id + 1));
  state.pages = [];
  state.zoom = state.zoom || 1;
  if (typeof renderCrumbs === 'function') renderCrumbs();
  $('#drop').classList.add('hidden');
  $('#btnSave').disabled = false;
  for (let i = 1; i <= state.doc.numPages; i++) {
    const page = await state.doc.getPage(i);
    state.pages.push({ num: i, page });
  }
  if (TOUCH_UI) state.zoom = fitZoom();
  await renderAll();
  renderFieldList();
  if (saved && saved.fields) {
    finishScanHint();
    return;
  }
  // detection after first paint so the document shows up immediately
  state.detecting = true;
  $('#sideHint').textContent = 'Scanning for fields…';
  for (const p of state.pages) {
    $('#sideHint').textContent = `Scanning page ${p.num} of ${state.pages.length}…`;
    try {
      const found = await GeniusDetect.detectPageFields(p.page);
      for (const f of found) state.fields.push({ id: uid++, page: p.num, ...f });
    } catch (e) {
      console.error('detect failed on page', p.num, e);
    }
    drawOverlay(p);
    renderFieldList();
  }
  state.detecting = false;
  finishScanHint();
  docChanged();
}

function finishScanHint() {
  const n = state.fields.length;
  $('#sideHint').textContent = n
    ? (TOUCH_UI
      ? `${n} field${n === 1 ? '' : 's'} found. Tap a field to use the suggestion; long-press to change it.`
      : `${n} field${n === 1 ? '' : 's'} found. Click a field to use the suggestion; right-click or double-click to change it.`)
    : (TOUCH_UI ? 'No fields found. Double-tap anywhere on a page to add one.' : 'No fields found. Double-click anywhere on a page to add one.');
  if (typeof updateAutofillButton === 'function') updateAutofillButton();
}

async function renderAll() {
  const host = $('#pages');
  host.innerHTML = '';
  const dpr = window.devicePixelRatio || 1;
  for (const p of state.pages) {
    p.viewport = p.page.getViewport({ scale: scale() });
    const el = document.createElement('div');
    el.className = 'page';
    el.style.width = p.viewport.width + 'px';
    el.style.height = p.viewport.height + 'px';
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(p.viewport.width * dpr);
    canvas.height = Math.floor(p.viewport.height * dpr);
    canvas.style.width = p.viewport.width + 'px';
    canvas.style.height = p.viewport.height + 'px';
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const num = document.createElement('div');
    num.className = 'page-num';
    num.textContent = p.num;
    el.append(canvas, overlay, num);
    host.append(el);
    p.el = el;
    p.overlay = overlay;
    p.canvas = canvas;
    overlay.addEventListener('dblclick', (e) => {
      if (e.target !== overlay) return;
      const b = overlay.getBoundingClientRect();
      const x = e.clientX - b.left, y = e.clientY - b.top;
      const s = scale();
      const f = { id: uid++, page: p.num, kind: 'line', label: 'Custom field', guess: 'text', custom: true,
        rect: pdfRect(p, x, y - 18 * s, 180 * s, 18 * s) };
      state.fields.push(f);
      drawOverlay(p);
      renderFieldList();
      openMenu(f, e.clientX, e.clientY);
    });
    overlay.addEventListener('pointerdown', (e) => {
      if (e.target === overlay) selectPlaced(null);
    });
  }
  // paint pages (sequential keeps memory low on big docs)
  for (const p of state.pages) {
    const ctx = p.canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    await p.page.render({ canvasContext: ctx, viewport: p.viewport, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
    drawOverlay(p);
  }
  $('#zoomLabel').textContent = Math.round(state.zoom * 100) + '%';
}

// ---------------- overlay: fields + placed items ----------------
// A field counts as filled only when it has real content (an open, empty text box doesn't count).
function fieldDone(f) {
  return state.placed.some((x) => x.fieldId === f.id && (x.type !== 'text' || (x.value || '').trim()));
}

function drawOverlay(p) {
  if (!p.overlay) return;
  p.overlay.innerHTML = '';
  for (const f of state.fields.filter((f) => f.page === p.num)) {
    const r = cssRect(p, f.rect);
    const d = document.createElement('div');
    d.className = 'field' + (f.kind === 'line' ? '' : ' box') + (fieldDone(f) ? ' done' : '');
    if (state.activeField === f) d.classList.add('active');
    Object.assign(d.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
    d.title = (f.label ? f.label + ' — ' : '') + typeName[f.guess];
    d.dataset.fid = f.id;
    if (f.guess !== 'text' || r.w > 60) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = typeName[f.guess];
      d.append(tag);
    }
    d.addEventListener('click', (e) => {
      e.stopPropagation();
      clearTimeout(clickTimer);
      const { clientX, clientY } = e;
      // wait briefly so a double-click can cancel the single-click action
      clickTimer = setTimeout(() => applySuggested(f, clientX, clientY), 230);
    });
    const menuHere = (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(clickTimer);
      openMenu(f, e.clientX, e.clientY);
    };
    d.addEventListener('dblclick', menuHere);
    d.addEventListener('contextmenu', menuHere); // right-click
    p.overlay.append(d);
  }
  for (const it of state.placed.filter((x) => x.page === p.num)) p.overlay.append(placedEl(p, it));
}

let clickTimer = null;

// What a single click on a field does: the suggested tool, using what we already know.
function applySuggested(f, cx, cy) {
  closeMenu();
  const known = typeof projectValueFor === 'function' ? projectValueFor(f) : null;
  switch (f.guess) {
    case 'signature':
    case 'initial':
      if (state.adopted[f.guess]) placeImage(f, f.guess, state.adopted[f.guess]);
      else openSigModal(f.guess, f);
      break;
    case 'date': placeText(f, new Date().toLocaleDateString()); break;
    case 'check': placeCheck(f); break;
    default:
      if (known) placeText(f, known);
      else placeText(f, '');
  }
}

// Reading order: page, then top-to-bottom (same row within a few points), then left-to-right.
function readingOrder(fields) {
  return fields.slice().sort((a, b) => a.page - b.page ||
    (Math.abs(b.rect[3] - a.rect[3]) > 4 ? b.rect[3] - a.rect[3] : a.rect[0] - b.rect[0]));
}
// Enter in a text box: jump to the next empty text field (Shift+Enter goes back).
function focusNextText(fromFieldId, dir = 1) {
  const list = readingOrder(state.fields.filter((f) => f.guess === 'text'));
  let i = list.findIndex((f) => f.id === fromFieldId);
  for (let step = 0; step < list.length; step++) {
    i += dir;
    if (i < 0 || i >= list.length) break;
    const f = list[i];
    if (fieldDone(f)) continue;
    const known = typeof projectValueFor === 'function' ? projectValueFor(f) : null;
    placeText(f, known || '');
    const it = state.placed.find((x) => x.fieldId === f.id);
    setTimeout(() => {
      const el = it && document.querySelector(`.placed[data-pid="${it.id}"] .txt`);
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.focus();
      const sel = window.getSelection();
      sel.selectAllChildren(el); // remembered value selected, so typing replaces it
    }, 0);
    return true;
  }
  toast(dir > 0 ? 'That was the last empty text field' : 'No earlier empty text field');
  return false;
}

function fieldById(id) {
  return state.fields.find((f) => f.id === id);
}

function placedEl(p, it) {
  const r = cssRect(p, it.rect);
  const d = document.createElement('div');
  d.className = 'placed';
  d.dataset.pid = it.id;
  Object.assign(d.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
  let txt = null;
  if (it.type === 'image') {
    const img = document.createElement('img');
    img.src = it.dataUrl;
    d.append(img);
  } else {
    txt = document.createElement('div');
    txt.className = 'txt';
    txt.contentEditable = it.type === 'text' ? 'true' : 'false';
    txt.spellcheck = false;
    txt.textContent = it.type === 'check' ? '✔' : it.value;
    txt.style.fontSize = (it.type === 'check' ? r.h * 0.85 : it.fontSize * scale()) + 'px';
    if (it.type === 'check') txt.style.justifyContent = 'center';
    txt.addEventListener('input', () => { it.value = txt.textContent; docChanged(); });
    txt.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); txt.blur(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        txt.blur();
        if (it.type === 'text') focusNextText(it.fieldId, e.shiftKey ? -1 : 1);
      }
    });
    txt.addEventListener('blur', () => {
      if (it.type === 'text' && !it.value.trim()) { removePlaced(it.id); return; } // skipped: highlight stays
      if (it.type === 'text' && typeof learnFromPlaced === 'function') learnFromPlaced(it);
      const fe = document.querySelector(`.field[data-fid="${it.fieldId}"]`);
      if (fe) fe.classList.add('done');
    });
    d.append(txt);
  }
  const del = document.createElement('button');
  del.className = 'del';
  del.textContent = '×';
  del.title = 'Remove';
  del.addEventListener('pointerdown', (e) => e.stopPropagation());
  del.addEventListener('click', (e) => { e.stopPropagation(); removePlaced(it.id); });
  const grip = document.createElement('div');
  grip.className = 'grip';
  grip.title = 'Drag to resize';
  const mover = document.createElement('div');
  mover.className = 'mover';
  mover.title = 'Drag to move';
  mover.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3"/></svg>';
  // checkmarks are tiny: no ×/resize handles over them; clicking a check unchecks it instead
  if (it.type === 'check') {
    d.classList.add('check-item');
    d.title = 'Click to uncheck · right-click for options';
  } else d.append(del, grip, mover);
  const menuHere = (e) => {
    const f = fieldById(it.fieldId);
    if (!f) return;
    e.stopPropagation();
    e.preventDefault();
    if (txt) txt.blur();
    openMenu(f, e.clientX, e.clientY);
  };
  d.addEventListener('dblclick', menuHere);
  d.addEventListener('contextmenu', menuHere); // right-click

  // drag to move / grip to resize; a click without movement edits text
  d.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const viaMover = !!e.target.closest('.mover');
    if (txt && document.activeElement === txt && !viaMover) return; // let the user select text while editing
    e.preventDefault();
    if (viaMover && txt) txt.blur();
    selectPlaced(d);
    const resizing = e.target === grip;
    const sx = e.clientX, sy = e.clientY;
    const start = { x: d.offsetLeft, y: d.offsetTop, w: d.offsetWidth, h: d.offsetHeight };
    let moved = false;
    d.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      if (resizing) {
        let w = Math.max(16, start.w + dx);
        let h = it.type === 'image' ? w / it.aspect : Math.max(10, start.h + dy);
        if (it.type === 'check') h = w;
        d.style.width = w + 'px';
        d.style.height = h + 'px';
        if (txt && it.type === 'text') {
          it.fontSize = Math.max(5, Math.min(48, (h * 0.62) / scale()));
          txt.style.fontSize = it.fontSize * scale() + 'px';
        } else if (txt) txt.style.fontSize = h * 0.85 + 'px';
      } else {
        d.style.left = start.x + dx + 'px';
        d.style.top = start.y + dy + 'px';
      }
    };
    const up = () => {
      d.removeEventListener('pointermove', move);
      d.removeEventListener('pointerup', up);
      if (moved) {
        it.rect = pdfRect(p, d.offsetLeft, d.offsetTop, d.offsetWidth, d.offsetHeight);
        docChanged();
      } else if (it.type === 'check') {
        removePlaced(it.id);
      } else if (txt && it.type === 'text' && !viaMover) {
        txt.focus();
        const sel = window.getSelection();
        sel.selectAllChildren(txt);
        sel.collapseToEnd();
      }
    };
    d.addEventListener('pointermove', move);
    d.addEventListener('pointerup', up);
  });
  return d;
}

function selectPlaced(el) {
  document.querySelectorAll('.placed.sel').forEach((x) => x !== el && x.classList.remove('sel'));
  if (el) el.classList.add('sel');
}

function removePlaced(id) {
  const it = state.placed.find((x) => x.id === id);
  state.placed = state.placed.filter((x) => x.id !== id);
  if (it) redrawPage(it.page);
}
function redrawPage(num) {
  const p = state.pages.find((x) => x.num === num);
  drawOverlay(p);
  renderFieldList();
}

// ---------------- sidebar ----------------
function docChanged() {
  if (state.detecting) return;
  if (typeof scheduleDocSave === 'function') scheduleDocSave();
  if (typeof updateAutofillButton === 'function') updateAutofillButton();
}

function renderFieldList() {
  docChanged();
  const ul = $('#fieldList');
  if (!ul) return; // field list panel was removed; fields live on the page
  ul.innerHTML = '';
  $('#fieldCount').textContent = state.fields.length;
  for (const f of state.fields) {
    const li = document.createElement('li');
    if (fieldDone(f)) li.className = 'done';
    li.innerHTML = '<span class="dot"></span><span class="lbl"></span><span class="pg"></span>';
    li.querySelector('.lbl').textContent = f.label || typeName[f.guess];
    li.querySelector('.pg').textContent = 'p' + f.page;
    li.title = typeName[f.guess];
    li.addEventListener('click', () => {
      const el = document.querySelector(`.field[data-fid="${f.id}"]`);
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.remove('pulse');
      void el.offsetWidth;
      el.classList.add('pulse');
      setTimeout(() => {
        const b = el.getBoundingClientRect();
        openMenu(f, b.left + 10, b.bottom);
      }, 380);
    });
    ul.append(li);
  }
}

// ---------------- popup menu ----------------
function openMenu(f, cx, cy) {
  const m = $('#menu');
  state.activeField = f;
  document.querySelectorAll('.field.active').forEach((x) => x.classList.remove('active'));
  const fe = document.querySelector(`.field[data-fid="${f.id}"]`);
  if (fe) fe.classList.add('active');
  $('#menuTitle').textContent = (f.label || 'Field') + ' · page ' + f.page;
  m.querySelectorAll('button[data-act]').forEach((b) => b.classList.toggle('suggest', b.dataset.act === f.guess));
  m.querySelector('[data-act="choose-signature"]').hidden = !state.adopted.signature;
  m.querySelector('[data-act="choose-initial"]').hidden = !state.adopted.initial;
  m.querySelector('[data-act="clear"]').hidden = !fieldDone(f);
  const known = typeof projectValueFor === 'function' ? projectValueFor(f) : null;
  const fillBtn = m.querySelector('[data-act="fill"]');
  fillBtn.hidden = !known;
  if (known) fillBtn.querySelector('.fill-txt').textContent = known;
  if (known) m.querySelectorAll('button[data-act]').forEach((b) => b.classList.toggle('suggest', b.dataset.act === 'fill'));
  m.hidden = false;
  const r = m.getBoundingClientRect();
  let x = cx + 6, y = cy + 8;
  if (x + r.width > innerWidth - 8) x = innerWidth - r.width - 8;
  if (y + r.height > innerHeight - 8) y = Math.max(8, cy - r.height - 8);
  m.style.left = x + 'px';
  m.style.top = y + 'px';
}
function closeMenu() {
  $('#menu').hidden = true;
  document.querySelectorAll('.field.active').forEach((x) => x.classList.remove('active'));
}
document.addEventListener('pointerdown', (e) => {
  if (!$('#menu').hidden && !e.target.closest('#menu') && !e.target.closest('.field')) {
    closeMenu();
    state.activeField = null;
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeMenu(); closeSigModal(); }
  if ((e.key === 'Delete' || e.key === 'Backspace') && document.activeElement === document.body) {
    const sel = document.querySelector('.placed.sel');
    if (sel) removePlaced(+sel.dataset.pid);
  }
});

$('#menu').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const f = state.activeField;
  closeMenu();
  if (!f) return;
  const act = b.dataset.act;
  // picking a tool also changes the field's type, so later single clicks use it
  const newGuess = { fill: 'text', text: 'text', date: 'date', check: 'check', signature: 'signature',
    initial: 'initial', 'choose-signature': 'signature', 'choose-initial': 'initial' }[act];
  if (newGuess && f.guess !== newGuess) {
    f.guess = newGuess;
    redrawPage(f.page);
  }
  if (act === 'fill') placeText(f, projectValueFor(f) || '');
  else if (act === 'text') placeText(f, '');
  else if (act === 'date') placeText(f, new Date().toLocaleDateString());
  else if (act === 'check') placeCheck(f);
  else if (act === 'signature' || act === 'initial') {
    if (state.adopted[act]) placeImage(f, act, state.adopted[act]);
    else openSigModal(act, f);
  } else if (act === 'choose-signature') openSigModal('signature', f);
  else if (act === 'choose-initial') openSigModal('initial', f);
  else if (act === 'delete-field') {
    // remove the highlight itself (and anything placed in it); saved with the document
    state.placed = state.placed.filter((x) => x.fieldId !== f.id);
    state.fields = state.fields.filter((x) => x !== f);
    state.activeField = null;
    redrawPage(f.page);
    toast('Field deleted');
  } else if (act === 'clear') {
    state.placed = state.placed.filter((x) => x.fieldId !== f.id);
    if (f.custom) state.fields = state.fields.filter((x) => x !== f);
    redrawPage(f.page);
  }
});

// ---------------- placing content ----------------
function replaceInField(f, item) {
  state.placed = state.placed.filter((x) => x.fieldId !== f.id);
  state.placed.push(item);
  redrawPage(f.page);
}

function placeText(f, value) {
  const [x1, y1, x2, y2] = f.rect;
  const h = y2 - y1;
  const fontSize = Math.max(7, Math.min(14, h * 0.62));
  const it = { id: uid++, page: f.page, fieldId: f.id, type: 'text', value, fontSize,
    rect: [x1, y1, x2, y1 + Math.max(h, fontSize * 1.35)] };
  replaceInField(f, it);
  if (!value) {
    const el = document.querySelector(`.placed[data-pid="${it.id}"] .txt`);
    if (el) setTimeout(() => el.focus(), 0);
  }
}

function placeCheck(f) {
  const [x1, y1, x2, y2] = f.rect;
  const s = f.kind === 'check' ? Math.min(x2 - x1, y2 - y1) : Math.min(14, y2 - y1);
  const cx = f.kind === 'check' ? (x1 + x2) / 2 - s / 2 : x1 + 2;
  replaceInField(f, { id: uid++, page: f.page, fieldId: f.id, type: 'check', value: '✔',
    rect: [cx, y1, cx + s, y1 + s] });
}

function imgAspect(dataUrl) {
  return new Promise((res) => {
    const i = new Image();
    i.onload = () => res(i.width / i.height || 3);
    i.onerror = () => res(3);
    i.src = dataUrl;
  });
}

async function placeImage(f, kind, dataUrl) {
  const aspect = await imgAspect(dataUrl);
  const [x1, y1, x2, y2] = f.rect;
  const fw = x2 - x1, fh = y2 - y1;
  // signatures on a line may rise above it; in a box they stay inside
  let h = f.kind === 'line' ? Math.max(fh, kind === 'initial' ? 22 : 30) : fh * 0.92;
  let w = h * aspect;
  const maxW = kind === 'initial' ? Math.min(fw, 90) : fw;
  if (w > maxW) { w = maxW; h = w / aspect; }
  const by = f.kind === 'line' ? y1 + 1 : y1 + (fh - h) / 2;
  replaceInField(f, { id: uid++, page: f.page, fieldId: f.id, type: 'image', dataUrl, aspect,
    rect: [x1 + 2, by, x1 + 2 + w, by + h] });
}

// ---------------- saving ----------------
async function buildSignedPdf(bytes = state.bytes, placed = state.placed, project = currentProjectMeta()) {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    try {
      const form = pdf.getForm();
      if (form.getFields().length) form.flatten();
    } catch (e) {
      console.warn('form flatten skipped', e);
    }
    // pdf-lib's flatten can leave pages pointing at deleted widgets (nested field names); prune them
    for (const pg of pdf.getPages()) {
      const annots = pg.node.Annots();
      if (!annots) continue;
      for (let i = annots.size() - 1; i >= 0; i--) {
        const r = annots.get(i);
        if (r instanceof PDFLib.PDFRef && !pdf.context.lookup(r)) annots.remove(i);
      }
    }
    const helv = await pdf.embedFont(StandardFonts.Helvetica);
    const zapf = await pdf.embedFont(StandardFonts.ZapfDingbats);
    const ink = rgb(0.043, 0.122, 0.4);
    const imgCache = new Map();
    for (const it of placed) {
      const page = pdf.getPage(it.page - 1);
      const [x1, y1, x2, y2] = it.rect;
      const w = x2 - x1, h = y2 - y1;
      if (it.type === 'text') {
        const txt = (it.value || '').replace(/[^\x20-\x7E\xA0-\xFF]/g, '').trim();
        if (!txt) continue;
        page.drawText(txt, { x: x1 + 2, y: y1 + (h - it.fontSize) / 2 + it.fontSize * 0.22, size: it.fontSize, font: helv, color: ink });
      } else if (it.type === 'check') {
        const size = h * 0.9;
        const cw = zapf.widthOfTextAtSize('✔', size);
        page.drawText('✔', { x: x1 + (w - cw) / 2, y: y1 + h * 0.12, size, font: zapf, color: ink });
      } else if (it.type === 'image') {
        let img = imgCache.get(it.dataUrl);
        if (!img) { img = await pdf.embedPng(it.dataUrl); imgCache.set(it.dataUrl, img); }
        page.drawImage(img, { x: x1, y: y1, width: w, height: h });
      }
    }
    if (project && project.name) {
      pdf.setSubject('Project: ' + project.name);
      pdf.setKeywords(['Project: ' + project.name, 'You Can Sign Everything']);
      if (!pdf.getTitle()) pdf.setTitle(project.name);
      if (project.stamp) {
        const label = 'Project: ' + project.name.replace(/[^\x20-\x7E\xA0-\xFF]/g, '');
        for (const pg of pdf.getPages()) {
          const { x, y } = pg.getCropBox ? pg.getCropBox() : { x: 0, y: 0 };
          pg.drawText(label, { x: x + 18, y: y + 10, size: 7, font: helv, color: rgb(0.45, 0.45, 0.45) });
        }
      }
    }
    pdf.setProducer('You Can Sign Everything');
    pdf.setModificationDate(new Date());
  return pdf.save();
}

function currentProjectMeta() {
  return typeof activeProjectMeta === 'function' ? activeProjectMeta() : null;
}
function signedFileName(docName, project) {
  const base = docName.replace(/\.pdf$/i, '');
  return (project && project.name ? project.name + ' - ' : '') + base + ' - signed.pdf';
}

async function saveSigned() {
  if (!state.bytes) return;
  document.activeElement && document.activeElement.blur();
  try {
    const out = await buildSignedPdf();
    const suggested = signedFileName(state.name, currentProjectMeta());
    const p = await api.savePdf(suggested, out);
    if (p) {
      toast('Saved: ' + p, 4000);
      api.showInFolder(p);
    }
  } catch (e) {
    console.error(e);
    toast('Save failed: ' + e.message, 6000);
  }
}

// ---------------- signature modal ----------------
const sig = { open: false, kind: 'signature', field: null, tab: 'saved', list: [], phoneUrl: '' };

async function refreshSigs() {
  sig.list = await api.sigList();
  const grid = $('#savedGrid');
  grid.innerHTML = '';
  const mine = sig.list.filter((s) => s.kind === sig.kind);
  $('#savedEmpty').hidden = mine.length > 0;
  for (const s of mine) {
    const d = document.createElement('div');
    d.className = 'saved-item';
    d.innerHTML = '<img alt=""><span class="src"></span><button class="rm" title="Delete">×</button>';
    d.querySelector('img').src = s.dataUrl;
    d.querySelector('.src').textContent = (s.source === 'phone' ? '📱 phone · ' : '') + new Date(s.created).toLocaleDateString();
    d.querySelector('.rm').addEventListener('click', async (e) => {
      e.stopPropagation();
      await api.sigDelete(s.id);
      if (state.adopted[s.kind] === s.dataUrl) state.adopted[s.kind] = null;
      refreshSigs();
    });
    d.addEventListener('click', () => useSig(s.dataUrl, false));
    grid.append(d);
  }
  return mine.length;
}

async function openSigModal(kind, field) {
  sig.open = true;
  sig.field = field;
  $('#sigModal').hidden = false;
  const count = await setKind(kind);
  setTab(count ? 'saved' : 'draw');
}
function closeSigModal() {
  if (!sig.open) return;
  sig.open = false;
  $('#sigModal').hidden = true;
  api.phoneStop();
}
async function setKind(kind) {
  sig.kind = kind;
  $('#kindSwitch').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.kind === kind));
  $('#sigTitle').textContent = sig.field ? (kind === 'initial' ? 'Add your initials' : 'Add your signature') : 'My signatures';
  clearPad();
  drawTyped();
  const n = await refreshSigs();
  if (sig.tab === 'phone') startPhone();
  return n;
}
function setTab(tab) {
  if (sig.tab === 'phone' && tab !== 'phone') api.phoneStop();
  sig.tab = tab;
  $('#sigTabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.pane === tab));
  if (tab === 'phone') startPhone();
  if (tab === 'type') setTimeout(() => $('#typeName').focus(), 0);
}
$('#sigTabs').addEventListener('click', (e) => e.target.dataset.tab && setTab(e.target.dataset.tab));
$('#kindSwitch').addEventListener('click', (e) => e.target.dataset.kind && setKind(e.target.dataset.kind));
$('#sigClose').addEventListener('click', closeSigModal);
$('#sigModal').addEventListener('pointerdown', (e) => e.target.id === 'sigModal' && closeSigModal());

async function useSig(dataUrl, save, source) {
  if (save) await api.sigSave({ kind: sig.kind, dataUrl, source });
  state.adopted[sig.kind] = dataUrl;
  if (typeof onAdopted === 'function') onAdopted(sig.kind, dataUrl);
  if (sig.field) {
    const f = sig.field;
    closeSigModal();
    placeImage(f, sig.kind, dataUrl);
  } else {
    await refreshSigs();
    setTab('saved');
    toast((save ? 'Saved to My Signatures. ' : '') + (sig.kind === 'initial' ? 'Initials' : 'Signature') + (typeof proj !== 'undefined' && proj ? ' set for this project' : ' selected for this session'));
  }
}

// trim transparent edges so the image sits tightly on the line
function trimmed(canvas, pad = 10) {
  const ctx = canvas.getContext('2d');
  const { width: W, height: H } = canvas;
  const d = ctx.getImageData(0, 0, W, H).data;
  let x1 = W, y1 = H, x2 = -1, y2 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (d[(y * W + x) * 4 + 3] > 10) {
      if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
    }
  }
  if (x2 < 0) return null;
  x1 = Math.max(0, x1 - pad); y1 = Math.max(0, y1 - pad);
  x2 = Math.min(W - 1, x2 + pad); y2 = Math.min(H - 1, y2 + pad);
  const c = document.createElement('canvas');
  c.width = x2 - x1 + 1; c.height = y2 - y1 + 1;
  c.getContext('2d').drawImage(canvas, x1, y1, c.width, c.height, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

// draw pad
const pad = $('#drawPad');
const pctx = pad.getContext('2d');
let drawing = null, padInk = false;
function clearPad() {
  pctx.clearRect(0, 0, pad.width, pad.height);
  padInk = false;
  pctx.strokeStyle = '#ddd';
  pctx.lineWidth = 2;
  pctx.beginPath();
  pctx.moveTo(60, pad.height * 0.75);
  pctx.lineTo(pad.width - 60, pad.height * 0.75);
  pctx.stroke();
  pctx.fillStyle = '#bbb';
  pctx.font = '40px Segoe UI';
  pctx.fillText('×', 60, pad.height * 0.75 - 14);
}
function padPt(e) {
  const b = pad.getBoundingClientRect();
  return { x: ((e.clientX - b.left) / b.width) * pad.width, y: ((e.clientY - b.top) / b.height) * pad.height };
}
pad.addEventListener('pointerdown', (e) => {
  if (!padInk) pctx.clearRect(0, 0, pad.width, pad.height);
  padInk = true;
  pad.setPointerCapture(e.pointerId);
  drawing = [padPt(e)];
  pctx.fillStyle = INK;
  pctx.beginPath();
  pctx.arc(drawing[0].x, drawing[0].y, 3, 0, Math.PI * 2);
  pctx.fill();
});
pad.addEventListener('pointermove', (e) => {
  if (!drawing) return;
  const pt = padPt(e);
  const last = drawing[drawing.length - 1];
  drawing.push(pt);
  pctx.strokeStyle = INK;
  pctx.lineCap = pctx.lineJoin = 'round';
  const speed = Math.hypot(pt.x - last.x, pt.y - last.y);
  pctx.lineWidth = Math.max(3.5, 7 - speed * 0.08);
  pctx.beginPath();
  if (drawing.length > 2) {
    const prev = drawing[drawing.length - 3];
    pctx.moveTo((prev.x + last.x) / 2, (prev.y + last.y) / 2);
    pctx.quadraticCurveTo(last.x, last.y, (last.x + pt.x) / 2, (last.y + pt.y) / 2);
  } else {
    pctx.moveTo(last.x, last.y);
    pctx.lineTo(pt.x, pt.y);
  }
  pctx.stroke();
});
pad.addEventListener('pointerup', () => (drawing = null));
$('#drawClear').addEventListener('click', clearPad);
$('#drawUse').addEventListener('click', () => {
  const url = padInk && trimmed(pad);
  if (!url) return toast('Draw your ' + (sig.kind === 'initial' ? 'initials' : 'signature') + ' first');
  useSig(url, $('#drawSave').checked);
});

// typed
const tp = $('#typePreview');
function initialsOf(s) {
  const parts = s.trim().split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts.map((p) => p[0].toUpperCase()).join('') : s.trim();
}
function typedText() {
  const v = $('#typeName').value;
  return sig.kind === 'initial' ? initialsOf(v) : v.trim();
}
async function drawTyped() {
  const c = tp.getContext('2d');
  c.clearRect(0, 0, tp.width, tp.height);
  const t = typedText();
  if (!t) return;
  await document.fonts.load('700 120px "Dancing Script"');
  let size = 150;
  c.font = `700 ${size}px "Dancing Script"`;
  while (c.measureText(t).width > tp.width - 80 && size > 30) {
    size -= 6;
    c.font = `700 ${size}px "Dancing Script"`;
  }
  c.fillStyle = INK;
  c.textBaseline = 'alphabetic';
  c.fillText(t, 40, tp.height * 0.7);
}
$('#typeName').addEventListener('input', drawTyped);
$('#typeName').addEventListener('keydown', (e) => e.key === 'Enter' && $('#typeUse').click());
$('#typeUse').addEventListener('click', async () => {
  if (!typedText()) return toast('Type your name first');
  await drawTyped();
  useSig(trimmed(tp), $('#typeSave').checked);
});

// phone
async function startPhone() {
  $('#phoneStatus').className = 'phone-status';
  $('#phoneStatus').textContent = 'Creating secure link…';
  $('#phoneQr').removeAttribute('src');
  const name = $('#typeName').value.trim();
  const r = await api.phoneStart(sig.kind, name);
  sig.phoneUrl = r.url;
  $('#phoneQr').src = r.qr;
  $('#phoneStatus').textContent = 'Waiting for phone…';
}
api.onPhoneStatus((s) => {
  if (!sig.open || sig.tab !== 'phone') return;
  const el = $('#phoneStatus');
  if (s.error) { el.className = 'phone-status err'; el.textContent = s.error; }
  else if (!el.classList.contains('ok')) { el.className = 'phone-status ok'; el.textContent = 'Ready — waiting for your phone…'; }
});
api.onPhoneSignature((s) => {
  toast('📱 ' + (s.kind === 'initial' ? 'Initials' : 'Signature') + ' received from phone and saved');
  if (sig.open) {
    sig.kind = s.kind;
    useSig(s.dataUrl, false);
  } else {
    state.adopted[s.kind] = s.dataUrl;
    if (typeof onAdopted === 'function') onAdopted(s.kind, s.dataUrl);
  }
});
$('#phoneCopy').addEventListener('click', () => {
  navigator.clipboard.writeText(sig.phoneUrl);
  toast('Link copied');
});

// ---------------- top bar + drag/drop ----------------
async function openDialog() {
  const f = await api.openPdf();
  if (f) quickOpen(f.name, f.data);
}
$('#btnOpen').addEventListener('click', openDialog);
$('#btnOpen2').addEventListener('click', openDialog);
api.onOpenFile((f) => quickOpen(f.name, f.data));
// ---------- generic popup menu ----------
const FILES_ICON = '<svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2h8l4 4v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"/><path d="M16 2v4h4"/><path d="M4 6v14a2 2 0 0 0 2 2h10"/></svg>';
const OPEN_ICON = '<svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>';
const FOLDER_ICON = '<svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const SAVE_ICON = '<svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>';
function showPopup(items, x, y, anchorRight) {
  const m = $('#popMenu');
  m.innerHTML = '';
  for (const it of items) {
    if (it.sep) { const s = document.createElement('div'); s.className = 'menu-sep'; m.append(s); continue; }
    if (it.title) { const t = document.createElement('div'); t.className = 'menu-title'; t.textContent = it.title; m.append(t); continue; }
    const b = document.createElement('button');
    b.innerHTML = '<span class="mi"></span><span class="lbl"></span>';
    if (it.svg) b.querySelector('.mi').innerHTML = it.svg; else b.querySelector('.mi').textContent = it.icon || '';
    b.querySelector('.lbl').textContent = it.label;
    b.disabled = !!it.disabled;
    if (it.hint) b.title = it.hint;
    b.addEventListener('click', () => { hidePopup(); it.run(); });
    m.append(b);
  }
  m.hidden = false;
  const r = m.getBoundingClientRect();
  let left = anchorRight ? x - r.width : x;
  if (left + r.width > innerWidth - 8) left = innerWidth - r.width - 8;
  let top = y;
  if (top + r.height > innerHeight - 8) top = Math.max(8, y - r.height);
  m.style.left = Math.max(8, left) + 'px';
  m.style.top = top + 'px';
}
function hidePopup() { $('#popMenu').hidden = true; }
document.addEventListener('pointerdown', (e) => {
  if (!$('#popMenu').hidden && !e.target.closest('#popMenu') && !e.target.closest('#btnSave')) hidePopup();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hidePopup(); });

$('#btnSave').addEventListener('click', () => {
  if (!$('#popMenu').hidden) return hidePopup();
  const b = $('#btnSave').getBoundingClientRect();
  const inProject = typeof proj !== 'undefined' && proj;
  showPopup([
    { svg: SAVE_ICON, label: 'Export current PDF', run: saveSigned },
    { svg: FILES_ICON, label: 'Export all PDFs in project', disabled: !inProject,
      hint: inProject ? '' : 'Only available inside a project', run: () => exportAll() },
  ], b.right, b.bottom + 6, true);
});
$('#btnSigs').addEventListener('click', () => openSigModal(state.adopted.signature ? 'signature' : 'signature', null));
$('#chkFields').addEventListener('change', (e) => document.body.classList.toggle('hide-fields', !e.target.checked));
// field type tags can cover the printed field name, so they can be switched off (remembered)
function setTags(on) {
  document.body.classList.toggle('hide-tags', !on);
  $('#chkTags').checked = on;
  try { localStorage.setItem('showTags', on ? '1' : '0'); } catch {}
}
$('#chkTags').addEventListener('change', (e) => setTags(e.target.checked));
try { setTags(localStorage.getItem('showTags') !== '0'); } catch { setTags(true); }
// zoom that makes the widest page fill the viewer (phones open documents at this size)
function fitZoom() {
  const vw = $('#viewer').clientWidth || innerWidth;
  const w = Math.max(...state.pages.map((p) => p.page.getViewport({ scale: 1 }).width));
  return Math.max(0.2, Math.min(3, (vw - 16) / (w * BASE_SCALE)));
}
async function setZoom(z) {
  if (!state.doc) return;
  const min = TOUCH_UI ? Math.min(0.5, fitZoom()) : 0.5;
  state.zoom = Math.max(min, Math.min(3, Math.round(z * 100) / 100));
  closeMenu();
  await renderAll();
}
$('#btnZoomIn').addEventListener('click', () => setZoom(state.zoom + 0.1));
$('#btnZoomOut').addEventListener('click', () => setZoom(state.zoom - 0.1));
// pinch to zoom (touch): the pages scale live with CSS, then re-render sharp at the new zoom
if (TOUCH_UI) {
  const vw = $('#viewer');
  const pts = new Map();
  let pinch = null;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  vw.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && state.doc) {
      const [a, b] = [...pts.values()];
      const r = vw.getBoundingClientRect();
      pinch = { d0: dist(), ratio: 1, cx: (a.x + b.x) / 2 - r.left, cy: (a.y + b.y) / 2 - r.top, sl: vw.scrollLeft, st: vw.scrollTop };
      $('#pages').style.transformOrigin = `${pinch.cx + vw.scrollLeft}px ${pinch.cy + vw.scrollTop}px`;
    }
  });
  vw.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size === 2) {
      pinch.ratio = Math.max(0.3, Math.min(4, dist() / pinch.d0));
      $('#pages').style.transform = `scale(${pinch.ratio})`;
    }
  });
  const end = async (e) => {
    if (!pts.delete(e.pointerId) || !pinch || pts.size >= 2) return;
    const p = pinch;
    pinch = null;
    $('#pages').style.transform = '';
    if (Math.abs(p.ratio - 1) < 0.04) return;
    const before = state.zoom;
    await setZoom(state.zoom * p.ratio);
    const k = state.zoom / before; // keep the pinch centre under the fingers
    vw.scrollLeft = (p.sl + p.cx) * k - p.cx;
    vw.scrollTop = (p.st + p.cy) * k - p.cy;
  };
  vw.addEventListener('pointerup', end);
  vw.addEventListener('pointercancel', end);
}
window.addEventListener('wheel', (e) => {
  if (e.ctrlKey) { e.preventDefault(); setZoom(state.zoom + (e.deltaY < 0 ? 0.1 : -0.1)); }
}, { passive: false });

const viewer = $('#viewer');
['dragenter', 'dragover'].forEach((ev) => viewer.addEventListener(ev, (e) => {
  e.preventDefault();
  $('#drop').classList.add('over');
}));
viewer.addEventListener('dragleave', () => $('#drop').classList.remove('over'));
viewer.addEventListener('drop', async (e) => {
  e.preventDefault();
  $('#drop').classList.remove('over');
  const file = [...e.dataTransfer.files].find((f) => /\.pdf$/i.test(f.name));
  if (file) quickOpen(file.name, await file.arrayBuffer());
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

clearPad();
