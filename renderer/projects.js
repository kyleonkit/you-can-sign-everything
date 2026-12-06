/* global api, state, $, toast, loadPdf, buildSignedPdf, signedFileName, placeText, placeImage, fieldDone,
   fieldById, openSigModal, closeMenu, openDialog */
// Projects: group PDFs, remember repeat info, auto-fill, export all.

let proj = null; // full project.json of the open project (null = quick-sign mode)
let curDocId = null;
let sessionAdopted = { signature: null, initial: null }; // quick-sign mode signatures
let memory = {}; // values remembered from every document: key -> {label, value}

// ---------- small text prompt ----------
function askText(title, { placeholder = '', value = '', placeholder2 = null, value2 = '' } = {}) {
  return new Promise((resolve) => {
    const m = $('#askModal'), a = $('#askInput'), b = $('#askInput2');
    $('#askTitle').textContent = title;
    a.placeholder = placeholder; a.value = value;
    b.hidden = placeholder2 === null;
    b.placeholder = placeholder2 || ''; b.value = value2;
    m.hidden = false;
    setTimeout(() => { a.focus(); a.select(); }, 0);
    const done = (ok) => {
      m.hidden = true;
      $('#askOk').onclick = $('#askCancel').onclick = a.onkeydown = b.onkeydown = null;
      if (!ok || !a.value.trim()) return resolve(null);
      resolve(placeholder2 === null ? a.value.trim() : [a.value.trim(), b.value.trim()]);
    };
    $('#askOk').onclick = () => done(true);
    $('#askCancel').onclick = () => done(false);
    a.onkeydown = b.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); if (!b.hidden && e.target === a) b.focus(); else done(true); }
      if (e.key === 'Escape') { e.stopPropagation(); done(false); }
    };
  });
}

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const today = () => new Date().toISOString().slice(0, 10);

function showScreen(name) {
  closeMenu();
  document.body.dataset.screen = name;
  $('#btnOpen').hidden = name === 'editor' && !!proj;
  renderCrumbs();
  if (name === 'editor') refreshTree();
  $('#btnNext').hidden = !(name === 'editor' && proj && proj.docs.length > 1);
  updateAutofillButton();
}

// ---------- breadcrumb: Projects › Project › Document ----------
function renderCrumbs() {
  const nav = $('#crumbs');
  nav.innerHTML = '';
  const screen = document.body.dataset.screen;
  const items = [{ label: 'Projects', go: screen !== 'home' ? goHome : null }];
  if (proj) items.push({ label: proj.quick ? '⚡ Quick sign' : proj.name, go: screen === 'editor' ? backToProject : null });
  else if (screen === 'editor' && state.doc) items.push({ label: 'Quick sign' });
  if (screen === 'editor' && (proj || state.doc)) items.push({ label: state.doc ? state.name || 'Document' : 'No document open' });
  items.forEach((it, i) => {
    if (i) {
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = '›';
      nav.append(sep);
    }
    const el = document.createElement(it.go ? 'button' : 'span');
    el.className = 'crumb' + (i === items.length - 1 ? ' current' : '');
    el.textContent = (i === 0 ? '🏠 ' : '') + it.label;
    el.title = it.label;
    if (it.go) el.addEventListener('click', it.go);
    nav.append(el);
  });
}
// ---------- documents tree (editor sidebar) ----------
const treeOpen = new Set();
try { JSON.parse(localStorage.getItem('treeOpen') || '[]').forEach((id) => treeOpen.add(id)); } catch {}
const treeDocs = {}; // projectId -> docs (other projects, loaded when expanded)
let treeProjects = [];
const saveTreeOpen = () => { try { localStorage.setItem('treeOpen', JSON.stringify([...treeOpen])); } catch {} };

