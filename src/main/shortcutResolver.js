const fs = require('fs');
const path = require('path');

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
      iconFile: iconMatch ? iconMatch[1].trim() : null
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
 * Extract native icon Data URL via Electron's app.getFileIcon.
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
async function resolveFileEntry(filePath, { app, shell } = {}) {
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

  // On Windows, resolve .lnk shortcut target for crisp high-res icon extraction
  if (!isDirectory && ext === '.lnk' && shell && typeof shell.readShortcutLink === 'function') {
    try {
      const details = shell.readShortcutLink(filePath);
      if (details && details.target) {
        targetPath = details.target;
        if (details.icon && fs.existsSync(details.icon)) {
          iconSourcePath = details.icon;
        } else if (fs.existsSync(details.target)) {
          iconSourcePath = details.target;
        }
      }
    } catch {
      // Keep original .lnk path if unreadable
    }
  } else if (!isDirectory && ext === '.url') {
    const parsed = parseUrlShortcut(filePath);
    if (parsed.url) targetPath = parsed.url;
    if (parsed.iconFile && fs.existsSync(parsed.iconFile)) {
      iconSourcePath = parsed.iconFile;
    }
  }

  let iconDataUrl = await extractIconDataUrl(app, iconSourcePath);
  if (!iconDataUrl && iconSourcePath !== filePath) {
    iconDataUrl = await extractIconDataUrl(app, filePath);
  }

  return {
    name,
    path: filePath,
    targetPath,
    ext,
    isDirectory,
    iconDataUrl
  };
}

/**
 * Scan Windows user desktop and Public Desktop for shortcuts/executables.
 */
async function scanDesktopShortcuts({ app, shell } = {}) {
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
  const results = [];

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
      const resolved = await resolveFileEntry(fullPath, { app, shell });
      if (resolved) results.push(resolved);
    }
  }

  return results;
}

module.exports = {
  parseUrlShortcut,
  getDisplayName,
  resolveFileEntry,
  scanDesktopShortcuts
};
