const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { once } = require('node:events');
const { performance, PerformanceObserver, ...perfHooks } = require('node:perf_hooks');
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'small-names-'));
const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };

test('fs.watchFile tells a change with both statuses, and unwatchFile ends it', async () => {
  const file = path.join(folder(), 'watched');
  fs.writeFileSync(file, 'one');
  const seen = [], more = [];
  const listener = (now, before) => seen.push([now.size, before.size, now instanceof fs.Stats, now.isFile()]);
  const watcher = fs.watchFile(file, { interval: 5 }, listener);
  assert.equal(fs.watchFile(file, { interval: 5 }, (now) => more.push(now.size)), watcher);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(seen, []);
  fs.writeFileSync(file, 'three');
  await once(watcher, 'change');
  assert.deepEqual(seen, [[5, 3, true, true]]);
  fs.unwatchFile(file, listener);
  fs.writeFileSync(file, 'sevens!');
  await once(watcher, 'change');
  assert.deepEqual([seen.length, more], [1, [5, 7]]);
  const stop = once(watcher, 'stop');
  fs.unwatchFile(file);
  await stop;
  fs.writeFileSync(file, '');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(more, [5, 7]);
});

test('fs.watchFile gives zeros for a file that is not there', async () => {
  const file = path.join(folder(), 'later'), seen = [];
  const watcher = fs.watchFile(file, { interval: 5, bigint: true }, (now, before) => seen.push([now.size, before.size, now.mtimeNs > 0n]));
  await once(watcher, 'change');
  assert.deepEqual(seen, [[0n, 0n, false]]);
  // whole at once: the watcher never sees it empty
  fs.writeFileSync(file + '.new', 'here'); fs.renameSync(file + '.new', file);
  await once(watcher, 'change');
  fs.rmSync(file);
  await once(watcher, 'change');
  assert.deepEqual(seen.slice(1), [[4n, 0n, true], [0n, 4n, false]]);
  fs.unwatchFile(file);
  assert.throws(() => fs.watchFile(file), code('ERR_INVALID_ARG_TYPE'));
  assert.throws(() => fs.watchFile(file, { interval: -1 }, () => {}), code('ERR_OUT_OF_RANGE'));
  assert.throws(() => fs.watchFile(1, () => {}), code('ERR_INVALID_ARG_TYPE'));
  assert.equal(fs.unwatchFile(path.join(folder(), 'never')), undefined);
});

test('fs.promises.watch gives the events until its signal aborts', async () => {
  const dir = folder(), controller = new AbortController();
  const events = fs.promises.watch(dir, { signal: controller.signal });
  const first = events.next();
  await new Promise((resolve) => setTimeout(resolve, 50));
  fs.writeFileSync(path.join(dir, 'new'), '');
  assert.deepEqual({ ...(await first).value }, { eventType: 'rename', filename: 'new' });
  controller.abort();
  await assert.rejects(async () => { for await (const event of events) void event; }, { name: 'AbortError' });
});

test('CustomEvent carries its detail', () => {
  const target = new EventTarget(), detail = { a: 1 }, seen = [];
  target.addEventListener('made', (event) => seen.push(event.detail));
  const event = new CustomEvent('made', { detail, cancelable: true });
  target.dispatchEvent(event);
  assert.equal(seen[0], detail);
  assert.ok(event instanceof Event && event.cancelable && event.type === 'made');
  assert.equal(new CustomEvent('plain').detail, null);
  assert.equal(String(event), '[object CustomEvent]');
  assert.throws(() => new CustomEvent(), code('ERR_MISSING_ARGS'));
});

test('os.getPriority and setPriority', () => {
  const now = os.getPriority();
  assert.equal(os.getPriority(process.pid), now);
  assert.equal(os.setPriority(now), undefined);
  assert.equal(os.setPriority(0, now), undefined);
  assert.throws(() => os.getPriority(999999999), (error) => {
    const { name, message, info, errno, syscall } = error;
    assert.deepEqual({ name, message, info: { ...info }, errno, syscall }, {
      name: 'SystemError', message: 'A system error occurred: uv_os_getpriority returned ESRCH (no such process)',
      info: { errno: -3, code: 'ESRCH', message: 'no such process', syscall: 'uv_os_getpriority' }, errno: -3, syscall: 'uv_os_getpriority',
    });
    return code('ERR_SYSTEM_ERROR')(error);
  });
  assert.throws(() => os.setPriority(0, 20), code('ERR_OUT_OF_RANGE'));
  assert.throws(() => os.setPriority(0, 1.5), code('ERR_OUT_OF_RANGE'));
  assert.throws(() => os.getPriority('1'), code('ERR_INVALID_ARG_TYPE'));
});

