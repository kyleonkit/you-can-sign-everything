// You Can Sign Everything — Electron main process
// - file open/save dialogs
// - saved signature/initial library (userData/signatures)
// - phone signing: QR pairing + end-to-end encrypted relay over ntfy.sh
// - auto-update from GitHub Releases (kyleonkit/you-can-sign-everything)
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const QRCode = require('qrcode');

const PHONE_URL = 'https://kyleonkit.github.io/sign/';
const RELAY = 'https://ntfy.sh';

let win;
if (process.env.GSIGN_USERDATA) app.setPath('userData', process.env.GSIGN_USERDATA); // tests only
const sigDir = () => path.join(app.getPath('userData'), 'signatures');
const sigIndex = () => path.join(sigDir(), 'index.json');

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#14161b',
    title: 'You Can Sign Everything',
    icon: path.join(__dirname, 'renderer', 'logo.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ---------- "Open with" / double-clicked PDFs ----------
// The PDF path arrives on the command line. The first launch keeps it until the renderer asks for it
// (so it wins over reopening the last document); later launches hand it to the running window.
function pdfFromArgs(argv) {
  const a = argv.slice(1).find((x) => x.toLowerCase().endsWith('.pdf') && fs.existsSync(x));
  return a ? { name: path.basename(a), path: a, data: fs.readFileSync(a) } : null;
}
let launchFile = process.env.GSIGN_SELFTEST ? null : pdfFromArgs(process.argv);
ipcMain.handle('take-launch-file', () => { const f = launchFile; launchFile = null; return f; });
if (!process.env.GSIGN_SELFTEST && !process.env.GSIGN_SCRIPT && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    const f = pdfFromArgs(argv);
    if (f) win.webContents.send('open-file', f);
  });
}

