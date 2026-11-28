const { app, BrowserWindow, Menu, dialog, ipcMain, shell, nativeTheme, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const sharp = require('sharp');
const fsNative = require('node:fs');
sharp.cache(false);

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.tif', '.tiff', '.gif', '.bmp']);
let mainWindow;

const workTempDirectory = () => path.join(app.getPath('temp'), 'PixelTrim');
async function cleanOldWorkTemps() {
  try {
    const directory = workTempDirectory();
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || ! /^[a-f0-9]{24}\.tmp\.[a-z0-9]+$/i.test(entry.name)) continue;
      const full = path.join(directory, entry.name);
      const stat = await fs.stat(full).catch(() => null);
      if (stat && Date.now() - stat.mtimeMs > 24 * 60 * 60 * 1000) await fs.unlink(full).catch(() => { });
    }
  } catch { }
}
function retryTempCleanup(filePath, attempt = 0) {
  fs.unlink(filePath).catch(() => {
    if (attempt < 8) { const timer = setTimeout(() => retryTempCleanup(filePath, attempt + 1), Math.min(1000 * (attempt + 1), 6000)); timer.unref?.(); }
  });
}

function loadAppIcon() {
  const file = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  const image = nativeImage.createFromPath(file);
  if (image.isEmpty()) console.warn(`PixelTrim: app icon not found or unreadable at ${file}`);
  return image;
}

