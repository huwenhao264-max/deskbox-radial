const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), vm = require('node:vm');
const root = path.resolve(process.env.APP_DIR || path.join(__dirname, '..'));
const read = part => fs.readFileSync(path.join(root, 'src', part), 'utf8');
function renderer(settings) {
  const src = settings ? read('renderer/settings.html').split('<script>')[1].split('</script>')[0] : read('renderer/app.js');
  const html = read(settings ? 'renderer/settings.html' : 'renderer/index.html');
  const calls = [], all = {};
  const state = {
    settings: { particleTrail: false }, expanded: true, groups: [], items: [
      { id: 'f', name: '飞书', path: '飞书.lnk', ext: '.lnk' },
      { id: 'd', name: '钉钉', path: '钉钉.lnk', ext: '.lnk', customIcon: true },
      { id: 'sys', name: '此电脑', path: 'sys:this-pc', ext: '.sys' }]
  };
  function element() {
    return {
      children: [], style: { setProperty(k, v) { this[k] = v; } }, dataset: {}, handlers: {},
      set innerHTML(s) { if (s === '') this.children.length = 0; },
      classList: { remove() {}, add() {}, toggle() {}, contains() { return false; } },
      getBoundingClientRect() { return { width: 128, height: 240 }; },
      addEventListener(k, fn) { this.handlers[k] = fn; }, setAttribute() {}, getContext() { return null; },
      appendChild(obj) { this.children.push(obj); }
    };
  }
  const document = {
    ...element(), body: element(), documentElement: element(), querySelectorAll: () => [],
    createElement: element, getElementById(id) { if (!html.includes('id="' + id + '"')) return null; return all[id] ||= element(); }
  };
  const window = { ...element(), innerHeight: 440, innerWidth: 440 };
  const api = {
    getState: async () => state, onDiscOpacity(f) { this.preview = f; }, onExpandedChanged() {}, onStateUpdated() {}, onNotice() {},
    async refreshIcon(id) { calls.push(id); return { ok: true, refreshedCount: 1, state }; },
    async refreshAllIcons() { calls.push('all'); return { ok: true, refreshedCount: 2, unchanged: 1, missing: 0, state }; }
  };
  window.deskboxAPI = api;
  const ctx = { window, document, console, requestAnimationFrame: fn => fn(), setTimeout: () => 0, clearTimeout() {}, performance };
  vm.runInNewContext(src, ctx);
  return { calls, ctx, all, state };
}

test('orbit right click refresh and custom icon reset, hidden for system entries', async () => {
  const { ctx, calls, all, state } = renderer(false);
  await new Promise(r => setImmediate(r));
  for (const [index, label] of [[0, '刷新此图标'], [1, '恢复应用原图标']]) {
    ctx.openItemContextMenu(410, 400, state.items[index]);
    const b = all.contextMenu.children.find(e => e.textContent === label);
    assert.ok(b);
    b.handlers.click();
    await new Promise(r => setImmediate(r));
    assert.equal(all.toast.textContent, '已更新图标');
  }
  ctx.openItemContextMenu(410, 400, state.items[2]);
  assert(!all.contextMenu.children.some(e => e.textContent === '刷新此图标'));
  assert.deepEqual(calls, ['f', 'd']);
});

test('settings refresh button calls IPC and unlocks after success or failure', async () => {
  const { ctx, all, calls } = renderer(true); const btn = all.btnRefreshIcons;
  await btn.handlers.click({ currentTarget: btn });
  assert.deepEqual(calls, ['all']); assert.equal(btn.disabled, false); assert.equal(all.toast.textContent, '已更新 2 个，保留 1 个');
  ctx.window.deskboxAPI.refreshAllIcons = async () => { throw Error('simulated'); };
  await btn.handlers.click({ currentTarget: btn });
  assert.equal(btn.disabled, false); assert.equal(all.toast.textContent, '刷新失败，已保留原图标');
});

