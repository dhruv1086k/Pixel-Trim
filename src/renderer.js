const DEFAULT_SETTINGS = { quality: 'Balanced', outputFormat: 'WebP', maxWidth: null, original: 'Keep' };
const state = { images: [], selected: new Set(), outputDir: null, saved: 0, running: false, latestRunId: null, referenceChanges: [], watching: false, settings: { ...DEFAULT_SETTINGS }, menuImageId: null };
const $ = id => document.getElementById(id);
const icon = (name, cls = '') => `<svg class="ic ${cls}"><use href="#i-${name}"/></svg>`;
const fmtBytes = n => { if (!n) return '0 B'; const units = ['B', 'KB', 'MB', 'GB']; let i = 0, v = n; while (v >= 1024 && i < 3) { v /= 1024; i++; } return `${v >= 10 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`; };
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const percent = (part, whole) => whole ? Math.round((part / whole) * 100) : 0;
const extLabel = image => image.outputFormat === 'Keep' ? image.format.toUpperCase() : image.outputFormat.toUpperCase();
function toast(message) { const node = $('toast'); node.textContent = message; node.classList.remove('hidden'); clearTimeout(toast.timer); toast.timer = setTimeout(() => node.classList.add('hidden'), 3600); }
function projected(image) {
  const factor = { Auto: .72, Lossless: .86, Balanced: .58, Aggressive: .38, Manual: .55 }[image.quality] || .65;
  const conversion = image.outputFormat !== 'Keep' && image.outputFormat.toLowerCase() !== image.format ? .78 : 1;
  const target = Math.max(0, Math.round(image.size * (factor * conversion)));
  return { target: Math.min(image.size, target), saved: Math.max(0, image.size - target) };
}

/* ---------- Settings card ---------- */
function syncSettingsUI() {
  const s = state.settings;
  $('set-quality').value = s.quality; $('set-format').value = s.outputFormat;
  $('set-width').value = String(s.maxWidth || 0); $('set-original').value = s.original;
}
function readSettingsUI() {
  state.settings = { quality: $('set-quality').value, outputFormat: $('set-format').value, maxWidth: Number($('set-width').value) || null, original: $('set-original').value };
}
const SETTING_FIELDS = { 'set-quality': ['quality', 'Quality'], 'set-format': ['outputFormat', 'Format'], 'set-width': ['maxWidth', 'Max width'], 'set-original': ['original', 'After verify'] };
// Applies only the setting that was changed; every other per-image choice stays as it is.
function applyToSelected(keys, label) {
  const targets = state.images.filter(i => state.selected.has(i.id) && !i.invalid);
  targets.forEach(i => keys.forEach(k => { i[k] = state.settings[k]; }));
  render();
  if (targets.length && label) toast(`${label} applied to ${targets.length} image${targets.length === 1 ? '' : 's'}.`);
}
Object.entries(SETTING_FIELDS).forEach(([id, [key, label]]) => $(id).addEventListener('change', () => { readSettingsUI(); applyToSelected([key], label); }));

/* ---------- Presets ---------- */
$('preset-btn').addEventListener('click', e => { e.stopPropagation(); closeRowMenu(); $('preset-menu').classList.toggle('hidden'); });
$('preset-menu').addEventListener('click', e => {
  const action = e.target.closest('[data-preset]')?.dataset.preset; if (!action) return;
  $('preset-menu').classList.add('hidden');
  if (action === 'save') { localStorage.setItem('pixeltrim:preset', JSON.stringify({ ...state.settings, saveMode: $('save-mode').value })); toast('Preset saved. It loads automatically next time.'); }
  if (action === 'load') { const p = loadPreset(); if (!p) { toast('No saved preset yet.'); return; } state.settings = p; syncSettingsUI(); applyToSelected(Object.keys(DEFAULT_SETTINGS), 'Preset'); }
  if (action === 'reset') { state.settings = { ...DEFAULT_SETTINGS }; syncSettingsUI(); applyToSelected(Object.keys(DEFAULT_SETTINGS), 'Defaults'); }
});
function loadPreset() { try { const p = JSON.parse(localStorage.getItem('pixeltrim:preset') || 'null'); if (!p) return null; if (p.saveMode && ['suffix', 'mirror'].includes(p.saveMode)) $('save-mode').value = p.saveMode; return { quality: p.quality || DEFAULT_SETTINGS.quality, outputFormat: p.outputFormat || DEFAULT_SETTINGS.outputFormat, maxWidth: p.maxWidth || null, original: p.original || 'Keep' }; } catch { return null; } }

