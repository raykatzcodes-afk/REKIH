// The changes list, against a real repository in a temp folder.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const git = require('../src/git');

const items = (l) => l.map((c) => `${c.kind} ${c.path}${c.from ? ` < ${c.from}` : ''}`).sort();

test('lists changes, shows committed versions, stages, unstages and commits', async () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-git-')));
  assert.strictEqual((await git.status(root)).root, null, 'not a repository yet');
  const run = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: 'pipe' });
  run('init', '-q', '-b', 'main');
  run('config', 'user.name', 'Test'); run('config', 'user.email', 'test@example.com');
  run('config', 'core.autocrlf', 'false'); run('config', 'commit.gpgsign', 'false'); run('config', 'core.hooksPath', 'none');
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
  put('a file.txt', 'one\ntwo\n'); put('gone.txt', 'x\n'); put('old.txt', 'a\nb\nc\nd\n'); put('é/ü.txt', 'u\n');

  let s = await git.status(root);
  assert.strictEqual(s.first, true);
  assert.strictEqual(s.branch, 'main');
  assert.ok((await git.stage(root, ['a file.txt', 'gone.txt'])).ok);
  assert.deepStrictEqual(items((await git.status(root)).staged), ['added a file.txt', 'added gone.txt']);
  assert.ok((await git.unstage(root, ['gone.txt'])).ok, 'before the first commit too');
  assert.deepStrictEqual(items((await git.status(root)).staged), ['added a file.txt']);
  await git.stage(root, ['gone.txt', 'old.txt', 'é/ü.txt']);
  assert.strictEqual((await git.commit(root, '  ')).ok, false);
  assert.match((await git.commit(root, 'First "one"\n\nMore.')).id, /^[0-9a-f]{4,}$/);
  assert.strictEqual(run('log', '-1', '--format=%B').trim(), 'First "one"\n\nMore.');

  put('a file.txt', 'one\n2\n'); fs.rmSync(path.join(root, 'gone.txt')); fs.renameSync(path.join(root, 'old.txt'), path.join(root, 'new.txt')); put('[x].txt', 'n\n'); put('x.txt', 'n\n');
  await git.stage(root, ['old.txt', 'new.txt']);
  s = await git.status(path.join(root, 'a file.txt'));
  assert.deepStrictEqual(items(s.staged), ['renamed new.txt < old.txt']);
  assert.deepStrictEqual(items(s.changes), ['changed a file.txt', 'deleted gone.txt', 'new [x].txt', 'new x.txt']);
  await git.stage(root, ['[x].txt']);
  assert.deepStrictEqual(items((await git.status(root)).staged), ['added [x].txt', 'renamed new.txt < old.txt'], 'a name with wildcards is only that file');

  assert.strictEqual((await git.show(path.join(root, 'a file.txt'))).text, 'one\ntwo\n');
  assert.strictEqual((await git.show(path.join(root, 'gone.txt'))).text, 'x\n', 'a deleted file');
  assert.strictEqual((await git.show(path.join(root, 'new.txt'))).text, null, 'not in the last commit');
  assert.strictEqual((await git.show(path.join(root, 'new.txt'), 'HEAD', 'old.txt')).text, 'a\nb\nc\nd\n');
  assert.strictEqual((await git.show(path.join(root, 'new.txt'), '')).text, 'a\nb\nc\nd\n', 'as staged');
  assert.strictEqual((await git.show(path.join(root, 'é', 'ü.txt'))).text, 'u\n');
  await git.unstage(root, ['old.txt', 'new.txt', '[x].txt']);
  assert.match((await git.commit(root, 'Nothing staged')).error, /no changes added|nothing/i);
});

test('marks the lines that differ from the last commit', () => {
  globalThis.LineDiff = require('../src/renderer/linediff');
  const { lines } = require('../src/renderer/gitpanel');
  assert.deepStrictEqual(lines('a\nb\nc\n', 'a\nB\nc\nd\n'), [{ kind: 'mod', from: 2, to: 2 }, { kind: 'add', from: 4, to: 4 }]);
  assert.deepStrictEqual(lines('a\nb\nc\n', 'a\nc\n'), [{ kind: 'del', from: 1, to: 1, top: false }]);
  assert.deepStrictEqual(lines('a\nb\n', 'b\n'), [{ kind: 'del', from: 1, to: 1, top: true }]);
  assert.deepStrictEqual(lines('a\r\nb', 'a\nb\n'), [], 'line endings alone are no change');
});

test('reads ahead, behind and conflicts', () => {
  const s = git.parseStatus(['# branch.oid abc', '# branch.head dev', '# branch.upstream origin/dev', '# branch.ab +2 -1',
    'u UU N... 100644 100644 100644 100644 a b c both.txt', '1 MM N... 100644 100644 100644 a b two words.txt', ''].join('\0'));
  assert.deepStrictEqual([s.branch, s.ahead, s.behind], ['dev', 2, 1]);
  assert.deepStrictEqual(items(s.changes), ['changed two words.txt', 'conflict both.txt']);
  assert.deepStrictEqual(items(s.staged), ['changed two words.txt']);
});
