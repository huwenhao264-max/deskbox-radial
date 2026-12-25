const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

/**
 * Unified Windows Native Icon Extractor (PowerShell -STA + C# 5.0 Win32/Shell COM):
 *
 * Root causes solved:
 * 1. UTF-8 File-to-File IPC (NO stdout!): Windows PowerShell 5.1 defaults stdout to GBK (CP936),
 *    which previously corrupted any JSON key containing Chinese characters (e.g. "DeskBox 桌面收纳盒.exe",
 *    "钉钉", "印迹水印", "收工.exe"). All inputs/outputs now use UTF-8 files with pure-ASCII numeric IDs.
 * 2. Direct PE/ICO extraction via SHDefExtractIconW + PrivateExtractIcons + DrawIconEx (256->128px ARGB),
 *    handling Win11 .mun redirects, 256px PNG-compressed icons, negative resource IDs, and sibling .ico files.
 * 3. Full Shell Link (.lnk) COM resolution via IShellLinkW + IPersistFile:
 *    - Custom GetIconLocation (.ico / .dll / .exe + index)
 *    - SHGetFileInfo(SHGFI_ICONLOCATION) for MSI advertised & KnownFolder redirected shortcuts
 *    - GetIDList (target PIDL) -> SHCreateItemFromIDList -> IShellItemImageFactory (128x128 ARGB)
 *      which natively renders UWP/Store apps (ChatGPT, HP), Drives/Shares (G:\), and Folders
 *      WITHOUT any shortcut-arrow overlay or white-paper .lnk fallback!
 * 4. shell:AppsFolder fallback by display name for Microsoft Store / Start Menu UWP apps.
 */
