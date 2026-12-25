const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { expandWindowsEnv, extractItemsIconsWin32 } = require('./winIconExtractor');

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
 * Extract native icon Data URL via Electron's app.getFileIcon (non-Windows fallback only).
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
 * Read targetPath from a shortcut when possible.
 */
function resolveTargetPath(filePath, ext, shell) {
  if (ext === '.lnk' && shell && typeof shell.readShortcutLink === 'function') {
    try {
      const details = shell.readShortcutLink(filePath);
      if (details && details.target) {
        return expandWindowsEnv(details.target);
      }
    } catch {
      // UWP / PIDL-only / MSI shortcuts throw in Electron's readShortcutLink; handled natively in Win32 COM
    }
  } else if (ext === '.url') {
    const parsed = parseUrlShortcut(filePath);
    if (parsed.url) return parsed.url;
  }
  return filePath;
}

/**
 * Resolve an array of file paths in one fast batch (preserving exact Desktop icons for all items).
 */
async function resolveFileEntriesBatch(filePaths, { app, shell, vaultDir } = {}) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) return [];

  const preliminary = [];
  const winRequests = [];

  for (const fp of filePaths) {
    if (!fp || typeof fp !== 'string') continue;
    let stat = null;
    try {
      stat = fs.statSync(fp);
    } catch {
      continue;
    }

    const isDirectory = stat.isDirectory();
    const ext = isDirectory ? '' : path.extname(fp).toLowerCase();
    const name = getDisplayName(fp);
    const targetPath = isDirectory ? fp : resolveTargetPath(fp, ext, shell);
    const vaultPath = (!isDirectory && (ext === '.lnk' || ext === '.url') && vaultDir)
      ? backupShortcutToVault(fp, vaultDir)
      : null;

    const reqId = String(preliminary.length);
    const lnkForIcon = (ext === '.lnk' || ext === '.url') ? (vaultPath || fp) : '';
    const targetForIcon = (!targetPath || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(targetPath))
      ? (isDirectory ? fp : (ext === '.lnk' || ext === '.url' ? '' : fp))
      : targetPath;

    winRequests.push({
      id: reqId,
      lnkPath: lnkForIcon,
      targetPath: targetForIcon,
      name
    });

    preliminary.push({
      reqId,
      name,
      path: fp,
      vaultPath,
      targetPath,
      ext,
      isDirectory
    });
  }

  const iconMap = process.platform === 'win32'
    ? await extractItemsIconsWin32(winRequests, app ? app.getPath('temp') : null)
    : new Map();

  const results = [];
  for (const item of preliminary) {
    let iconDataUrl = iconMap.get(item.reqId) || null;
    if (!iconDataUrl && item.ext !== '.lnk') {
      const fbTarget = (item.targetPath && fs.existsSync(item.targetPath)) ? item.targetPath : item.path;
      iconDataUrl = await extractIconDataUrl(app, fbTarget);
    }
    results.push({
      name: item.name,
      path: item.path,
      vaultPath: item.vaultPath,
      targetPath: item.targetPath,
      ext: item.ext,
      isDirectory: item.isDirectory,
      iconDataUrl
    });
  }

  return results;
}

/**
 * Resolve a single file/folder/shortcut path into a DeskBox item descriptor.
 */
async function resolveFileEntry(filePath, options = {}) {
  const list = await resolveFileEntriesBatch([filePath], options);
  return list[0] || null;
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

  return resolveFileEntriesBatch(filePaths, { app, shell, vaultDir });
}

/**
 * Re-extract crisp native icons in one batch for all existing non-.sys items.
 * Returns Map<itemId, iconDataUrl>.
 */
async function refreshItemsIcons(items, { app } = {}) {
  const updated = new Map();
  if (!Array.isArray(items) || items.length === 0) return updated;

  const requests = [];
  const idLookup = new Map(); // reqId -> item

  items.forEach((item, index) => {
    if (!item || item.ext === '.sys') return;
    const reqId = String(index);
    const lnkPath = (item.vaultPath && fs.existsSync(item.vaultPath))
      ? item.vaultPath
      : ((item.path && fs.existsSync(item.path) && (item.ext === '.lnk' || item.ext === '.url')) ? item.path : '');

    let targetPath = '';
    if (item.targetPath && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(item.targetPath)) {
      // Do not pass a .lnk as targetPath
      if (!item.targetPath.toLowerCase().endsWith('.lnk')) {
        targetPath = item.targetPath;
      }
    }
    if (!targetPath && !lnkPath && item.path && !item.path.toLowerCase().endsWith('.lnk')) {
      targetPath = item.path;
    }

    requests.push({
      id: reqId,
      lnkPath,
      targetPath,
      name: item.name || ''
    });
    idLookup.set(reqId, item);
  });

  if (requests.length === 0) return updated;

  const winMap = process.platform === 'win32'
    ? await extractItemsIconsWin32(requests, app ? app.getPath('temp') : null)
    : new Map();

  for (const [reqId, item] of idLookup.entries()) {
    if (winMap.has(reqId)) {
      updated.set(item.id, winMap.get(reqId));
    }
  }

  return updated;
}

module.exports = {
  backupShortcutToVault,
  parseUrlShortcut,
  getDisplayName,
  resolveFileEntry,
  resolveFileEntriesBatch,
  scanDesktopShortcuts,
  refreshItemsIcons
};
