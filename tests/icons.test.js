const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const root = path.resolve(process.env.APP_DIR || path.join(__dirname, '..'));
const load = file => require(path.join(root, 'src/main', file));
const { resolveFileEntries, refreshItemsIcons, iconLocation } = load('shortcutResolver');
const { readIconResource } = load('iconResource');
const { DeskBoxStore } = load('store');
const { makeSpecKey } = load('winIconExtractor');
const { makeInspector } = load('iconQuality');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskbox-check-'));
const vault = path.join(dir, 'shortcuts');
const file = (name, data = '') => { const p = path.join(dir, name); fs.writeFileSync(p, data); return p; };
const asset = fs.readFileSync(path.join(root, 'assets/icon.png'));
const prefix = 'data:image/png;base64,';
const logo = prefix + asset.toString('base64'), white = prefix + 'white', blue = prefix + 'blue', empty = prefix + 'empty';
const px = (r, g, b, a) => Buffer.from(Array(24 * 24).fill([r, g, b, a]).flat());
const nativeImage = {
  createFromDataURL(data) {
    return {
      isEmpty: () => false,
      resize: () => ({
        toBitmap: () => data === empty ? px(0, 0, 0, 0) : data === white ? px(245, 245, 245, 255)
          : data === blue ? px(222, 108, 70, 255) : px(20, 80, 10, 255)
      })
    };
  }
};
const shell = { readShortcutLink: p => JSON.parse(fs.readFileSync(p, 'utf8')) };
const app = { getPath: () => dir, getFileIcon: async () => ({ isEmpty: () => false, toDataURL: () => white }) };
const key = (p, kind = 'shell', i = 0) => makeSpecKey(p, i, kind);
const opts = (icons = new Map()) => ({
  app, shell, vaultDir: vault, nativeImage, probe: async () => [white],
  readNative: async () => ({ icons, stock: [blue] }), readStore: async () => new Map()
});
function ico(data, w = 128) {
  const h = Buffer.alloc(22); h.writeUInt16LE(1, 2); h.writeUInt16LE(1, 4);
  h[6] = h[7] = w; h[10] = 1; h[12] = 32; h.writeUInt32LE(data.length, 14); h.writeUInt32LE(22, 18); return Buffer.concat([h, data]);
}
const target = file('钉钉 应用.exe', 'dummy');
const shortcut = file('飞书.lnk', JSON.stringify({ target }));

test('stock and transparent icons are rejected, other icons allowed', () => {
  const good = makeInspector(nativeImage, [white, blue]);
  assert.equal(good(empty), false); assert.equal(good(white), false); assert.equal(good(blue), false);
  assert.equal(good(logo), true); assert.equal(good(blue, false), true);
});

test('keeps negative resource IDs, commas and environment variables', () => {
  process.env.DESKBOX_TEST_BIN = dir;
  file('带空格,测试.dll');
  const p = iconLocation('"%DESKBOX_TEST_BIN%' + path.sep + '带空格,测试.dll",-102', 0, []);
  assert.equal(p.index, -102); assert.equal(p.path, path.join(dir, '带空格,测试.dll'));
});

test('import selects explicit resource with negative index over shell icon', async () => {
  const dll = file('工具.dll', 'invalid');
  const link = file('另一个.lnk', JSON.stringify({ target, icon: dll, iconIndex: -44 }));
  const [out] = await resolveFileEntries([link], opts(new Map([[key(dll, 'resource', -44), logo], [key(link), blue]])));
  assert.equal(out.iconDataUrl, logo); assert.equal(out.targetPath, target);
});

test('rejects white link and blue EXE, retries target resource, retains launch copy', async () => {
  const [out] = await resolveFileEntries([shortcut], opts(new Map([[key(shortcut), white], [key(target), blue], [key(target, 'resource'), logo]])));
  assert.equal(out.iconDataUrl, logo);
  assert.deepEqual(fs.readFileSync(out.vaultPath), fs.readFileSync(shortcut));
  assert.equal(out.path, shortcut); assert.equal(out.targetPath, target);
});

test('new icon persists through desktop shortcut removal and data reload', async () => {
  const link = file('托管.lnk', JSON.stringify({ target }));
  const [out] = await resolveFileEntries([link], opts(new Map([[key(link), logo]])));
  const db = path.join(dir, 'test.json');
  const store = new DeskBoxStore(db); store.addItems([out], 'work');
  fs.unlinkSync(link);
  const [item] = new DeskBoxStore(db).getState().items;
  assert.equal(item.iconDataUrl, logo);
  const backupData = fs.readFileSync(item.vaultPath);
  const updated = await refreshItemsIcons([{ ...item, iconDataUrl: blue }], opts(new Map([[key(item.vaultPath), logo]])), 'auto');
  assert.equal(updated.get(item.id), logo);
  assert.deepEqual(fs.readFileSync(item.vaultPath), backupData);
});