// ---------- auto-update ----------
// Checks GitHub Releases on start and every 4 hours, downloads in the background,
// and installs when the app closes (or right away if the user clicks "Restart now").
let updateState = { status: 'idle', version: null, percent: 0, error: null };
function sendUpdate(patch) {
  updateState = { ...updateState, ...patch };
  if (win && !win.isDestroyed()) win.webContents.send('update-status', updateState);
}
function updateLog(msg) {
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'update.log'), `${new Date().toISOString()} ${msg}
`); } catch {}
}
function setupAutoUpdate() {
  if (!app.isPackaged || process.env.GSIGN_NO_UPDATE) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = !process.env.GSIGN_UPDATE_NOINSTALL; // tests only
  autoUpdater.logger = { info: updateLog, warn: updateLog, error: updateLog, debug: () => {} };
  autoUpdater.on('checking-for-update', () => sendUpdate({ status: 'checking', error: null }));
  autoUpdater.on('update-available', (i) => sendUpdate({ status: 'downloading', version: i.version, percent: 0 }));
  autoUpdater.on('update-not-available', () => sendUpdate({ status: 'current' }));
  autoUpdater.on('download-progress', (p) => sendUpdate({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (i) => sendUpdate({ status: 'ready', version: i.version, percent: 100 }));
  autoUpdater.on('error', (e) => { updateLog('error ' + (e && e.message)); sendUpdate({ status: 'error', error: String(e && e.message || e) }); });
  setTimeout(autoCheck, 4000);
  setInterval(autoCheck, 60 * 60 * 1000); // hourly
  // also check when the user comes back to the app, if it has been a while
  app.on('browser-window-focus', () => { if (Date.now() - lastCheck > 30 * 60 * 1000) autoCheck(); });
}
let lastCheck = 0;
function autoCheck() {
  lastCheck = Date.now();
  return autoUpdater.checkForUpdates().catch((e) => updateLog('check failed ' + e.message));
}
// manual check (Settings): resolves with what GitHub has
async function manualCheck() {
  if (!app.isPackaged) return { ok: false, error: 'Updates only work in the installed app.' };
  if (updateState.status === 'downloading' || updateState.status === 'ready') return { ok: true, available: true, latest: updateState.version };
  try {
    lastCheck = Date.now();
    const r = await autoUpdater.checkForUpdates();
    const latest = r && r.updateInfo && r.updateInfo.version;
    return { ok: true, latest, available: !!latest && latest !== app.getVersion() && r.isUpdateAvailable !== false };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
ipcMain.handle('app-version', () => app.getVersion());
ipcMain.handle('update-state', () => updateState);
ipcMain.handle('update-check', () => manualCheck());
ipcMain.handle('update-log', () => {
  const f = path.join(app.getPath('userData'), 'update.log');
  if (!fs.existsSync(f)) fs.writeFileSync(f, '');
  return shell.openPath(f);
});
ipcMain.handle('update-install', () => {
  if (updateState.status !== 'ready') return false;
  if (process.env.GSIGN_UPDATE_NOINSTALL) { updateLog('test: would quitAndInstall now'); return 'would-install'; } // tests only
  setImmediate(() => autoUpdater.quitAndInstall(false, true)); // install and relaunch
  return true;
});

app.whenReady().then(() => {
  createWindow();
  setupAutoUpdate();
  // Developer self-test: GSIGN_SELFTEST=<pdf> GSIGN_OUT=<dir> runs detection and
  // a scripted fill + save, writes results/screenshot to OUT, then quits.
  const test = process.env.GSIGN_SELFTEST;
  if (process.env.GSIGN_SCRIPT) {
    // GSIGN_SCRIPT=<renderer js> [GSIGN_TESTPDF=<pdf>]: run a test script, save result + screenshot
    const out = process.env.GSIGN_OUT || app.getPath('temp');
    win.webContents.on('console-message', (_e, _l, msg) => console.log('[renderer]', msg));
    win.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 800));
      if (process.env.GSIGN_TESTPDF) {
        const b64 = fs.readFileSync(process.env.GSIGN_TESTPDF).toString('base64');
        await win.webContents.executeJavaScript(`window.__testPdfB64 = '${b64}'`);
      }
      const js = fs.readFileSync(process.env.GSIGN_SCRIPT, 'utf8');
      const result = await win.webContents.executeJavaScript(js).catch((e) => ({ error: String(e) }));
      fs.writeFileSync(path.join(out, 'script-result.json'), JSON.stringify(result, null, 2));
      fs.writeFileSync(path.join(out, 'script.png'), (await win.webContents.capturePage()).toPNG());
      app.quit();
    });
  } else if (test === 'phone') {
    // GSIGN_SELFTEST=phone: open a phone session, write its link, wait for a signature
    const out = process.env.GSIGN_OUT || app.getPath('temp');
    win.webContents.once('did-finish-load', async () => {
      const js = `new Promise(async (res) => {
        api.onPhoneSignature((s) => res({ kind: s.kind, id: s.id, source: s.source, bytes: s.dataUrl.length }));
        const r = await api.phoneStart('signature', '');
        window.__url = r.url;
        setTimeout(() => res({ timeout: true }), 240000);
      })`;
      const p = win.webContents.executeJavaScript(js);
      await new Promise((r) => setTimeout(r, 1500));
      fs.writeFileSync(path.join(out, 'phone-url.txt'), await win.webContents.executeJavaScript('window.__url'));
      const result = await p;
      fs.writeFileSync(path.join(out, 'phone-result.json'), JSON.stringify(result, null, 2));
      app.quit();
    });
  } else if (test) {
    const out = process.env.GSIGN_OUT || app.getPath('temp');
    win.webContents.on('console-message', (_e, _l, msg) => console.log('[renderer]', msg));
    win.webContents.once('did-finish-load', async () => {
      win.webContents.send('open-file', { name: path.basename(test), path: test, data: fs.readFileSync(test) });
      await new Promise((r) => setTimeout(r, 5000));
      const js = fs.readFileSync(path.join(__dirname, 'tools', 'selftest.js'), 'utf8');
      const result = await win.webContents.executeJavaScript(js).catch((e) => ({ error: String(e) }));
      if (result && result.pdf) {
        fs.writeFileSync(path.join(out, 'selftest-signed.pdf'), Buffer.from(result.pdf, 'base64'));
        delete result.pdf;
      }
      fs.writeFileSync(path.join(out, 'selftest.json'), JSON.stringify(result, null, 2));
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(out, 'selftest.png'), img.toPNG());
      app.quit();
    });
  }
});
app.on('window-all-closed', () => app.quit());

