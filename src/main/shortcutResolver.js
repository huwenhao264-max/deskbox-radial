const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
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
    const content = fs.readFileSync(filePath, 'utf8');
    const urlMatch = content.match(/^URL=(.+)$/m);
    const iconMatch = content.match(/^IconFile=(.+)$/m);
    const idxMatch = content.match(/^IconIndex=(-?\d+)$/m);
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

/**
 * Inspect a file/shortcut and return ordered PE icon extraction candidates [{ path, index }]
 * plus resolved targetPath.
 */
function collectIconCandidates(filePath, { shell } = {}) {
  const ext = path.extname(filePath).toLowerCase();
  let targetPath = filePath;
  const specs = [];

  if (ext === '.lnk' && shell && typeof shell.readShortcutLink === 'function') {
    try {
      const details = shell.readShortcutLink(filePath);
      if (details) {
        if (details.icon) {
          const expandedIcon = expandWindowsEnv(details.icon);
          const idx = Number.isFinite(details.iconIndex) ? details.iconIndex : 0;
          if (fs.existsSync(expandedIcon)) {
            specs.push({ path: expandedIcon, index: idx });
          }
        }
        if (details.target) {
          const expandedTarget = expandWindowsEnv(details.target);
          targetPath = expandedTarget;
          if (fs.existsSync(expandedTarget)) {
            specs.push({ path: expandedTarget, index: 0 });
          }
        }
      }
    } catch {
      // ignore
    }
  } else if (ext === '.url') {
    const parsed = parseUrlShortcut(filePath);
    if (parsed.url) targetPath = parsed.url;
    if (parsed.iconFile && fs.existsSync(parsed.iconFile)) {
      specs.push({ path: parsed.iconFile, index: parsed.iconIndex || 0 });
    }
  } else if (ext === '.exe' || ext === '.dll' || ext === '.ico') {
    specs.push({ path: filePath, index: 0 });
  }

  const imageres = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'imageres.dll')
    : null;

  const isDriveOrShare = (p) => {
    if (!p || typeof p !== 'string') return false;
    return /^[a-zA-Z]:\\?$/.test(p.trim()) || /^\\\\[^\\]+\\[^\\]+/.test(p.trim());
  };

  if (specs.length === 0 && imageres && fs.existsSync(imageres)) {
    if (isDriveOrShare(targetPath)) {
      // Network share (31) or local drive (30)
      const isUnc = /^\\\\/.test(targetPath.trim());
      specs.push({ path: imageres, index: isUnc ? 31 : 30 });
    } else if (targetPath && fs.existsSync(targetPath)) {
      try {
        if (fs.statSync(targetPath).isDirectory()) {
          specs.push({ path: imageres, index: 3 }); // Standard Windows yellow folder
        }
      } catch {
        // ignore
      }
    }
  }

  return { targetPath, specs };
}

/**
 * Resolve a single file/folder/shortcut path into a DeskBox item descriptor.
 */
async function resolveFileEntry(filePath, { app, shell, vaultDir, iconCache } = {}) {
  if (!filePath || typeof filePath !== 'string') return null;

  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }

  const isDirectory = stat.isDirectory();
  const ext = isDirectory ? '' : path.extname(filePath).toLowerCase();
  const name = getDisplayName(filePath);
  let targetPath = filePath;
  let specs = [];
  let vaultPath = null;

  if (!isDirectory) {
    const info = collectIconCandidates(filePath, { shell });
    targetPath = info.targetPath;
    specs = info.specs;
    if ((ext === '.lnk' || ext === '.url') && vaultDir) {
      vaultPath = backupShortcutToVault(filePath, vaultDir);
    }
  }

  // 1) Direct PE/ICO high-res icon extraction (never produces white-paper .lnk arrow icons)
  let iconDataUrl = null;
  if (specs.length > 0) {
    const batch = (iconCache && iconCache.size > 0)
      ? iconCache
      : (process.platform === 'win32'
        ? await extractWindowsIconsBatch(specs, app ? app.getPath('temp') : null)
        : new Map());
    for (const sp of specs) {
      const key = makeSpecKey(sp.path, sp.index);
      if (batch.has(key)) {
        iconDataUrl = batch.get(key);
        break;
      }
    }
  }

  // 2) If PE extraction found nothing (e.g., Microsoft Store UWP app like ChatGPT / HP), resolve official UWP PNG logo
  if (!iconDataUrl && !isDirectory && process.platform === 'win32') {
    const uwpMap = await extractUwpAppIconsBatch([name], app ? app.getPath('temp') : null);
    if (uwpMap.has(name)) {
      iconDataUrl = uwpMap.get(name);
    }
  }

  // 3) Fallback to Electron app.getFileIcon on targetPath (for folders, documents, or non-PE targets)
  if (!iconDataUrl) {
    const fallbackPath = (targetPath && fs.existsSync(targetPath) && !targetPath.toLowerCase().endsWith('.ico'))
      ? targetPath
      : filePath;
    iconDataUrl = await extractIconDataUrl(app, fallbackPath);
  }
  if (!iconDataUrl && filePath !== targetPath) {
    iconDataUrl = await extractIconDataUrl(app, filePath);
  }

  return {
    name,
    path: filePath,
    vaultPath,
    targetPath,
    ext,
    isDirectory,
    iconDataUrl
  };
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

  // Pre-collect all PE/ICO icon specs so one single PowerShell batch extracts every icon fast
  const allSpecs = [];
  for (const fp of filePaths) {
    const { specs } = collectIconCandidates(fp, { shell });
    allSpecs.push(...specs);
  }

  const iconCache = process.platform === 'win32'
    ? await extractWindowsIconsBatch(allSpecs, app ? app.getPath('temp') : null)
    : new Map();

  const results = [];
  for (const fullPath of filePaths) {
    const resolved = await resolveFileEntry(fullPath, { app, shell, vaultDir, iconCache });
    if (resolved) results.push(resolved);
  }

  return results;
}