const PS_UNIFIED_ICON_SCRIPT = String.raw`
param(
  [string]$InputJson,
  [string]$OutputFile
)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing

$code = @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public class DeskBoxShellIconExtractor {
  [StructLayout(LayoutKind.Sequential)]
  public struct SIZE {
    public int cx;
    public int cy;
  }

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

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct SHFILEINFO {
    public IntPtr hIcon;
    public int iIcon;
    public uint dwAttributes;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
    public string szDisplayName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)]
    public string szTypeName;
  }

  [ComImport]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  [Guid("000214F9-0000-0000-C000-000000000046")]
  interface IShellLinkW {
    [PreserveSig] int GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cch, IntPtr pfd, uint fFlags);
    [PreserveSig] int GetIDList(out IntPtr ppidl);
    [PreserveSig] int SetIDList(IntPtr pidl);
    [PreserveSig] int GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cch);
    [PreserveSig] int SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    [PreserveSig] int GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cch);
    [PreserveSig] int SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
    [PreserveSig] int GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cch);
    [PreserveSig] int SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
    [PreserveSig] int GetHotkey(out short pwHotkey);
    [PreserveSig] int SetHotkey(short wHotkey);
    [PreserveSig] int GetShowCmd(out int piShowCmd);
    [PreserveSig] int SetShowCmd(int iShowCmd);
    [PreserveSig] int GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cch, out int piIcon);
    [PreserveSig] int SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
    [PreserveSig] int SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
    [PreserveSig] int Resolve(IntPtr hwnd, uint fFlags);
    [PreserveSig] int SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
  }

  [ComImport]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  [Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b")]
  public interface IShellItemImageFactory {
    [PreserveSig]
    int GetImage([In, MarshalAs(UnmanagedType.Struct)] SIZE size, [In] int flags, [Out] out IntPtr phbm);
  }

  [DllImport("shell32.dll", PreserveSig = true)]
  static extern int SHCreateItemFromIDList(
    IntPtr pidl,
    [In, MarshalAs(UnmanagedType.LPStruct)] Guid riid,
    [Out, MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
  static extern int SHCreateItemFromParsingName(
    string pszPath,
    IntPtr pbc,
    [In, MarshalAs(UnmanagedType.LPStruct)] Guid riid,
    [Out, MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
  static extern int SHDefExtractIconW(
    string pszIconFile,
    int iIndex,
    uint uFlags,
    out IntPtr phiconLarge,
    out IntPtr phiconSmall,
    uint nIconSize);

  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr SHGetFileInfo(
    string pszPath,
    uint dwFileAttributes,
    ref SHFILEINFO psfi,
    uint cbFileInfo,
    uint uFlags);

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

  [DllImport("ole32.dll")]
  static extern void CoTaskMemFree(IntPtr pv);

  static readonly Guid IID_ImageFactory = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
  static readonly Guid CLSID_ShellLink = new Guid("00021401-0000-0000-C000-000000000046");
  const uint DI_NORMAL = 0x0003;
  const uint SHGFI_ICONLOCATION = 0x00001000;

  static bool HasVisiblePixels(Bitmap bmp) {
    if (bmp == null) return false;
    int w = bmp.Width;
    int h = bmp.Height;
    if (w <= 0 || h <= 0) return false;
    BitmapData data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      byte[] buf = new byte[w * h * 4];
      Marshal.Copy(data.Scan0, buf, 0, buf.Length);
      for (int i = 3; i < buf.Length; i += 4) {
        if (buf[i] > 4) return true;
      }
      return false;
    } finally {
      bmp.UnlockBits(data);
    }
  }

  static string BitmapToDataUrl(Bitmap bmp) {
    if (bmp == null || !HasVisiblePixels(bmp)) return "";
    using (MemoryStream ms = new MemoryStream()) {
      bmp.Save(ms, ImageFormat.Png);
      return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
    }
  }

  static string RenderHIcon(IntPtr hIcon, int drawSize) {
    if (hIcon == IntPtr.Zero) return "";
    int targetSize = drawSize > 128 ? 128 : (drawSize < 32 ? 48 : drawSize);
    try {
      using (Bitmap bmp = new Bitmap(targetSize, targetSize, PixelFormat.Format32bppArgb)) {
        using (Graphics g = Graphics.FromImage(bmp)) {
          g.Clear(Color.Transparent);
          IntPtr hdc = g.GetHdc();
          try {
            DrawIconEx(hdc, 0, 0, hIcon, targetSize, targetSize, 0, IntPtr.Zero, DI_NORMAL);
          } finally {
            g.ReleaseHdc(hdc);
          }
        }
        string res = BitmapToDataUrl(bmp);
        if (!string.IsNullOrEmpty(res)) return res;
      }
    } catch {}

    try {
      using (Icon ico = Icon.FromHandle(hIcon))
      using (Bitmap bmp = ico.ToBitmap()) {
        return BitmapToDataUrl(bmp);
      }
    } catch {
      return "";
    }
  }

  static string HBitmapToDataUrl(IntPtr hBitmap) {
    if (hBitmap == IntPtr.Zero) return "";
    BITMAP bm = new BITMAP();
    if (GetObject(hBitmap, Marshal.SizeOf(typeof(BITMAP)), ref bm) == 0) return "";
    int w = bm.bmWidth;
    int h = Math.Abs(bm.bmHeight);
    if (w <= 0 || h <= 0) return "";

    BITMAPINFOHEADER bmi = new BITMAPINFOHEADER();
    bmi.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
    bmi.biWidth = w;
    bmi.biHeight = -h; // top-down
    bmi.biPlanes = 1;
    bmi.biBitCount = 32;
    bmi.biCompression = 0;
    bmi.biSizeImage = (uint)(w * h * 4);

    byte[] pixels = new byte[w * h * 4];
    IntPtr hdc = GetDC(IntPtr.Zero);
    int scanLines = GetDIBits(hdc, hBitmap, 0, (uint)h, pixels, ref bmi, 0);
    ReleaseDC(IntPtr.Zero, hdc);
    if (scanLines == 0) return "";

    bool hasAlpha = false;
    bool hasColor = false;
    for (int i = 0; i < pixels.Length; i += 4) {
      if (pixels[i] != 0 || pixels[i + 1] != 0 || pixels[i + 2] != 0) hasColor = true;
      if (pixels[i + 3] != 0) hasAlpha = true;
    }
    if (!hasAlpha && !hasColor) return "";

    if (hasAlpha) {
      for (int i = 0; i < pixels.Length; i += 4) {
        byte a = pixels[i + 3];
        if (a == 0) {
          pixels[i] = 0; pixels[i + 1] = 0; pixels[i + 2] = 0;
        } else if (a < 255) {
          // Un-premultiply PARGB if premultiplied
          if (pixels[i] <= a && pixels[i + 1] <= a && pixels[i + 2] <= a) {
            int b = (pixels[i] * 255) / a;
            int g = (pixels[i + 1] * 255) / a;
            int r = (pixels[i + 2] * 255) / a;
            pixels[i] = (byte)(b > 255 ? 255 : b);
            pixels[i + 1] = (byte)(g > 255 ? 255 : g);
            pixels[i + 2] = (byte)(r > 255 ? 255 : r);
          }
        }
      }
    } else {
      for (int i = 3; i < pixels.Length; i += 4) pixels[i] = 255;
    }

    using (Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
      BitmapData data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
      Marshal.Copy(pixels, 0, data.Scan0, pixels.Length);
      bmp.UnlockBits(data);
      return BitmapToDataUrl(bmp);
    }
  }

  static string TryExtractFromImageFactory(IShellItemImageFactory factory) {
    if (factory == null) return "";
    SIZE sz = new SIZE { cx = 128, cy = 128 };
    // Try ICONONLY|BIGGERSIZEOK (0x05), then BIGGERSIZEOK (0x01), then RESIZETOFIT (0x00)
    int[] flagList = new int[] { 0x05, 0x04, 0x01, 0x00 };
    foreach (int fl in flagList) {
      IntPtr hBmp = IntPtr.Zero;
      try {
        int hr = factory.GetImage(sz, fl, out hBmp);
        if (hr == 0 && hBmp != IntPtr.Zero) {
          string url = HBitmapToDataUrl(hBmp);
          if (!string.IsNullOrEmpty(url)) return url;
        }
      } catch {} finally {
        if (hBmp != IntPtr.Zero) DeleteObject(hBmp);
      }
    }
    return "";
  }

  static bool IsGenericSystemIconContainer(string pathStr) {
    if (string.IsNullOrEmpty(pathStr)) return false;
    string name = Path.GetFileName(pathStr.Trim().Trim('"')).ToLowerInvariant();
    return name == "imageres.dll" || name == "shell32.dll";
  }

  static string TryExtractBinaryIcon(string rawPath, int iconIndex) {
    if (string.IsNullOrEmpty(rawPath)) return "";
    string filePath = Environment.ExpandEnvironmentVariables(rawPath.Trim().Trim('"'));
    if (!File.Exists(filePath) && filePath.IndexOf("Program Files (x86)", StringComparison.OrdinalIgnoreCase) >= 0) {
      string alt = filePath.Replace("Program Files (x86)", "Program Files");
      if (File.Exists(alt)) filePath = alt;
    }
    if (!File.Exists(filePath)) return "";

    string ext = Path.GetExtension(filePath).ToLowerInvariant();
    if (ext != ".exe" && ext != ".dll" && ext != ".ico") return "";

    // 1) .ico direct extraction
    if (ext == ".ico") {
      int[] icoSizes = new int[] { 256, 128, 64, 48, 32 };
      foreach (int s in icoSizes) {
        IntPtr[] hIcons = new IntPtr[1];
        uint[] ids = new uint[1];
        uint c = PrivateExtractIcons(filePath, 0, s, s, hIcons, ids, 1, 0);
        if (c > 0 && hIcons[0] != IntPtr.Zero) {
          try {
            string res = RenderHIcon(hIcons[0], 128);
            if (!string.IsNullOrEmpty(res)) return res;
          } finally {
            DestroyIcon(hIcons[0]);
          }
        }
      }
      try {
        using (Icon ico = new Icon(filePath, new Size(128, 128)))
        using (Bitmap bmp = ico.ToBitmap()) {
          return BitmapToDataUrl(bmp);
        }
      } catch {}
      return "";
    }

    // 2) Extract embedded icon via SHDefExtractIconW (handles Win11 .mun & 256px PNG-compressed icons; returns S_FALSE=1 if no icon)
    //    followed by PrivateExtractIcons across sizes
    int[] indices = iconIndex != 0 ? new int[] { iconIndex, 0 } : new int[] { 0 };
    uint[] shSizes = new uint[] { 256u, 128u, 64u, 48u };
    int[] peSizes = new int[] { 256, 128, 64, 48, 32 };

    foreach (int idx in indices) {
      foreach (uint shSz in shSizes) {
        IntPtr hLarge = IntPtr.Zero;
        IntPtr hSmall = IntPtr.Zero;
        try {
          uint packedSize = (16u << 16) | shSz;
          int hr = SHDefExtractIconW(filePath, idx, 0, out hLarge, out hSmall, packedSize);
          if (hr == 0 && hLarge != IntPtr.Zero) {
            string url = RenderHIcon(hLarge, 128);
            if (!string.IsNullOrEmpty(url)) return url;
          }
        } catch {} finally {
          if (hLarge != IntPtr.Zero) DestroyIcon(hLarge);
          if (hSmall != IntPtr.Zero) DestroyIcon(hSmall);
        }
      }

      foreach (int s in peSizes) {
        IntPtr[] hIcons = new IntPtr[1];
        uint[] ids = new uint[1];
        try {
          uint c = PrivateExtractIcons(filePath, idx, s, s, hIcons, ids, 1, 0);
          if (c > 0 && hIcons[0] != IntPtr.Zero) {
            try {
              string url = RenderHIcon(hIcons[0], 128);
              if (!string.IsNullOrEmpty(url)) return url;
            } finally {
              DestroyIcon(hIcons[0]);
            }
          }
        } catch {}
      }
    }

    // 3) If .exe has no embedded icon resources, check sibling .ico files next to the .exe
    if (ext == ".exe") {
      try {
        string dir = Path.GetDirectoryName(filePath);
        string stem = Path.GetFileNameWithoutExtension(filePath);
        string[] sibs = new string[] {
          Path.Combine(dir, stem + ".ico"),
          Path.Combine(dir, "app.ico"),
          Path.Combine(dir, "logo.ico"),
          Path.Combine(dir, "icon.ico")
        };
        foreach (string sib in sibs) {
          if (File.Exists(sib)) {
            string sibUrl = TryExtractBinaryIcon(sib, 0);
            if (!string.IsNullOrEmpty(sibUrl)) return sibUrl;
          }
        }
      } catch {}
    }

    return "";
  }

  public static string ExtractFromAppsFolderId(string appId) {
    if (string.IsNullOrEmpty(appId)) return "";
    IShellItemImageFactory factory = null;
    try {
      int hr = SHCreateItemFromParsingName("shell:AppsFolder\\" + appId, IntPtr.Zero, IID_ImageFactory, out factory);
      if (hr == 0 && factory != null) {
        return TryExtractFromImageFactory(factory);
      }
    } catch {} finally {
      if (factory != null) Marshal.ReleaseComObject(factory);
    }
    return "";
  }

  public static string ExtractItem(string lnkPath, string targetPath) {
    // Stage A: Full ShellLink (.lnk) COM inspection
    if (!string.IsNullOrEmpty(lnkPath) && File.Exists(lnkPath) && lnkPath.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase)) {
      object linkObj = null;
      IntPtr pidl = IntPtr.Zero;
      try {
        Type t = Type.GetTypeFromCLSID(CLSID_ShellLink);
        linkObj = Activator.CreateInstance(t);
        IPersistFile pf = (IPersistFile)linkObj;
        pf.Load(lnkPath, 0);
        IShellLinkW link = (IShellLinkW)linkObj;

        // A1: Explicit custom IconLocation on .lnk (e.g. Feishu, Chrome PWAs)
        StringBuilder sbIcon = new StringBuilder(1024);
        int iconIdx = 0;
        if (link.GetIconLocation(sbIcon, sbIcon.Capacity, out iconIdx) == 0 && sbIcon.Length > 0) {
          string url = TryExtractBinaryIcon(sbIcon.ToString(), iconIdx);
          if (!string.IsNullOrEmpty(url)) return url;
        }

        // A2: Target binary from .lnk
        StringBuilder sbTarget = new StringBuilder(1024);
        if (link.GetPath(sbTarget, sbTarget.Capacity, IntPtr.Zero, 0) == 0 && sbTarget.Length > 0) {
          string url = TryExtractBinaryIcon(sbTarget.ToString(), iconIdx);
          if (!string.IsNullOrEmpty(url)) return url;
        }

        // A3: SHGetFileInfo(SHGFI_ICONLOCATION) for MSI Advertised & KnownFolder 64-bit app binaries
        //     (defer generic imageres.dll / shell32.dll until after target PIDL ImageFactory so UWP shortcuts use their real logo)
        SHFILEINFO shfi = new SHFILEINFO();
        IntPtr hRes = SHGetFileInfo(lnkPath, 0, ref shfi, (uint)Marshal.SizeOf(typeof(SHFILEINFO)), SHGFI_ICONLOCATION);
        bool hasShfiLoc = hRes != IntPtr.Zero && !string.IsNullOrEmpty(shfi.szDisplayName) && !shfi.szDisplayName.Equals(lnkPath, StringComparison.OrdinalIgnoreCase);
        if (hasShfiLoc && !IsGenericSystemIconContainer(shfi.szDisplayName)) {
          string url = TryExtractBinaryIcon(shfi.szDisplayName, shfi.iIcon);
          if (!string.IsNullOrEmpty(url)) return url;
        }

        // A4: Target PIDL -> SHCreateItemFromIDList -> IShellItemImageFactory
        // Handles UWP/Store apps (ChatGPT, HP), Drives (G:\), Network Shares, Folders WITHOUT shortcut arrow!
        if (link.GetIDList(out pidl) == 0 && pidl != IntPtr.Zero) {
          IShellItemImageFactory factory = null;
          try {
            if (SHCreateItemFromIDList(pidl, IID_ImageFactory, out factory) == 0 && factory != null) {
              string url = TryExtractFromImageFactory(factory);
              if (!string.IsNullOrEmpty(url)) return url;
            }
          } finally {
            if (factory != null) Marshal.ReleaseComObject(factory);
          }
        }

        // A5: Fallback to imageres.dll / shell32.dll icon location (e.g. offline network drive / special system folder shortcut)
        if (hasShfiLoc && IsGenericSystemIconContainer(shfi.szDisplayName)) {
          string url = TryExtractBinaryIcon(shfi.szDisplayName, shfi.iIcon);
          if (!string.IsNullOrEmpty(url)) return url;
        }
      } catch {} finally {
        if (pidl != IntPtr.Zero) CoTaskMemFree(pidl);
        if (linkObj != null) Marshal.ReleaseComObject(linkObj);
      }
    }

    // Stage B: .url Internet/Steam Shortcut IconFile
    if (!string.IsNullOrEmpty(lnkPath) && File.Exists(lnkPath) && lnkPath.EndsWith(".url", StringComparison.OrdinalIgnoreCase)) {
      try {
        string[] lines = File.ReadAllLines(lnkPath, Encoding.UTF8);
        string iconFile = "";
        int iconIdx = 0;
        foreach (string line in lines) {
          if (line.StartsWith("IconFile=", StringComparison.OrdinalIgnoreCase)) {
            iconFile = line.Substring(9).Trim();
          } else if (line.StartsWith("IconIndex=", StringComparison.OrdinalIgnoreCase)) {
            int.TryParse(line.Substring(10).Trim(), out iconIdx);
          }
        }
        if (!string.IsNullOrEmpty(iconFile)) {
          string url = TryExtractBinaryIcon(iconFile, iconIdx);
          if (!string.IsNullOrEmpty(url)) return url;
        }
      } catch {}
    }

    // Stage C: Direct targetPath (.exe, .ico, Folder, Drive G:\, UNC share)
    if (!string.IsNullOrEmpty(targetPath)) {
      string expanded = Environment.ExpandEnvironmentVariables(targetPath.Trim());
      string binUrl = TryExtractBinaryIcon(expanded, 0);
      if (!string.IsNullOrEmpty(binUrl)) return binUrl;

      // Never pass a .lnk itself here (to avoid shortcut-arrow overlay); pass real files/folders/drives
      if (!expanded.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase)) {
        IShellItemImageFactory factory = null;
        try {
          if (SHCreateItemFromParsingName(expanded, IntPtr.Zero, IID_ImageFactory, out factory) == 0 && factory != null) {
            string url = TryExtractFromImageFactory(factory);
            if (!string.IsNullOrEmpty(url)) return url;
          }
        } catch {} finally {
          if (factory != null) Marshal.ReleaseComObject(factory);
        }
      }
    }

    return "";
  }
}
"@

$addTypeError = ''
try {
  Add-Type -TypeDefinition $code -ReferencedAssemblies System.Drawing -ErrorAction Stop
} catch {
  $addTypeError = [string]$_
}

$outLines = New-Object System.Collections.Generic.List[string]
$errLines = New-Object System.Collections.Generic.List[string]
if ($addTypeError) { $errLines.Add("ADD-TYPE: " + $addTypeError) }

$raw = [System.IO.File]::ReadAllText($InputJson, [System.Text.Encoding]::UTF8)
# IMPORTANT (Windows PowerShell 5.1): "$raw | ConvertFrom-Json" emits a JSON array as ONE object down the pipeline,
# so wrapping it in @() yields a 1-element array containing the whole array. Assign first, then enumerate.
$parsed = ConvertFrom-Json -InputObject $raw
$items = New-Object System.Collections.ArrayList
foreach ($p in $parsed) {
  if ($p -is [System.Array]) { foreach ($q in $p) { [void]$items.Add($q) } } else { [void]$items.Add($p) }
}
$appsFolderLoaded = $false
$appsList = @()

foreach ($it in $items) {
  if ($null -eq $it -or [string]::IsNullOrWhiteSpace([string]$it.id)) { continue }
  $b64 = ''
  try {
    $b64 = [DeskBoxShellIconExtractor]::ExtractItem([string]$it.lnkPath, [string]$it.targetPath)
  } catch {
    $errLines.Add("ITEM " + [string]$it.id + ": " + [string]$_)
  }

  # Stage D: Fallback lookup in shell:AppsFolder by display name (for Microsoft Store / UWP apps)
  if ([string]::IsNullOrEmpty($b64) -and -not [string]::IsNullOrWhiteSpace([string]$it.name)) {
    try {
      if (-not $appsFolderLoaded) {
        $appsFolderLoaded = $true
        $shellApp = New-Object -ComObject Shell.Application
        $appsList = @($shellApp.NameSpace('shell:AppsFolder').Items())
      }
      $cleanName = ([string]$it.name -replace '\s*-\s*快捷方式$', '').Trim()
      if ($cleanName -and $appsList.Count -gt 0) {
        $match = $appsList | Where-Object { $_.Name -eq $cleanName } | Select-Object -First 1
        if (-not $match) {
          $match = $appsList | Where-Object { $_.Name -like "$cleanName*" -or $_.Name -like "*$cleanName*" } | Select-Object -First 1
        }
        if ($match -and $match.Path) {
          $b64 = [DeskBoxShellIconExtractor]::ExtractFromAppsFolderId([string]$match.Path)
        }
      }
    } catch {
      $errLines.Add("APPS " + [string]$it.id + ": " + [string]$_)
    }
  }

  if (-not [string]::IsNullOrEmpty($b64)) {
    $outLines.Add([string]$it.id + "|" + $b64)
  } else {
    $errLines.Add("MISS " + [string]$it.id)
  }
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllLines($OutputFile, $outLines, $utf8NoBom)
[System.IO.File]::WriteAllLines($OutputFile + '.log', $errLines, $utf8NoBom)
`;