// ---------- files ----------
ipcMain.handle('open-pdf', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open PDF',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  return { name: path.basename(p), path: p, data: fs.readFileSync(p) };
});

ipcMain.handle('save-pdf', async (_e, { suggested, bytes }) => {
  if (process.env.GSIGN_EXPORT_DIR) { // tests only: no dialog
    const f = path.join(process.env.GSIGN_EXPORT_DIR, path.basename(suggested));
    fs.writeFileSync(f, Buffer.from(bytes));
    return f;
  }
  const r = await dialog.showSaveDialog(win, {
    title: 'Save signed PDF',
    defaultPath: suggested,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, Buffer.from(bytes));
  return r.filePath;
});

ipcMain.handle('show-in-folder', (_e, p) => { if (!process.env.GSIGN_EXPORT_DIR) shell.showItemInFolder(p); });
// open a folder itself (e.g. the Export all folder), not its parent
ipcMain.handle('open-folder', async (_e, p) => {
  if (!exportDirs.has(p) || !fs.existsSync(p)) return false;
  if (process.env.GSIGN_EXPORT_DIR) return 'skipped (test)';
  return (await shell.openPath(p)) === '';
});

ipcMain.handle('confirm', async (_e, { message, detail, ok }) => {
  const r = await dialog.showMessageBox(win, {
    type: 'question', buttons: [ok || 'OK', 'Cancel'], defaultId: 0, cancelId: 1, message, detail,
  });
  return r.response === 0;
});

// ---------- projects ----------
// userData/projects/<id>/project.json  { id, name, created, updated, data, settings, adopted, docs:[...] }
// userData/projects/<id>/docs/<docId>.pdf + <docId>.json (fields + placed items)
const projRoot = () => path.join(app.getPath('userData'), 'projects');
const projDir = (id) => {
  if (!/^[a-z0-9]+$/.test(id)) throw new Error('bad id');
  return path.join(projRoot(), id);
};
const newId = () => Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
const safeName = (s) => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Untitled';

function readProject(id) {
  return JSON.parse(fs.readFileSync(path.join(projDir(id), 'project.json'), 'utf8'));
}
function writeProject(p) {
  p.updated = new Date().toISOString();
  fs.mkdirSync(path.join(projDir(p.id), 'docs'), { recursive: true });
  const f = path.join(projDir(p.id), 'project.json');
  fs.writeFileSync(f + '.tmp', JSON.stringify(p, null, 2));
  fs.renameSync(f + '.tmp', f);
  return p;
}
function addDoc(p, name, data) {
  const id = newId();
  fs.writeFileSync(path.join(projDir(p.id), 'docs', id + '.pdf'), Buffer.from(data));
  p.docs.push({ id, name: safeName(name), added: new Date().toISOString(), updated: null, fields: 0, filled: 0 });
}

ipcMain.handle('proj-list', () => {
  if (!fs.existsSync(projRoot())) return [];
  return fs.readdirSync(projRoot())
    .map((id) => { try { return readProject(id); } catch { return null; } })
    .filter(Boolean)
    .map(({ id, name, created, updated, accessed, docs, quick }) => ({
      id, name, created, updated, accessed: accessed || updated, quick: !!quick, docCount: docs.length,
      done: docs.filter((d) => d.fields && d.filled >= d.fields).length,
    }))
    .sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
});
ipcMain.handle('proj-create', (_e, name) =>
  writeProject({ id: newId(), name: safeName(name), created: new Date().toISOString(), data: {},
    settings: { stamp: false }, adopted: { signature: null, initial: null }, docs: [] }));
ipcMain.handle('proj-get', (_e, id) => readProject(id));
// remember when a project was last opened (navigator shows the most recent first)
ipcMain.handle('proj-touch', (_e, id) => {
  const p = readProject(id);
  p.accessed = new Date().toISOString();
  const f = path.join(projDir(id), 'project.json');
  fs.writeFileSync(f + '.tmp', JSON.stringify(p, null, 2));
  fs.renameSync(f + '.tmp', f);
  return p.accessed;
});
// move a document (PDF + saved progress) to another project
ipcMain.handle('doc-move', (_e, fromId, did, toId) => {
  if (fromId === toId) return null;
  if (!/^[a-z0-9]+$/.test(did)) throw new Error('bad id');
  const from = readProject(fromId), to = readProject(toId);
  const d = from.docs.find((x) => x.id === did);
  if (!d) throw new Error('document not found');
  fs.mkdirSync(path.join(projDir(toId), 'docs'), { recursive: true });
  for (const ext of ['.pdf', '.json']) {
    const src = path.join(projDir(fromId), 'docs', did + ext);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(projDir(toId), 'docs', did + ext);
    try { fs.renameSync(src, dst); } catch { fs.copyFileSync(src, dst); fs.unlinkSync(src); }
  }
  from.docs = from.docs.filter((x) => x.id !== did);
  to.docs.push(d);
  writeProject(from);
  writeProject(to);
  return { from: from.docs, to: to.docs };
});
// Built-in "Quick sign" collection: PDFs opened without a project are kept here so you can go back to them.
ipcMain.handle('proj-quick', () => {
  if (fs.existsSync(projRoot())) {
    for (const id of fs.readdirSync(projRoot())) {
      try { const p = readProject(id); if (p.quick) return p; } catch {}
    }
  }
  return writeProject({ id: newId(), name: 'Quick sign', quick: true, created: new Date().toISOString(), data: {},
    settings: { stamp: false }, adopted: { signature: null, initial: null }, docs: [] });
});
ipcMain.handle('proj-update', (_e, id, patch) => {
  const p = readProject(id);
  for (const k of ['name', 'data', 'settings', 'adopted', 'docs']) if (patch[k] !== undefined) p[k] = patch[k];
  if (patch.name !== undefined) p.name = p.quick ? 'Quick sign' : safeName(patch.name);
  return writeProject(p);
});
ipcMain.handle('proj-delete', async (_e, id) => {
  await shell.trashItem(projDir(id)); // recoverable from the Recycle Bin
  return true;
});
ipcMain.handle('proj-add-files', async (_e, id) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Add PDFs to project', filters: [{ name: 'PDF', extensions: ['pdf'] }],
    properties: ['openFile', 'multiSelections'],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const p = readProject(id);
  for (const f of r.filePaths) addDoc(p, path.basename(f), fs.readFileSync(f));
  return writeProject(p);
});
ipcMain.handle('proj-add-bytes', (_e, id, files) => {
  const p = readProject(id);
  for (const f of files) addDoc(p, f.name, f.data);
  return writeProject(p);
});
ipcMain.handle('doc-load', (_e, pid, did) => {
  const p = readProject(pid);
  const d = p.docs.find((x) => x.id === did);
  if (!d) throw new Error('document not found');
  const dir = path.join(projDir(pid), 'docs');
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(path.join(dir, did + '.json'), 'utf8')); } catch {}
  return { name: d.name, data: fs.readFileSync(path.join(dir, did + '.pdf')), saved };
});
ipcMain.handle('doc-save', (_e, pid, did, saved, stats) => {
  const dir = path.join(projDir(pid), 'docs');
  if (!/^[a-z0-9]+$/.test(did)) throw new Error('bad id');
  fs.writeFileSync(path.join(dir, did + '.json'), JSON.stringify(saved));
  const p = readProject(pid);
  const d = p.docs.find((x) => x.id === did);
  if (d) Object.assign(d, { updated: new Date().toISOString(), fields: stats.fields, filled: stats.filled });
  return writeProject(p);
});
ipcMain.handle('doc-remove', async (_e, pid, did) => {
  const p = readProject(pid);
  const dir = path.join(projDir(pid), 'docs');
  for (const ext of ['.pdf', '.json']) {
    const f = path.join(dir, did + ext);
    if (fs.existsSync(f)) await shell.trashItem(f);
  }
  p.docs = p.docs.filter((x) => x.id !== did);
  return writeProject(p);
});