test('refresh fails safely when all sources return generic data', async () => {
  const [out] = await resolveFileEntries([shortcut], opts());
  assert.equal(out.iconDataUrl, null);
  const store = new DeskBoxStore(path.join(dir, 'retention.json'));
  store.addItems([{ ...out, iconDataUrl: logo }], 'work');
  const before = store.getState();
  const map = await refreshItemsIcons(before.items, opts(new Map([[key(target), blue]])));
  const res = store.applyIconRefresh(before.items, map, 'all');
  assert.equal(res.refreshedCount, 0); assert.equal(res.missing, 1);
  assert.deepEqual(before, store.getState());
});

test('automatic repair skips ordinary legacy images, custom images and system entries', async () => {
  const item = { id: 'a', ext: '.lnk', path: shortcut, iconDataUrl: logo };
  const items = [item, { ...item, id: 'b', iconDataUrl: blue, customIcon: true }, { ...item, id: 'c', ext: '.sys', iconDataUrl: blue }];
  const found = await refreshItemsIcons(items, opts(new Map([[key(shortcut), logo]])), 'auto');
  assert.equal(found.size, 0);
});

test('manual refresh writes one backup and preserves order, names, settings and counts', async () => {
  const db = path.join(dir, 'manual.json'), store = new DeskBoxStore(db);
  store.addItems([{ path: shortcut, iconDataUrl: blue }, { path: target, iconDataUrl: white }], 'work');
  const snap = store.getState().items;
  const old = snap[0];
  store.updateItem(old.id, { name: '工作' });
  store.updateItem(snap[1].id, { iconDataUrl: logo, customIcon: true });
  store.updateSettings({ discOpacity: 0.5 }); store.recordLaunch(old.id);
  const before = fs.readFileSync(db);
  const result = store.applyIconRefresh(snap, new Map([[old.id, logo], [snap[1].id, white]]), 'all');
  assert.equal(result.refreshedCount, 1);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'deskbox-data.before-iconfix.json')), before);
  const state = new DeskBoxStore(db).getState();
  assert.equal(state.items[0].name, '工作'); assert.equal(state.items[0].launchCount, 1); assert.equal(state.items[0].groupId, 'work');
  assert.equal(state.settings.discOpacity, 0.5); assert.equal(state.items[1].customIcon, true);
  assert.equal(state.items[1].iconDataUrl, logo); assert.equal(state.items[0].iconDataUrl, logo);
});

test('PNG-in-ICO direct read, UTF16 URL and malformed data handling', async () => {
  const icon = file('飞书.ico', ico(asset));
  assert.equal(readIconResource(icon, 0, nativeImage), logo);
  const url = file('中文.url', Buffer.from('\ufeff[InternetShortcut]\r\nURL=https://example.org/\r\nIconFile=' + icon + '\r\n', 'utf16le'));
  const [out] = await resolveFileEntries([url], opts());
  assert.equal(out.iconDataUrl, logo); assert.equal(out.targetPath, 'https://example.org/');
  assert.equal(readIconResource(file('broken.ico', Buffer.from([0, 1])), 0, nativeImage), null);
});

test('32-bit DIB uses bottom-up rows and premultiplied transparency', () => {
  const b = Buffer.alloc(56); b.writeUInt32LE(40); b.writeUInt32LE(2, 4); b.writeUInt32LE(4, 8); b.writeUInt16LE(32, 14);
  b.set([100, 20, 30, 255], 40); b.set([200, 50, 100, 128], 48);
  let buf;
  const out = readIconResource(file('dib.ico', ico(b, 2)), 0, { createFromBitmap: (p) => { buf = p; return { isEmpty: () => false, toDataURL: () => logo }; } });
  assert.equal(out, logo); assert.deepEqual([...buf.slice(0, 4)], [100, 25, 50, 128]); assert.deepEqual([...buf.slice(8, 12)], [100, 20, 30, 255]);
});

test('store package exact match fallback', async () => {
  const options = { ...opts(), readStore: async names => new Map([[names[0], logo]]) };
  const [out] = await resolveFileEntries([shortcut], options); assert.equal(out.iconDataUrl, logo);
});

test('actual DeskBox executable icon on a Chinese filename, without Windows helpers', { skip: !process.env.DESKBOX_EXE }, async () => {
  const exe = path.resolve(process.env.DESKBOX_EXE);
  const icon = readIconResource(exe, 0, nativeImage);
  assert.ok(icon.startsWith(prefix + 'iVBOR'));
  const data = Buffer.from(icon.slice(prefix.length), 'base64'); assert.equal(data.readUInt32BE(16), 256);
  assert.equal(data.readUInt32BE(20), 256);
  const link = file('收纳盒.lnk', JSON.stringify({ target: exe }));
  const [out] = await resolveFileEntries([link], opts());
  assert.equal(out.iconDataUrl, icon);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
