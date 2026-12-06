// You Can Sign Everything — Android (and plain browser) version of the desktop `window.api`.
// On the desktop, preload.js provides window.api and this file does nothing.
// Here everything the desktop keeps in %APPDATA% lives in IndexedDB inside the app;
// the native side (window.AndroidBridge, see android/…/Bridge.kt) handles opening PDFs from
// other apps, saving to Downloads, the share sheet and app updates.
(function () {
  if (window.api) return; // desktop (Electron preload)
  const B = window.AndroidBridge || null;
  document.documentElement.classList.add('mobile-app');
  if (B) document.documentElement.classList.add('android');

  // ---------- tiny IndexedDB key/value store ----------
  let dbp = null;
  function db() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open('ycse', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function tx(mode, fn) {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction('kv', mode);
      const st = t.objectStore('kv');
      let out;
      Promise.resolve(fn(st, (v) => (out = v))).catch(rej);
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const get = (k) => tx('readonly', async (st, set) => set(await req(st.get(k))));
  const put = (k, v) => tx('readwrite', (st) => { st.put(v, k); });
  const del = (...ks) => tx('readwrite', (st) => { for (const k of ks) st.delete(k); });
  const keys = (prefix) => tx('readonly', async (st, set) =>
    set(await req(st.getAllKeys(IDBKeyRange.bound(prefix, prefix + '￿')))));
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}

  // ---------- helpers ----------
  const now = () => new Date().toISOString();
  const rnd = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const newId = () => Date.now().toString(36) + rnd(3);
  const safeName = (s) => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Untitled';
  const checkId = (id) => { if (!/^[a-z0-9]+$/.test(id)) throw new Error('bad id'); return id; };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const u8 = (d) => (d instanceof Uint8Array ? d.slice() : new Uint8Array(d));
  function b64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function unb64(s) {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  // ---------- events from the native side ----------
  const listeners = {};
  const on = (ev, cb) => (listeners[ev] = listeners[ev] || []).push(cb);
  const emit = (ev, data) => (listeners[ev] || []).forEach((cb) => { try { cb(data); } catch (e) { console.error(e); } });
  const pending = new Map();
  let cbSeq = 0;
  // Native → JS: window.__androidEvent(name, json) and window.__androidReply(id, json)
  // PDFs from "Open with" / Share are opened one after another (each one is added to Quick sign)
  let openChain = Promise.resolve();
  function drainLaunchFiles() {
    openChain = openChain.then(async () => {
      for (let f = takeLaunch(); f; f = takeLaunch()) {
        for (const cb of listeners['open-file'] || []) { try { await cb(f); } catch (e) { console.error(e); } }
      }
    });
  }
  window.__androidEvent = (name, data) => {
    if (name === 'open-file') return drainLaunchFiles();
    emit(name, typeof data === 'string' ? JSON.parse(data) : data);
  };
  window.__androidReply = (id, data) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    p(typeof data === 'string' ? JSON.parse(data) : data);
  };
  const nativeAsync = (method, ...args) => new Promise((res) => {
    const id = 'r' + ++cbSeq;
    pending.set(id, res);
    B[method](id, ...args);
  });
  function takeLaunch() {
    if (!B) return null;
    const s = B.takeLaunchFile();
    if (!s) return null;
    const f = JSON.parse(s);
    return { name: f.name, path: f.name, data: unb64(f.b64) };
  }

  // ---------- file picker (WebView: native chooser via onShowFileChooser) ----------
  function pickPdfs(multiple) {
    return new Promise((res) => {
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = 'application/pdf,.pdf';
      inp.multiple = !!multiple;
      inp.style.display = 'none';
      let done = false;
      const finish = async () => {
        if (done) return;
        done = true;
        const files = [...(inp.files || [])].filter((f) => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name));
        inp.remove();
        res(await Promise.all(files.map(async (f) => ({ name: f.name, path: f.name, data: new Uint8Array(await f.arrayBuffer()) }))));
      };
      inp.addEventListener('change', finish);
      inp.addEventListener('cancel', () => { done = true; inp.remove(); res([]); });
      document.body.append(inp);
      inp.click();
    });
  }

  // ---------- projects ----------
  const pKey = (id) => 'proj:' + checkId(id);
  const pdfKey = (pid, did) => `pdf:${checkId(pid)}:${checkId(did)}`;
  const savedKey = (pid, did) => `doc:${checkId(pid)}:${checkId(did)}`;
  async function readProject(id) {
    const p = await get(pKey(id));
    if (!p) throw new Error('project not found');
    return p;
  }
  async function writeProject(p) {
    p.updated = now();
    await put(pKey(p.id), p);
    return clone(p);
  }
  async function addDoc(p, name, data) {
    const id = newId();
    await put(pdfKey(p.id, id), u8(data));
    p.docs.push({ id, name: safeName(name), added: now(), updated: null, fields: 0, filled: 0 });
  }
  async function allProjects() {
    const ks = await keys('proj:');
    const out = [];
    for (const k of ks) { const p = await get(k); if (p) out.push(p); }
    return out;
  }
  const blankProject = (name, quick) => ({ id: newId(), name, ...(quick ? { quick: true } : {}), created: now(), data: {},
    settings: { stamp: false }, adopted: { signature: null, initial: null }, docs: [] });

  // ---------- exports ----------
  // Saved to Downloads/You Can Sign Everything[/<folder>]; "show in folder" opens the share sheet.
  const EXPORT_ROOT = 'You Can Sign Everything';
  const exportDirs = new Map(); // dir label -> [{uri,name}]
  const savedUris = new Map(); // returned path -> uri
  function nativeSave(relDir, name, bytes) {
    const r = JSON.parse(B.saveFile(relDir, safeName(name).replace(/\.pdf$/i, '') + '.pdf', b64(bytes)));
    if (r.error) throw new Error(r.error);
    return r; // {uri, path}
  }
  function browserDownload(name, bytes) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    a.download = name;
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
    return 'Downloads/' + name;
  }

  // ---------- remembered values + signatures ----------
  async function readMem() { return (await get('mem')) || {}; }
  async function readSigs() { return (await get('sigs')) || []; }
  async function saveSignature({ kind, dataUrl, source }) {
    const id = newId();
    const entry = { id, kind, file: `${kind}-${id}.png`, source: source || 'device', created: now() };
    await put('sigpng:' + id, dataUrl);
    await put('sigs', [entry, ...(await readSigs())]);
    return { ...entry, dataUrl };
  }

  // ---------- touch layout: view options move into the ☰ drawer, short button labels ----------
  // (this file loads at the end of <body>, before app.js wires the buttons up by id)
  function mobileLayout() {
    const foot = document.querySelector('.side-foot');
    if (!foot) return;
    const box = document.createElement('div');
    box.className = 'view-opts';
    box.append(...document.querySelectorAll('.topbar .toggle.ed-only'));
    const zoom = document.querySelector('.topbar .zoom');
    if (zoom) box.append(zoom);
    foot.before(box);
    const short = { btnOpen: 'Open', btnSigs: '✍', btnNext: 'Next →' };
    const sg = document.getElementById('btnSigs');
    if (sg) sg.title = 'My Signatures';
    for (const [id, t] of Object.entries(short)) { const b = document.getElementById(id); if (b) b.textContent = t; }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mobileLayout);
  else mobileLayout();

  // ---------- updates (native) ----------
  let updateState = { status: 'idle', version: null, percent: 0, error: null };
  on('update-status', (s) => { updateState = { ...updateState, ...s }; });

  window.api = {
    openPdf: async () => (await pickPdfs(false))[0] || null,
    savePdf: async (suggested, bytes) => {
      const data = u8(bytes);
      if (!B) return browserDownload(suggested, data);
      const r = nativeSave(EXPORT_ROOT, suggested, data);
      savedUris.set(r.path, [r.uri]);
      return r.path;
    },
    showInFolder: async (p) => { const u = savedUris.get(p); if (B && u) B.share(JSON.stringify(u)); },
    openFolder: async (dir) => {
      const files = exportDirs.get(dir);
      if (!B || !files || !files.length) return false;
      B.share(JSON.stringify(files));
      return true;
    },
    confirm: async (message, detail, _ok) =>
      window.confirm(message + (detail ? '\n\n' + String(detail).replace(/(go|goes|moves?) to the Recycle Bin/gi, 'will be deleted') : '')),

    // signatures
    sigList: async () => {
      const out = [];
      for (const s of await readSigs()) {
        const dataUrl = await get('sigpng:' + s.id);
        if (dataUrl) out.push({ ...s, dataUrl });
      }
      return out;
    },
    sigSave: (sig) => saveSignature(sig),
    sigDelete: async (id) => {
      await put('sigs', (await readSigs()).filter((s) => s.id !== id));
      await del('sigpng:' + id);
      return true;
    },
    // Signing on a second phone is a desktop feature; on a phone or tablet you draw right on the screen.
    phoneStart: async () => ({ url: '', qr: '' }),
    phoneStop: async () => true,
    onPhoneSignature: () => {},
    onPhoneStatus: () => {},

    // projects
    projList: async () => (await allProjects())
      .map(({ id, name, created, updated, accessed, docs, quick }) => ({
        id, name, created, updated, accessed: accessed || updated, quick: !!quick, docCount: docs.length,
        done: docs.filter((d) => d.fields && d.filled >= d.fields).length,
      }))
      .sort((a, b) => (b.updated || '').localeCompare(a.updated || '')),
    projCreate: (name) => writeProject(blankProject(safeName(name))),
    projGet: async (id) => clone(await readProject(id)),
    projQuick: async () => {
      const q = (await allProjects()).find((p) => p.quick);
      return q ? clone(q) : writeProject(blankProject('Quick sign', true));
    },
    projTouch: async (id) => {
      const p = await readProject(id);
      p.accessed = now();
      await put(pKey(id), p);
      return p.accessed;
    },
    docMove: async (fromId, did, toId) => {
      if (fromId === toId) return null;
      checkId(did);
      const from = await readProject(fromId), to = await readProject(toId);
      const d = from.docs.find((x) => x.id === did);
      if (!d) throw new Error('document not found');
      const pdf = await get(pdfKey(fromId, did));
      const saved = await get(savedKey(fromId, did));
      if (pdf) await put(pdfKey(toId, did), pdf);
      if (saved !== undefined) await put(savedKey(toId, did), saved);
      await del(pdfKey(fromId, did), savedKey(fromId, did));
      from.docs = from.docs.filter((x) => x.id !== did);
      to.docs.push(d);
      await writeProject(from);
      await writeProject(to);
      return { from: clone(from.docs), to: clone(to.docs) };
    },
    projUpdate: async (id, patch) => {
      const p = await readProject(id);
      for (const k of ['name', 'data', 'settings', 'adopted', 'docs']) if (patch[k] !== undefined) p[k] = clone(patch[k]);
      if (patch.name !== undefined) p.name = p.quick ? 'Quick sign' : safeName(patch.name);
      return writeProject(p);
    },
    projDelete: async (id) => {
      const p = await readProject(id);
      for (const d of p.docs) await del(pdfKey(id, d.id), savedKey(id, d.id));
      await del(pKey(id));
      return true;
    },
    projAddFiles: async (id) => {
      const files = await pickPdfs(true);
      if (!files.length) return null;
      const p = await readProject(id);
      for (const f of files) await addDoc(p, f.name, f.data);
      return writeProject(p);
    },
    projAddBytes: async (id, files) => {
      const p = await readProject(id);
      for (const f of files) await addDoc(p, f.name, f.data);
      return writeProject(p);
    },
    docLoad: async (pid, did) => {
      const p = await readProject(pid);
      const d = p.docs.find((x) => x.id === did);
      if (!d) throw new Error('document not found');
      const data = await get(pdfKey(pid, did));
      if (!data) throw new Error('document file missing');
      const saved = await get(savedKey(pid, did));
      return { name: d.name, data: u8(data), saved: saved ? clone(saved) : null };
    },
    docSave: async (pid, did, saved, stats) => {
      await put(savedKey(pid, did), clone(saved));
      const p = await readProject(pid);
      const d = p.docs.find((x) => x.id === did);
      if (d) Object.assign(d, { updated: now(), fields: stats.fields, filled: stats.filled });
      return writeProject(p);
    },
    docRemove: async (pid, did) => {
      const p = await readProject(pid);
      await del(pdfKey(pid, did), savedKey(pid, did));
      p.docs = p.docs.filter((x) => x.id !== did);
      return writeProject(p);
    },

    // export all
    exportFolder: async (folderName) => {
      let dir = EXPORT_ROOT + '/' + safeName(folderName);
      for (let n = 2; exportDirs.has(dir); n++) dir = `${EXPORT_ROOT}/${safeName(folderName)} (${n})`;
      exportDirs.set(dir, []);
      return dir;
    },
    exportWrite: async (dir, name, bytes) => {
      const list = exportDirs.get(dir);
      if (!list) throw new Error('not an export folder');
      const data = u8(bytes);
      if (!B) return browserDownload(safeName(name).replace(/\.pdf$/i, '') + '.pdf', data);
      const r = nativeSave(dir, name, data);
      list.push(r.uri);
      return r.path;
    },

    // remembered values
    memGet: () => readMem(),
    memSet: async (key, entry) => {
      const m = await readMem();
      if (entry) m[String(key).slice(0, 60)] = { label: String(entry.label).slice(0, 120), value: String(entry.value).slice(0, 500), updated: now() };
      else delete m[key];
      await put('mem', m);
      return m;
    },

    // app + updates
    appVersion: async () => (B ? B.version() : 'web'),
    updateState: async () => (B ? JSON.parse(B.updateState()) : updateState),
    updateCheck: async () => (B ? nativeAsync('updateCheck') : { ok: false, error: 'Updates only work in the installed app.' }),
    updateInstall: async () => { if (B) B.updateInstall(); return true; },
    updateLog: async () => { if (B) B.openUpdateLog(); return true; },
    onUpdateStatus: (cb) => on('update-status', cb),
    onOpenFile: (cb) => on('open-file', cb),
    takeLaunchFile: async () => {
      const f = takeLaunch();
      if (f) setTimeout(drainLaunchFiles, 2500); // several shared at once: the rest follow the first
      return f;
    },
  };
})();