// Export all: the user picks a parent folder; we create "<Project> - Signed <date>" inside it.
const exportDirs = new Set();
ipcMain.handle('export-folder', async (_e, folderName) => {
  const r = process.env.GSIGN_EXPORT_DIR // tests only
    ? { filePaths: [process.env.GSIGN_EXPORT_DIR] }
    : await dialog.showOpenDialog(win, {
      title: 'Choose where to create the export folder', properties: ['openDirectory', 'createDirectory'],
    });
  if (r.canceled || !r.filePaths[0]) return null;
  let dir = path.join(r.filePaths[0], safeName(folderName));
  for (let n = 2; fs.existsSync(dir); n++) dir = path.join(r.filePaths[0], `${safeName(folderName)} (${n})`);
  fs.mkdirSync(dir, { recursive: true });
  exportDirs.add(dir);
  return dir;
});
ipcMain.handle('export-write', (_e, dir, name, bytes) => {
  if (!exportDirs.has(dir)) throw new Error('not an export folder');
  let base = safeName(name).replace(/\.pdf$/i, '');
  let f = path.join(dir, base + '.pdf');
  for (let n = 2; fs.existsSync(f); n++) f = path.join(dir, `${base} (${n}).pdf`);
  fs.writeFileSync(f, Buffer.from(bytes));
  return f;
});

