const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// Shell is asked about the actual shortcut, with no SHGFI_USEFILEATTRIBUTES.
// All result keys use ASCII request IDs. No pathname goes on the command line
// or round-trips through the Windows PowerShell console's OEM code page.
// NOTE: Windows PowerShell 5.1 ConvertFrom-Json outputs a JSON array as ONE
// pipeline object, so we unroll nested arrays explicitly before iterating.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$parsed = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($env:DESKBOX_ICON_INPUT,[Text.Encoding]::UTF8))
$requests = New-Object System.Collections.ArrayList
foreach ($entry in $parsed) {
    if ($entry -is [Array]) { foreach ($sub in $entry) { if ($null -ne $sub) { [void]$requests.Add($sub) } } }
    elseif ($null -ne $entry) { [void]$requests.Add($entry) }
}
$result = @{}
$code = @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class DeskBoxIcons {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct FileInfoW {
        public IntPtr icon;
        public int index;
        public uint attributes;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string display;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=80)] public string type;
    }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct StockInfo {
        public uint size;
        public IntPtr icon;
        public int systemIndex, index;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string path;
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern IntPtr SHGetFileInfoW(string path, uint attr, out FileInfoW info, uint size, uint flags);
    [DllImport("shell32.dll", ExactSpelling=true)]
    static extern int SHGetStockIconInfo(int id, uint flags, ref StockInfo info);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, PreserveSig=true)]
    static extern int SHDefExtractIconW(string path, int index, uint flags, out IntPtr large, out IntPtr small, uint sizes);
    [DllImport("comctl32.dll", ExactSpelling=true)]
    static extern IntPtr ImageList_GetIcon(IntPtr list, int index, uint flags);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    static extern uint PrivateExtractIconsW(string path, int index, int w, int h,
        out IntPtr icon, out uint resource, uint count, uint flags);
    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr h);
    static readonly HashSet<int> defaults = new HashSet<int>();
    static string Png(IntPtr h) {
        if (h == IntPtr.Zero) return null;
        try {
            using (Icon icon = Icon.FromHandle(h))
            using (Bitmap bmp = icon.ToBitmap())
            using (MemoryStream output = new MemoryStream()) {
                bmp.Save(output, ImageFormat.Png);
                return Convert.ToBase64String(output.ToArray());
            }
        } catch { return null; }
        finally { DestroyIcon(h); }
    }
    public static string Stock(int id) {
        StockInfo info = new StockInfo();
        info.size = (uint)Marshal.SizeOf(typeof(StockInfo));
        if (SHGetStockIconInfo(id, 0x4100, ref info) != 0) return null;
        defaults.Add(info.systemIndex);
        return Png(info.icon);
    }
    public static string Resource(string path, int index) {
        if (String.IsNullOrEmpty(path) || !File.Exists(path)) return null;
        foreach (int size in new int[] {128, 64, 48, 32}) {
            IntPtr h;
            uint id;
            if (PrivateExtractIconsW(path, index, size, size, out h, out id, 1, 0) == 1 && h != IntPtr.Zero) {
                string data = Png(h);
                if (!String.IsNullOrEmpty(data)) return data;
            }
            IntPtr hLarge = IntPtr.Zero;
            IntPtr hSmall = IntPtr.Zero;
            uint packed = (16u << 16) | (uint)size;
            if (SHDefExtractIconW(path, index, 0, out hLarge, out hSmall, packed) == 0 && hLarge != IntPtr.Zero) {
                if (hSmall != IntPtr.Zero) DestroyIcon(hSmall);
                string data = Png(hLarge);
                if (!String.IsNullOrEmpty(data)) return data;
            } else {
                if (hLarge != IntPtr.Zero) DestroyIcon(hLarge);
                if (hSmall != IntPtr.Zero) DestroyIcon(hSmall);
            }
        }
        return null;
    }
    public static string Shell(string path) {
        FileInfoW info;
        uint size = (uint)Marshal.SizeOf(typeof(FileInfoW));
        IntPtr list = SHGetFileInfoW(path, 0, out info, size, 0x4000);
        if (list == IntPtr.Zero || defaults.Contains(info.index)) return null;
        // The system owns the list. Request a copy without link overlays.
        return Png(ImageList_GetIcon(list, info.index, 1));
    }
}
'@
try {
    Add-Type -AssemblyName System.Drawing
    Add-Type -TypeDefinition $code -ReferencedAssemblies 'System.Drawing.dll','System.Core.dll','System.dll'
    foreach ($id in 0,1,2) {
        try {
            $sample = [DeskBoxIcons]::Stock($id)
            if ($sample) { $result["s$id"] = $sample }
        } catch {}
    }
    foreach ($request in $requests) {
        try {
            $k = [string]$request.key
            if ([string]::IsNullOrEmpty($k)) { continue }
            if ([string]$request.kind -eq 'shell') {
                $icon = [DeskBoxIcons]::Shell([string]$request.path)
            } else {
                $icon = [DeskBoxIcons]::Resource([string]$request.path, [int]$request.index)
            }
            if ($icon) { $result[$k] = $icon }
        } catch { $result['partial'] = 'item' }
    }
} catch { $result['failed'] = 'shell' }
ConvertTo-Json -Compress -InputObject $result
`;

const UWP = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$parsed = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($env:DESKBOX_ICON_INPUT,[Text.Encoding]::UTF8))
$requests = New-Object System.Collections.ArrayList
foreach ($entry in $parsed) {
  if ($entry -is [Array]) { foreach ($sub in $entry) { if ($null -ne $sub) { [void]$requests.Add($sub) } } }
  elseif ($null -ne $entry) { [void]$requests.Add($entry) }
}
$result = @{}
$apps = @(Get-StartApps)
$packages = @(Get-AppxPackage)
foreach ($request in $requests) {
  try {
    $k = [string]$request.key
    $reqName = [string]$request.name
    if ([string]::IsNullOrEmpty($k) -or [string]::IsNullOrEmpty($reqName)) { continue }
    $cleanName = ($reqName -replace '\s*-\s*(快捷方式|Shortcut)$', '').Trim()
    $match = $apps | Where-Object { $_.Name -eq $reqName -and $_.AppID -like '*!*' } | Select-Object -First 1
    if (!$match -and $cleanName -and $cleanName -ne $reqName) {
      $match = $apps | Where-Object { $_.Name -eq $cleanName -and $_.AppID -like '*!*' } | Select-Object -First 1
    }
    if (!$match) { continue }
    $family, $id = $match.AppID.Split('!',2)
    $pkg = $packages | Where-Object { $_.PackageFamilyName -eq $family } | Select-Object -First 1
    if (!$pkg.InstallLocation) { continue }
    [xml]$manifest = [IO.File]::ReadAllText((Join-Path $pkg.InstallLocation 'AppxManifest.xml'))
    $node = $manifest.Package.Applications.Application | Where-Object { $_.Id -eq $id } | Select-Object -First 1
    $logo = $node.VisualElements.Square44x44Logo
    if (!$logo) { $logo = $node.VisualElements.Square150x150Logo }
    if (!$logo) { $logo = $manifest.Package.Properties.Logo }
    if (!$logo) { continue }
    $base = Join-Path $pkg.InstallLocation $logo
    $stem = [IO.Path]::GetFileNameWithoutExtension($base)
    $img = Get-ChildItem -LiteralPath ([IO.Path]::GetDirectoryName($base)) -File -Filter "$stem*.png" |
      Where-Object { $_.Name -notlike '*contrast*' -and $_.Length -lt 1048576 } |
      Sort-Object Length -Descending | Select-Object -First 1
    if ($img) { $result[$k] = [Convert]::ToBase64String([IO.File]::ReadAllBytes($img.FullName)) }
  } catch { $result['partial'] = 'uwp' }
}
ConvertTo-Json -Compress -InputObject $result
`;