function createWindow() {
  nativeTheme.themeSource = 'dark';
  mainWindow = new BrowserWindow({
    width: 1440, height: 940, minWidth: 1050, minHeight: 700,
    backgroundColor: '#0b0a1c', title: 'PixelTrim', icon: loadAppIcon(),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0f0e25', symbolColor: '#cfc9ff', height: 52 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  mainWindow.setIcon(loadAppIcon());
  mainWindow.setMenuBarVisibility(false); // menus stay available as keyboard shortcuts, just not drawn
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

function sendMenuAction(action) { const win = BrowserWindow.getFocusedWindow() || mainWindow; win?.webContents.send('menu-action', action); }
function buildMenu() {
  const item = (label, action, accelerator) => ({ label, accelerator, click: () => sendMenuAction(action) });
  const template = [
    { label: 'File', submenu: [item('Add Files…', 'add-files', 'CmdOrCtrl+O'), item('Add Folder…', 'add-folder', 'CmdOrCtrl+Shift+O'), { type: 'separator' }, item('Optimize Selected', 'optimize', 'CmdOrCtrl+Enter'), { type: 'separator' }, { role: 'quit', label: 'Exit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }, { type: 'separator' }, item('Select / Deselect All Images', 'toggle-all', 'CmdOrCtrl+Shift+A'), item('Clear Image List', 'clear-list', 'CmdOrCtrl+Shift+L')] },
    { label: 'View', submenu: [item('Run History', 'history', 'CmdOrCtrl+H'), item('Tools and Options', 'options', 'CmdOrCtrl+,'), { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools' }])] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
    { label: 'Help', submenu: [item('Keyboard Shortcuts', 'shortcuts', 'F1'), { label: 'Open Data Folder', click: () => shell.openPath(app.getPath('userData')) }, { type: 'separator' }, item('About PixelTrim', 'about')] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
ipcMain.handle('app-info', () => ({ name: 'PixelTrim', version: app.getVersion(), electron: process.versions.electron, platform: process.platform }));

// Only one PixelTrim at a time: two copies would fight over the same cache and history files.
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
const gotInstanceLock = app.requestSingleInstanceLock();
if (!gotInstanceLock) { app.quit(); }
else {
  app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });
}

app.whenReady().then(() => {
  if (!gotInstanceLock) return;
  app.setAppUserModelId('dev.pixeltrim.app');
  cleanOldWorkTemps();
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

const historyFile = () => path.join(app.getPath('userData'), 'history.json');
const cacheFile = () => path.join(app.getPath('userData'), 'processed-cache.json');
async function loadHistory() {
  try { return JSON.parse(await fs.readFile(historyFile(), 'utf8')); } catch { return []; }
}
async function saveHistory(history) {
  await fs.mkdir(path.dirname(historyFile()), { recursive: true });
  const temp = `${historyFile()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(history, null, 2));
  await fs.rename(temp, historyFile());
}
async function loadCache() { try { return JSON.parse(await fs.readFile(cacheFile(), 'utf8')); } catch { return {}; } }
async function saveCache(cache) { await fs.mkdir(path.dirname(cacheFile()), { recursive: true }); const temp = `${cacheFile()}.tmp`; await fs.writeFile(temp, JSON.stringify(cache)); await fs.rename(temp, cacheFile()); }
function streamHash(filePath) {
  return new Promise((resolve, reject) => { const hash = crypto.createHash('sha256'); const stream = fsNative.createReadStream(filePath); stream.on('data', chunk => hash.update(chunk)); stream.on('error', reject); stream.on('end', () => resolve(hash.digest('hex'))); });
}
async function fileExists(filePath) {
  try { await fs.stat(filePath); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
async function moveOriginalToTrash(filePath, runId, id) {
  const backupDir = path.join(app.getPath('userData'), 'undo-backups', runId);
  await fs.mkdir(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `${id}-${path.basename(filePath)}`);
  await fs.copyFile(filePath, backupPath);
  let trashError = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try { await shell.trashItem(filePath); trashError = null; } catch (error) { trashError = error; }
    if (!await fileExists(filePath)) break;
    await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
  }
  const stillExists = await fileExists(filePath);
  if (stillExists) {
    try { await fs.rm(filePath, { force: true, maxRetries: 5, retryDelay: 300 }); }
    catch (error) {
      await fs.unlink(backupPath).catch(() => { });
      return { backupPath: null, originalWarning: `Original could not be removed after the Recycle Bin failed${trashError ? `: ${trashError.message}` : ''}${error?.message ? ` · ${error.message}` : ''}.` };
    }
    if (!await fileExists(filePath)) return { backupPath, originalWarning: null, originalNotice: 'Original deleted automatically because Windows could not move it to the Recycle Bin. Undo can restore it.' };
    await fs.unlink(backupPath).catch(() => { });
    return { backupPath: null, originalWarning: `Original could not be removed after the Recycle Bin failed${trashError ? `: ${trashError.message}` : ''}.` };
  }
  return { backupPath, originalWarning: null };
}

ipcMain.handle('get-history', () => loadHistory());
ipcMain.handle('find-duplicates', async (_event, images) => {
  const records = [];
  for (const image of images) {
    try { const [hash, pixels] = await Promise.all([streamHash(image.path), sharp(image.path).resize(8, 8, { fit: 'fill' }).greyscale().raw().toBuffer()]); const avg = pixels.reduce((sum, value) => sum + value, 0) / pixels.length; records.push({ path: image.path, name: image.name, size: image.size, hash, phash: pixels.map(value => value >= avg ? '1' : '0').join('') }); } catch { }
  }
  const parent = records.map((_item, index) => index); const find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  const hashBits = records.map(item => BigInt(`0b${item.phash}`));
  const distance = (a, b) => { let bits = a ^ b, count = 0; while (bits) { bits &= bits - 1n; count++; } return count; };
  const tree = { index: 0, children: new Map() };
  for (let index = 1; index < records.length; index++) {
    let node = tree; const pending = [node];
    while (pending.length) {
      const current = pending.pop(); const delta = distance(hashBits[index], hashBits[current.index]); if (delta <= 4) { const a = find(index), b = find(current.index); if (a !== b) parent[b] = a; }
      for (const [edge, child] of current.children) if (edge >= delta - 4 && edge <= delta + 4) pending.push(child);
    }
    node = tree; while (true) { const delta = distance(hashBits[index], hashBits[node.index]); if (!node.children.has(delta)) { node.children.set(delta, { index, children: new Map() }); break; } node = node.children.get(delta); }
  }
  const groups = new Map(); records.forEach((item, index) => { const root = find(index); if (!groups.has(root)) groups.set(root, []); groups.get(root).push(item); });
  return [...groups.values()].filter(group => group.length > 1).map(items => ({ type: items.every(item => item.hash === items[0].hash) ? 'Exact duplicate' : 'Near duplicate', items }));
});
ipcMain.handle('undo-run', async (_event, runId) => {
  const history = await loadHistory();
  const run = history.find(entry => entry.id === runId);
  if (!run || run.undone) return { error: 'This run cannot be undone.' };
  const outcomes = [];
  for (const item of [...(run.items || [])].reverse()) {
    if (item.undone) { outcomes.push({ path: item.originalPath, success: true }); continue; }
    try {
      const outputPaths = item.outputPaths || [item.outputPath];
      for (const outputPath of outputPaths.filter(Boolean)) if (await fs.access(outputPath).then(() => true).catch(() => false)) { const expected = item.outputHashes?.[outputPath] || (outputPath === item.outputPath ? item.outputHash : null); if (expected && await streamHash(outputPath) !== expected) throw new Error('Generated output changed after this run; left it in place.'); }
      if (item.backupPath && !outputPaths.includes(item.originalPath) && await fs.access(item.originalPath).then(() => true).catch(() => false)) throw new Error('Original path already exists; kept it in place.');
      for (const reference of item.referenceBackups || []) {
        if (reference.afterHash && await streamHash(reference.path) !== reference.afterHash) throw new Error(`Reference file changed after this run; left it in place: ${reference.path}`);
      }
      for (const outputPath of outputPaths.filter(Boolean)) if (await fs.access(outputPath).then(() => true).catch(() => false)) await shell.trashItem(outputPath);
      if (item.backupPath) {
        await fs.mkdir(path.dirname(item.originalPath), { recursive: true });
        await fs.copyFile(item.backupPath, item.originalPath);
      }
      for (const reference of item.referenceBackups || []) {
        await fs.copyFile(reference.backupPath, reference.path);
      }
      item.undone = true;
      outcomes.push({ path: item.originalPath, success: true });
    } catch (error) { outcomes.push({ path: item.originalPath, success: false, error: error.message }); }
  }
  run.undone = outcomes.every(item => item.success);
  run.undoAt = run.undone ? new Date().toISOString() : null;
  await saveHistory(history);
  return { outcomes, undone: run.undone };
});

ipcMain.handle('pick-files', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose images', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Images', extensions: [...IMAGE_EXTENSIONS].map(x => x.slice(1)) }]
  });
  return result.canceled ? [] : result.filePaths;
});

ipcMain.handle('pick-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, { title: 'Choose a project or image folder', properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});

let activeWatcher = null; let watchDebounce = new Map();
ipcMain.handle('start-watch', async (event, folder) => {
  if (activeWatcher) activeWatcher.close();
  activeWatcher = fsNative.watch(folder, { recursive: true }, (_eventType, filename) => {
    if (!filename) return; const filePath = path.join(folder, filename.toString());
    if (!IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase()) || path.basename(filePath).includes('.min.') || filePath.includes(`${path.sep}pixeltrim-optimized${path.sep}`)) return;
    clearTimeout(watchDebounce.get(filePath)); watchDebounce.set(filePath, setTimeout(async () => {
      watchDebounce.delete(filePath); if (!await fs.stat(filePath).then(() => true).catch(() => false)) return;
      event.sender.send('watch-new-image', { path: filePath, root: folder });
    }, 700));
  });
  return { started: true, folder };
});
ipcMain.handle('stop-watch', () => { if (activeWatcher) activeWatcher.close(); activeWatcher = null; for (const timer of watchDebounce.values()) clearTimeout(timer); watchDebounce.clear(); return { stopped: true }; });

async function inspectImage(filePath, root) {
  try {
    const stat = await fs.stat(filePath);
    const buffer = await fs.readFile(filePath);
    const metadata = await sharp(buffer, { animated: false }).metadata();
    let thumb = null;
    try {
      const small = await sharp(buffer, { animated: false }).rotate().resize(96, 96, { fit: 'cover' }).webp({ quality: 62 }).toBuffer();
      thumb = `data:image/webp;base64,${small.toString('base64')}`;
    } catch { /* A missing thumbnail never blocks optimization. */ }
    const relative = path.relative(root, filePath);
    const relativePath = (relative === '' ? path.basename(filePath) : relative).replaceAll('\\', '/');
    const displayPath = `/${/^public\//i.test(relativePath) ? relativePath : `${path.basename(root) || path.parse(root).root.replace(/[\\/]+$/, '')}/${relativePath}`}`;
    return {
      id: crypto.createHash('sha1').update(filePath).digest('hex').slice(0, 12), path: filePath, root,
      name: path.basename(filePath), relative: relative === '' ? path.basename(filePath) : relative,
      displayPath, thumb,
      size: stat.size, width: metadata.width || 0, height: metadata.height || 0,
      format: metadata.format || path.extname(filePath).slice(1), hasAlpha: !!metadata.hasAlpha,
      animated: (metadata.pages || 1) > 1,
      quality: 'Auto', outputFormat: 'Keep', original: 'Keep', status: 'Ready'
    };
  } catch (error) {
    return { id: crypto.randomUUID(), path: filePath, name: path.basename(filePath), relative: path.relative(root, filePath), size: 0, width: 0, height: 0, format: path.extname(filePath).slice(1), status: `Can't read image: ${error.message}`, invalid: true };
  }
}

ipcMain.handle('scan-paths', async (_event, inputs) => {
  const files = new Map();
  async function walk(folder, root) {
    let entries;
    try { entries = await fs.readdir(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || ['node_modules', '.git', 'dist', 'pixeltrim-optimized'].includes(entry.name)) continue;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) await walk(full, root);
      else if (IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) files.set(full, root);
    }
  }
  for (const selected of inputs) {
    try {
      const stat = await fs.stat(selected);
      if (stat.isDirectory()) {
        const folderRoot = path.basename(selected).toLowerCase() === 'public' ? path.dirname(selected) : selected;
        await walk(selected, folderRoot);
      }
      else if (IMAGE_EXTENSIONS.has(path.extname(selected).toLowerCase())) {
        const segments = path.resolve(selected).split(path.sep); const publicIndex = segments.findIndex(segment => segment.toLowerCase() === 'public');
        const root = publicIndex >= 0 ? segments.slice(0, publicIndex).join(path.sep) || path.parse(selected).root : path.dirname(selected);
        files.set(selected, root);
      }
    } catch { /* The results view reports valid readable files only. */ }
  }
  return Promise.all([...files.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([file, root]) => inspectImage(file, root)));
});

async function commitOutput(temp, requestedPath) {
  try { await fs.rename(temp, requestedPath); return requestedPath; }
  catch (error) {
    if (!['EBUSY', 'EPERM', 'EACCES', 'EEXIST', 'EXDEV'].includes(error.code)) throw error;
    const extension = path.extname(requestedPath), base = requestedPath.slice(0, -extension.length);
    for (let number = 1; number < 1000; number++) {
      const candidate = number === 1 ? requestedPath : `${base}-${number}${extension}`;
      try {
        await fs.copyFile(temp, candidate, fsNative.constants.COPYFILE_EXCL);
        retryTempCleanup(temp);
        return candidate;
      }
      catch (copyError) { if (copyError.code !== 'EEXIST') throw copyError; }
    }
    throw new Error(`Could not find a free output name for ${path.basename(requestedPath)}`);
  }
}

const TEXT_EXTENSIONS = new Set(['.html', '.htm', '.css', '.js', '.jsx', '.ts', '.tsx', '.vue', '.svelte', '.json', '.md', '.php', '.xml']);
const pendingReferencePlans = new Map();
function replaceExactAssetReferences(content, original, output, root, documentPath) {
  const relativeFromRoot = file => path.relative(root, file).replaceAll('\\', '/');
  const variants = new Map();
  const fromDocument = path.relative(path.dirname(documentPath), original).replaceAll('\\', '/');
  const toDocument = path.relative(path.dirname(documentPath), output).replaceAll('\\', '/');
  for (const [oldPath, newPath] of [[fromDocument, toDocument], [relativeFromRoot(original), relativeFromRoot(output)]]) {
    const clean = value => value.replace(/^\.\//, '').replace(/^\/+/, '');
    variants.set(clean(oldPath), clean(newPath));
  }
  const update = value => {
    const split = value.match(/^([^?#]*)([?#].*)?$/);
    const key = split[1].replace(/^\.\//, '').replace(/^\/+/, '');
    const replacement = variants.get(key);
    if (!replacement) return value;
    const rooted = split[1].startsWith('/');
    const dot = split[1].startsWith('./');
    return `${rooted ? '/' : dot ? './' : ''}${replacement}${split[2] || ''}`;
  };
  let count = 0;
  const next = content
    .replace(/(["'`])([^"'`\r\n]+)\1/g, (whole, quote, value) => { const changed = update(value); if (changed !== value) { count++; return `${quote}${changed}${quote}`; } return whole; })
    .replace(/url\(\s*([^\s)"']+)\s*\)/gi, (whole, value) => { const changed = update(value); if (changed !== value) { count++; return `url(${changed})`; } return whole; });
  return { content: next, count };
}

ipcMain.handle('find-references', async (_event, mappings) => {
  const previews = [];
  const roots = [...new Set(mappings.map(item => item.root))];
  const documents = [];
  async function walk(folder) {
    let entries; try { entries = await fs.readdir(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || ['node_modules', '.git', 'dist', 'pixeltrim-optimized'].includes(entry.name)) continue;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) documents.push(full);
    }
  }
  for (const root of roots) await walk(root);
  for (const file of documents) {
    let content; try { content = await fs.readFile(file, 'utf8'); } catch { continue; }
    let next = content, count = 0;
    for (const mapping of mappings) {
      if (path.relative(mapping.root, file).startsWith('..')) continue;
      if (path.relative(mapping.root, mapping.output).startsWith('..')) continue;
      const result = replaceExactAssetReferences(next, mapping.path, mapping.output, mapping.root, file); next = result.content; count += result.count;
    }
    if (count) previews.push({ file, count, before: content, after: next, excerpt: next.slice(0, 500) });
  }
  const planId = crypto.randomUUID(); pendingReferencePlans.set(planId, previews);
  return { planId, changes: previews };
});

ipcMain.handle('apply-reference-changes', async (_event, { runId, planId }) => {
  const history = await loadHistory(); const run = history.find(entry => entry.id === runId); if (!run || run.undone) return { error: 'Run history was not found or was already undone.' };
  const changes = pendingReferencePlans.get(planId); if (!changes) return { error: 'The reference preview expired. Scan again before applying.' };
  for (const change of changes) { const current = await fs.readFile(change.file, 'utf8'); if (current !== change.before) throw new Error(`File changed since preview: ${change.file}`); }
  const references = [], pending = [];
  for (const change of changes) {
    const backupDir = path.join(app.getPath('userData'), 'undo-backups', runId, 'references'); await fs.mkdir(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, crypto.createHash('sha1').update(change.file).digest('hex'));
    await fs.copyFile(change.file, backupPath);
    const temp = `${change.file}.${crypto.randomBytes(6).toString('hex')}.pixeltrim-tmp`;
    await fs.writeFile(temp, change.after, 'utf8'); pending.push({ change, temp, backupPath });
  }
  try {
    for (const item of pending) { await fs.rename(item.temp, item.change.file); references.push({ path: item.change.file, backupPath: item.backupPath, afterHash: await streamHash(item.change.file) }); }
  } catch (error) {
    for (const item of [...pending].reverse()) {
      if (references.some(reference => reference.path === item.change.file)) try { await fs.copyFile(item.backupPath, item.change.file); } catch { }
      try { await fs.unlink(item.temp); } catch { }
    }
    throw error;
  }
  if (!run.items.length) run.items.push({ referenceBackups: references });
  else run.items[0].referenceBackups = [...(run.items[0].referenceBackups || []), ...references];
  run.referenceCount = (run.referenceCount || 0) + changes.reduce((sum, change) => sum + change.count, 0);
  await saveHistory(history); pendingReferencePlans.delete(planId); return { updated: references.length };
});

ipcMain.handle('run-jobs', async (event, jobs) => {
  const runId = crypto.randomUUID();
  const cache = await loadCache();
  const results = [];
  for (let index = 0; index < jobs.length; index++) {
    const job = jobs[index];
    const createdOutputs = [];
    let pendingTemp = null, inPlaceBackupRef = null, inPlaceJobPath = null;
    try {
      const inputStat = await fs.stat(job.path);
      const extByFormat = { jpeg: '.jpg', webp: '.webp', avif: '.avif', png: '.png' };
      let format = job.outputFormat === 'Keep' ? path.extname(job.path).slice(1).toLowerCase().replace('jpg', 'jpeg') : job.outputFormat.toLowerCase();
      if (job.quality === 'Lossless' && format === 'jpeg') throw new Error('JPEG cannot be encoded losslessly. Choose PNG, WebP, or AVIF for a lossless output.');
      const extension = extByFormat[format] || path.extname(job.path);
      let output;
      if (job.saveMode === 'custom' && job.outputDir) output = path.join(job.outputDir, job.relative.replaceAll('/', path.sep).replace(path.extname(job.relative), extension));
      else if (job.saveMode === 'mirror') output = path.join(job.root, 'pixeltrim-optimized', job.relative.replaceAll('/', path.sep).replace(path.extname(job.relative), extension));
      else if (job.saveMode === 'suffix') {
        const sourceExtension = path.extname(job.path).toLowerCase();
        const outputStem = path.basename(job.path, path.extname(job.path));
        output = path.join(path.dirname(job.path), `${outputStem}${extension.toLowerCase() === sourceExtension && job.original !== 'Trash' ? '-optimized' : ''}${extension}`);
      }
      else output = path.join(path.dirname(job.path), `${path.basename(job.path, path.extname(job.path))}${extension}`);

      const replaceOriginal = job.original === 'Trash' && job.saveMode !== 'custom' && job.saveMode !== 'mirror';
      let inPlace = false;
      if (replaceOriginal && output.toLowerCase() === job.path.toLowerCase()) { output = job.path; inPlace = true; }
      else if (output === job.path) output = path.join(path.dirname(job.path), `${path.basename(job.path, path.extname(job.path))}-optimized${extension}`);
      const sourceHash = await streamHash(job.path);
      const cacheKey = crypto.createHash('sha256').update(JSON.stringify([sourceHash, output, format, job.quality, job.maxWidth || 0, job.variantWidths || []])).digest('hex');
      const cached = cache[cacheKey];
      if (cached && cached.outputPaths?.length && await Promise.all(cached.outputPaths.map(async outputPath => await fs.access(outputPath).then(() => true).catch(() => false))).then(items => items.every(Boolean))) {
        const valid = await Promise.all(cached.outputPaths.map(async outputPath => await streamHash(outputPath) === cached.outputHashes[outputPath]));
        if (valid.every(Boolean)) {
          let backupPath = null, originalWarning = null, originalNotice = null;
          if (job.original === 'Trash' && !inPlace && await fileExists(job.path)) ({ backupPath, originalWarning, originalNotice } = await moveOriginalToTrash(job.path, runId, job.id));
          const cachedSize = (await fs.stat(cached.outputPaths[0])).size;
          results.push({ id: job.id, output: cached.outputPaths[0], outputPaths: cached.outputPaths, variants: cached.outputPaths.slice(1), cached: true, originalPath: job.path, backupPath, originalWarning, originalNotice, outputSize: cachedSize, saved: inputStat.size - cachedSize });
          event.sender.send('job-progress', { done: index + 1, total: jobs.length, name: job.name }); continue;
        }
      }
      await fs.mkdir(path.dirname(output), { recursive: true });
      if (output !== job.path && await fs.access(output).then(() => true).catch(() => false)) {
        const ext = path.extname(output), base = output.slice(0, -ext.length);
        let n = 2; while (await fileExists(`${base}-${n}${ext}`)) n++;
        output = `${base}-${n}${ext}`;
      }

      await fs.mkdir(workTempDirectory(), { recursive: true });
      const temp = path.join(workTempDirectory(), `${crypto.randomBytes(12).toString('hex')}.tmp${extension}`); pendingTemp = temp;
      const sourceBuffer = await fs.readFile(job.path);
      let pipeline = sharp(sourceBuffer, { animated: true }).rotate();
      if (job.maxWidth && job.width > job.maxWidth) pipeline = pipeline.resize({ width: job.maxWidth, withoutEnlargement: true });
      const q = { Auto: 86, Lossless: 100, Balanced: 78, Aggressive: 60, Manual: Number(job.qualityValue || 82) }[job.quality] || 86;
      if (format === 'jpeg') pipeline = pipeline.jpeg({ quality: q, mozjpeg: true });
      else if (format === 'webp') pipeline = pipeline.webp({ quality: q, effort: 4, lossless: job.quality === 'Lossless' });
      else if (format === 'avif') pipeline = pipeline.avif({ quality: q, effort: 4, lossless: job.quality === 'Lossless' });
      else if (format === 'png') pipeline = pipeline.png({ compressionLevel: 9, palette: job.quality !== 'Lossless' });
      else if (format === 'tiff') pipeline = pipeline.tiff({ quality: q });
      else throw new Error(`Output format ${format} is not supported yet`);
      await pipeline.toFile(temp);
      const verified = await sharp(temp, { animated: true }).metadata();
      if (!verified.width || !verified.height) throw new Error('The compressed file failed verification');
      const outputStat = await fs.stat(temp);
      if (outputStat.size >= inputStat.size) {
        retryTempCleanup(temp);
        results.push({ id: job.id, kept: true, originalSize: inputStat.size, outputSize: inputStat.size, message: 'Already optimal - original kept' });
        continue;
      }
      let backupPath = null, originalWarning = null, originalNotice = null;
      if (inPlace) {
        ({ backupPath, originalWarning, originalNotice } = await moveOriginalToTrash(job.path, runId, job.id));
        if (originalWarning) throw new Error(originalWarning);
        inPlaceBackupRef = backupPath; inPlaceJobPath = job.path;
      }
      output = await commitOutput(temp, output);
      if (inPlace && output !== job.path) { createdOutputs.push(output); throw new Error('Could not save the optimized file under the original name.'); }
      pendingTemp = null;
      createdOutputs.push(output);
      const variantPaths = [];
      const maxVariantWidth = Math.min(job.width || Infinity, job.maxWidth || Infinity);
      const widths = [...new Set((job.variantWidths || []).map(Number).filter(width => Number.isInteger(width) && width > 0 && width < maxVariantWidth))].sort((a, b) => a - b);
      for (const width of widths) {
        const stem = path.basename(job.name, path.extname(job.name)); let variant = path.join(path.dirname(output), `${stem}-${width}w.webp`);
        if (await fs.access(variant).then(() => true).catch(() => false)) { let n = 2; while (await fs.access(path.join(path.dirname(output), `${stem}-${width}w-${n}.webp`)).then(() => true).catch(() => false)) n++; variant = path.join(path.dirname(output), `${stem}-${width}w-${n}.webp`); }
        const variantTemp = path.join(workTempDirectory(), `${crypto.randomBytes(12).toString('hex')}.tmp.webp`); pendingTemp = variantTemp;
        await sharp(sourceBuffer, { animated: false }).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: q, effort: 4 }).toFile(variantTemp);
        const variantMeta = await sharp(variantTemp).metadata(); if (!variantMeta.width) throw new Error(`Responsive variant ${width}px failed verification`);
        variant = await commitOutput(variantTemp, variant); pendingTemp = null; variantPaths.push(variant); createdOutputs.push(variant);
      }
      const finalStat = await fs.stat(output);
      const outputPaths = [output, ...variantPaths], outputHashes = {}; for (const outputPath of outputPaths) outputHashes[outputPath] = await streamHash(outputPath);
      if (job.original === 'Trash' && !inPlace && output !== job.path) ({ backupPath, originalWarning, originalNotice } = await moveOriginalToTrash(job.path, runId, job.id));
      if (!originalWarning) cache[cacheKey] = { outputPaths, outputHashes };
      results.push({ id: job.id, output, outputPaths, outputHashes, variants: variantPaths, outputHash: outputHashes[output], originalPath: job.path, backupPath, originalWarning, originalNotice, originalSize: inputStat.size, outputSize: finalStat.size, saved: inputStat.size - finalStat.size });
    } catch (error) {
      if (pendingTemp) retryTempCleanup(pendingTemp);
      if (inPlaceBackupRef && inPlaceJobPath && !await fileExists(inPlaceJobPath)) await fs.copyFile(inPlaceBackupRef, inPlaceJobPath).catch(() => { });
      for (const outputPath of createdOutputs.reverse()) if (outputPath !== inPlaceJobPath) try { await shell.trashItem(outputPath); } catch { }
      results.push({ id: job.id, error: error.message });
    }
    event.sender.send('job-progress', { done: index + 1, total: jobs.length, name: job.name });
  }
  const items = results.filter(result => result.output && (!result.cached || result.backupPath)).map(result => ({ originalPath: result.originalPath, outputPath: result.cached ? null : result.output, outputPaths: result.cached ? [] : (result.outputPaths || [result.output]), outputHash: result.outputHash, outputHashes: result.outputHashes || {}, backupPath: result.backupPath || null, referenceBackups: [] }));
  if (results.some(result => result.output)) { const history = await loadHistory(); history.unshift({ id: runId, createdAt: new Date().toISOString(), items, files: items.length, checked: results.filter(result => result.output).length, bytesSaved: results.filter(result => !result.cached).reduce((sum, result) => sum + (result.saved || 0), 0), undone: false }); await saveHistory(history); }
  await saveCache(cache);
  return { results, runId };
});