// ---------- remembered field values (all documents) ----------
const memFile = () => path.join(app.getPath('userData'), 'remembered.json');
function readMem() {
  try { return JSON.parse(fs.readFileSync(memFile(), 'utf8')); } catch { return {}; }
}
ipcMain.handle('mem-get', () => readMem());
ipcMain.handle('mem-set', (_e, key, entry) => {
  const m = readMem();
  if (entry) m[String(key).slice(0, 60)] = { label: String(entry.label).slice(0, 120), value: String(entry.value).slice(0, 500), updated: new Date().toISOString() };
  else delete m[key];
  fs.mkdirSync(path.dirname(memFile()), { recursive: true });
  fs.writeFileSync(memFile() + '.tmp', JSON.stringify(m, null, 2));
  fs.renameSync(memFile() + '.tmp', memFile());
  return m;
});

// ---------- signature library ----------
function readIndex() {
  try {
    return JSON.parse(fs.readFileSync(sigIndex(), 'utf8'));
  } catch {
    return [];
  }
}
function writeIndex(list) {
  fs.mkdirSync(sigDir(), { recursive: true });
  fs.writeFileSync(sigIndex(), JSON.stringify(list, null, 2));
}

ipcMain.handle('sig-list', () =>
  readIndex()
    .map((s) => {
      try {
        const png = fs.readFileSync(path.join(sigDir(), s.file)).toString('base64');
        return { ...s, dataUrl: 'data:image/png;base64,' + png };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
);

function saveSignature({ kind, dataUrl, source }) {
  const id = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  const file = `${kind}-${id}.png`;
  fs.mkdirSync(sigDir(), { recursive: true });
  fs.writeFileSync(path.join(sigDir(), file), Buffer.from(dataUrl.split(',')[1], 'base64'));
  const entry = { id, kind, file, source: source || 'desktop', created: new Date().toISOString() };
  writeIndex([entry, ...readIndex()]);
  return { ...entry, dataUrl };
}
ipcMain.handle('sig-save', (_e, sig) => saveSignature(sig));

ipcMain.handle('sig-delete', (_e, id) => {
  const list = readIndex();
  const hit = list.find((s) => s.id === id);
  if (hit) {
    try { fs.unlinkSync(path.join(sigDir(), hit.file)); } catch {}
  }
  writeIndex(list.filter((s) => s.id !== id));
  return true;
});

// ---------- phone signing ----------
// The desktop makes a random topic + AES-256 key and puts both in the QR code.
// The key is in the URL #fragment, so it never reaches GitHub or the relay;
// the relay (ntfy.sh) only ever carries ciphertext, split into <4 KB chunks.
let phone = null; // { topic, key, kind, timer, seen:Set, parts:Map }

function stopPhone() {
  if (phone && phone.timer) clearInterval(phone.timer);
  phone = null;
}

function decrypt(key, b64) {
  const raw = Buffer.from(b64, 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(raw.length - 16);
  const ct = raw.subarray(12, raw.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

async function pollPhone() {
  const s = phone;
  if (!s || s.busy) return;
  s.busy = true;
  try {
    const res = await fetch(`${RELAY}/${s.topic}/json?poll=1&since=all`);
    const text = await res.text();
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.event !== 'message' || s.seen.has(m.id) || typeof m.message !== 'string') continue;
      s.seen.add(m.id);
      // GS1|msgId|index|count|chunk
      const p = m.message.split('|');
      if (p[0] !== 'GS1' || p.length !== 5) continue;
      const [, mid, iStr, nStr, chunk] = p;
      const n = parseInt(nStr, 10), i = parseInt(iStr, 10);
      if (!(n > 0 && n < 200 && i >= 0 && i < n)) continue;
      if (!s.parts.has(mid)) s.parts.set(mid, { n, chunks: new Array(n) });
      const entry = s.parts.get(mid);
      entry.chunks[i] = chunk;
      if (entry.chunks.filter((c) => c !== undefined).length === entry.n && !entry.done) {
        entry.done = true;
        try {
          const payload = JSON.parse(decrypt(s.key, entry.chunks.join('')));
          if (typeof payload.png === 'string' && payload.png.startsWith('data:image/png;base64,')) {
            const kind = payload.kind === 'initial' ? 'initial' : 'signature';
            const saved = payload.save === false
              ? { id: null, kind, dataUrl: payload.png, source: 'phone' }
              : saveSignature({ kind, dataUrl: payload.png, source: 'phone' });
            win && win.webContents.send('phone-signature', saved);
          }
        } catch (err) {
          win && win.webContents.send('phone-status', { error: 'Could not decrypt a phone message.' });
        }
      }
    }
    win && win.webContents.send('phone-status', { ok: true });
  } catch (err) {
    win && win.webContents.send('phone-status', { error: 'Relay unreachable — check internet.' });
  } finally {
    s.busy = false;
  }
}

ipcMain.handle('phone-start', async (_e, { kind, name }) => {
  stopPhone();
  const topic = 'gsign-' + crypto.randomBytes(12).toString('hex');
  const key = crypto.randomBytes(32);
  const k = key.toString('base64url');
  const params = new URLSearchParams({ t: topic, k, m: kind === 'initial' ? 'initial' : 'signature' });
  if (name) params.set('n', name);
  const url = `${PHONE_URL}#${params.toString()}`;
  phone = { topic, key, kind, seen: new Set(), parts: new Map(), busy: false };
  phone.timer = setInterval(pollPhone, 2000);
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 360, errorCorrectionLevel: 'M' });
  return { url, qr };
});

ipcMain.handle('phone-stop', () => {
  stopPhone();
  return true;
});