/* ---------- Render ---------- */
function statusCell(image) {
  if (image.invalid) return '<span class="pill error">Unreadable</span>';
  if (image.error) return '<span class="pill error">Error</span>';
  if (image.status === 'Working…') return '<span class="pill working">Working</span>';
  if (image.warning || image.notice) return '<span class="pill warn">Check original</span>';
  if (image.status === 'Done') return `<span class="pill">${icon('check')}Done</span>`;
  if (image.status === 'Already optimal') return '<span class="pill neutral">Already optimal</span>';
  if (image.status === 'Skipped') return '<span class="pill neutral">Skipped</span>';
  return '<span class="pill">Ready</span>';
}
function savingCell(image) {
  if (image.invalid || image.error) return '<span class="saving muted">—</span>';
  if (image.status === 'Done' && image.saved > 0) return `<span class="saving">−${fmtBytes(image.saved)} (${percent(image.saved, image.size)}%)</span>`;
  if (image.status === 'Already optimal' || image.status === 'Skipped') return '<span class="saving muted">—</span>';
  const est = projected(image);
  return est.saved ? `<span class="saving">~${fmtBytes(est.saved)} (${percent(est.saved, image.size)}%)</span>` : '<span class="saving muted">—</span>';
}
function noteLine(image) {
  if (image.error) return `<div class="fnote bad">${escapeHtml(image.error)}</div>`;
  if (image.warning) return `<div class="fnote warn">${escapeHtml(image.warning)}</div>`;
  if (image.notice) return `<div class="fnote warn">${escapeHtml(image.notice)}</div>`;
  if (image.status === 'Already optimal' && image.message) return `<div class="fnote">${escapeHtml(image.message)}</div>`;
  if (image.status === 'Done' && /variant|kept|cache/i.test(image.message || '')) return `<div class="fnote">${escapeHtml(image.message)}</div>`;
  return '';
}
function render() {
  const tbody = $('image-rows'); const total = state.images.length;
  $('image-count').textContent = total;
  const selected = state.images.filter(i => state.selected.has(i.id));
  const readable = selected.filter(i => !i.invalid);
  const totalOriginal = state.images.reduce((sum, image) => sum + (image.size || 0), 0);
  const selectedOriginal = selected.reduce((sum, image) => sum + (image.size || 0), 0);
  const estimate = selected.reduce((sum, i) => sum + projected(i).saved, 0);

  $('clear-btn').disabled = !total || state.running; $('select-btn').disabled = !total; $('duplicates-btn').disabled = !total;
  const allOn = total > 0 && state.selected.size === total;
  $('select-label').textContent = allOn ? 'Deselect All' : 'Select All'; $('select-box').classList.toggle('on', allOn);
  const head = $('select-visible'); head.checked = allOn; head.classList.toggle('partial', state.selected.size > 0 && !allOn);
  const canRun = readable.length > 0 && !state.running;
  $('run-btn').disabled = !canRun; $('run-top').disabled = !canRun;
  if (!state.running) setRunLabel(readable.length ? `Optimize ${readable.length} Image${readable.length === 1 ? '' : 's'}` : 'Optimize Images');
  $('refs-btn').disabled = !state.images.some(i => i.output && i.status === 'Done');

  $('selection-summary').innerHTML = total
    ? `<b>${total} image${total === 1 ? '' : 's'}</b><span class="sep">•</span>${fmtBytes(totalOriginal)} total<span class="sep">•</span><span class="save">~${fmtBytes(estimate)} (${percent(estimate, selectedOriginal)}%)</span> estimated saving`
    : 'No images loaded yet';

  if (!total) { tbody.innerHTML = `<tr><td colspan="7"><div class="empty">${icon('image')}<b>Your images will appear here</b>Drop a folder above to include every image inside it.</div></td></tr>`; return; }
  tbody.innerHTML = state.images.map(image => {
    const checked = state.selected.has(image.id);
    const thumb = image.thumb ? `<img class="thumb" alt="" src="${image.thumb}">` : `<span class="thumb ph">${icon('image')}</span>`;
    const convert = image.invalid ? '' : `<span class="fmt">${escapeHtml(image.format.toUpperCase())}${image.outputFormat === 'Keep' ? '' : ' → ' + escapeHtml(extLabel(image))}</span>`;
    return `<tr data-id="${escapeHtml(image.id)}" class="${checked ? '' : 'is-off'}">
      <td class="c-check"><input type="checkbox" class="row-check" ${checked ? 'checked' : ''} aria-label="Select ${escapeHtml(image.name)}"></td>
      <td><div class="namecell">${thumb}<div><div class="fname" title="${escapeHtml(image.name)}"><span>${escapeHtml(image.name)}</span>${convert}</div><div class="fpath" title="${escapeHtml(image.displayPath || image.relative)}">${escapeHtml(image.displayPath || image.relative)}</div>${noteLine(image)}</div></div></td>
      <td class="num">${image.width ? `${image.width} × ${image.height}` : '—'}${image.width >= 3000 ? '<span class="big-flag">Oversized</span>' : ''}</td>
      <td class="num">${fmtBytes(image.size)}</td>
      <td>${savingCell(image)}</td>
      <td>${statusCell(image)}</td>
      <td class="c-menu">${image.invalid ? '' : `<button class="kebab" aria-label="Settings for ${escapeHtml(image.name)}" aria-haspopup="true">${icon('more')}</button>`}</td>
    </tr>`;
  }).join('');
}
function setRunLabel(text) { $('run-label').textContent = text; $('run-top').lastChild.textContent = state.running ? text : 'Optimize Images'; }

