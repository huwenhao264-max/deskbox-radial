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
  const entry = await resolveFileEntry(urlFile, { vaultDir });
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