function expandWindowsEnv(str) {
  if (!str || typeof str !== 'string') return str;
  return str.replace(/%([^%]+)%/g, (match, name) => process.env[name] || match);
}

/**
 * Batch-extract high-resolution 128x128 transparent PNG icons on Windows
 * using pure UTF-8 file IPC (zero stdout GBK corruption) and full Win32/Shell COM resolution.
 *
 * requests: Array<{ id: string, lnkPath?: string, targetPath?: string, name?: string }>
 * Returns Map<id, dataUrl>
 */
async function extractItemsIconsWin32(requests, tempDir) {
  const map = new Map();
  if (process.platform !== 'win32' || !Array.isArray(requests) || requests.length === 0) {
    return map;
  }

  const workDir = tempDir || os.tmpdir();
  const stamp = `${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const scriptFile = path.join(workDir, `deskbox_icon_v5_${stamp}.ps1`);
  const inputFile = path.join(workDir, `deskbox_in_v5_${stamp}.json`);
  const outputFile = path.join(workDir, `deskbox_out_v5_${stamp}.txt`);

  try {
    if (!fs.existsSync(workDir)) fs.mkdirSync(workDir, { recursive: true });
    // Script written with UTF-8 BOM so Windows PowerShell 5.1 parses script literals as UTF-8
    fs.writeFileSync(scriptFile, '\uFEFF' + PS_UNIFIED_ICON_SCRIPT, 'utf8');
    // Input JSON written as pure UTF-8 without BOM
    fs.writeFileSync(inputFile, JSON.stringify(requests), 'utf8');

    let stderrText = '';
    await new Promise((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-STA',
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-WindowStyle',
          'Hidden',
          '-File',
          scriptFile,
          '-InputJson',
          inputFile,
          '-OutputFile',
          outputFile
        ],
        { windowsHide: true, timeout: 45000, maxBuffer: 16 * 1024 * 1024 },
        (err, _stdout, stderr) => {
          stderrText = `${err ? `EXIT: ${err.message}\n` : ''}${stderr || ''}`;
          resolve();
        }
      );
    });

    let logText = '';
    try { if (fs.existsSync(`${outputFile}.log`)) logText = fs.readFileSync(`${outputFile}.log`, 'utf8'); } catch {}
    lastDiagnostics = `${logText}\n${stderrText}`.trim();

    if (fs.existsSync(outputFile)) {
      const content = fs.readFileSync(outputFile, 'utf8');
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        if (!line) continue;
        const sepIdx = line.indexOf('|');
        if (sepIdx <= 0) continue;
        const id = line.slice(0, sepIdx).replace(/^\uFEFF/, '').trim();
        const dataUrl = line.slice(sepIdx + 1).trim();
        if (id && dataUrl.startsWith('data:image/png;base64,')) {
          map.set(id, dataUrl);
        }
      }
    }
  } catch (err) {
    lastDiagnostics = `JS: ${err.message}`;
    console.warn('[DeskBox] Unified Windows icon extraction failed:', err.message);
  } finally {
    try { if (fs.existsSync(scriptFile)) fs.unlinkSync(scriptFile); } catch {}
    try { if (fs.existsSync(inputFile)) fs.unlinkSync(inputFile); } catch {}
    try { if (fs.existsSync(outputFile)) fs.unlinkSync(outputFile); } catch {}
    try { if (fs.existsSync(`${outputFile}.log`)) fs.unlinkSync(`${outputFile}.log`); } catch {}
  }

  return map;
}

let lastDiagnostics = '';
function getLastIconDiagnostics() {
  return lastDiagnostics;
}

module.exports = {
  expandWindowsEnv,
  extractItemsIconsWin32,
  getLastIconDiagnostics
};