/* ---------- Row interactions (event delegation) ---------- */
$('image-rows').addEventListener('change', e => {
  if (!e.target.classList.contains('row-check')) return;
  const id = e.target.closest('tr').dataset.id; e.target.checked ? state.selected.add(id) : state.selected.delete(id); render();
});
$('image-rows').addEventListener('click', e => {
  const btn = e.target.closest('.kebab'); if (!btn) return;
  e.stopPropagation(); $('preset-menu').classList.add('hidden');
  const id = btn.closest('tr').dataset.id;
  if (state.menuImageId === id && !$('row-menu').classList.contains('hidden')) { closeRowMenu(); return; }
  openRowMenu(id, btn);
});
function openRowMenu(id, anchor) {
  const image = state.images.find(i => i.id === id); if (!image) return;
  state.menuImageId = id; const menu = $('row-menu');
  $('rm-title').textContent = image.name; $('rm-quality').value = image.quality; $('rm-format').value = image.outputFormat; $('rm-width').value = String(image.maxWidth || 0); $('rm-original').value = image.original;
  menu.classList.remove('hidden'); const r = anchor.getBoundingClientRect(); const h = menu.offsetHeight, w = menu.offsetWidth;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
  menu.style.top = `${r.bottom + 6 + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : r.bottom + 6}px`;
  document.querySelectorAll('.kebab').forEach(k => k.setAttribute('aria-expanded', k === anchor ? 'true' : 'false'));
}
function closeRowMenu() { $('row-menu').classList.add('hidden'); state.menuImageId = null; document.querySelectorAll('.kebab[aria-expanded]').forEach(k => k.removeAttribute('aria-expanded')); }
function updateFromMenu(key, value) { const image = state.images.find(i => i.id === state.menuImageId); if (!image) return; image[key] = value; const id = image.id; render(); document.querySelectorAll('.kebab').forEach(k => k.setAttribute('aria-expanded', k.closest('tr').dataset.id === id ? 'true' : 'false')); }
$('rm-quality').addEventListener('change', e => updateFromMenu('quality', e.target.value));
$('rm-format').addEventListener('change', e => updateFromMenu('outputFormat', e.target.value));
$('rm-width').addEventListener('change', e => updateFromMenu('maxWidth', Number(e.target.value) || null));
$('rm-original').addEventListener('change', e => updateFromMenu('original', e.target.value));
$('rm-remove').addEventListener('click', () => { const id = state.menuImageId; state.images = state.images.filter(i => i.id !== id); state.selected.delete(id); closeRowMenu(); render(); });
document.addEventListener('click', e => { if (!e.target.closest('#row-menu')) closeRowMenu(); if (!e.target.closest('.menu-host')) $('preset-menu').classList.add('hidden'); });

