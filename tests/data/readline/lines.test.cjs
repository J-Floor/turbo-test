const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const readline = require('node:readline'), promises = require('node:readline/promises');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { PassThrough, Readable } = require('node:stream'), { spawn } = require('node:child_process'), { promisify } = require('node:util');
const turn = () => new Promise((r) => setImmediate(r));
// Node 26's read() gives one chunk, older versions all of them
const drained = (stream) => { let text = ''; for (let c; (c = stream.read()) !== null;) text += c; return text; };
const closed = (e) => new Promise((r) => e.once('close', r));
test('lines, over chunks of any cut', async () => {
  const input = new PassThrough(), rl = readline.createInterface({ input }), lines = []; rl.on('line', (l) => lines.push(l));
  input.write('x\r'); input.write('\ny\r\rz\u2028'); input.write(Buffer.from([0xc3])); input.write(Buffer.from([0xa9, 0x0a])); input.end('rest'); await closed(rl);
  assert.deepEqual(lines, ['x', 'y', '', 'z', 'é', 'rest']); assert.equal(rl.closed, true);
});
test('a line the input wrote ends before the interface closes, and close is reported once', async () => {
  const input = new PassThrough(), rl = readline.createInterface({ input }), seen = [];
  for (const name of ['line', 'pause', 'close', 'resume']) rl.on(name, (l) => seen.push(name + (l ?? '')));
  input.write('a\n'); await turn(); rl.pause(); rl.pause(); rl.resume(); rl.close(); rl.close(); input.write('b\n'); await turn();
  assert.deepEqual(seen, ['linea', 'pause', 'resume', 'pause', 'close']); assert.equal(input.listenerCount('data'), 0);
});
test('the async iterator', async () => {
  const input = new PassThrough(), rl = readline.createInterface({ input, crlfDelay: Infinity }), lines = [];
  setImmediate(() => input.end('one\ntwo\nthree')); for await (const line of rl) lines.push(line); assert.deepEqual(lines, ['one', 'two', 'three']);
  const more = new PassThrough(), second = readline.createInterface(more); setImmediate(() => more.write('p\nq\n')); for await (const line of second) { assert.equal(line, 'p'); break; } assert.ok(!second.closed); second.close();
});
test('an input that fails', async () => {
  const input = new PassThrough(), rl = readline.createInterface({ input }), next = rl[Symbol.asyncIterator]().next(); input.destroy(new Error('bad')); await assert.rejects(next, { message: 'bad' });
});
test('questions', async () => {
  const input = new PassThrough(), output = new PassThrough(), rl = readline.createInterface({ input, output, prompt: '$ ' }), lines = []; rl.on('line', (l) => lines.push(l));
  const answer = new Promise((r) => rl.question('name? ', r)); input.write('ann\nother\n'); assert.equal(await answer, 'ann'); assert.deepEqual(lines, ['other']);
  rl.prompt(); assert.equal(rl.getPrompt(), '$ '); const again = promisify(rl.question).call(rl, 'age? '); input.write('7\n'); assert.equal(await again, '7'); assert.equal(drained(output), 'name? $ age? '); rl.close();
  assert.throws(() => rl.question('x', () => {}), { code: 'ERR_USE_AFTER_CLOSE' }); assert.throws(() => rl.pause(), { code: 'ERR_USE_AFTER_CLOSE', message: 'readline was closed' });
});
test('questions with promises and signals', async () => {
  const input = new PassThrough(), rl = promises.createInterface({ input }), stop = new AbortController(); assert.ok(rl instanceof promises.Interface);
  const first = rl.question('a? '); input.write('yes\n'); assert.equal(await first, 'yes');
  const second = rl.question('b? ', { signal: stop.signal }); stop.abort(); await assert.rejects(second, { name: 'AbortError', code: 'ABORT_ERR' });
  const line = new Promise((r) => rl.once('line', r)); input.write('free\n'); assert.equal(await line, 'free');
  const end = new AbortController(), other = readline.createInterface({ input: new PassThrough(), signal: end.signal }), over = closed(other); end.abort(); await over;
});
test("a child's output, line by line", async () => {
  const child = spawn(process.execPath, ['-e', 'console.log("a"); console.log("b")'], { stdio: ['ignore', 'pipe', 'inherit'] }), lines = [];
  for await (const line of readline.createInterface({ input: child.stdout })) lines.push(line); assert.deepEqual(lines, ['a', 'b']);
});
test('cursor sequences', () => {
  const out = []; const stream = { write(text, callback) { out.push(text); callback?.(); return true; } };
  assert.ok(readline.clearLine(stream, -1) && readline.clearLine(stream, 1) && readline.clearLine(stream, 0) && readline.cursorTo(stream, 1) && readline.cursorTo(stream, 1, 2) && readline.moveCursor(stream, -1, 2) && readline.moveCursor(stream, 0, 0) && readline.clearScreenDown(stream));
  assert.deepEqual(out, ['\x1b[1K', '\x1b[0K', '\x1b[2K', '\x1b[2G', '\x1b[3;2H', '\x1b[1D\x1b[2B', '\x1b[0J']); assert.throws(() => readline.cursorTo(stream, NaN), { code: 'ERR_INVALID_ARG_VALUE' });
});
test('streams and lines of a FileHandle', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'handle-')), file = path.join(dir, 'a'); await fs.writeFile(file, '0123456789');
  const read = await fs.open(file, 'r'); let over = false; read.on('close', () => { over = true; }); const chunks = []; for await (const c of read.createReadStream({ start: 2, end: 4 })) chunks.push(c);
  assert.equal(Buffer.concat(chunks).toString(), '234'); await turn(); await turn(); assert.equal(over, true); assert.equal(read.fd, -1);
  const write = await fs.open(file, 'w'), stream = write.createWriteStream(); stream.end('one\r\ntwo\n'); await closed(stream); assert.equal(write.fd, -1);
  const lines = await fs.open(file, 'r'), got = []; for await (const line of lines.readLines()) got.push(line); assert.deepEqual(got, ['one', 'two']);
  const kept = await fs.open(file, 'r'); for await (const c of kept.createReadStream({ autoClose: false, encoding: 'utf8' })) assert.equal(c, 'one\r\ntwo\n'); assert.notEqual(kept.fd, -1); await kept.close(); await fs.rm(dir, { recursive: true });
});
test('closing a FileHandle waits for its stream, and never lets it write elsewhere', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'late-')), a = path.join(dir, 'a'), b = path.join(dir, 'b'), handle = await fs.open(a, 'w'), stream = handle.createWriteStream(); stream.write('hello');
  const closing = handle.close(), other = await fs.open(b, 'w'); await closing; await turn(); await turn(); await other.close(); assert.equal(await fs.readFile(a, 'utf8'), 'hello'); assert.equal(await fs.readFile(b, 'utf8'), ''); assert.equal(handle.fd, -1); await handle.close(); await fs.rm(dir, { recursive: true });
});
test('a long line in many chunks takes linear time', async () => {
  const input = new PassThrough(), rl = readline.createInterface({ input }), piece = 'x'.repeat(1024); let length = 0; rl.on('line', (l) => { length = l.length; });
  for (let i = 0; i < 32768; i++) if (!input.write(piece)) await new Promise((r) => input.once('drain', r)); input.end('\n'); await closed(rl); assert.equal(length, 32768 * 1024);
});
test('a signal ends a file stream', async () => {
  const real = require('node:fs'), dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stop-')), file = path.join(dir, 'a');
  for (const make of [() => real.createWriteStream(file, { signal: stop.signal }), () => real.createReadStream(file, { signal: stop.signal })]) { var stop = new AbortController(); const stream = make(), failed = new Promise((r) => stream.once('error', r)); stream.once('open', () => stop.abort()); assert.equal((await failed).name, 'AbortError'); }
  await fs.rm(dir, { recursive: true });
});
test('lines nobody takes hold the input back', async () => {
  let reads = 0; const input = new Readable({ read() { reads++; this.push(reads > 3000 ? null : 'x\n'.repeat(100)); } }), rl = readline.createInterface({ input }), lines = rl[Symbol.asyncIterator](); await lines.next(); for (let i = 0; i < 50; i++) await turn();
  assert.ok(reads < 500, String(reads)); let count = 1; for await (const line of lines) count += line === 'x' ? 1 : 0; assert.equal(count, 300000);
});
test('an invalid completer', () => { assert.throws(() => readline.createInterface({ input: new PassThrough(), completer: 'x' }), { code: 'ERR_INVALID_ARG_VALUE' }); });
