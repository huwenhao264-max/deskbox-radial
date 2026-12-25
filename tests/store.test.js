const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { DeskBoxStore } = require('../src/main/store');
const { getDisplayName, parseUrlShortcut, resolveFileEntry } = require('../src/main/shortcutResolver');

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'deskbox-test-'));
}

test('DeskBoxStore initializes defaults and persists items & groups', () => {
  const dir = createTempDir();
  const dataFile = path.join(dir, 'deskbox-data.json');
  const store = new DeskBoxStore(dataFile);

  const initial = store.getState();
  assert.equal(initial.groups[0].id, 'all');
  assert.equal(initial.items.length, 0);

  // Add custom group
  const grpRes = store.addGroup('设计工具');
  assert.ok(grpRes.group);
  assert.equal(grpRes.group.name, '设计工具');

  // Duplicate group rejected
  const dupGrp = store.addGroup('设计工具');
  assert.ok(dupGrp.error);

  // Add items + deduplication
  const addRes = store.addItems(
    [
      { name: 'VS Code', path: 'C:\\Users\\Me\\Desktop\\VS Code.lnk', targetPath: 'C:\\Code.exe' },
      { name: 'Chrome', path: 'C:\\Users\\Me\\Desktop\\Chrome.lnk', targetPath: 'C:\\chrome.exe' },
      { name: 'VS Code Duplicate', path: 'c:/users/me/desktop/vs code.lnk' }
    ],
    grpRes.group.id
  );
  assert.equal(addRes.addedCount, 2);
  assert.equal(addRes.skippedCount, 1);

  // Reload from disk and verify persistence
  const store2 = new DeskBoxStore(dataFile);
  const reloaded = store2.getState();
  assert.equal(reloaded.items.length, 2);
  assert.equal(reloaded.items[0].groupId, grpRes.group.id);

  // Reorder items
  const [first, second] = reloaded.items;
  const reordered = store2.reorderItems([second.id, first.id]);
  assert.equal(reordered.state.items[0].id, second.id);

  // Record launch
  const afterLaunch = store2.recordLaunch(second.id);
  assert.equal(afterLaunch.items[0].launchCount, 1);

  // Delete group moves items back to 'frequent'
  const delRes = store2.deleteGroup(grpRes.group.id);
  assert.ok(!delRes.state.groups.some((g) => g.id === grpRes.group.id));
  assert.equal(delRes.state.items[0].groupId, 'frequent');

  // Remove item
  const rmRes = store2.removeItem(first.id);
  assert.equal(rmRes.state.items.length, 1);

  // Clear all items
  const clearRes = store2.clearAllItems();
  assert.equal(clearRes.removedCount, 1);
  assert.equal(clearRes.state.items.length, 0);
});

test('shortcutResolver cleans Windows extensions and parses .url files', async () => {
  assert.equal(getDisplayName('C:\\Users\\Test\\Desktop\\微信.lnk'), '微信');
  assert.equal(getDisplayName('C:\\Program Files\\App\\app.exe'), 'app');
  assert.equal(getDisplayName('C:\\Docs\\Project'), 'Project');

  const dir = createTempDir();
  const urlFile = path.join(dir, 'GitHub.url');
  fs.writeFileSync(urlFile, '[InternetShortcut]\nURL=https://github.com\nIconFile=C:\\icon.ico\n');

  const parsed = parseUrlShortcut(urlFile);
  assert.equal(parsed.url, 'https://github.com');
  assert.equal(parsed.iconFile, 'C:\\icon.ico');

  const vaultDir = path.join(dir, 'vault');
  const entry = await resolveFileEntry(urlFile, {
    vaultDir,
    readNative: async () => ({ icons: new Map(), stock: [] }),
    readStore: async () => new Map(),
    probe: async () => []
  });
  assert.equal(entry.name, 'GitHub');
  assert.equal(entry.targetPath, 'https://github.com');
  assert.equal(entry.ext, '.url');
  assert.ok(entry.vaultPath && fs.existsSync(entry.vaultPath));

  // Delete original desktop shortcut and verify vault backup remains intact
  fs.unlinkSync(urlFile);
  assert.ok(fs.existsSync(entry.vaultPath));
});

test('resolveSystemEntries resolves built-in Windows system entries with SVG icons', () => {
  const { resolveSystemEntries } = require('../src/main/systemEntries');
  const entries = resolveSystemEntries(['this-pc', 'recycle-bin', 'unknown']);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, '此电脑');
  assert.equal(entries[0].targetPath, 'shell:MyComputerFolder');
  assert.ok(entries[0].iconDataUrl.startsWith('data:image/svg+xml;base64,'));
  assert.equal(entries[1].name, '回收站');
});