/* ---------- Adding images ---------- */
async function addPaths(paths) {
  if (!paths?.length) return;
  const existing = new Set(state.images.map(i => i.path));
  toast('Scanning folders and reading image details…');
  const found = await window.pixeltrim.scanPaths(paths);
  const unique = found.filter(i => !existing.has(i.path));
  unique.forEach(i => {
    if (i.invalid) return;
    Object.assign(i, { quality: state.settings.quality, outputFormat: state.settings.outputFormat, maxWidth: state.settings.maxWidth, original: state.settings.original });
    const saved = localStorage.getItem(`pixeltrim:${i.root}`);
    if (saved) { try { const preset = JSON.parse(saved); i.quality = preset.quality || i.quality; i.outputFormat = preset.outputFormat || i.outputFormat; i.original = preset.original || i.original; i.maxWidth = preset.maxWidth ?? i.maxWidth; if (preset.saveMode) $('save-mode').value = preset.saveMode; if (preset.outputDir) state.outputDir = preset.outputDir; } catch { } }
  });
  state.images.push(...unique); unique.forEach(i => { if (!i.invalid) state.selected.add(i.id); });
  render(); toast(unique.length ? `Added ${unique.length} image${unique.length === 1 ? '' : 's'}.` : 'No new supported images found.');
}
$('add-files').addEventListener('click', async () => addPaths(await window.pixeltrim.pickFiles()));
$('add-folder').addEventListener('click', async () => { const folder = await window.pixeltrim.pickFolder(); if (folder) await addPaths([folder]); });
$('clear-btn').addEventListener('click', () => { state.images = []; state.selected.clear(); render(); });
function toggleAll() { if (state.selected.size === state.images.length) state.selected.clear(); else state.images.forEach(i => { if (!i.invalid) state.selected.add(i.id); }); render(); }
$('select-btn').addEventListener('click', toggleAll);
$('select-visible').addEventListener('change', toggleAll);
$('save-mode').addEventListener('change', async e => { if (e.target.value === 'custom') { const folder = await window.pixeltrim.pickFolder(); if (folder) { state.outputDir = folder; toast(`Output folder: ${folder}`); } else e.target.value = 'suffix'; } });

