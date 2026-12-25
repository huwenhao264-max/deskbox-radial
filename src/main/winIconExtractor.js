const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

/**
 * PowerShell + Win32 PrivateExtractIconsW + DrawIconEx extractor:
 * - Reads embedded 128x128 / 64x64 / 48x48 32-bit ARGB icons directly from .exe, .dll, .ico
 * - Renders HICON via Win32 DrawIconEx (handles 256x256 PNG-compressed Vista/Win11 icons without .NET ToBitmap errors)
 * - Auto-discovers sibling .ico files (e.g. app.ico / <name>.ico) if an .exe embeds no icon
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

  [DllImport("user32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool DrawIconEx(
    IntPtr hdc,
    int xLeft,
    int yTop,
    IntPtr hIcon,
    int cxWidth,
    int cyWidth,
    uint istepIfAniCur,
    IntPtr hbrFlickerFreeDraw,
    uint diFlags);

  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool DestroyIcon(IntPtr hIcon);

  const uint DI_NORMAL = 0x0003;

  static string BitmapToDataUrl(Bitmap bmp) {
    if (bmp == null) return "";
    using (MemoryStream ms = new MemoryStream()) {
      bmp.Save(ms, ImageFormat.Png);
      return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
    }
  }

  static string RenderHIcon(IntPtr hIcon, int size) {
    if (hIcon == IntPtr.Zero) return "";
    try {
      using (Bitmap bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb)) {
        using (Graphics g = Graphics.FromImage(bmp)) {
          g.Clear(Color.Transparent);
          IntPtr hdc = g.GetHdc();
          try {
            DrawIconEx(hdc, 0, 0, hIcon, size, size, 0, IntPtr.Zero, DI_NORMAL);
          } finally {
            g.ReleaseHdc(hdc);
          }
        }
        return BitmapToDataUrl(bmp);
      }
    } catch {
      try {
        using (Icon ico = Icon.FromHandle(hIcon))
        using (Bitmap bmp = ico.ToBitmap()) {
          return BitmapToDataUrl(bmp);
        }
      } catch {
        return "";
      }
    }
  }

  static string TryExtractFromBinary(string filePath, int iconIndex, int size) {
    int[] sizes = new int[] { size, 64, 48, 32 };
    int[] indices = iconIndex != 0 ? new int[] { iconIndex, 0 } : new int[] { 0 };
    foreach (int idx in indices) {
      foreach (int s in sizes) {
        IntPtr[] hIcons = new IntPtr[1];
        uint[] iconIds = new uint[1];
        try {
          uint count = PrivateExtractIcons(filePath, idx, s, s, hIcons, iconIds, 1, 0);
          if (count > 0 && hIcons[0] != IntPtr.Zero) {
            try {
              string dataUrl = RenderHIcon(hIcons[0], s);
              if (!string.IsNullOrEmpty(dataUrl)) return dataUrl;
            } finally {
              DestroyIcon(hIcons[0]);
            }
          }
        } catch {}
      }
    }
    return "";
  }

  public static string ExtractBase64(string filePath, int iconIndex, int size) {
    if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath)) return "";

    // 1) Direct .ico file (via PrivateExtractIcons + DrawIconEx for full 256px PNG-ico support)
    if (filePath.EndsWith(".ico", StringComparison.OrdinalIgnoreCase)) {
      string icoRes = TryExtractFromBinary(filePath, 0, size);
      if (!string.IsNullOrEmpty(icoRes)) return icoRes;
      try {
        using (Icon ico = new Icon(filePath, new Size(size, size)))
        using (Bitmap bmp = ico.ToBitmap()) {
          return BitmapToDataUrl(bmp);
        }
      } catch {}
    }

    // 2) Direct PE resource extraction (.exe / .dll)
    string peRes = TryExtractFromBinary(filePath, iconIndex, size);
    if (!string.IsNullOrEmpty(peRes)) return peRes;

    // 3) Check sibling .ico files next to the .exe (e.g., DingTalk / Electron / custom apps)
    if (filePath.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) {
      try {
        string dir = Path.GetDirectoryName(filePath);
        string stem = Path.GetFileNameWithoutExtension(filePath);
        string[] siblingCandidates = new string[] {
          Path.Combine(dir, stem + ".ico"),
          Path.Combine(dir, "app.ico"),
          Path.Combine(dir, "logo.ico"),
          Path.Combine(dir, "icon.ico")
        };
        foreach (string sib in siblingCandidates) {
          if (File.Exists(sib)) {
            string sibRes = TryExtractFromBinary(sib, 0, size);
            if (!string.IsNullOrEmpty(sibRes)) return sibRes;
          }
        }
      } catch {}

      // 4) Last-resort fallback: ExtractAssociatedIcon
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
 * .exe / .dll / .ico PE resources on Windows using PrivateExtractIconsW + DrawIconEx.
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

const PS_UWP_SCRIPT = `
param([string]$InputJson)
$ErrorActionPreference = 'SilentlyContinue'
$raw = [System.IO.File]::ReadAllText($InputJson, [System.Text.Encoding]::UTF8)
$names = $raw | ConvertFrom-Json
if ($names -is [string]) { $names = @($names) }
$result = @{}
$startApps = @(Get-StartApps)
$pkgs = @(Get-AppxPackage)

foreach ($name in $names) {
  if ([string]::IsNullOrWhiteSpace($name)) { continue }
  $match = $startApps | Where-Object { $_.Name -eq $name } | Select-Object -First 1
  if (-not $match) {
    $match = $startApps | Where-Object { $_.Name -like "$name*" -or $_.Name -like "*$name*" } | Select-Object -First 1
  }
  if (-not $match -or -not $match.AppID -or -not ($match.AppID -like '*!*')) { continue }
  $pfn = $match.AppID.Split('!')[0]
  $pkg = $pkgs | Where-Object { $_.PackageFamilyName -eq $pfn } | Select-Object -First 1
  if (-not $pkg -or -not $pkg.InstallLocation) { continue }

  $manifestPath = Join-Path $pkg.InstallLocation 'AppxManifest.xml'
  if (-not (Test-Path $manifestPath)) { continue }
  [xml]$xml = Get-Content -LiteralPath $manifestPath -Raw
  $appNode = $xml.Package.Applications.Application | Select-Object -First 1
  $ve = $appNode.VisualElements
  $logoRel = $null
  if ($ve) {
    if ($ve.Square44x44Logo) { $logoRel = $ve.Square44x44Logo }
    elseif ($ve.Square150x150Logo) { $logoRel = $ve.Square150x150Logo }
  }
  if (-not $logoRel -and $xml.Package.Properties.Logo) {
    $logoRel = $xml.Package.Properties.Logo
  }
  if (-not $logoRel) { continue }

  $fullBase = Join-Path $pkg.InstallLocation $logoRel
  $dir = Split-Path $fullBase -Parent
  $stem = [System.IO.Path]::GetFileNameWithoutExtension($fullBase)
  $chosen = $null
  if (Test-Path $fullBase) {
    $chosen = $fullBase
  } elseif (Test-Path $dir) {
    $candidates = Get-ChildItem -LiteralPath $dir -Filter "$stem*.png" -File |
      Where-Object { $_.Name -notlike '*contrast*' } |
      Sort-Object Length -Descending
    if ($candidates) { $chosen = $candidates[0].FullName }
  }
  if ($chosen -and (Test-Path $chosen)) {
    $bytes = [System.IO.File]::ReadAllBytes($chosen)
    $result[$name] = "data:image/png;base64," + [Convert]::ToBase64String($bytes)
  }
}
$result | ConvertTo-Json -Compress
`;

/**
 * Batch-resolve official high-res PNG logos for Microsoft Store / UWP apps by display name.
 */
