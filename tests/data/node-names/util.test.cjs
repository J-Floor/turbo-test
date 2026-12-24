const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const util = require('node:util');
const fails = (run) => { try { run(); } catch (error) { return [error.name, error.code, error.message]; } return 'nothing thrown'; };
const rest = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('MIMEType parses, changes and prints a type', () => {
  const type = new util.MIMEType(' Text/HTML ; Charset="a\\"b" ;x=1;x=2;bad;=3; y = 4');
  assert.strictEqual(String(type), 'text/html;charset="a\\"b";x=1');
  assert.deepStrictEqual([type.type, type.subtype, type.essence, type.params.get('CHARSET'), type.params.get('none')], ['text', 'html', 'text/html', 'a"b', null]);
  type.type = 'APPLICATION';
  type.subtype = 'json';
  type.params.set('q', '');
  type.params.delete('x');
  assert.strictEqual(JSON.stringify({ type }), '{"type":"application/json;charset=\\"a\\\\\\"b\\";q=\\"\\""}');
  assert.deepStrictEqual([...type.params], [['charset', 'a"b'], ['q', '']]);
  assert.deepStrictEqual(fails(() => new util.MIMEType('text')), ['TypeError', 'ERR_INVALID_MIME_SYNTAX', 'The MIME syntax for a type in "text" is invalid']);
  assert.deepStrictEqual(fails(() => new util.MIMEParams().set('a b', 'c')), ['TypeError', 'ERR_INVALID_MIME_SYNTAX', 'The MIME syntax for a parameter name in "a b" is invalid at 1']);
});

test('system errors have a name and a text', () => {
  const { errno } = require('node:os').constants;
  assert.strictEqual(util.getSystemErrorName(-errno.EADDRINUSE), 'EADDRINUSE');
  assert.strictEqual(util.getSystemErrorMessage(-errno.ENOENT), 'no such file or directory');
  assert.deepStrictEqual(util.getSystemErrorMap().get(-errno.EPIPE), ['EPIPE', 'broken pipe']);
  assert.strictEqual(util.getSystemErrorName(-9999), 'Unknown system error -9999');
  assert.deepStrictEqual(fails(() => util.getSystemErrorName(1)), ['RangeError', 'ERR_OUT_OF_RANGE', 'The value of "err" is out of range. It must be a negative integer. Received 1']);
  assert.strictEqual(fails(() => util.getSystemErrorMessage('x'))[1], 'ERR_INVALID_ARG_TYPE');
});

test('diff gives the shortest edit', () => {
  assert.deepStrictEqual(util.diff('12345678', '!!12!!4567'), [
    [-1, '!'], [-1, '!'], [0, '1'], [0, '2'], [1, '3'], [-1, '!'], [-1, '!'], [0, '4'], [0, '5'], [0, '6'], [0, '7'], [1, '8']]);
  assert.deepStrictEqual(util.diff(['a', 'b'], ['b', 'c']), [[1, 'a'], [0, 'b'], [-1, 'c']]);
  assert.deepStrictEqual(util.diff('same', 'same'), []);
  assert.deepStrictEqual(fails(() => util.diff(['a', 1], 'x')), ['TypeError', 'ERR_INVALID_ARG_TYPE', 'The "actual[1]" argument must be of type string. Received type number (1)']);
});

test('getCallSites names the callers', () => {
  function inner() { return util.getCallSites(2); }
  function outer() { return inner(); }
  const sites = outer();
  assert.deepStrictEqual(sites.map((site) => site.functionName), ['inner', 'outer']);
  assert.ok(sites[0].scriptName.endsWith(__filename.split('/').pop()));
  assert.ok(sites[1].lineNumber > sites[0].lineNumber);
  assert.strictEqual(sites[0].column, sites[0].columnNumber);
  assert.ok(new Error('after').stack.includes('\n    at '));
  assert.strictEqual(fails(() => util.getCallSites(0))[1], 'ERR_OUT_OF_RANGE');
  assert.strictEqual(fails(() => util.getCallSites('a'))[1], 'ERR_INVALID_ARG_TYPE');
  assert.strictEqual(fails(() => util.getCallSites(1, { sourceMap: 1 }))[1], 'ERR_INVALID_ARG_TYPE');
});

