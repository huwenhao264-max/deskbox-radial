const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

/**
 * PowerShell + Win32 PrivateExtractIconsW extractor:
 * Reads embedded 128x128 32-bit ARGB icon resources directly from .exe, .dll, and .ico files
 * (supporting both 0-based icon indices and negative resource IDs).
 * Never produces generic .lnk white-paper or shortcut-arrow overlay icons.
 */
const PS_ICON_SCRIPT = `
param([string]$InputJson)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing

$code = @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public class DeskBoxPeIconExtractor {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  static extern uint PrivateExtractIcons(
    string szFileName,
    int nIconIndex,
    int cxIcon,
    int cyIcon,
    IntPtr[] phicon,
    uint[] piconid,
    uint nIcons,
    uint flags);

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool DestroyIcon(IntPtr hIcon);

  static string BitmapToDataUrl(Bitmap bmp) {
    if (bmp == null) return "";
    using (MemoryStream ms = new MemoryStream()) {
      bmp.Save(ms, ImageFormat.Png);
      return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
    }
  }

  public static string ExtractBase64(string filePath, int iconIndex, int size) {
    if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath)) return "";

    // 1) Direct .ico file
    if (filePath.EndsWith(".ico", StringComparison.OrdinalIgnoreCase)) {
      try {
        using (Icon ico = new Icon(filePath, new Size(size, size)))
        using (Bitmap bmp = ico.ToBitmap()) {
          return BitmapToDataUrl(bmp);
        }
      } catch {}
    }

    // 2) Direct PE resource extraction (.exe / .dll / .ico) at high resolution (128 -> 64 -> 48)
    int[] sizes = new int[] { size, 64, 48, 32 };
    foreach (int s in sizes) {
      IntPtr[] hIcons = new IntPtr[1];
      uint[] iconIds = new uint[1];
      try {
        uint count = PrivateExtractIcons(filePath, iconIndex, s, s, hIcons, iconIds, 1, 0);
        if (count > 0 && hIcons[0] != IntPtr.Zero) {
          try {
            using (Icon ico = Icon.FromHandle(hIcons[0]))
            using (Bitmap bmp = ico.ToBitmap()) {
              return BitmapToDataUrl(bmp);
            }
          } finally {
            DestroyIcon(hIcons[0]);
          }
        }
      } catch {}
    }

    // 3) Fallback: ExtractAssociatedIcon for .exe
    if (filePath.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) {
      try {
        using (Icon ico = Icon.ExtractAssociatedIcon(filePath)) {
          if (ico != null) {
            using (Bitmap bmp = ico.ToBitmap()) {
              return BitmapToDataUrl(bmp);
            }
          }
        }
      } catch {}
    }

    return "";
  }
}
"@

Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing

$raw = [System.IO.File]::ReadAllText($InputJson, [System.Text.Encoding]::UTF8)
$specs = $raw | ConvertFrom-Json
if ($specs -isnot [System.Array]) { $specs = @($specs) }
$result = @{}
foreach ($item in $specs) {
  if ($null -eq $item -or [string]::IsNullOrWhiteSpace($item.path)) { continue }
  $idx = 0
  if ($null -ne $item.index) { $idx = [int]$item.index }
  $key = $item.key
  if ([string]::IsNullOrWhiteSpace($key)) { $key = "$($item.path)|$idx" }
  $b64 = [DeskBoxPeIconExtractor]::ExtractBase64($item.path, $idx, 128)
  if ($b64) { $result[$key] = $b64 }
}
$result | ConvertTo-Json -Compress
`;

function expandWindowsEnv(str) {
  if (!str || typeof str !== 'string') return str;
  return str.replace(/%([^%]+)%/g, (match, name) => process.env[name] || match);
}

function makeSpecKey(filePath, index = 0) {
  return `${filePath}|${Number.isFinite(index) ? index : 0}`;
}

/**
 * Batch-extract high-resolution 128x128 transparent PNG icons directly from
 * .exe / .dll / .ico PE resources on Windows using PrivateExtractIconsW.
 * specs: Array<{ path: string, index?: number }>
 * Returns Map<specKey, dataUrl>
 */
async function extractWindowsIconsBatch(specs, tempDir) {
  const map = new Map();
  if (process.platform !== 'win32' || !Array.isArray(specs) || specs.length === 0) {
    return map;
  }

  const deduped = [];
  const seen = new Set();
  for (const s of specs) {
    const p = typeof s === 'string' ? s : (s && s.path);
    const idx = (typeof s === 'object' && s && Number.isFinite(s.index)) ? s.index : 0;
    if (!p || typeof p !== 'string' || !p.trim()) continue;
    const ext = path.extname(p).toLowerCase();
    // Only run PE icon extraction on real icon containers (.exe, .dll, .ico)
    if (ext !== '.exe' && ext !== '.dll' && ext !== '.ico') continue;
    const key = makeSpecKey(p, idx);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ path: p, index: idx, key });
  }

  if (deduped.length === 0) return map;

  const workDir = tempDir || require('os').tmpdir();
  const stamp = `${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const scriptFile = path.join(workDir, `deskbox_peicon_${stamp}.ps1`);
  const inputFile = path.join(workDir, `deskbox_pespecs_${stamp}.json`);

  try {
    if (!fs.existsSync(workDir)) fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(scriptFile, '\uFEFF' + PS_ICON_SCRIPT, 'utf8');
    fs.writeFileSync(inputFile, JSON.stringify(deduped), 'utf8');

    const stdout = await new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptFile, '-InputJson', inputFile],
        { windowsHide: true, timeout: 15000, maxBuffer: 20 * 1024 * 1024 },
        (err, out) => {
          if (err) return resolve('');
          resolve(String(out || '').trim());
        }
      );
    });

    if (stdout) {
      const parsed = JSON.parse(stdout);
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string' && v.startsWith('data:image/png;base64,')) {
            map.set(k, v);
          }
        }
      }
    }
  } catch (err) {
    console.warn('[DeskBox] Windows PE icon batch extraction failed:', err.message);
  } finally {
    try { if (fs.existsSync(scriptFile)) fs.unlinkSync(scriptFile); } catch {}
    try { if (fs.existsSync(inputFile)) fs.unlinkSync(inputFile); } catch {}
  }

  return map;
}

module.exports = {
  expandWindowsEnv,
  makeSpecKey,
  extractWindowsIconsBatch
};
