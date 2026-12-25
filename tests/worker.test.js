const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs'), os = require('node:os'), vm = require('node:vm');
const root = path.resolve(process.env.APP_DIR || path.join(__dirname, '..'));
const src = fs.readFileSync(path.join(root, 'src/main/winIconExtractor.js'), 'utf8');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'deskbox-'));
const data = fs.readFileSync(path.join(root, 'assets/icon.png')).toString('base64');
function worker(execFile) {
  const mod = { exports: {} };
  vm.runInNewContext(src, {
    module: mod,
    require: id => id === 'child_process' ? { execFile } : require(id),
    process: { platform: 'win32', env: { SystemRoot: 'C:\\Windows' } }
  });
  return mod.exports;
}

test('ASCII IDs round trip for Chinese paths and UWP names with simulated Windows output', async () => {
  let calls = 0;
  const w = worker((ps, args, options, callback) => {
    const input = JSON.parse(fs.readFileSync(options.env.DESKBOX_ICON_INPUT, 'utf8'));
    calls++;
    assert.equal(args.at(-2), '-Command');
    assert(!args.at(-1).includes('飞书'));
    assert(input.every(s => /^q[0-9]+$/.test(s.key)));
    const output = { s0: data };
    for (const r of input) output[r.key] = data;
    callback(null, JSON.stringify(output));
  });
  const specs = Array.from({ length: 66 }, (_, i) => ({ path: 'C:\\中文目录\\飞书 ' + i + '.exe', kind: 'resource', index: -5 }));
  const result = await w.extractWindowsIconsBatch(specs.concat(specs), temp);
  assert.equal(result.icons.size, 66);
  assert.equal(result.stock.length, 1);
  assert.equal(result.icons.get(w.makeSpecKey(specs[65].path, -5)), 'data:image/png;base64,' + data);
  const logos = await w.extractUwpAppIconsBatch(['飞书', '钉钉'], temp);
  assert.equal(logos.size, 2); assert.equal(calls, 3); assert.deepEqual(fs.readdirSync(temp), []);
});

test('timeout leaves no temp inputs and does not fabricate an icon', async () => {
  const w = worker((ps, args, options, cb) => cb({ killed: true }));
  const logs = [];
  const result = await w.extractWindowsIconsBatch([{ path: 'C:\\a.exe' }], temp, s => logs.push(s));
  assert.deepEqual(logs, ['icon-worker-timeout']); assert.equal(result.icons.size, 0); assert.deepEqual(fs.readdirSync(temp), []);
});

test.after(() => fs.rmSync(temp, { recursive: true, force: true }));