test('the exit code of a signal, and a promise nobody waits for', async () => {
  assert.strictEqual(util.convertProcessSignalToExitCode('SIGTERM'), 143);
  assert.strictEqual(fails(() => util.convertProcessSignalToExitCode('SIGNONE'))[1], 'ERR_INVALID_ARG_VALUE');
  util.markPromiseAsHandled(Promise.reject(new Error('left alone')));
  assert.strictEqual(fails(() => util.markPromiseAsHandled({}))[1], 'ERR_INVALID_ARG_TYPE');
  await rest(5);
});

test('debounce answers the calls of a pause with one', async () => {
  const seen = [];
  const slow = util.debounce(function named(a, b) { seen.push([a, b]); return a + b; }, 20);
  assert.deepStrictEqual([slow.name, slow.length, slow.pending, slow.pendingCount], ['named', 2, null, 0]);
  const first = slow(1, 1), second = slow(2, 2);
  assert.deepStrictEqual([slow.pendingCount, slow.pending === second], [2, true]);
  assert.deepStrictEqual(await Promise.all([first, second]), [4, 4]);
  assert.deepStrictEqual(seen, [[2, 2]]);
  const flushed = slow(3, 3);
  slow.flush();
  assert.strictEqual(await flushed, 6);
  const dropped = slow(4, 4);
  slow.cancel('why');
  await assert.rejects(dropped, (error) => error.name === 'AbortError' && error.cause === 'why');
  const leading = util.debounce((value) => value, 10, { leading: true, rejectOnCancel: true });
  assert.strictEqual(await leading('now'), 'now');
  const older = leading('older'), newer = leading('newer');
  await assert.rejects(older, { name: 'AbortError', message: 'The debounced call was superseded' });
  assert.strictEqual(await newer, 'newer');
  const controller = new AbortController(), stopped = util.debounce(() => {}, 10, { signal: controller.signal });
  const waiting = stopped();
  controller.abort();
  await assert.rejects(waiting, { code: 'ABORT_ERR' });
  await assert.rejects(stopped(), { code: 'ABORT_ERR' });
  assert.strictEqual(fails(() => util.debounce(1, 1))[2], 'The "fn" argument must be of type function. Received type number (1)');
  assert.strictEqual(fails(() => util.debounce(() => {}, -1))[1], 'ERR_OUT_OF_RANGE');
});

test('throttle lets so many calls through in an interval', async () => {
  const starts = [], began = Date.now();
  const few = util.throttle((value) => { starts.push(Date.now() - began); return value; }, 2, 40);
  assert.strictEqual(few.hasImmediateCapacity(), true);
  const calls = [few('a'), few('b'), few('c')];
  assert.deepStrictEqual([few.pendingCount, few.activeCount, few.hasImmediateCapacity()], [1, 2, false]);
  assert.deepStrictEqual(await Promise.all(calls), ['a', 'b', 'c']);
  assert.ok(starts[1] < 30 && starts[2] >= 35, String(starts));
  const one = util.throttle(() => rest(5), 10, 0, { concurrency: 1, maxPending: 1 });
  const running = one(), next = one();
  await assert.rejects(one(), { code: 'ERR_THROTTLED', message: 'The call was dropped by the throttled function' });
  await Promise.all([running, next]);
  const strict = util.throttle((value) => value, 1, 1000, { strict: true, overflow: 'drop' });
  assert.strictEqual(await strict(1), 1);
  await assert.rejects(strict(2), { code: 'ERR_THROTTLED' });
  strict.cancel();
  assert.strictEqual(await strict(3), 3);
  assert.strictEqual(fails(() => util.throttle(() => {}, 1, 1, { overflow: 'x' }))[1], 'ERR_INVALID_ARG_VALUE');
});