test('preload exposes both refresh methods and main handles both', async () => {
  let api;
  vm.runInNewContext(read('main/preload.js'), { require: () => ({ contextBridge: { exposeInMainWorld: (_, x) => api = x }, ipcRenderer: { invoke: (...args) => args } }) });
  assert.deepEqual(api.refreshIcon('abc'), ['deskbox:refresh-icon', 'abc']);
  assert.deepEqual(api.refreshAllIcons(), ['deskbox:refresh-all-icons']);
  const main = read('main/index.js');
  for (const name of ['refresh-icon', 'refresh-all-icons']) assert.ok(main.includes("ipcMain.handle('deskbox:" + name + "'"));
});

test('opacity slider exposes every percent and previews without rebuilding the icons', async () => {
  const tag = read('renderer/settings.html').match(/<input[^>]+id="optDiscOpacity"[^>]+>/)[0];
  assert.match(tag, /min="0"/); assert.match(tag, /max="100"/); assert.match(tag, /step="1"/);
  const panel = renderer(true), disc = renderer(false);
  await new Promise(r => setImmediate(r));
  const api = panel.ctx.window.deskboxAPI;
  const slider = panel.all.optDiscOpacity, label = panel.all.opacityValue;
  const saved = [];
  api.previewDiscOpacity = value => disc.ctx.window.deskboxAPI.preview(value);
  api.updateSettings = patch => saved.push(patch.discOpacity);
  const node = disc.all.orbitLayer.children[0];
  for (let i = 0; i <= 100; i++) {
    slider.value = String(i);
    slider.handlers.input({ target: slider });
    assert.equal(label.textContent, i + '%');
    assert.equal(disc.ctx.document.documentElement.style['--disc-opacity'], (i / 100).toFixed(2));
    assert.equal(disc.ctx.document.body.dataset.discClear, String(i === 0));
    assert.equal(disc.all.orbitLayer.children[0], node);
  }
  assert.equal(saved.length, 0);
  slider.handlers.change(); slider.handlers.blur();
  assert.deepEqual(saved, [1]);
  slider.value = '0'; slider.handlers.input({ target: slider }); slider.handlers.change();
  assert.deepEqual(saved, [1, 0]);
});

test('old and new opacity endpoints survive reload with no changes to shortcut data', async () => {
  const { DeskBoxStore } = require(path.join(root, 'src/main/store.js'));
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'deskbox-opacity-'));
  try {
    const name = path.join(dir, 'deskbox-data.json');
    const store = new DeskBoxStore(name);
    store.addItems([{ path: 'demo.lnk', name: 'demo', iconDataUrl: 'data:image/png;base64,test' }], 'work');
    const before = store.getState();
    const panel = renderer(true);
    await new Promise(r => setImmediate(r));
    for (const v of [0.2, 0.95, 0, 0.01, 0.62, 0.99, 1, 0]) {
      store.updateSettings({ discOpacity: v });
      const next = new DeskBoxStore(name).getState();
      assert.deepEqual(next, { ...before, settings: { ...before.settings, discOpacity: v } });
      panel.ctx.applyState(next);
      assert.equal(panel.all.optDiscOpacity.value, String(Math.round(v * 100)));
      assert.equal(panel.all.opacityValue.textContent, Math.round(v * 100) + '%');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('preload transmits both endpoint values intact', () => {
  let api, observed = -1, onDisc;
  const calls = [];
  const ipc = { send: (type, value) => calls.push([type, value]), on: (type, f) => { if (type === 'deskbox:disc-opacity') onDisc = f; } };
  vm.runInNewContext(read('main/preload.js'), { require: () => ({ contextBridge: { exposeInMainWorld: (_, x) => api = x }, ipcRenderer: ipc }) });
  api.onDiscOpacity(v => observed = v);
  for (const value of [0, 0.62, 1]) {
    api.previewDiscOpacity(value);
    assert.deepEqual(calls.pop(), ['deskbox:preview-disc-opacity', value]);
    onDisc({}, value);
    assert.equal(observed, value);
  }
});
