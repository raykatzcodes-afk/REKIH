const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addons-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const rekih = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'rekih.js'), ...args], { encoding: 'utf8', env: { ...process.env, REKIH_ADDONS: dir } });

test('an add-on file becomes a command and shows in the help', () => {
  fs.writeFileSync(path.join(dir, 'hello.js'), "exports.summary = 'says hello'; exports.main = async (a) => console.log('hello ' + a.join('+'));");
  assert.match(rekih('hello', 'a', 'b').stdout, /^hello a\+b/);
  assert.match(rekih('help').stdout, /rekih hello +says hello/);
});

test('a broken add-on does not break the help, and paths are not names', () => {
  fs.writeFileSync(path.join(dir, 'broken.js'), 'nonsense(');
  assert.match(rekih('help').stdout, /rekih broken +\(does not load/);
  const r = rekih('../' + path.basename(dir) + '/hello');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /Unknown command/);
});