/* ---------- Drag and drop ---------- */
function containsDroppedFiles(dataTransfer) { return Boolean(dataTransfer && ([...dataTransfer.items || []].some(item => item.kind === 'file') || [...dataTransfer.types || []].includes('Files'))); }
document.addEventListener('dragenter', e => { if (containsDroppedFiles(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; $('drop-zone').classList.add('dragover'); } }, true);
document.addEventListener('dragover', e => { if (containsDroppedFiles(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; $('drop-zone').classList.add('dragover'); } }, true);
document.addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop-zone').classList.remove('dragover'); }, true);
document.addEventListener('drop', async e => {
  if (!containsDroppedFiles(e.dataTransfer)) return;
  e.preventDefault(); e.stopPropagation(); $('drop-zone').classList.remove('dragover');
  let files = [...(e.dataTransfer?.items || [])].filter(item => item.kind === 'file').map(item => { try { return item.getAsFile(); } catch { return null; } }).filter(Boolean);
  if (!files.length) files = [...(e.dataTransfer?.files || [])];
  const paths = window.pixeltrim.getDroppedPaths(files);
  if (paths.length) await addPaths(paths); else toast('Could not read the dropped file paths. Use Choose Files or Choose Folder.');
}, true);

/* ---------- Overlays ---------- */
document.querySelectorAll('[data-close]').forEach(el => el.addEventListener('click', () => el.closest('.overlay').classList.add('hidden')));
document.querySelectorAll('.overlay').forEach(el => el.addEventListener('click', e => { if (e.target === el) el.classList.add('hidden'); }));
$('options-btn').addEventListener('click', () => $('options-modal').classList.remove('hidden'));
$('history-nav').addEventListener('click', showHistory);

function openConfirmation(jobs) {
  const mode = $('save-mode').value;
  const willTrash = jobs.filter(i => i.original === 'Trash').length;
  const dest = mode === 'suffix' ? (willTrash ? 'Beside each original (Trash images keep their exact file name)' : 'Beside each original') : mode === 'mirror' ? 'pixeltrim-optimized folder beside the project' : `${state.outputDir}`;
  const warnings = [];
  if (jobs.some(i => i.quality === 'Aggressive')) warnings.push('Aggressive compression can create visible changes.');
  if (jobs.some(i => i.quality === 'Lossless' && (i.outputFormat === 'JPEG' || (i.outputFormat === 'Keep' && i.format.toLowerCase() === 'jpeg')))) warnings.push('JPEG cannot be lossless; affected images will be skipped with an explanation.');
  $('confirm-copy').textContent = `${jobs.length} image${jobs.length === 1 ? '' : 's'} will be processed locally. ${warnings.join(' ')}`.trim();
  const trashWarning = $('original-trash-warning');
  trashWarning.textContent = willTrash ? `${willTrash} original${willTrash === 1 ? '' : 's'} will be moved to the Recycle Bin after verification. If Windows blocks that, PixelTrim deletes the file and keeps an Undo backup.` : '';
  trashWarning.classList.toggle('hidden', !willTrash);
  const uniq = key => [...new Set(jobs.map(i => i[key]))];
  const formats = uniq('outputFormat'), qualities = uniq('quality');
  const formatText = formats.length === 1 ? `As per settings (${formats[0] === 'Keep' ? 'original format' : formats[0]})` : 'Per-image settings';
  const estimate = jobs.reduce((n, i) => n + projected(i).saved, 0), original = jobs.reduce((n, i) => n + i.size, 0);
  const originalsText = !willTrash ? 'Kept as they are' : willTrash === jobs.length ? 'Move to Trash after verification' : `${willTrash} of ${jobs.length} move to Trash`;
  const row = (ic, label, value, cls = '') => `<div class="rv ${cls}">${icon(ic)}<b>${label}</b><span>${escapeHtml(value)}</span></div>`;
  $('review-list').innerHTML = row('trash', 'Originals', originalsText) + row('image', 'Format', formatText) + row('layers', 'Quality', qualities.length === 1 ? qualities[0] : 'Per-image settings') + row('folder', 'Output', dest) + row('frame', 'Estimated saving', `~${fmtBytes(estimate)} (≈${percent(estimate, original)}%)`, 'save');
  $('confirm-modal').classList.remove('hidden');
}
function startReview() {
  if (state.running) return;
  const jobs = state.images.filter(i => state.selected.has(i.id) && !i.invalid);
  if (!jobs.length) { toast('Select at least one readable image.'); return; }
  openConfirmation(jobs);
}
$('run-btn').addEventListener('click', startReview); $('run-top').addEventListener('click', startReview);

$('confirm-run').addEventListener('click', async () => {
  const widths = $('variants-enabled').checked ? $('variant-widths').value.split(',').map(value => Number(value.trim())).filter(value => Number.isInteger(value) && value > 0) : [];
  const opts = { saveMode: $('save-mode').value, outputDir: state.outputDir, variantWidths: widths };
  state.lastRunOpts = opts;
  const jobs = state.images.filter(i => state.selected.has(i.id) && !i.invalid).map(({ thumb, ...i }) => ({ ...i, saveMode: $('save-mode').value, outputDir: state.outputDir, variantWidths: widths }));
  if ($('confirm-remember').checked) { for (const root of new Set(jobs.map(i => i.root))) { const sample = jobs.find(i => i.root === root); localStorage.setItem(`pixeltrim:${root}`, JSON.stringify({ quality: sample.quality, outputFormat: sample.outputFormat, original: sample.original, saveMode: sample.saveMode, outputDir: sample.outputDir, maxWidth: sample.maxWidth, variantWidths: sample.variantWidths })); } }
  executeRun(jobs);
});
/* ---------- Optimizing progress dialog ---------- */
function updateBusy(done, total) {
  if (!state.busy) return;
  const pct = total ? Math.round((done / total) * 100) : 0; const next = state.busyJobs?.[done];
  $('busy-count').textContent = `${done} / ${total}`; $('busy-pct').textContent = `${pct}%`;
  $('busy-file').textContent = done >= total ? 'Finishing up…' : next ? next.name : 'Working…'; $('busy-file').title = next ? next.name : '';
  $('busy-title').textContent = total === 1 ? 'Optimizing image' : 'Optimizing images';
  $('busy-bar').classList.toggle('indet', done === 0); $('busy-fill').style.width = done === 0 ? '' : `${pct}%`; $('busy-bar').setAttribute('aria-valuenow', String(pct));
}
function showBusy(jobs) { state.busy = true; state.busyJobs = jobs; $('busy-modal').classList.remove('hidden'); updateBusy(0, jobs.length); }
function hideBusy() { state.busy = false; state.busyJobs = null; $('busy-modal').classList.add('hidden'); }

async function executeRun(jobs) {
  $('confirm-modal').classList.add('hidden'); state.running = true; $('run-btn').disabled = true; $('run-top').disabled = true; setRunLabel('Optimizing…'); showBusy(jobs);
  jobs.forEach(job => { const image = state.images.find(i => i.id === job.id); image.status = 'Working…'; image.error = null; }); render();
  try {
    const [run] = await Promise.all([window.pixeltrim.runJobs(jobs), new Promise(resolve => setTimeout(resolve, 700))]); hideBusy(); const results = run.results; state.latestRunId = run.runId;
    for (const result of results) {
      const image = state.images.find(i => i.id === result.id); if (!image) continue;
      if (result.error) { image.error = result.error; image.status = 'Error'; }
      else if (result.skipped) { image.status = 'Skipped'; }
      else if (result.kept) { image.status = 'Already optimal'; image.outputSize = result.outputSize; image.output = null; image.message = 'Original is already as small as it can be.'; }
      else { image.status = result.cached ? 'Already optimal' : 'Done'; image.output = result.output; image.outputPaths = result.outputPaths || [result.output]; image.variants = result.variants || []; image.outputSize = result.outputSize; image.saved = result.saved; image.message = result.cached ? 'Skipped by content cache' : `${fmtBytes(result.saved)} saved${image.variants.length ? ` · ${image.variants.length} variants` : ''}${result.originalWarning ? ' · original kept' : ''}`; image.warning = result.originalWarning || null; image.notice = result.originalNotice || null; state.saved += Math.max(0, result.saved); }
    }
    $('saved-total').textContent = fmtBytes(state.saved); $('space-card').classList.toggle('hidden', state.saved <= 0);
    const errors = results.filter(r => r.error).length; const warnings = results.filter(r => r.originalWarning).length; const permanentDeletes = results.filter(r => r.originalNotice).length; const completed = results.filter(r => !r.error && !r.skipped).length;
    $('copy-srcset').classList.toggle('hidden', !results.some(r => r.variants?.length)); $('refs-btn').classList.toggle('hidden', !results.some(r => r.output));
    toast(errors ? `${completed} completed · ${errors} need attention.` : warnings ? `Done. ${completed} processed · ${warnings} original${warnings === 1 ? '' : 's'} could not be deleted; check the highlighted row${warnings === 1 ? '' : 's'}.` : permanentDeletes ? `Done. ${completed} processed · ${permanentDeletes} original${permanentDeletes === 1 ? '' : 's'} deleted automatically. Undo can restore them.` : `Done. ${completed} image${completed === 1 ? '' : 's'} processed.`);
    const keptIds = results.filter(r => r.kept).map(r => r.id); if (keptIds.length) showKeptDialog(keptIds);
  } catch (error) { toast(`Optimization stopped: ${error.message}`); } finally { hideBusy(); state.running = false; render(); }
}

/* ---------- Images that cannot be compressed further ---------- */
const FORMAT_CHOICES = [['Keep', 'Keep original'], ['WebP', 'WebP'], ['AVIF', 'AVIF'], ['JPEG', 'JPEG'], ['PNG', 'PNG']];
function showKeptDialog(ids) {
  const items = ids.map(id => state.images.find(i => i.id === id)).filter(Boolean);
  if (!items.length) return;
  $('kept-title').textContent = items.length === 1 ? '1 image cannot be compressed further' : `${items.length} images cannot be compressed further`;
  $('kept-list').innerHTML = items.map(image => `<div class="list-item" data-id="${escapeHtml(image.id)}">
    <div class="kept-main">${image.thumb ? `<img class="thumb" alt="" src="${image.thumb}">` : `<span class="thumb ph">${icon('image')}</span>`}
      <div><b>${escapeHtml(image.name)}</b><small>${escapeHtml(image.format.toUpperCase())} · ${fmtBytes(image.size)} · already as small as it can be</small></div></div>
    <label class="kept-field"><span>Convert to</span><select class="kept-select" aria-label="New format for ${escapeHtml(image.name)}">${FORMAT_CHOICES.map(([v, l]) => `<option value="${v}" ${image.outputFormat === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
  </div>`).join('');
  $('kept-modal').classList.remove('hidden');
}
$('kept-apply').addEventListener('click', () => {
  const picked = [...$('kept-list').querySelectorAll('.list-item')].map(row => ({ image: state.images.find(i => i.id === row.dataset.id), format: row.querySelector('select').value })).filter(x => x.image && x.format !== x.image.outputFormat);
  if (!picked.length) { toast('Choose a different format for at least one image, or press Keep as is.'); return; }
  picked.forEach(({ image, format }) => { image.outputFormat = format; image.status = 'Ready'; image.message = null; });
  $('kept-modal').classList.add('hidden'); render();
  const opts = state.lastRunOpts || { saveMode: $('save-mode').value, outputDir: state.outputDir, variantWidths: [] };
  executeRun(picked.map(({ image }) => { const { thumb, ...rest } = image; return { ...rest, ...opts }; }));
});

window.pixeltrim.onProgress(p => { const image = state.images.find(i => i.name === p.name); if (image && image.status !== 'Working…') { image.status = 'Working…'; render(); } setRunLabel(`${p.done} / ${p.total} done`); updateBusy(p.done, p.total); });

/* ---------- Duplicates / watch ---------- */
$('duplicates-btn').addEventListener('click', async () => {
  const images = state.images.filter(i => !i.invalid); if (!images.length) return;
  const label = $('duplicates-btn'); label.disabled = true;
  try { const groups = await window.pixeltrim.findDuplicates(images.map(({ thumb, ...i }) => i)); const host = $('duplicates-list'); host.innerHTML = groups.length ? groups.map(group => `<div class="list-item"><div><b>${escapeHtml(group.type)} · ${group.items.length} images</b><small>${group.items.map(item => `${escapeHtml(item.name)} (${fmtBytes(item.size)})`).join('<br>')}</small></div></div>`).join('') : '<div class="list-empty">No exact or near duplicates found.</div>'; $('options-modal').classList.add('hidden'); $('duplicates-modal').classList.remove('hidden'); }
  catch (error) { toast(`Duplicate scan failed: ${error.message}`); } finally { label.disabled = !state.images.length; }
});
$('watch-btn').addEventListener('click', async () => {
  if (state.watching) { await window.pixeltrim.stopWatch(); state.watching = false; $('watch-label').textContent = 'Watch a folder'; toast('Folder watch stopped.'); return; }
  const folder = await window.pixeltrim.pickFolder(); if (!folder) return;
  try { await window.pixeltrim.startWatch(folder); state.watchRoot = folder; state.watching = true; $('watch-label').textContent = 'Stop watching'; toast(`Watching ${folder}. New images will be optimized with the saved preset.`); }
  catch (error) { toast(`Could not watch this folder: ${error.message}`); }
});
window.pixeltrim.onWatchNewImage(async ({ path: filePath, root }) => {
  if (state.images.some(image => image.path === filePath)) return;
  const found = await window.pixeltrim.scanPaths([filePath]); if (!found.length || found[0].invalid) return;
  const image = found[0]; image.root = root; image.relative = filePath.slice(root.length).replace(/^[/\\]+/, '').replaceAll('\\', '/'); image.displayPath = `/${/^public\//i.test(image.relative) ? image.relative : `${root.split(/[\\/]+/).filter(Boolean).at(-1)}/${image.relative}`}`;
  let preset = {}; try { preset = JSON.parse(localStorage.getItem(`pixeltrim:${root}`) || '{}'); } catch { }
  image.quality = preset.quality || 'Auto'; image.outputFormat = preset.outputFormat || 'Keep'; image.original = 'Keep'; image.maxWidth = preset.maxWidth || null;
  state.images.push(image); state.selected.add(image.id); render();
  try { image.status = 'Working…'; render(); const { thumb, ...jobImage } = image; const run = await window.pixeltrim.runJobs([{ ...jobImage, saveMode: preset.saveMode || 'suffix', outputDir: preset.outputDir || null, variantWidths: preset.variantWidths || [] }]); const result = run.results.find(item => item.id === image.id); if (result?.output) { image.status = result.cached ? 'Already optimal' : 'Done'; image.output = result.output; image.outputPaths = result.outputPaths; image.outputSize = result.outputSize; image.saved = result.saved; image.message = result.cached ? 'Skipped by content cache' : 'Auto-optimized'; } else if (result?.kept) { image.status = 'Already optimal'; image.message = 'Original kept'; } else { image.status = 'Error'; image.error = result?.error || 'Could not optimize new image'; } state.latestRunId = run.runId; render(); toast(result?.output ? `Auto-optimized ${image.name}.` : result?.kept ? `${image.name} is already optimal.` : `Could not optimize ${image.name}.`); }
  catch (error) { image.status = 'Error'; image.error = error.message; render(); }
});

/* ---------- srcset / references ---------- */
$('copy-srcset').addEventListener('click', async () => {
  const relative = (file, root) => file.startsWith(root) ? file.slice(root.length).replace(/^[/\\]+/, '').replaceAll('\\', '/') : file.replaceAll('\\', '/');
  const snippets = state.images.filter(image => image.variants?.length).map(image => { const candidates = [...image.variants, image.output].map(file => { const width = Number((file.match(/-(\d+)w(?:-\d+)?\.webp$/) || [])[1]) || Math.min(image.width, image.maxWidth || image.width); return `"${relative(file, image.root)}" ${width}w`; }).join(', '); return `<img src="${relative(image.output, image.root)}" srcset="${candidates}" sizes="100vw" alt="">`; }).join('\n');
  try { await navigator.clipboard.writeText(snippets); toast('Responsive image markup copied.'); } catch { toast(snippets); }
});
$('refs-btn').addEventListener('click', async () => {
  const mappings = state.images.filter(i => i.output && i.status === 'Done').map(i => ({ path: i.path, output: i.output, root: i.root }));
  try { const plan = await window.pixeltrim.findReferences(mappings); state.referencePlanId = plan.planId; state.referenceChanges = plan.changes; renderReferenceChanges(); $('refs-modal').classList.remove('hidden'); }
  catch (error) { toast(`Could not scan references: ${error.message}`); }
});
function renderReferenceChanges() {
  const host = $('refs-list'); const changes = state.referenceChanges; const count = changes.reduce((n, c) => n + c.count, 0);
  $('refs-summary').textContent = changes.length ? `${count} exact reference${count === 1 ? '' : 's'} in ${changes.length} file${changes.length === 1 ? '' : 's'}.` : 'No exact matching references found.';
  $('apply-refs').disabled = !changes.length;
  host.innerHTML = changes.length ? changes.map(item => {
    const before = item.before.split(/\r?\n/), after = item.after.split(/\r?\n/); const lines = [];
    for (let i = 0; i < Math.min(before.length, after.length); i++) if (before[i] !== after[i]) lines.push(`− ${before[i]}`, `+ ${after[i]}`);
    return `<div class="list-item ref"><b>${escapeHtml(item.file)}</b><small>${item.count} exact path replacement${item.count === 1 ? '' : 's'}</small><pre>${escapeHtml(lines.slice(0, 8).join('\n') || 'Reference changes ready')}</pre></div>`;
  }).join('') : '<div class="list-empty">No exact asset-path references were found in supported HTML, CSS, JavaScript, or template files.</div>';
}
$('apply-refs').addEventListener('click', async () => {
  if (!state.latestRunId) return;
  if (!window.confirm(`Apply ${state.referenceChanges.reduce((n, c) => n + c.count, 0)} exact reference replacements? A backup will be kept for Undo.`)) return;
  try { const result = await window.pixeltrim.applyReferenceChanges(state.latestRunId, state.referencePlanId); if (result.error) throw new Error(result.error); $('refs-modal').classList.add('hidden'); toast(`Updated ${result.updated} project file${result.updated === 1 ? '' : 's'}. Undo is available in run history.`); }
  catch (error) { toast(`References were not updated: ${error.message}`); }
});

/* ---------- History ---------- */
async function showHistory() {
  const entries = await window.pixeltrim.getHistory(); const host = $('history-list');
  host.innerHTML = entries.length ? entries.map(run => `<div class="list-item"><div><b>${new Date(run.createdAt).toLocaleString()}</b><small>${run.checked || run.files} image${(run.checked || run.files) === 1 ? '' : 's'} · ${run.files} output${run.files === 1 ? '' : 's'} · ${fmtBytes(run.bytesSaved || 0)} saved${run.referenceCount ? ` · ${run.referenceCount} refs updated` : ''}${run.undone ? ' · Undone' : ''}</small></div><button class="btn secondary small undo-run" data-run-id="${escapeHtml(run.id)}" ${run.undone ? 'disabled' : ''}>${run.undone ? 'Undone' : 'Undo run'}</button></div>`).join('') : '<div class="list-empty">No completed runs yet.</div>';
  host.querySelectorAll('.undo-run').forEach(button => button.addEventListener('click', async () => {
    if (!window.confirm('Undo this run? Generated files will move to the Recycle Bin and originals saved for undo will be restored.')) return;
    const result = await window.pixeltrim.undoRun(button.dataset.runId); const failed = (result.outcomes || []).filter(item => !item.success);
    toast(failed.length ? `Undo completed with ${failed.length} item${failed.length === 1 ? '' : 's'} needing attention.` : 'Run undone.'); await showHistory();
  }));
  $('history-modal').classList.remove('hidden');
}

async function showAbout() { try { const info = await window.pixeltrim.getAppInfo(); $('about-version').textContent = `Version ${info.version}`; } catch { } $('about-modal').classList.remove('hidden'); }
window.pixeltrim.onMenuAction(action => ({
  'add-files': () => $('add-files').click(), 'add-folder': () => $('add-folder').click(), 'optimize': startReview, 'toggle-all': () => { if (state.images.length) toggleAll(); },
  'clear-list': () => { if (!state.running) $('clear-btn').click(); }, 'history': showHistory, 'options': () => $('options-modal').classList.remove('hidden'),
  'shortcuts': () => $('shortcuts-modal').classList.remove('hidden'), 'about': showAbout
}[action]?.()));

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { document.querySelectorAll('.overlay').forEach(o => o.classList.add('hidden')); closeRowMenu(); $('preset-menu').classList.add('hidden'); }
});

const savedPreset = loadPreset(); if (savedPreset) state.settings = savedPreset;
syncSettingsUI(); render();