test('Real Windows verification: direct PE/ICO reader + multi-item PowerShell Shell/Resource/Stock batch on Chinese paths', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows-only native icon extraction test');
    return;
  }
  const { execFileSync } = require('node:child_process');
  const { readIconResource } = require('../src/main/iconResource');
  const { makeSpecKey, extractWindowsIconsBatch } = require('../src/main/winIconExtractor');

  const baseDir = createTempDir();
  const cnDir = path.join(baseDir, '测试中文目录_收纳盒');
  fs.mkdirSync(cnDir, { recursive: true });

  const winRoot = process.env.SystemRoot || 'C:\\Windows';
  const sysExplorer = path.join(winRoot, 'explorer.exe');
  const sysNotepad = path.join(winRoot, 'System32', 'notepad.exe');
  const cnExe = path.join(cnDir, 'DeskBox 桌面收纳盒.exe');
  fs.copyFileSync(sysExplorer, cnExe);

  const srcIco = path.join(__dirname, '../assets/icon.ico');
  const cnIco = path.join(cnDir, '飞书图标.ico');
  fs.copyFileSync(srcIco, cnIco);

  // 1) Pure Node.js direct PE & ICO extraction (zero PowerShell!)
  const directExeIcon = readIconResource(cnExe, 0, {
    createFromBitmap: () => ({ isEmpty: () => false, toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=' })
  });
  assert.ok(directExeIcon && directExeIcon.startsWith('data:image/png;base64,iVBOR'), 'Direct pure-Node PE reader extracted Chinese .exe 256px PNG icon');

  const directIcoIcon = readIconResource(cnIco, 0, {
    createFromBitmap: () => ({ isEmpty: () => false, toDataURL: () => 'data:image/png;base64,iVBORw0KGgo=' })
  });
  assert.ok(directIcoIcon && directIcoIcon.startsWith('data:image/png;base64,iVBOR'), 'Direct pure-Node ICO reader extracted Chinese .ico PNG icon');

  // 2) Real Windows PowerShell 5.1 batch extraction (Shell + Resource + Stock default samples)
  const asciiDir = path.join(baseDir, 'ascii_src');
  fs.mkdirSync(asciiDir, { recursive: true });
  const asciiExe = path.join(asciiDir, 'dingtalk_app.exe');
  fs.copyFileSync(sysExplorer, asciiExe);
  const asciiIco = path.join(asciiDir, 'feishu.ico');
  fs.copyFileSync(srcIco, asciiIco);

  const tmpLnkExe = path.join(asciiDir, 'l1.lnk');
  const tmpLnkIco = path.join(asciiDir, 'l2.lnk');
  const tmpLnkDrive = path.join(asciiDir, 'l3.lnk');
  const q = (s) => s.replace(/'/g, "''");

  const psMakeLinks = path.join(baseDir, 'make_links.ps1');
  const psContent = [
    "$ErrorActionPreference = 'Stop'",
    '$ws = New-Object -ComObject WScript.Shell',
    `$s1 = $ws.CreateShortcut('${q(tmpLnkExe)}')`,
    `$s1.TargetPath = '${q(asciiExe)}'`,
    '$s1.Save()',
    `$s2 = $ws.CreateShortcut('${q(tmpLnkIco)}')`,
    `$s2.TargetPath = '${q(sysNotepad)}'`,
    `$s2.IconLocation = '${q(asciiIco)},0'`,
    '$s2.Save()',
    `$s3 = $ws.CreateShortcut('${q(tmpLnkDrive)}')`,
    "$s3.TargetPath = 'C:\\'",
    '$s3.Save()'
  ].join('\r\n');
  fs.writeFileSync(psMakeLinks, psContent, 'utf8');
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psMakeLinks]);

  const lnkExe = path.join(cnDir, '钉钉测试_快捷方式.lnk');
  const lnkIco = path.join(cnDir, '飞书测试_快捷方式.lnk');
  const lnkDrive = path.join(cnDir, 'G (lh) - 快捷方式.lnk');
  fs.renameSync(tmpLnkExe, lnkExe);
  fs.renameSync(tmpLnkIco, lnkIco);
  fs.renameSync(tmpLnkDrive, lnkDrive);

  const logs = [];
  const batch = await extractWindowsIconsBatch([
    { path: lnkExe, index: 0, kind: 'shell' },
    { path: lnkIco, index: 0, kind: 'shell' },
    { path: lnkDrive, index: 0, kind: 'shell' },
    { path: cnExe, index: 0, kind: 'resource' },
    { path: sysNotepad, index: 0, kind: 'resource' }
  ], baseDir, (msg) => logs.push(msg));

  assert.ok(batch.stock.length >= 2, `Stock default icons sampled (${batch.stock.length}), logs=${logs.join(',')}`);
  assert.ok(batch.icons.get(makeSpecKey(lnkExe, 0, 'shell')), `Chinese .lnk -> .exe Shell icon extracted, logs=${logs.join(',')}`);
  assert.ok(batch.icons.get(makeSpecKey(lnkIco, 0, 'shell')), `Chinese .lnk -> .ico Shell icon extracted, logs=${logs.join(',')}`);
  assert.ok(batch.icons.get(makeSpecKey(lnkDrive, 0, 'shell')), `Drive .lnk Shell icon extracted, logs=${logs.join(',')}`);
  assert.ok(batch.icons.get(makeSpecKey(cnExe, 0, 'resource')), `Chinese .exe Resource icon extracted, logs=${logs.join(',')}`);
  assert.ok(batch.icons.get(makeSpecKey(sysNotepad, 0, 'resource')), `Win11 System32 .mun notepad Resource icon extracted, logs=${logs.join(',')}`);
});
