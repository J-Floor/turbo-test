const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process'), EventEmitter = require('node:events');
const over = (child) => new Promise((done) => child.once('close', (code, signal) => done([code, signal])));
test('user and group ids', () => {
  const id = (flag) => execFileSync('id', [flag], { encoding: 'utf8' }).trim().split(' ').map(Number);
  assert.equal(process.getuid(), id('-ru')[0] ?? id('-u')[0]); assert.equal(process.geteuid(), id('-u')[0]); assert.equal(process.getegid(), id('-g')[0]); assert.equal(typeof process.getgid(), 'number');
  assert.deepEqual(process.getgroups().sort((a, b) => a - b), id('-G').sort((a, b) => a - b)); assert.equal(process.getuid.name, 'getuid');
});
test('process.kill signals another process, and 0 asks whether it lives', async () => {
  const child = spawn('sleep', ['20'], { stdio: 'ignore' }); assert.equal(process.kill(child.pid, 0), true); assert.equal(process.kill(String(child.pid), 'SIGKILL'), true); assert.deepEqual(await over(child), [null, 'SIGKILL']);
  assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH', errno: -3, syscall: 'kill', message: 'kill ESRCH' }); const other = spawn('sleep', ['20'], { stdio: 'ignore' }); process.kill(other.pid); assert.deepEqual(await over(other), [null, 'SIGTERM']);
});
test('process.kill reaches a group', async () => {
  const child = spawn('sh', ['-c', 'sleep 20 & echo $!; wait'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] }), pid = Number(await new Promise((r) => child.stdout.once('data', r))); process.kill(-child.pid, 'SIGKILL'); await over(child);
  for (let i = 0; i < 100; i++) { try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 10)); } catch (e) { assert.equal(e.code, 'ESRCH'); return; } } assert.fail('the grandchild lives');
});
test('process.kill checks its arguments', () => {
  for (const pid of ['x', undefined, {}]) assert.throws(() => process.kill(pid), { code: 'ERR_INVALID_ARG_TYPE' }); assert.throws(() => process.kill(process.pid, 'NOPE'), { code: 'ERR_UNKNOWN_SIGNAL', message: 'Unknown signal: NOPE' }); assert.throws(() => process.kill(process.pid, 'sigint'), { code: 'ERR_UNKNOWN_SIGNAL' }); assert.throws(() => process.kill(process.pid, 999), { code: 'EINVAL' }); assert.equal(process.kill(process.pid, 0), true);
});
test('a signal to itself reaches the listener', async () => { const got = new Promise((r) => process.once('SIGWINCH', (...a) => r(a))); assert.equal(process.kill(process.pid, 'SIGWINCH'), true); assert.deepEqual(await got, ['SIGWINCH', 28]); });
test('event emitter names, raw listeners and limits', () => {
  const e = new EventEmitter(), told = [], f = () => told.push('f'), symbol = Symbol('s'); e.on('newListener', (n, g) => told.push(['new', n, g === f])); e.on('removeListener', (n, g) => told.push(['gone', n, g === f]));
  e.once('a', f); e.on('b', f); e.on(symbol, f); assert.deepEqual(e.eventNames(), ['newListener', 'removeListener', 'a', 'b', symbol]); assert.notEqual(e.rawListeners('a')[0], f); assert.equal(e.rawListeners('a')[0].listener, f); assert.equal(e.rawListeners('b')[0], f);
  e.off('a', f); e.removeAllListeners('b'); assert.deepEqual(told, [['new', 'removeListener', false], ['new', 'a', true], ['new', 'b', true], ['new', symbol, true], ['gone', 'a', true], ['gone', 'b', true]]);
  assert.equal(e.getMaxListeners(), 10); assert.equal(e.setMaxListeners(3).getMaxListeners(), 3); e.removeAllListeners(); assert.deepEqual(e.eventNames(), []);
  const order = new EventEmitter(), seen = []; order.on('x', () => seen.push(2)); order.prependOnceListener('x', () => seen.push(1)); order.emit('x'); order.emit('x'); assert.deepEqual(seen, [1, 2, 2]);
  const reset = new EventEmitter(); reset.on('newListener', () => reset.removeAllListeners()); reset.on('x', f); assert.equal(reset.listenerCount('x'), 1);
  const twice = new EventEmitter(); twice.on('x', f); twice.on('x', f); twice.off('x', f); assert.equal(twice.listenerCount('x'), 1);
});