/**
 * Re-extract crisp native PE/ICO icons in one batch for all existing non-.sys items.
 * Returns Map<itemId, iconDataUrl>.
 */
async function refreshItemsIcons(items, { app, shell } = {}) {
  const updated = new Map();
  if (!Array.isArray(items) || items.length === 0) return updated;

  const itemSpecsMap = new Map(); // itemId -> { specs, fallbackPath }
  const allSpecs = [];

  for (const item of items) {
    if (!item || item.ext === '.sys') continue;
    const specs = [];
    const lnkPath = (item.vaultPath && fs.existsSync(item.vaultPath))
      ? item.vaultPath
      : ((item.path && fs.existsSync(item.path)) ? item.path : null);

    let resolvedTarget = item.targetPath;

    if (lnkPath) {
      const info = collectIconCandidates(lnkPath, { shell });
      specs.push(...info.specs);
      if (info.targetPath && fs.existsSync(info.targetPath)) {
        resolvedTarget = info.targetPath;
      }
    }

    if (resolvedTarget && fs.existsSync(resolvedTarget)) {
      const ext = path.extname(resolvedTarget).toLowerCase();
      if (ext === '.exe' || ext === '.dll' || ext === '.ico') {
        specs.push({ path: resolvedTarget, index: 0 });
      }
    }

    itemSpecsMap.set(item.id, {
      specs,
      fallbackPath: (resolvedTarget && fs.existsSync(resolvedTarget)) ? resolvedTarget : lnkPath
    });
    allSpecs.push(...specs);
  }

  const batch = process.platform === 'win32'
    ? await extractWindowsIconsBatch(allSpecs, app ? app.getPath('temp') : null)
    : new Map();

  const missingUwpItems = [];
  for (const [itemId, { specs, fallbackPath }] of itemSpecsMap.entries()) {
    let found = null;
    for (const sp of specs) {
      const key = makeSpecKey(sp.path, sp.index);
      if (batch.has(key)) {
        found = batch.get(key);
        break;
      }
    }
    if (found) {
      updated.set(itemId, found);
    } else {
      const itemObj = items.find((i) => i.id === itemId);
      if (itemObj) missingUwpItems.push({ item: itemObj, fallbackPath });
    }
  }

  // Batch-resolve Microsoft Store / UWP app logos (e.g., ChatGPT, HP) for items with no PE icon
  if (missingUwpItems.length > 0 && process.platform === 'win32') {
    const uwpNames = missingUwpItems.map((x) => x.item.name);
    const uwpMap = await extractUwpAppIconsBatch(uwpNames, app ? app.getPath('temp') : null);
    for (const { item, fallbackPath } of missingUwpItems) {
      if (uwpMap.has(item.name)) {
        updated.set(item.id, uwpMap.get(item.name));
      } else if (fallbackPath && !fallbackPath.toLowerCase().endsWith('.ico')) {
        const fb = await extractIconDataUrl(app, fallbackPath);
        if (fb) updated.set(item.id, fb);
      }
    }
  }

  return updated;
}

module.exports = {
  backupShortcutToVault,
  parseUrlShortcut,
  getDisplayName,
  resolveFileEntry,
  scanDesktopShortcuts,
  refreshItemsIcons
};
