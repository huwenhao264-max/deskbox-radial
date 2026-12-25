const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { expandWindowsEnv, extractWindowsIconsBatch } = require('./winIconExtractor');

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
 * Parse a Windows .url Internet Shortcut file to extract URL and optional IconFile.
 */
function parseUrlShortcut(filePath) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const urlMatch = content.match(/^URL=(.+)$/m);
    const iconMatch = content.match(/^IconFile=(.+)$/m);
    return {
      url: urlMatch ? urlMatch[1].trim() : null,
      iconFile: iconMatch ? expandWindowsEnv(iconMatch[1].trim()) : null
    };
  } catch {
    return { url: null, iconFile: null };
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
 * Extract native icon Data URL via Electron's app.getFileIcon (fallback).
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
  let iconSourcePath = filePath;
  let explicitIconPath = null;
  let vaultPath = null;

  if (!isDirectory && ext === '.lnk' && shell && typeof shell.readShortcutLink === 'function') {
    try {
      const details = shell.readShortcutLink(filePath);
      if (details && details.target) {
        targetPath = expandWindowsEnv(details.target);
        if (details.icon) {
          const expandedIcon = expandWindowsEnv(details.icon);
          if (fs.existsSync(expandedIcon)) {
            explicitIconPath = expandedIcon;
          }
        }
        if (fs.existsSync(targetPath)) {
          iconSourcePath = targetPath;
        }
      }
    } catch {
      // Keep original .lnk path if unreadable
    }
  } else if (!isDirectory && ext === '.url') {
    const parsed = parseUrlShortcut(filePath);
    if (parsed.url) targetPath = parsed.url;
    if (parsed.iconFile && fs.existsSync(parsed.iconFile)) {
      explicitIconPath = parsed.iconFile;
    }
  }

  if (!isDirectory && (ext === '.lnk' || ext === '.url') && vaultDir) {
    vaultPath = backupShortcutToVault(filePath, vaultDir);
  }

  // Prefer Windows native IShellItemImageFactory icon (Desktop-identical 128x128 transparent PNG)
  let iconDataUrl = null;
  const preferredShellPath = vaultPath || filePath;
  if (iconCache && iconCache.size > 0) {
    iconDataUrl =
      (explicitIconPath && iconCache.get(explicitIconPath)) ||
      iconCache.get(preferredShellPath) ||
      iconCache.get(filePath) ||
      iconCache.get(iconSourcePath) ||
      null;
  } else if (process.platform === 'win32') {
    const candidates = [explicitIconPath, preferredShellPath, iconSourcePath].filter(Boolean);
    const batch = await extractWindowsIconsBatch(candidates, app ? app.getPath('temp') : null);
    iconDataUrl =
      (explicitIconPath && batch.get(explicitIconPath)) ||
      batch.get(preferredShellPath) ||
      batch.get(iconSourcePath) ||
      null;
  }

  // Fallback to Electron app.getFileIcon (avoid calling getFileIcon on raw .ico files)
  if (!iconDataUrl) {
    const fallbackTarget = (iconSourcePath && !iconSourcePath.toLowerCase().endsWith('.ico'))
      ? iconSourcePath
      : filePath;
    iconDataUrl = await extractIconDataUrl(app, fallbackTarget);
  }
  if (!iconDataUrl && filePath !== iconSourcePath) {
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

  const iconCache = process.platform === 'win32'
    ? await extractWindowsIconsBatch(filePaths, app ? app.getPath('temp') : null)
    : new Map();

  const results = [];
  for (const fullPath of filePaths) {
    const resolved = await resolveFileEntry(fullPath, { app, shell, vaultDir, iconCache });
    if (resolved) results.push(resolved);
  }

  return results;
}

/**
 * Re-extract crisp native icons in one batch for all existing non-.sys items.
 * Returns Map<itemId, iconDataUrl>.
 */
async function refreshItemsIcons(items, { app, shell } = {}) {
  const updated = new Map();
  if (!Array.isArray(items) || items.length === 0) return updated;

  const candidateMap = new Map(); // itemId -> [ordered paths to try]
  const allPaths = [];

  for (const item of items) {
    if (!item || item.ext === '.sys') continue;
    const candidates = [];
    const lnkPath = (item.vaultPath && fs.existsSync(item.vaultPath))
      ? item.vaultPath
      : ((item.path && fs.existsSync(item.path)) ? item.path : null);

    // Check explicit .ico from .lnk first
    if (lnkPath && lnkPath.toLowerCase().endsWith('.lnk') && shell && typeof shell.readShortcutLink === 'function') {
      try {
        const details = shell.readShortcutLink(lnkPath);
        if (details && details.icon) {
          const expanded = expandWindowsEnv(details.icon);
          if (fs.existsSync(expanded)) candidates.push(expanded);
        }
      } catch {
        // ignore
      }
    }
    if (lnkPath) candidates.push(lnkPath);
    if (item.targetPath && fs.existsSync(item.targetPath)) candidates.push(item.targetPath);

    if (candidates.length > 0) {
      candidateMap.set(item.id, candidates);
      allPaths.push(...candidates);
    }
  }

  const batch = process.platform === 'win32'
    ? await extractWindowsIconsBatch(allPaths, app ? app.getPath('temp') : null)
    : new Map();

  for (const [itemId, candidates] of candidateMap.entries()) {
    let found = null;
    for (const c of candidates) {
      if (batch.has(c)) {
        found = batch.get(c);
        break;
      }
    }
    if (!found) {
      for (const c of candidates) {
        if (c.toLowerCase().endsWith('.ico')) continue;
        const fb = await extractIconDataUrl(app, c);
        if (fb) {
          found = fb;
          break;
        }
      }
    }
    if (found) updated.set(itemId, found);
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
