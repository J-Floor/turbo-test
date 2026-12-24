const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { exec, execFile } = require('node:child_process');
const run = (f, ...a) => new Promise((resolve) => f(...a, (error, out, err) => resolve([error?.code, error?.message.slice(0, 40), out.length, err.length, error?.killed])));
test('a child that never stops', async () => { const r = await run(exec, 'yes', { maxBuffer: 1000 }); assert.deepEqual(r, ['ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 'stdout maxBuffer length exceeded', 1000, 0, undefined]); });
test('of execFile', async () => { const r = await run(execFile, 'yes', [], { maxBuffer: 1000 }); assert.equal(r[2], 1000); });
test('stderr', async () => { const r = await run(exec, 'yes >&2', { maxBuffer: 10 }); assert.equal(r[3], 10); });
const rest = (f, ...a) => new Promise((resolve) => f(...a, (error, out) => resolve([error?.code, error?.killed, error?.signal, error?.cmd, String(error?.message), out])));
test('a timeout does not wait for what the shell started', async () => {
  const from = Date.now();
  const r = await rest(exec, 'echo one; sleep 3 & wait', { timeout: 200 });
  assert.deepEqual(r, [null, true, 'SIGTERM', 'echo one; sleep 3 & wait', 'Command failed: echo one; sleep 3 & wait\n', 'one\n']);
  assert.ok(Date.now() - from < 2000);
});
test('a signal of its own', async () => { const r = await rest(execFile, 'sleep', ['3'], { timeout: 100, killSignal: 'SIGKILL' }); assert.deepEqual(r.slice(0, 3), [null, true, 'SIGKILL']); });
test('no such file', async () => { const r = await rest(execFile, 'made-up-name', ['3']); assert.deepEqual(r, ['ENOENT', undefined, undefined, 'made-up-name 3', 'spawn made-up-name ENOENT', '']); });
test('in time', async () => { const r = await rest(exec, 'echo one', { timeout: 3000 }); assert.deepEqual(r, [undefined, undefined, undefined, undefined, 'undefined', 'one\n']); });
test('the callback comes once', async () => { let n = 0; await new Promise((resolve) => { const c = exec('yes', { maxBuffer: 10, timeout: 50 }, () => { n++; setTimeout(resolve, 200); }); }); assert.equal(n, 1); });
test('texts and encodings', async () => {
  const all = await Promise.all([rest(exec, "printf 'éééééé'", { maxBuffer: 5 }), rest(exec, 'printf abc', { maxBuffer: 1.5, timeout: null }), rest(exec, 'printf abc', { encoding: 'hex' }), rest(exec, 'printf abc', { encoding: 'made up' })]);
  assert.deepEqual(all.map((one) => one[5]), ['ééééé', 'a', '616263', Buffer.from('abc')]);
});
test('a caller that sets the encoding of a stream', async () => {
  const seen = [];
  const out = await new Promise((resolve) => { const child = exec('printf abc', { encoding: 'buffer' }, (error, out) => resolve(out)); child.stdout.setEncoding('utf8'); child.stdout.on('data', (text) => seen.push(text)); });
  assert.deepEqual([out, seen], ['abc', ['abc']]);
});
test('limits that are none', () => {
  for (const options of [{ timeout: -1 }, { timeout: 1.5 }, { maxBuffer: NaN }, { maxBuffer: -1 }]) assert.throws(() => exec('true', options, () => {}), { name: 'RangeError', code: 'ERR_OUT_OF_RANGE', message: /^The value of "(timeout|options.maxBuffer)" is out of range\. It must be / });
});
test('texts of another encoding are counted by their bytes', async () => {
  const all = await Promise.all([rest(exec, 'echo hello', { encoding: 'hex', maxBuffer: 6 }), rest(exec, 'echo hello', { encoding: 'base64', maxBuffer: 6 }), rest(exec, 'echo hello', { encoding: 'hex', maxBuffer: 5 })]);
  assert.deepEqual(all.map((one) => one[5] === undefined ? one : [one[0], one[5]]), [[undefined, '68656c6c6f0a'], [undefined, 'aGVsbG8K'], ['ERR_CHILD_PROCESS_STDIO_MAXBUFFER', '68656']]);
});