async function refreshTree() {
  try { treeProjects = await api.projList(); } catch { treeProjects = []; }
  renderTree();
}
function fileStatus(d) {
  if (d.fields && d.filled >= d.fields) return 'done';
  return d.filled > 0 ? 'prog' : '';
}
async function toggleFolder(id) {
  if (treeOpen.has(id)) treeOpen.delete(id);
  else {
    treeOpen.add(id);
    if (!(proj && proj.id === id) && !treeDocs[id]) {
      try { treeDocs[id] = (await api.projGet(id)).docs; } catch { treeDocs[id] = []; }
    }
  }
  saveTreeOpen();
  renderTree();
}
async function openFromTree(pid, did) {
  if (proj && proj.id === pid && curDocId === did) return;
  if (!proj || proj.id !== pid) await loadProject(pid);
  else await flushDocSave();
  delete treeDocs[pid];
  openDoc(did);
}
// phones: the navigator is a drawer opened with the ☰ button
function setNav(open) { document.body.classList.toggle('nav-open', !!open); }
$('#btnNav').addEventListener('click', () => setNav(!document.body.classList.contains('nav-open')));
$('#navBack').addEventListener('click', () => setNav(false));
function renderTree() {
  const box = $('#docTree');
  if (!box) return;
  box.innerHTML = '';
  const folder = (id, name, docs, { current = false, quick = false } = {}) => {
    const f = document.createElement('div');
    f.className = 'folder' + (current ? ' current' : '') + (quick || treeOpen.has(id) ? '' : ' closed');
    const row = document.createElement('button');
    row.className = 'row';
    row.innerHTML = '<span class="tw">▾</span><span>📁</span><span class="nm"></span><span class="n"></span>';
    row.querySelector('.nm').textContent = name;
    row.title = name;
    row.querySelector('.n').textContent = docs ? docs.length : '';
    if (!quick) row.addEventListener('click', () => toggleFolder(id));
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (quick) return showPopup([{ svg: SAVE_ICON, label: 'Export current PDF', run: saveSigned }], e.clientX, e.clientY);
      showPopup([
        { title: name },
        { svg: FILES_ICON, label: 'Export all PDFs in project', disabled: !docs || !docs.length, run: () => exportAll(id) },
        { svg: OPEN_ICON, label: 'Add PDFs…', run: () => addPdfsTo(id) },
        { sep: true },
        { svg: FOLDER_ICON, label: 'Open project page', run: async () => { await flushDocSave(); openProject(id); } },
      ], e.clientX, e.clientY);
    });
    f.append(row);
    if (!quick) makeDropTarget(f, id);
    const files = document.createElement('div');
    files.className = 'files';
    if (docs && docs.length) {
      for (const d of docs) {
        const r = document.createElement('button');
        const active = quick || (current && d.id === curDocId);
        r.className = 'row file ' + fileStatus(d) + (active ? ' active' : '');
        r.innerHTML = '<span class="ico"><svg viewBox="0 0 20 24" width="17" height="20" aria-hidden="true"><path d="M3 1h10l6 6v14a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2z" fill="#FFC000"/><path d="M13 1v4a2 2 0 0 0 2 2h4z" fill="#c98f00"/><text x="10" y="18.2" font-size="6.6" font-weight="800" text-anchor="middle" fill="#1a1400" font-family="Segoe UI, Arial, sans-serif">PDF</text></svg></span><span class="nm"></span>';
        r.querySelector('.nm').textContent = d.name;
        r.title = d.name + (d.fields ? ` — ${d.filled}/${d.fields} fields` : '');
        if (!quick) {
          r.addEventListener('click', () => openFromTree(id, d.id));
          r.draggable = true;
          r.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('application/x-ysedoc', JSON.stringify({ pid: id, did: d.id }));
            e.dataTransfer.effectAllowed = 'move';
            r.classList.add('dragging');
          });
          r.addEventListener('dragend', () => r.classList.remove('dragging'));
        }
        r.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          if (quick) return showPopup([{ svg: SAVE_ICON, label: 'Export current PDF', run: saveSigned }], e.clientX, e.clientY);
          showPopup([
            { title: d.name },
            { svg: OPEN_ICON, label: 'Open', disabled: active, run: () => openFromTree(id, d.id) },
            { svg: SAVE_ICON, label: 'Export this PDF', run: () => exportDoc(id, d.id) },
            { svg: FILES_ICON, label: 'Export all PDFs in project', run: () => exportAll(id) },
            { svg: FOLDER_ICON, label: 'Move to project…', disabled: treeProjects.filter((p) => p.id !== id).length === 0, run: () => moveDocMenu(id, d.id, e.clientX, e.clientY) },
          ], e.clientX, e.clientY);
        });
        files.append(r);
      }
    } else if (docs) {
      files.innerHTML = '<div class="empty-row">No PDFs yet</div>';
    } else {
      files.innerHTML = '<div class="empty-row">Loading…</div>';
    }
    f.append(files);
    box.append(f);
  };
  if (!proj && state.name) folder('quick', 'Quick sign', [{ id: 'q', name: state.name, filled: 0, fields: 0 }], { quick: true });
  const list = treeProjects.slice();
  if (proj && !list.some((p) => p.id === proj.id)) list.unshift({ id: proj.id, name: proj.name });
  // most recently opened project at the top
  list.sort((a, b) => (b.accessed || b.updated || '').localeCompare(a.accessed || a.updated || ''));
  for (const p of list) {
    const isCur = !!proj && p.id === proj.id;
    if (!isCur && treeOpen.has(p.id) && !treeDocs[p.id]) {
      api.projGet(p.id).then((x) => { treeDocs[p.id] = x.docs; renderTree(); }).catch(() => {});
    }
    const label = p.quick || (isCur && proj.quick) ? '⚡ Quick sign' : isCur ? proj.name : p.name;
    if (p.quick && !(isCur ? proj.docs.length : p.docCount)) continue; // hide while empty
    folder(p.id, label, isCur ? proj.docs : treeDocs[p.id], { current: isCur });
  }
  if (!list.length && !state.name) box.innerHTML = '<div class="empty-row">No projects yet</div>';
}

