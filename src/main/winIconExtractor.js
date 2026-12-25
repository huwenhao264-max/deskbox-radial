const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

/**
 * PowerShell + C# IShellItemImageFactory extractor:
 * Uses the exact same Windows Shell API that Windows Explorer Desktop uses,
 * preserving full 32-bit ARGB transparency via GetDIBits (top-down 32bpp DIB).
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

public class DeskBoxIconExtractor {
  [StructLayout(LayoutKind.Sequential)]
  public struct SIZE { public int cx; public int cy; }

  [StructLayout(LayoutKind.Sequential)]
  struct BITMAP {
    public int bmType;
    public int bmWidth;
    public int bmHeight;
    public int bmWidthBytes;
    public ushort bmPlanes;
    public ushort bmBitsPixel;
    public IntPtr bmBits;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct BITMAPINFOHEADER {
    public uint biSize;
    public int biWidth;
    public int biHeight;
    public ushort biPlanes;
    public ushort biBitCount;
    public uint biCompression;
    public uint biSizeImage;
    public int biXPelsPerMeter;
    public int biYPelsPerMeter;
    public uint biClrUsed;
    public uint biClrImportant;
  }

  [ComImport]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  [Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b")]
  public interface IShellItemImageFactory {
    [PreserveSig]
    int GetImage([In, MarshalAs(UnmanagedType.Struct)] SIZE size, [In] int flags, [Out] out IntPtr phbm);
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(
    [In] string pszPath,
    [In] IntPtr pbc,
    [In, MarshalAs(UnmanagedType.LPStruct)] Guid riid,
    [Out, MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);

  [DllImport("gdi32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  static extern bool DeleteObject(IntPtr hObject);

  [DllImport("gdi32.dll")]
  static extern int GetObject(IntPtr hObject, int nCount, ref BITMAP lpObject);

  [DllImport("gdi32.dll")]
  static extern int GetDIBits(IntPtr hdc, IntPtr hbmp, uint uStartScan, uint cScanLines, byte[] lpvBits, ref BITMAPINFOHEADER lpbmi, uint uUsage);

  [DllImport("user32.dll")]
  static extern IntPtr GetDC(IntPtr hWnd);

  [DllImport("user32.dll")]
  static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

  static Bitmap HBitmapToArgbBitmap(IntPtr hBitmap) {
    BITMAP bm = new BITMAP();
    if (GetObject(hBitmap, Marshal.SizeOf(typeof(BITMAP)), ref bm) == 0) return null;
    int w = bm.bmWidth;
    int h = bm.bmHeight;
    if (w <= 0 || h <= 0) return null;

    BITMAPINFOHEADER bmi = new BITMAPINFOHEADER();
    bmi.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
    bmi.biWidth = w;
    bmi.biHeight = -h; // top-down DIB
    bmi.biPlanes = 1;
    bmi.biBitCount = 32;
    bmi.biCompression = 0; // BI_RGB

    byte[] pixels = new byte[w * h * 4];
    IntPtr hdc = GetDC(IntPtr.Zero);
    int res = GetDIBits(hdc, hBitmap, 0, (uint)h, pixels, ref bmi, 0);
    ReleaseDC(IntPtr.Zero, hdc);
    if (res == 0) return null;

    bool hasAlpha = false;
    for (int i = 3; i < pixels.Length; i += 4) {
      if (pixels[i] != 0) { hasAlpha = true; break; }
    }
    if (!hasAlpha) {
      for (int i = 3; i < pixels.Length; i += 4) pixels[i] = 255;
    }

    Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
    BitmapData data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
    Marshal.Copy(pixels, 0, data.Scan0, pixels.Length);
    bmp.UnlockBits(data);
    return bmp;
  }

  public static string ExtractBase64(string path, int size) {
    if (string.IsNullOrEmpty(path) || !File.Exists(path) && !Directory.Exists(path)) return "";
    // Direct .ico file rendering
    if (path.EndsWith(".ico", StringComparison.OrdinalIgnoreCase) && File.Exists(path)) {
      try {
        using (Icon ico = new Icon(path, new Size(size, size)))
        using (Bitmap bmp = ico.ToBitmap())
        using (MemoryStream ms = new MemoryStream()) {
          bmp.Save(ms, ImageFormat.Png);
          return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
        }
      } catch {}
    }
    IntPtr hBitmap = IntPtr.Zero;
    try {
      Guid iid = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
      IShellItemImageFactory factory;
      SHCreateItemFromParsingName(path, IntPtr.Zero, iid, out factory);
      SIZE sz = new SIZE { cx = size, cy = size };
      // 0x04 = SIIGBF_ICONONLY, 0x100 = SIIGBF_SCALEUP
      int hr = factory.GetImage(sz, 0x04, out hBitmap);
      if (hr != 0 || hBitmap == IntPtr.Zero) {
        hr = factory.GetImage(sz, 0x00, out hBitmap);
      }
      if (hr != 0 || hBitmap == IntPtr.Zero) return "";
      using (Bitmap bmp = HBitmapToArgbBitmap(hBitmap)) {
        if (bmp == null) return "";
        using (MemoryStream ms = new MemoryStream()) {
          bmp.Save(ms, ImageFormat.Png);
          return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
        }
      }
    } catch {
      return "";
    } finally {
      if (hBitmap != IntPtr.Zero) DeleteObject(hBitmap);
    }
  }
}
"@

Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing

$raw = [System.IO.File]::ReadAllText($InputJson, [System.Text.Encoding]::UTF8)
$paths = $raw | ConvertFrom-Json
if ($paths -is [string]) { $paths = @($paths) }
$result = @{}
foreach ($p in $paths) {
  if ([string]::IsNullOrWhiteSpace($p)) { continue }
  $b64 = [DeskBoxIconExtractor]::ExtractBase64($p, 128)
  if ($b64) { $result[$p] = $b64 }
}
$result | ConvertTo-Json -Compress
`;

function expandWindowsEnv(str) {
  if (!str || typeof str !== 'string') return str;
  return str.replace(/%([^%]+)%/g, (match, name) => process.env[name] || match);
}

/**
 * Batch-extract high-resolution 128x128 transparent PNG icons on Windows
 * using Windows Explorer's native IShellItemImageFactory.
 * Returns a Map<string, string> of path -> data:image/png;base64,...
 */
async function extractWindowsIconsBatch(filePaths, tempDir) {
  const map = new Map();
  if (process.platform !== 'win32' || !Array.isArray(filePaths) || filePaths.length === 0) {
    return map;
  }

  const uniquePaths = Array.from(new Set(filePaths.filter((p) => typeof p === 'string' && p.trim())));
  if (uniquePaths.length === 0) return map;

  const workDir = tempDir || require('os').tmpdir();
  const stamp = `${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const scriptFile = path.join(workDir, `deskbox_icon_${stamp}.ps1`);
  const inputFile = path.join(workDir, `deskbox_paths_${stamp}.json`);

  try {
    if (!fs.existsSync(workDir)) fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(scriptFile, '\uFEFF' + PS_ICON_SCRIPT, 'utf8');
    fs.writeFileSync(inputFile, JSON.stringify(uniquePaths), 'utf8');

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
    console.warn('[DeskBox] Windows shell icon batch extraction failed:', err.message);
  } finally {
    try { if (fs.existsSync(scriptFile)) fs.unlinkSync(scriptFile); } catch {}
    try { if (fs.existsSync(inputFile)) fs.unlinkSync(inputFile); } catch {}
  }

  return map;
}

module.exports = {
  expandWindowsEnv,
  extractWindowsIconsBatch
};
