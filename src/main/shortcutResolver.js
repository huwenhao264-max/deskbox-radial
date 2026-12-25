const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readIconResource } = require('./iconResource');
const { makeInspector } = require('./iconQuality');
const { expandWindowsEnv, makeSpecKey, extractWindowsIconsBatch, extractUwpAppIconsBatch } = require('./winIconExtractor');

/**
 * Copy a .lnk or .url shortcut into DeskBox's managed vault directory
 * so deleting the original desktop shortcut never breaks launching or args.
 */
function backupShortcutToVault(filePath, vaultDir) {
  if (!vaultDir || !filePath) return null;
  const ext = path.extname(filePath).toLowerCase();
  if (ext !== '.lnk' && ext !== '.url') return null;
  try {
    if (!fs.existsSync(vaultDir)) {
      fs.mkdirSync(vaultDir, { recursive: true });
    }
    const base = getDisplayName(filePath).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 40) || 'shortcut';
    const hash = crypto.createHash('sha1').update(filePath.toLowerCase()).digest('hex').slice(0, 8);
    const destPath = path.join(vaultDir, `${base}_${hash}${ext}`);
    fs.copyFileSync(filePath, destPath);
    return destPath;
  } catch (err) {
    console.warn('[DeskBox] Failed to backup shortcut to vault:', err.message);
    return null;
  }
}

/**
 * Parse a Windows .url Internet Shortcut file to extract URL, IconFile, and IconIndex.
 */
