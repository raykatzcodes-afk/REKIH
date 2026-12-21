'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Claude = require('../src/overseer/claude');
const { parseArgs } = require('../src/overseer/client');
const B = require('../src/overseer/board');

test('flatten puts the instructions first, earlier turns next, the question last, and points at the screenshot', () => {
  const text = Claude.flatten([
    { role: 'system', content: 'You watch agents.' },
    { role: 'user', content: 'What is Claude_Main1 doing?' },
    { role: 'assistant', content: 'Editing the parser.' },
    { role: 'user', content: 'And next?', images: ['C:/shots/a.png'] },
  ], 'C:/shots/a.png');
  const order = ['You watch agents.', 'Developer: What is Claude_Main1 doing?', 'You: Editing the parser.', '# Now\n\nAnd next?', 'C:/shots/a.png'];
  let at = -1;
  for (const bit of order) { const i = text.indexOf(bit); assert.ok(i > at, `${bit} in order`); at = i; }
  assert.ok(!Claude.flatten([{ role: 'user', content: 'hi' }], null).includes('screenshot'));
});

test('a look is locked down: safe mode, nothing saved, only Read (for the screenshot) and a JSON schema', () => {
  const a = Claude.args({ model: 'opus', shot: 'x.png', json: true, schema: B.SCHEMA });
  for (const f of ['-p', '--safe-mode', '--no-session-persistence']) assert.ok(a.includes(f), f);
  assert.deepStrictEqual(a.slice(a.indexOf('--tools'), a.indexOf('--tools') + 2), ['--tools', 'Read']);
  assert.strictEqual(a[a.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.strictEqual(a[a.indexOf('--model') + 1], 'opus');
  assert.deepStrictEqual(JSON.parse(a[a.indexOf('--json-schema') + 1]), B.SCHEMA);
  // Without a screenshot there are no tools at all, and a question streams.
  const q = Claude.args({ shot: null });
  assert.strictEqual(q[q.indexOf('--tools') + 1], '');
  assert.strictEqual(q[q.indexOf('--output-format') + 1], 'stream-json');
  assert.strictEqual(q[q.indexOf('--model') + 1], Claude.DEFAULT_MODEL);
  assert.ok(!q.includes('--dangerously-skip-permissions') && !q.includes('bypassPermissions'));
});

test('the status line reads the 5-hour limit from the rate-limit event', () => {
  assert.strictEqual(Claude.usageText({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.26 } } }), '26% of your 5-hour Claude limit used');
  assert.strictEqual(Claude.usageText({ status: 'rejected' }), 'Claude limit: rejected');
  assert.strictEqual(Claude.usageText(null), null);
});

test('--brain picks qwen or claude (ollama and local mean qwen) and refuses anything else', () => {
  assert.strictEqual(parseArgs(['--brain', 'claude']).brain, 'claude');
  assert.strictEqual(parseArgs(['--brain', 'Ollama']).brain, 'qwen');
  assert.ok(parseArgs(['--brain', 'gpt']).error);
  assert.strictEqual(parseArgs([]).brain, undefined);
});