test('punycode', () => {
  const punycode = require('node:punycode');
  assert.equal(require('punycode'), punycode);
  const pairs = [['ma\u00f1ana', 'maana-pta'], ['b\u00fccher', 'bcher-kva'], ['\u2603-\u2318', '--dqo34k'], ['\u4ed6\u4eec\u4e3a\u4ec0\u4e48\u4e0d\u8bf4\u4e2d\u6587', 'ihqwcrb4cv8a8dqg056pqjye'], ['\ud83d\udca9', 'ls8h'], ['3\u5e74B\u7d44\u91d1\u516b\u5148\u751f', '3B-ww4c5e180e575a65lsy2b'], ['plain', 'plain-'], ['', '']];
  for (const [text, coded] of pairs) { assert.equal(punycode.encode(text), coded); assert.equal(punycode.decode(coded), text); }
  assert.equal(punycode.toASCII('jos\u00e9@ma\u00f1ana\u3002example.com'), 'jos\u00e9@xn--maana-pta.example.com');
  assert.equal(punycode.toUnicode('a@xn--maana-pta.example.com'), 'a@ma\u00f1ana.example.com');
  assert.deepEqual(punycode.ucs2.decode('a\ud83d\udca9\ud83d'), [97, 0x1f4a9, 0xd83d]);
  assert.equal(punycode.ucs2.encode([97, 0x1f4a9]), 'a\ud83d\udca9');
  assert.equal(punycode.version, '2.1.0');
  assert.throws(() => punycode.decode('\u00e9-a'), { name: 'RangeError', message: 'Illegal input >= 0x80 (not a basic code point)' });
  assert.throws(() => punycode.decode('a-!'), { message: 'Invalid input' });
  assert.throws(() => punycode.decode('99999999'), { message: 'Overflow: input needs wider integers to process' });
  assert.ok(require('node:module').builtinModules.includes('punycode'));
});

test('stream/consumers bytes', async () => {
  const { bytes } = require('node:stream/consumers'), { Readable } = require('node:stream');
  const value = await bytes(Readable.from([Buffer.from('ab'), Buffer.from('c')]));
  assert.equal(Object.getPrototypeOf(value), Uint8Array.prototype);
  assert.deepEqual([...value], [97, 98, 99]);
});

test('the classes of the performance timeline are globals', () => {
  for (const name of ['Performance', 'PerformanceEntry', 'PerformanceMark', 'PerformanceMeasure', 'PerformanceObserver', 'PerformanceObserverEntryList', 'PerformanceResourceTiming']) assert.equal(globalThis[name], perfHooks[name] ?? PerformanceObserver, name);
  assert.ok(performance instanceof Performance && performance instanceof EventTarget);
  assert.equal(Object.prototype.toString.call(performance), '[object Performance]');
  const mark = new PerformanceMark('own', { startTime: 3, detail: { a: 1 } });
  assert.deepEqual([mark.name, mark.entryType, mark.startTime, mark.duration, mark.detail], ['own', 'mark', 3, 0, { a: 1 }]);
  assert.deepEqual(performance.getEntriesByName('own'), []);
  assert.ok(performance.mark('kept') instanceof PerformanceMark);
  assert.ok(performance.measure('span', 'kept') instanceof PerformanceMeasure);
  for (const Type of [Performance, PerformanceEntry, PerformanceMeasure, PerformanceResourceTiming]) assert.throws(() => new Type('a'), code('ERR_ILLEGAL_CONSTRUCTOR'));
  assert.throws(() => new PerformanceMark(), code('ERR_MISSING_ARGS'));
});