function parseUrlShortcut(filePath) {
  try {
    const bytes = fs.readFileSync(filePath);
    const content = bytes.toString(bytes[0] === 255 && bytes[1] === 254 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
    const urlMatch = content.match(/^URL=(.+)$/im);
    const iconMatch = content.match(/^IconFile=(.+)$/im);
    const idxMatch = content.match(/^IconIndex=(-?\d+)$/im);
    return {
      url: urlMatch ? urlMatch[1].trim() : null,
      iconFile: iconMatch ? expandWindowsEnv(iconMatch[1].trim()) : null,
      iconIndex: idxMatch ? Number(idxMatch[1]) : 0
    };
  } catch {
    return { url: null, iconFile: null, iconIndex: 0 };
  }
}

/**
 * Clean display name for Windows shortcuts (.lnk, .url, .exe).
 */
function getDisplayName(filePath) {
  const normalized = String(filePath || '').replace(/\\/g, '/');
  const base = path.posix.basename(normalized);
  const ext = path.posix.extname(base).toLowerCase();
  if (['.lnk', '.url', '.exe', '.bat', '.cmd', '.msi'].includes(ext)) {
    return base.slice(0, -ext.length) || base;
  }
  return base;
}

/**
 * Extract native icon Data URL via Electron's app.getFileIcon (fallback for folders/docs).
 */
async function extractIconDataUrl(electronApp, filePath) {
  if (!electronApp || typeof electronApp.getFileIcon !== 'function') return null;
  try {
    const nativeImg = await electronApp.getFileIcon(filePath, { size: 'large' });
    if (nativeImg && !nativeImg.isEmpty()) {
      return nativeImg.toDataURL();
    }
  } catch {
    // Fallback handled by caller
  }
  return null;
}

function local(p) { return !!p && !/^[/\\]{2}/.test(p) && path.isAbsolute(p) && fs.existsSync(p); }
function clean(p) { return expandWindowsEnv(String(p || '').trim().replace(/^"(.*)"$/, '$1')); }
function logIcon(app, reason, item) {
  try {
    if (!app || typeof app.getPath !== 'function') return;
    const file = path.join(app.getPath('userData'), 'deskbox-icons.log');
    const label = item ? ' ' + String(item.name || '').replace(/[\r\n\t]/g, ' ').slice(0, 60) : '';
    if (fs.existsSync(file) && fs.statSync(file).size > 256 * 1024) fs.writeFileSync(file, '');
    fs.appendFileSync(file, new Date().toISOString() + ' ' + reason + label + '\n');
  } catch {}
}

// Interpret an explicit icon relative to the original desktop folder, even
// when we are reading the managed copy under userData/shortcuts.
function iconLocation(raw, idx, dirs) {
  if (!raw || typeof raw !== 'string') return null;
  let val = raw.trim();
  let index = Number.isInteger(idx) ? idx : 0;
  const parts = val.match(/^(.*),\s*(-?\d+)$/);
  if (parts) {
    val = parts[1];
    if (!index) index = Number(parts[2]);
  }
  const name = clean(val);
  if (!name || /^[/\\]{2}/.test(name)) return null;
  const paths = path.isAbsolute(name) ? [name] : dirs.filter(Boolean).map(d => path.join(d, name));
  const file = paths.find(local);
  return file ? { path: file, index, kind: 'resource' } : null;
}

function plan(item, shell, log) {
  const source = [item.vaultPath, item.path].find(local);
  const candidates = [];
  const add = (p, kind = 'shell', index = 0) => {
    if (!p || !local(p)) return;
    const key = makeSpecKey(p, index, kind);
    if (!candidates.some(c => c.key === key)) candidates.push({path:p, kind, index, key});
  };
  let target = item.targetPath || item.path;
  let explicit = null;
  const origin = path.dirname(item.path || source || '');
  if (source && item.ext === '.lnk') {
    try {
      if (shell && typeof shell.readShortcutLink === 'function') {
        const d = shell.readShortcutLink(source);
        const value = clean(d.target);
        if (value) target = value;
        explicit = iconLocation(d.icon, d.iconIndex, [origin, clean(d.cwd), path.dirname(target), path.dirname(source)]);
      }
    } catch { log('shortcut-unreadable', item); }
  } else if (source && item.ext === '.url') {
    const info = parseUrlShortcut(source);
    target = info.url || target;
    explicit = iconLocation(info.iconFile, info.iconIndex, [origin, path.dirname(source)]);
  }
  if (explicit) add(explicit.path, explicit.kind, explicit.index);
  if (item.ext === '.lnk') add(source);
  if (/\.(exe|dll|ico|icl|cpl|mun)$/i.test(target)) add(target, 'resource');
  if (!item.isDirectory && /\.exe$/i.test(target) && local(target)) {
    const dir = path.dirname(target);
    for (const fn of [path.parse(target).name + '.ico', 'app.ico', 'logo.ico', 'icon.ico']) {
      add(path.join(dir, fn), 'resource');
    }
  }
  add(target);
  add(source);
  return { item, source, target, candidates, filter: ['.lnk','.url','.exe','.ico','.dll'].includes(item.ext) };
}

let probePromise;
async function stockProbes(app, temp) {
  if (process.platform !== 'win32' || !app || !temp) return [];
  if (!probePromise) probePromise = (async () => {
    let dir;
    const refs = [];
    try {
      dir = fs.mkdtempSync(path.join(temp, 'deskbox-stock-'));
      for (const ext of ['.deskbox-no-assoc', '.exe']) {
        const p = path.join(dir, 'empty' + ext);
        try {
          fs.writeFileSync(p, '', { flag: 'wx' });
          const data = await extractIconDataUrl(app, p);
          if (data) refs.push(data);
        } finally { try { fs.unlinkSync(p); } catch {} }
      }
    } catch {} finally { if (dir) try { fs.rmdirSync(dir); } catch {} }
    return refs;
  })();
  return probePromise;
}

function getSafeNativeImage(provided) {
  if (provided) return provided;
  try {
    const el = require('electron');
    if (el && el.nativeImage) return el.nativeImage;
  } catch {}
  return {
    createFromDataURL: () => ({ isEmpty: () => true }),
    createFromBitmap: () => ({ isEmpty: () => true })
  };
}

async function collect(items, options = {}, mode) {
  const {
    app,
    shell,
    nativeImage = getSafeNativeImage(),
    readNative = extractWindowsIconsBatch,
    readStore = extractUwpAppIconsBatch,
    probe = stockProbes
  } = options;
  const log = (reason, item) => logIcon(app, reason, item);
  const found = new Map();
  if (!items.length) return found;
  const temp = (app && typeof app.getPath === 'function') ? app.getPath('temp') : require('os').tmpdir();
  const plans = items.map(item => plan(item, shell, log));
  const reads = new Map(), requests = [];
  for (const p of plans) {
    for (const c of p.candidates) {
      if (c.kind === 'resource' && !reads.has(c.key)) reads.set(c.key, readIconResource(c.path, c.index, nativeImage));
      if (!reads.get(c.key)) requests.push({path:c.path, index:c.index, kind:c.kind});
    }
  }
  const [{icons, stock}, refs] = await Promise.all([readNative(requests, temp, log), probe(app, temp)]);
  const usable = makeInspector(nativeImage, [...stock, ...refs]);
  const missing = [];
  for (const p of plans) {
    const {item, source, target, candidates, filter} = p;
    const id = item.id;
    if (mode === 'add') item.targetPath = target;
    if (mode === 'auto' && item.iconDataUrl &&
        (!item.iconDataUrl.startsWith('data:image/png;') || usable(item.iconDataUrl, filter))) continue;
    // The original shortcut's explicit resource wins. Otherwise use the
    // Shell's actual link icon. Prefer a larger embedded frame when identical.
    const valid = [];
    for (const c of candidates) {
      const data = reads.get(c.key) || icons.get(c.key);
      if (!data) continue;
      if (usable(data, filter)) valid.push({ ...c, data });
      else log('rejected-placeholder-or-empty', item);
    }
    if (valid.length) {
      let pick = valid[0];
      if (pick.kind === 'shell' && pick.path === source) {
        const same = makeInspector(nativeImage, [pick.data]);
        const large = valid.find(v => v.kind === 'resource' && v.path === target && !same(v.data));
        if (large) pick = large;
      }
      found.set(id, pick.data);
      continue;
    }
    for (const file of new Set([source, target])) {
      if (!local(file)) continue;
      const data = await extractIconDataUrl(app, file);
      if (data && usable(data, filter)) { found.set(id, data); break; }
      if (data) log('rejected-electron-placeholder', item);
    }
    if (!found.has(id)) missing.push(p);
  }
  const names = missing.filter(p => p.item.ext === '.lnk' || p.item.ext === '.exe').map(p => p.item.name);
  const store = names.length ? await readStore(names, temp, log) : new Map();
  for (const {item} of missing) {
    const data = store.get(item.name);
    if (data && usable(data)) found.set(item.id, data);
    else log('no-usable-icon', item);
  }
  return found;
}

async function resolveFileEntries(filePaths, options = {}) {
  const entries = [];
  for (const filePath of filePaths) {
    if (!filePath || typeof filePath !== 'string') continue;
    let isDirectory;
    try { isDirectory = fs.statSync(filePath).isDirectory(); } catch { continue; }
    const ext = isDirectory ? '' : path.extname(filePath).toLowerCase();
    entries.push({id: entries.length, name:getDisplayName(filePath), path:filePath,
      targetPath:filePath, ext, isDirectory, vaultPath:null, iconDataUrl:null});
  }
  const results = await collect(entries, options, 'add');
  for (const e of entries) {
    e.iconDataUrl = results.get(e.id) || null;
    if (!e.isDirectory) e.vaultPath = backupShortcutToVault(e.path, options.vaultDir);
    delete e.id;
  }
  return entries;
}

async function resolveFileEntry(filePath, options = {}) {
  const list = await resolveFileEntries([filePath], options);
  return list[0] || null;
}

async function refreshItemsIcons(items, options = {}, mode = 'all') {
  const selected = items.filter(i => i && i.ext !== '.sys' &&
    (mode === 'one' || !i.customIcon) &&
    (mode !== 'auto' || ['.lnk','.exe','.url'].includes(i.ext)));
  return collect(selected, options, mode);
}

/**
 * Scan Windows user desktop and Public Desktop for shortcuts/executables.
 */
async function scanDesktopShortcuts({ app, shell, vaultDir } = {}) {
  const dirs = [];
  if (app && typeof app.getPath === 'function') {
    try {
      dirs.push(app.getPath('desktop'));
    } catch {
      // ignore
    }
  }
  if (process.platform === 'win32') {
    const publicDesktop = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop');
    if (fs.existsSync(publicDesktop) && !dirs.includes(publicDesktop)) {
      dirs.push(publicDesktop);
    }
  }

  const allowedExts = new Set(['.lnk', '.url', '.exe', '.bat', '.cmd']);
  const filePaths = [];

  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const fileName of entries) {
      const lower = fileName.toLowerCase();
      if (lower === 'desktop.ini' || lower.includes('deskbox')) continue;
      const fullPath = path.join(dir, fileName);
      const ext = path.extname(fullPath).toLowerCase();
      if (!allowedExts.has(ext)) continue;
      filePaths.push(fullPath);
    }
  }

  return resolveFileEntries(filePaths, { app, shell, vaultDir });
}

module.exports = {
  backupShortcutToVault,
  parseUrlShortcut,
  getDisplayName,
  resolveFileEntry,
  resolveFileEntries,
  scanDesktopShortcuts,
  refreshItemsIcons,
  iconLocation
};
