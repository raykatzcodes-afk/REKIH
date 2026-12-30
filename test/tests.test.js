'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTests, parseTrx, filterFor } = require('../src/tests');
const CsTests = require('../src/renderer/cstests');

const TRX = `<?xml version="1.0"?><TestRun><Results>
<UnitTestResult testId="1" testName="App.SlotTests.Adds" duration="00:00:01.2500000" outcome="Passed" />
<UnitTestResult testId="2" testName="App.SlotTests.Fits(n: 3, s: &quot;a&quot;)" duration="00:00:00.0040000" outcome="Failed"><Output><StdOut>got here</StdOut><ErrorInfo><Message>Assert.Equal() Failure&#xD;
Expected: List&lt;int&gt;</Message><StackTrace>   at Xunit.Assert.Equal()
   at App.SlotTests.Fits(Int32 n) in C:\\p\\My Tests\\SlotTests.cs:line 14</StackTrace></ErrorInfo></Output></UnitTestResult>
<UnitTestResult testId="3" testName="App.SlotTests.Later" outcome="NotExecuted"><Output><ErrorInfo><Message>not yet</Message></ErrorInfo></Output></UnitTestResult>
</Results><TestDefinitions>
<UnitTest name="a" id="1"><TestMethod codeBase="x" className="App.SlotTests" name="Adds" /></UnitTest>
<UnitTest name="b" id="2"><TestMethod codeBase="x" className="App.SlotTests" name="Fits(n: 3)" /></UnitTest>
</TestDefinitions></TestRun>`;

test('test results: outcome, message, and the line of the check that failed', () => {
  const [a, b, c] = parseTrx(TRX);
  assert.deepEqual([a.method, a.outcome, a.ms, a.file], ['App.SlotTests.Adds', 'passed', 1250, null]);
  assert.equal(b.name, 'App.SlotTests.Fits(n: 3, s: "a")');
  assert.equal(b.method, 'App.SlotTests.Fits');
  assert.equal(b.outcome, 'failed');
  assert.match(b.message, /Failure\s+Expected: List<int>/);
  assert.deepEqual([b.file, b.line, b.output], ['C:\\p\\My Tests\\SlotTests.cs', 14, 'got here']);
  assert.deepEqual([c.outcome, c.message], ['skipped', 'not yet']);
});

test('which tests to run', () => {
  assert.equal(filterFor({ method: 'A.B.Adds' }), 'FullyQualifiedName=A.B.Adds');
  assert.equal(filterFor({ classes: ['A.B', 'A.C+D'] }), 'FullyQualifiedName~A.B.|FullyQualifiedName~A.C+D.');
});

test('finds the tests of a file, and the one at the cursor', () => {
  const text = ['namespace App;', 'public class SlotTests', '{', '    [Fact]', '    public void Adds()', '    {', '    }', '    void Help() { }', '    [Theory]', '    [InlineData(1)]', '    public void Fits(int n) { }', '}'].join('\r\n');
  const m = (name, line, at, endLine) => ({ name, kind: 'method', line, endLine, at: { line: at }, kids: [] });
  const symbols = [{ name: 'App', kind: 'namespace', line: 1, kids: [{ name: 'SlotTests', kind: 'class', line: 2, kids: [m('Adds()', 4, 5, 7), m('Help()', 8, 8, 8), m('Fits(int n)', 9, 11, 11)] }] }];
  const tests = CsTests.find(symbols, text);
  assert.deepEqual(tests.map((t) => t.method), ['App.SlotTests.Adds', 'App.SlotTests.Fits']);
  assert.deepEqual(CsTests.pick(tests, 6), { method: 'App.SlotTests.Adds', title: 'Adds' });
  assert.deepEqual(CsTests.pick(tests, 8), { classes: ['App.SlotTests'] }); // not in a test: the file's
  assert.deepEqual(CsTests.pick(tests, false), { classes: ['App.SlotTests'] });
});

test('says so without a project', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-t-'));
  try { assert.match((await createTests().run(path.join(dir, 'A.cs'), { method: 'A.B' })).error, /No \.csproj/); } finally { fs.rmSync(dir, { recursive: true }); }
});