async function extractUwpAppIconsBatch(appNames, tempDir) {
  const map = new Map();
  if (process.platform !== 'win32' || !Array.isArray(appNames) || appNames.length === 0) {
    return map;
  }
  const unique = Array.from(new Set(appNames.filter((n) => typeof n === 'string' && n.trim())));
  if (unique.length === 0) return map;

  const workDir = tempDir || require('os').tmpdir();
  const stamp = `${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const scriptFile = path.join(workDir, `deskbox_uwp_${stamp}.ps1`);
  const inputFile = path.join(workDir, `deskbox_uwp_names_${stamp}.json`);

  try {
    if (!fs.existsSync(workDir)) fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(scriptFile, '\uFEFF' + PS_UWP_SCRIPT, 'utf8');
    fs.writeFileSync(inputFile, JSON.stringify(unique), 'utf8');

    const stdout = await new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptFile, '-InputJson', inputFile],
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
    console.warn('[DeskBox] UWP icon extraction failed:', err.message);
  } finally {
    try { if (fs.existsSync(scriptFile)) fs.unlinkSync(scriptFile); } catch {}
    try { if (fs.existsSync(inputFile)) fs.unlinkSync(inputFile); } catch {}
  }

  return map;
}

module.exports = {
  expandWindowsEnv,
  makeSpecKey,
  extractWindowsIconsBatch,
  extractUwpAppIconsBatch
};