// "Move to project…" (the touch-friendly way to do what dragging does on the desktop)
function moveDocMenu(from, did, x, y) {
  const targets = treeProjects.filter((p) => p.id !== from)
    .sort((a, b) => (b.accessed || b.updated || '').localeCompare(a.accessed || a.updated || ''));
  showPopup([{ title: 'Move to…' }, ...targets.map((p) => ({
    icon: p.quick ? '⚡' : '📁', label: p.quick ? 'Quick sign' : p.name, run: () => moveDoc(from, did, p.id),
  }))], x, y);
}

// Drag a PDF onto another project folder to move it; drop files from Explorer to add them.
function makeDropTarget(folderEl, pid) {
  const ok = (e) => e.dataTransfer && [...e.dataTransfer.types].some((t) => t === 'application/x-ysedoc' || t === 'Files');
  folderEl.addEventListener('dragover', (e) => {
    if (!ok(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = [...e.dataTransfer.types].includes('Files') ? 'copy' : 'move';
    folderEl.classList.add('drop-over');
  });
  folderEl.addEventListener('dragleave', (e) => { if (!folderEl.contains(e.relatedTarget)) folderEl.classList.remove('drop-over'); });
  folderEl.addEventListener('drop', async (e) => {
    if (!ok(e)) return;
    e.preventDefault();
    e.stopPropagation();
    folderEl.classList.remove('drop-over');
    const raw = e.dataTransfer.getData('application/x-ysedoc');
    if (raw) {
      const { pid: from, did } = JSON.parse(raw);
      return moveDoc(from, did, pid);
    }
    const files = [...e.dataTransfer.files].filter((f) => /\.pdf$/i.test(f.name));
    if (!files.length) return toast('Only PDF files can be added');
    const payload = [];
    for (const f of files) payload.push({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
    const r = await api.projAddBytes(pid, payload);
    afterProjectChanged(pid, r.docs);
    toast(`Added ${files.length} PDF${files.length === 1 ? '' : 's'}`);
  });
}
function afterProjectChanged(pid, docs) {
  if (proj && proj.id === pid) proj.docs = docs; else treeDocs[pid] = docs;
  treeOpen.add(pid);
  saveTreeOpen();
  refreshTree();
}
async function moveDoc(from, did, to) {
  if (from === to) return;
  const movingOpen = proj && proj.id === from && curDocId === did;
  await flushDocSave();
  let r;
  try { r = await api.docMove(from, did, to); } catch (e) { return toast('Could not move: ' + e.message, 5000); }
  if (!r) return;
  delete treeDocs[from];
  delete treeDocs[to];
  if (movingOpen) {
    await loadProject(to); // the open document now lives in the target project
    curDocId = did;
    editorDoc = { pid: to, did };
    try { localStorage.setItem('lastDoc', JSON.stringify({ pid: to, did })); } catch {}
    renderCrumbs();
    updateAutofillButton();
  } else if (proj && (proj.id === from || proj.id === to)) {
    proj.docs = proj.id === from ? r.from : r.to;
  }
  treeOpen.add(to);
  saveTreeOpen();
  await refreshTree();
  const target = treeProjects.find((p) => p.id === to);
  toast(`Moved to ${target && target.quick ? 'Quick sign' : target ? target.name : 'project'}`);
  if (document.body.dataset.screen === 'project' && proj) renderProject();
}
async function addPdfsTo(pid) {
  const r = await api.projAddFiles(pid);
  if (r) afterProjectChanged(pid, r.docs);
}
async function newProjectFromNav() {
  const name = await askText('New project', { placeholder: 'e.g. 2027 Apartment Lease' });
  if (!name) return;
  const p = await api.projCreate(name);
  await api.projTouch(p.id).catch(() => {});
  treeOpen.add(p.id);
  treeDocs[p.id] = [];
  saveTreeOpen();
  await refreshTree();
  toast(TOUCH_UI ? `Created "${p.name}" — long-press it → Add PDFs…` : `Created "${p.name}" — drag PDFs onto it, or right-click it → Add PDFs…`, 5000);
}

async function backToProject() {
  const id = proj && proj.id;
  await flushDocSave();
  if (id) openProject(id); else goHome();
}

// ---------- home ----------
async function goHome() {
  await flushDocSave();
  proj = null;
  curDocId = null;
  state.adopted = sessionAdopted;
  showScreen('home');
  const list = await api.projList();
  const grid = $('#projGrid');
  grid.innerHTML = '';
  list.sort((a, b) => b.quick - a.quick); // Quick sign first
  const visible = list.filter((p) => !p.quick || p.docCount);
  $('#projEmpty').hidden = visible.some((p) => !p.quick);
  renderMemory();
  for (const p of visible) {
    const c = document.createElement('button');
    c.className = 'proj-card' + (p.quick ? ' quick' : '');
    const pct = p.docCount ? Math.round((p.done / p.docCount) * 100) : 0;
    c.innerHTML = '<h4></h4><div class="meta"></div><div class="meta"></div><div class="bar"><i></i></div><div class="card-actions"><span class="btn small primary start">▶ Start</span></div>';
    c.querySelector('h4').textContent = p.quick ? '⚡ Quick sign' : p.name;
    c.querySelectorAll('.meta')[0].textContent = p.quick
      ? `${p.docCount} PDF${p.docCount === 1 ? '' : 's'} opened without a project`
      : `${p.docCount} document${p.docCount === 1 ? '' : 's'} · ${p.done} complete`;
    c.querySelectorAll('.meta')[1].textContent = 'Updated ' + fmtDate(p.updated);
    c.querySelector('.bar i').style.width = pct + '%';
    c.addEventListener('click', () => openProject(p.id));
    c.querySelector('.start').addEventListener('click', async (e) => {
      e.stopPropagation();
      await openProject(p.id);
      startSigning();
    });
    grid.append(c);
  }
}

async function quickOpen(name, data) {
  await flushDocSave();
  const q = await api.projQuick();
  const before = new Set(q.docs.map((d) => d.id));
  const r = await api.projAddBytes(q.id, [{ name, data: new Uint8Array(data) }]);
  const added = r.docs.find((d) => !before.has(d.id));
  await loadProject(q.id);
  await openDoc(added.id);
}

// ---------- project view ----------
async function loadProject(id) {
  await flushDocSave();
  proj = await api.projGet(id);
  proj.data = proj.data || {};
  proj.settings = proj.settings || {};
  proj.adopted = proj.adopted || { signature: null, initial: null };
  curDocId = null;
  state.adopted = { ...proj.adopted };
  treeOpen.add(proj.id);
  const now = new Date().toISOString();
  const tp = treeProjects.find((p) => p.id === id);
  if (tp) tp.accessed = now;
  api.projTouch(id).catch(() => {});
}
async function openProject(id) {
  await loadProject(id);
  renderProject();
  showScreen('project');
}

function docStatus(d) {
  if (d.fields && d.filled >= d.fields) return ['Complete', 'done'];
  if (d.filled > 0) return [`In progress · ${d.filled}/${d.fields}`, 'prog'];
  return ['Not started', ''];
}

// Open the first document that isn't finished (or the first one if all are done).
function nextDoc(afterId) {
  const docs = proj.docs;
  const from = afterId ? docs.findIndex((d) => d.id === afterId) + 1 : 0;
  const open = (d) => !(d.fields && d.filled >= d.fields);
  return docs.slice(from).find(open) || docs.slice(0, from).find(open) || null;
}
function startSigning() {
  if (!proj.docs.length) return $('#btnAddPdfs').click();
  const d = nextDoc() || proj.docs[0];
  openDoc(d.id);
}

function renderProject() {
  document.body.classList.toggle('quick-proj', !!proj.quick);
  $('#projName').textContent = proj.quick ? '⚡ Quick sign' : proj.name;
  const started = proj.docs.some((d) => d.filled > 0);
  const allDone = proj.docs.length && !nextDoc();
  $('#btnStart').textContent = !proj.docs.length ? '+ Add PDFs to start' : allDone ? '▶ Review documents' : started ? '▶ Continue signing' : '▶ Start signing';
  const list = $('#docList');
  list.innerHTML = '';
  $('#docEmpty').hidden = proj.docs.length > 0;
  for (const d of proj.docs) {
    const row = document.createElement('div');
    row.className = 'doc-row';
    const [label, cls] = docStatus(d);
    row.innerHTML = '<div class="ico">PDF</div><div class="nm"><b></b><span></span></div><span class="chip"></span><button class="rm" title="Remove from project">×</button>';
    row.querySelector('b').textContent = d.name;
    row.querySelector('.nm span').textContent = 'Added ' + fmtDate(d.added) + (d.updated ? ' · edited ' + fmtDate(d.updated) : '');
    const chip = row.querySelector('.chip');
    chip.textContent = label;
    if (cls) chip.classList.add(cls);
    row.querySelector('.rm').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!(await api.confirm(`Remove "${d.name}" from this project?`, 'The file and its progress go to the Recycle Bin.', 'Remove'))) return;
      proj.docs = (await api.docRemove(proj.id, d.id)).docs;
      renderProject();
    });
    row.addEventListener('click', () => openDoc(d.id));
    list.append(row);
  }
  renderDataList();
  for (const b of document.querySelectorAll('.adopt')) {
    const k = b.dataset.kind;
    b.innerHTML = '';
    if (proj.adopted[k]) {
      const img = document.createElement('img');
      img.src = proj.adopted[k];
      b.append(img);
    } else b.textContent = k === 'initial' ? 'No initials yet' : 'No signature yet';
  }
  $('#chkStamp').checked = !!proj.settings.stamp;
}

function renderDataList() {
  const box = $('#dataList');
  box.innerHTML = '';
  const entries = Object.entries(proj.data);
  if (!entries.length) {
    box.innerHTML = '<p class="hint" style="font-style:italic">Nothing yet — type into a labeled field (like "Full Name") and it is remembered here.</p>';
    return;
  }
  for (const [key, { label, value }] of entries) {
    const r = document.createElement('div');
    r.className = 'data-row';
    r.innerHTML = '<span class="k"></span><input /><button title="Forget">×</button>';
    r.querySelector('.k').textContent = label;
    r.querySelector('.k').title = label;
    const inp = r.querySelector('input');
    inp.value = value;
    inp.addEventListener('change', () => {
      proj.data[key] = { label, value: inp.value.trim() };
      saveProjectSoon();
    });
    r.querySelector('button').addEventListener('click', () => {
      delete proj.data[key];
      saveProjectSoon();
      renderDataList();
    });
    box.append(r);
  }
}

function renderMemory() {
  const box = $('#memList');
  box.innerHTML = '';
  const entries = Object.entries(memory).sort((a, b) => a[1].label.localeCompare(b[1].label));
  $('#memEmpty').hidden = entries.length > 0;
  for (const [key, { label, value }] of entries) {
    const r = document.createElement('div');
    r.className = 'data-row';
    r.innerHTML = '<span class="k"></span><input /><button title="Forget">×</button>';
    r.querySelector('.k').textContent = label;
    r.querySelector('.k').title = label;
    const inp = r.querySelector('input');
    inp.value = value;
    inp.addEventListener('change', async () => {
      const v = inp.value.trim();
      if (!v) return;
      memory[key] = { label, value: v };
      memory = await api.memSet(key, memory[key]);
    });
    r.querySelector('button').addEventListener('click', async () => {
      memory = await api.memSet(key, null);
      renderMemory();
    });
    box.append(r);
  }
}

let projTimer = null;
function saveProjectSoon() {
  if (!proj) return;
  const id = proj.id;
  const patch = { name: proj.name, data: proj.data, settings: proj.settings, adopted: proj.adopted };
  clearTimeout(projTimer);
  projTimer = setTimeout(() => api.projUpdate(id, patch).catch((e) => toast('Could not save project: ' + e.message)), 300);
}

// ---------- documents ----------
async function openDoc(did) {
  setNav(false);
  const r = await api.docLoad(proj.id, did);
  curDocId = did;
  try { localStorage.setItem('lastDoc', JSON.stringify({ pid: proj.id, did })); } catch {}
  editorDoc = { pid: proj.id, did };
  showScreen('editor');
  const fresh = !r.saved;
  await loadPdf(r.name, r.data, r.saved);
  renderTree();
  if (fresh && curDocId === did) {
    const n = await runAutofill(false);
    if (n) toast(`⚡ Auto-filled ${n} field${n === 1 ? '' : 's'} from remembered info`, 3500);
  }
}

let docTimer = null, docPending = false;
function scheduleDocSave() {
  if (!proj || !curDocId) return;
  docPending = true;
  clearTimeout(docTimer);
  docTimer = setTimeout(saveDocNow, 500);
}
async function saveDocNow() {
  clearTimeout(docTimer);
  if (!docPending || !proj || !curDocId) return;
  docPending = false;
  const saved = { fields: state.fields, placed: state.placed };
  const stats = { fields: state.fields.length, filled: state.fields.filter(fieldDone).length };
  try {
    const r = await api.docSave(proj.id, curDocId, saved, stats);
    if (proj && r.id === proj.id) { proj.docs = r.docs; renderTree(); }
  } catch (e) {
    toast('Could not save progress: ' + e.message, 5000);
  }
}
async function flushDocSave() {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  clearTimeout(projTimer);
  if (proj) await api.projUpdate(proj.id, { name: proj.name, data: proj.data, settings: proj.settings, adopted: proj.adopted }).catch(() => {});
  await saveDocNow();
}

// ---------- learn + auto-fill ----------
const SYNONYMS = {
  fullname: 'name', printname: 'name', printedname: 'name', yourname: 'name', name: 'name', nameprinted: 'name',
  phonenumber: 'phone', telephone: 'phone', telephonenumber: 'phone', tel: 'phone', cell: 'phone', cellphone: 'phone', mobile: 'phone', phone: 'phone',
  emailaddress: 'email', email: 'email', streetaddress: 'address', homeaddress: 'address', mailingaddress: 'address', address: 'address',
};
function keyOf(label) {
  if (!label) return null;
  const k = label.toLowerCase().replace(/[^a-z0-9#]/g, '');
  if (!k || k.length > 40 || k === 'customfield') return null;
  return SYNONYMS[k] || k;
}
function projectValueFor(f) {
  if (f.guess !== 'text') return null;
  const k = keyOf(f.label);
  if (!k) return null;
  return (proj && proj.data[k] && proj.data[k].value) || (memory[k] && memory[k].value) || null;
}
function learnFromPlaced(it) {
  const f = fieldById(it.fieldId);
  if (!f || f.guess !== 'text') return;
  const key = keyOf(f.label);
  const value = (it.value || '').trim();
  if (!key || !value) return;
  let isNew = false;
  if (!memory[key] || memory[key].value !== value) {
    isNew = !memory[key];
    memory[key] = { label: f.label, value };
    api.memSet(key, memory[key]).catch(() => {});
  }
  if (proj && !proj.quick && (!proj.data[key] || proj.data[key].value !== value)) {
    isNew = isNew || !proj.data[key];
    proj.data[key] = { label: f.label, value };
    saveProjectSoon();
  }
  if (isNew) toast(`Remembered "${f.label}" — it will fill in automatically next time`);
  updateAutofillButton();
}
function autofillCandidates(withSigs) {
  return state.fields.filter((f) => {
    if (fieldDone(f)) return false;
    if (f.guess === 'date') return true;
    if (f.guess === 'signature' || f.guess === 'initial') return withSigs && !!state.adopted[f.guess];
    return !!projectValueFor(f);
  });
}
async function runAutofill(withSigs) {
  const list = autofillCandidates(withSigs);
  for (const f of list) {
    if (f.guess === 'date') placeText(f, new Date().toLocaleDateString());
    else if (f.guess === 'signature' || f.guess === 'initial') await placeImage(f, f.guess, state.adopted[f.guess]);
    else placeText(f, projectValueFor(f));
  }
  return list.length;
}
function updateAutofillButton() {
  const b = $('#btnAutofill');
  if (!b) return;
  const show = document.body.dataset.screen === 'editor';
  b.hidden = !show;
  if (!show) return;
  const n = autofillCandidates(true).length;
  b.disabled = n === 0;
  b.textContent = TOUCH_UI ? (n ? `⚡ ${n}` : '⚡') : n ? `⚡ Auto-fill (${n})` : '⚡ Auto-fill';
  if (TOUCH_UI) b.title = n ? `Auto-fill ${n} field${n === 1 ? '' : 's'}` : 'Auto-fill';
}
function onAdopted(kind, dataUrl) {
  if (!proj) { sessionAdopted[kind] = dataUrl; return; }
  proj.adopted[kind] = dataUrl;
  saveProjectSoon();
  if (document.body.dataset.screen === 'project') renderProject();
  updateAutofillButton();
}
function activeProjectMeta() {
  return proj && !proj.quick ? { name: proj.name, stamp: !!proj.settings.stamp } : null;
}

// ---------- export all ----------
const metaOf = (p) => (p.quick ? { name: '', stamp: false } : { name: p.name, stamp: !!(p.settings && p.settings.stamp) });
async function projectById(pid) {
  return proj && proj.id === pid ? proj : api.projGet(pid);
}
async function exportAll(pid) {
  await flushDocSave();
  const p = await projectById(pid || proj.id);
  if (!p.docs.length) return toast('Add some PDFs first');
  const meta = metaOf(p);
  const dir = await api.exportFolder(`${p.quick ? 'Quick sign' : p.name} - Signed ${today()}`);
  if (!dir) return;
  let ok = 0;
  const failed = [];
  for (const [i, d] of p.docs.entries()) {
    toast(`Exporting ${i + 1} of ${p.docs.length}: ${d.name}`, 60000);
    try {
      const r = await api.docLoad(p.id, d.id);
      const bytes = await buildSignedPdf(new Uint8Array(r.data), (r.saved && r.saved.placed) || [], meta);
      await api.exportWrite(dir, signedFileName(d.name, meta), bytes);
      ok++;
    } catch (e) {
      console.error(e);
      failed.push(d.name);
    }
  }
  toast(failed.length ? `Exported ${ok}; failed: ${failed.join(', ')}` : `Exported ${ok} signed PDF${ok === 1 ? '' : 's'} to ${dir}`, 6000);
  window.__lastOpened = await api.openFolder(dir); // open the export folder itself
  return { dir, ok, failed };
}

// Export one document of any project (the open one goes through the normal save path)
async function exportDoc(pid, did) {
  if (proj && proj.id === pid && curDocId === did) return saveSigned();
  await flushDocSave();
  const p = await projectById(pid);
  const d = p.docs.find((x) => x.id === did);
  if (!d) return;
  const meta = metaOf(p);
  try {
    const r = await api.docLoad(pid, did);
    const bytes = await buildSignedPdf(new Uint8Array(r.data), (r.saved && r.saved.placed) || [], meta);
    const out = await api.savePdf(signedFileName(d.name, meta), bytes);
    if (out) { toast('Saved: ' + out, 4000); api.showInFolder(out); }
  } catch (e) {
    toast('Export failed: ' + e.message, 6000);
  }
}

// ---------- wiring ----------
$('#brand').addEventListener('click', goHome);
$('#btnAddMem').addEventListener('click', async () => {
  const r = await askText('Remember info', { placeholder: 'Field label, e.g. Full Name', placeholder2: 'Value' });
  if (!r || !r[1]) return;
  const key = keyOf(r[0]);
  if (!key) return toast('Use a short label like "Full Name"');
  memory = await api.memSet(key, { label: r[0], value: r[1] });
  renderMemory();
});
$('#btnQuick').addEventListener('click', openDialog);
// back to the main PDF view (reopens the last document, or the empty PDF view)
for (const id of ['#btnBackMain1', '#btnBackMain2']) $(id).addEventListener('click', closeOverlay);
$('#overlayBack').addEventListener('click', closeOverlay);
$('#btnProjToHome').addEventListener('click', goHome);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const scr = document.body.dataset.screen;
  const modalOpen = ['#askModal', '#sigModal', '#settingsModal'].some((m) => !$(m).hidden);
  if ((scr === 'home' || scr === 'project') && !modalOpen) closeOverlay();
});
$('#btnNavNewProj').addEventListener('click', (e) => { e.stopPropagation(); newProjectFromNav(); });
$('#btnNewProj').addEventListener('click', async () => {
  const name = await askText('New project', { placeholder: 'e.g. 2027 Apartment Lease' });
  if (!name) return;
  const p = await api.projCreate(name);
  openProject(p.id);
});
$('#projName').addEventListener('click', async () => {
  if (proj.quick) return;
  const name = await askText('Rename project', { value: proj.name });
  if (!name) return;
  proj.name = name;
  await api.projUpdate(proj.id, { name });
  renderProject();
  renderCrumbs();
});
$('#btnDelProj').addEventListener('click', async () => {
  if (!(await api.confirm(`Delete project "${proj.name}"?`, `Its ${proj.docs.length} document(s) and saved info go to the Recycle Bin.`, 'Delete'))) return;
  await api.projDelete(proj.id);
  proj = null;
  goHome();
});
$('#btnAddPdfs').addEventListener('click', async () => {
  const r = await api.projAddFiles(proj.id);
  if (r) { proj.docs = r.docs; renderProject(); }
});
$('#btnExportAll').addEventListener('click', () => exportAll());
$('#btnStart').addEventListener('click', startSigning);
$('#btnNext').addEventListener('click', async () => {
  const cur = curDocId;
  await flushDocSave();
  const d = nextDoc(cur);
  if (!d || d.id === cur) {
    toast('✓ Every document in this project is complete');
    return openProject(proj.id);
  }
  openDoc(d.id);
});
$('#docEmpty').addEventListener('click', () => $('#btnAddPdfs').click());
$('#btnAddData').addEventListener('click', async () => {
  const r = await askText('Add auto-fill info', { placeholder: 'Field label, e.g. Full Name', placeholder2: 'Value' });
  if (!r || !r[1]) return;
  const key = keyOf(r[0]);
  if (!key) return toast('Use a short label like "Full Name"');
  proj.data[key] = { label: r[0], value: r[1] };
  saveProjectSoon();
  renderDataList();
});
$('#chkStamp').addEventListener('change', (e) => {
  proj.settings.stamp = e.target.checked;
  saveProjectSoon();
});
document.querySelectorAll('.adopt').forEach((b) => b.addEventListener('click', () => openSigModal(b.dataset.kind, null)));
$('#btnAutofill').addEventListener('click', async () => {
  const n = await runAutofill(true);
  toast(n ? `⚡ Auto-filled ${n} field${n === 1 ? '' : 's'}` : 'Nothing to auto-fill');
});

const area = $('#docArea');
['dragenter', 'dragover'].forEach((ev) => area.addEventListener(ev, (e) => { e.preventDefault(); area.classList.add('over'); }));
area.addEventListener('dragleave', (e) => { if (!area.contains(e.relatedTarget)) area.classList.remove('over'); });
area.addEventListener('drop', async (e) => {
  e.preventDefault();
  area.classList.remove('over');
  const files = [...e.dataTransfer.files].filter((f) => /\.pdf$/i.test(f.name));
  if (!files.length) return toast('Only PDF files can be added');
  const payload = [];
  for (const f of files) payload.push({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
  proj.docs = (await api.projAddBytes(proj.id, payload)).docs;
  renderProject();
  toast(`Added ${files.length} PDF${files.length === 1 ? '' : 's'}`);
});

document.querySelectorAll('.toggle-head').forEach((b) => {
  const sec = document.getElementById(b.dataset.sec);
  try { if (localStorage.getItem('collapsed-' + sec.id) === '1') sec.classList.add('collapsed'); } catch {}
  b.addEventListener('click', () => {
    sec.classList.toggle('collapsed');
    try { localStorage.setItem('collapsed-' + sec.id, sec.classList.contains('collapsed') ? '1' : '0'); } catch {}
  });
});

window.addEventListener('beforeunload', () => { saveDocNow(); });

// ---------- version + auto-update status ----------
let appVer = '';
function renderUpdate(u) {
  const box = $('#updateArea');
  box.innerHTML = '';
  const add = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; e.textContent = text; box.append(e); return e; };
  if (u && u.status === 'downloading') add('span', 'upd', `Downloading update ${u.version || ''}… ${u.percent || 0}%`);
  if (u && u.status === 'ready') {
    add('span', 'upd', `Update ${u.version} ready`);
    const b = add('button', 'btn small primary', TOUCH_UI ? 'Install update' : 'Restart to update');
    b.title = 'Your progress is saved first';
    b.addEventListener('click', async () => {
      b.disabled = true;
      await flushDocSave();
      api.updateInstall();
    });
  }
  const v = add('span', 'ver', 'v' + appVer);
  v.title = 'Settings / check for updates';
  v.addEventListener('click', openSettings);
  renderSettingsStatus(u);
}

// ---------- settings ----------
let forcePending = false;
let lastUpdate = null;
function renderSettingsStatus(u) {
  if (u) lastUpdate = u;
  u = lastUpdate || {};
  const el = $('#setStatus');
  if (!el) return;
  $('#setVersion').textContent = 'v' + appVer;
  const map = {
    checking: ['Checking GitHub…', 'busy'],
    downloading: [`Downloading v${u.version || ''}… ${u.percent || 0}%`, 'busy'],
    ready: [TOUCH_UI ? `v${u.version} downloaded, tap Install update` : `v${u.version} downloaded, installs when you close the app`, 'ok'],
    current: ['Up to date', 'ok'],
    error: ['Error: ' + (u.error || 'unknown'), 'err'],
  };
  const [text, cls] = map[u.status] || ['Not checked yet', ''];
  el.textContent = forcePending && u.status !== 'error' && u.status !== 'current' ? text + ' (will install automatically)' : text;
  el.className = cls;
}
function openSettings() {
  renderSettingsStatus();
  $('#settingsModal').hidden = false;
}
$('#btnSettings').addEventListener('click', openSettings);
$('#settingsClose').addEventListener('click', () => ($('#settingsModal').hidden = true));
$('#settingsModal').addEventListener('pointerdown', (e) => { if (e.target.id === 'settingsModal') $('#settingsModal').hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#settingsModal').hidden = true; });
async function checkNow() {
  const el = $('#setStatus');
  el.textContent = 'Checking GitHub…'; el.className = 'busy';
  const r = await api.updateCheck();
  if (!r.ok) { el.textContent = 'Error: ' + r.error; el.className = 'err'; return r; }
  if (!r.available) { el.textContent = `Up to date (latest is v${r.latest || appVer})`; el.className = 'ok'; }
  return r;
}
$('#setCheck').addEventListener('click', checkNow);
$('#setForce').addEventListener('click', async () => {
  forcePending = true;
  if (lastUpdate && lastUpdate.status === 'ready') return installNow();
  const r = await checkNow();
  if (!r.ok || !r.available) forcePending = false;
  else renderSettingsStatus();
});
$('#setLog').addEventListener('click', () => api.updateLog());
async function installNow() {
  $('#setStatus').textContent = 'Saving your work and installing…';
  await flushDocSave();
  api.updateInstall();
}
api.appVersion().then((v) => { appVer = v; return api.updateState(); }).then(renderUpdate).catch(() => {});
let readyToasted = false;
api.onUpdateStatus((u) => {
  renderUpdate(u);
  if (u.status === 'ready' && forcePending) { installNow(); return; }
  if (u.status === 'ready' && !readyToasted) {
    readyToasted = true;
    toast(TOUCH_UI ? `Update ${u.version} downloaded — tap "Install update".` : `Update ${u.version} downloaded — it installs when you close the app, or click "Restart to update".`, 7000);
  }
});

// load remembered info before the first screen so auto-fill works right away
api.memGet().then((m) => { memory = m || {}; }).catch(() => {}).finally(startup);

// Close the Projects / project popup and return to the document underneath, without reloading it.
let editorDoc = null; // {pid, did} shown in the PDF view
async function closeOverlay() {
  await flushDocSave();
  if (editorDoc && state.doc) {
    try {
      const p = await api.projGet(editorDoc.pid);
      if (p.docs.some((d) => d.id === editorDoc.did)) {
        if (!proj || proj.id !== editorDoc.pid) await loadProject(editorDoc.pid);
        else proj.docs = p.docs;
        curDocId = editorDoc.did;
        showScreen('editor');
        return;
      }
    } catch {}
  }
  startup();
}

// Start in the PDF view with the navigator; reopen the last document if it still exists.
async function startup() {
  // a PDF opened from Explorer ("Open with" / double-click) wins over reopening the last document
  const launch = await api.takeLaunchFile().catch(() => null);
  if (launch) return quickOpen(launch.name, launch.data);
  let last = null;
  try { last = JSON.parse(localStorage.getItem('lastDoc') || 'null'); } catch {}
  if (last && last.pid && last.did) {
    try {
      const p = await api.projGet(last.pid);
      if (p.docs.some((d) => d.id === last.did)) {
        await loadProject(last.pid);
        await openDoc(last.did);
        return;
      }
    } catch {}
  }
  proj = null;
  curDocId = null;
  state.adopted = sessionAdopted;
  showScreen('editor');
}

// Android back button: close the top-most thing on screen; false lets the app go to the background.
window.__androidBack = () => {
  if (!$('#popMenu').hidden) { hidePopup(); return true; }
  if (!$('#menu').hidden) { closeMenu(); return true; }
  if (!$('#askModal').hidden) { $('#askCancel').click(); return true; }
  if (!$('#sigModal').hidden) { closeSigModal(); return true; }
  if (!$('#settingsModal').hidden) { $('#settingsModal').hidden = true; return true; }
  if (document.body.classList.contains('nav-open')) { setNav(false); return true; }
  const scr = document.body.dataset.screen;
  if (scr === 'home' || scr === 'project') { closeOverlay(); return true; }
  return false;
};