test('performance.eventLoopUtilization tells waiting from work', async () => {
  // a loop that has not turned yet has no figures
  await new Promise((resolve) => setTimeout(resolve, 5));
  const start = performance.eventLoopUtilization();
  await new Promise((resolve) => setTimeout(resolve, 200));
  const waited = performance.eventLoopUtilization(start);
  assert.ok(waited.idle > 100 && waited.utilization < 0.5, JSON.stringify(waited));
  const busy = performance.eventLoopUtilization();
  for (const end = Date.now() + 100; Date.now() < end;);
  const now = performance.eventLoopUtilization(), worked = performance.eventLoopUtilization(now, busy);
  assert.ok(worked.active > 90 && worked.utilization > 0.9, JSON.stringify(worked));
  assert.equal(perfHooks.eventLoopUtilization, performance.eventLoopUtilization);
});

test('performance.timerify', async () => {
  const entries = [], observer = new PerformanceObserver((list) => entries.push(...list.getEntries()));
  observer.observe({ entryTypes: ['function'] });
  const add = performance.timerify(function add(a, b) { return a + b; });
  assert.deepEqual([add.name, add.length, add(1, 2)], ['timerified add', 2, 3]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  observer.disconnect();
  assert.deepEqual(entries.map((entry) => [entry.name, entry.entryType, entry[0], entry[1], [...entry.detail]]), [['add', 'function', 1, 2, [1, 2]]]);
  assert.ok(new (performance.timerify(class Made {}))().constructor.name === 'Made');
  assert.throws(() => performance.timerify(1), code('ERR_INVALID_ARG_TYPE'));
});

test('process: execve checks its arguments, and the figures of this process', () => {
  assert.throws(() => process.execve(), code('ERR_INVALID_ARG_TYPE'));
  assert.throws(() => process.execve('/bin/true', 'a'), code('ERR_INVALID_ARG_TYPE'));
  assert.throws(() => process.execve('/bin/true', ['a\0']), code('ERR_INVALID_ARG_VALUE'));
  assert.throws(() => process.execve('/bin/true', [], { a: 1 }), code('ERR_INVALID_ARG_VALUE'));
  assert.throws(() => process.execve('/bin/true', [], null), code('ERR_INVALID_ARG_TYPE'));
  assert.ok(process.availableMemory() > 0 && process.constrainedMemory() >= 0);
  const before = process.threadCpuUsage();
  for (const end = Date.now() + 30; Date.now() < end;);
  assert.ok(process.threadCpuUsage(before).user + process.threadCpuUsage(before).system > 5000);
  assert.throws(() => process.threadCpuUsage(1), code('ERR_INVALID_ARG_TYPE'));
  const calls = [];
  process.ref({ ref() { calls.push('ref'); } }); process.unref({ [Symbol.for('nodejs.unref')]() { calls.push('unref'); } }); process.ref({});
  assert.deepEqual(calls, ['ref', 'unref']);
});

test('process.loadEnvFile keeps what is set', () => {
  const file = path.join(folder(), '.env');
  fs.writeFileSync(file, 'SMALL_NAMES_SET=file\nSMALL_NAMES_NEW="a b"\n');
  process.env.SMALL_NAMES_SET = 'own';
  process.loadEnvFile(file);
  assert.deepEqual([process.env.SMALL_NAMES_SET, process.env.SMALL_NAMES_NEW], ['own', 'a b']);
  delete process.env.SMALL_NAMES_SET; delete process.env.SMALL_NAMES_NEW;
  assert.throws(() => process.loadEnvFile(file + '.none'), code('ENOENT'));
});

test('crypto.randomFill fills the asked part', async () => {
  const { randomFill } = require('node:crypto');
  const buffer = Buffer.alloc(40);
  const filled = await new Promise((resolve, reject) => randomFill(buffer, 8, 32, (error, value) => (error ? reject(error) : resolve(value))));
  assert.equal(filled, buffer);
  assert.ok(buffer.subarray(0, 8).every((byte) => byte === 0) && buffer.subarray(8).some((byte) => byte !== 0));
  assert.throws(() => randomFill(buffer), code('ERR_INVALID_ARG_TYPE'));
});