function expandWindowsEnv(str) {
  return typeof str === 'string' ? str.replace(/%([^%]+)%/g, (m, key) =>
    process.env[key] || process.env[Object.keys(process.env).find(k => k.toLowerCase() === key.toLowerCase())] || m) : str;
}

function makeSpecKey(p, index = 0, kind = 'resource') {
  return JSON.stringify([kind, p, index]);
}

async function invoke(script, input, temp, log) {
  let dir, file;
  try {
    dir = fs.mkdtempSync(path.join(temp || require('os').tmpdir(), 'deskbox-icons-'));
    file = path.join(dir, 'requests.json');
    fs.writeFileSync(file, JSON.stringify(input), { flag: 'wx', mode: 0o600 });
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const out = await new Promise((resolve, reject) => {
      execFile(ps, ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
        { windowsHide: true, timeout: 18000, maxBuffer: 32 * 1024 * 1024,
          env: { ...process.env, DESKBOX_ICON_INPUT: file } },
        (err, stdout) => err ? reject(err) : resolve(stdout));
    });
    const result = JSON.parse(out.trim().replace(/^\uFEFF/, ''));
    if (result.failed || result.partial) log('native-' + (result.failed || result.partial));
    return result;
  } catch (e) {
    log('icon-worker-' + (e.killed ? 'timeout' : (e.code || 'failed')));
    return {};
  } finally {
    try { if (file) fs.unlinkSync(file); } catch {}
    try { if (dir) fs.rmdirSync(dir); } catch {}
  }
}

async function query(specs, temp, log = () => {}, uwp = false) {
  const icons = new Map(), stock = new Set();
  if (process.platform !== 'win32' || !specs.length) return { icons, stock: [] };
  const keyed = new Map();
  for (const s of specs) {
    if (!s) continue;
    if (uwp) {
      if (typeof s === 'string' && s.trim()) keyed.set(s, { name: s });
    } else if (s.path && !/^[/\\]{2}/.test(s.path)) {
      keyed.set(makeSpecKey(s.path, s.index, s.kind), s);
    }
  }
  const pairs = Array.from(keyed);
  for (let i = 0; i < pairs.length; i += 64) {
    const batch = pairs.slice(i, i + 64);
    const input = batch.map(([, v], n) => ({ ...v, key: 'q' + n }));
    const result = await invoke(uwp ? UWP : SCRIPT, input, temp, log);
    for (const [key, b64] of Object.entries(result)) {
      if (typeof b64 !== 'string' || !b64.startsWith('iVBORw0KGgo')) continue;
      const data = 'data:image/png;base64,' + b64;
      if (/^s[012]$/.test(key)) stock.add(data);
      if (/^q\d+$/.test(key) && batch[Number(key.slice(1))]) icons.set(batch[Number(key.slice(1))][0], data);
    }
  }
  return { icons, stock: [...stock] };
}

module.exports = {
  expandWindowsEnv,
  makeSpecKey,
  extractWindowsIconsBatch: query,
  extractUwpAppIconsBatch: async (names, temp, log) => (await query(names, temp, log, true)).icons
};
