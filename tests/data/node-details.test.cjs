const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');

const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const thrown = (run) => { try { run(); } catch (error) { return error; } throw new Error('nothing was thrown'); };

test('a timer is cleared as what it is', async () => {
  const ran = [];
  clearTimeout(setImmediate(() => ran.push('immediate')));
  clearInterval(setImmediate(() => ran.push('immediate')));
  clearImmediate(setTimeout(() => ran.push('timeout'), 1));
  clearInterval(setTimeout(() => ran.push('never'), 1));
  clearImmediate(Number(setTimeout(() => ran.push('timeout'), 1)));
  clearTimeout(Number(setTimeout(() => ran.push('never'), 1)));
  clearImmediate(setImmediate(() => ran.push('never')));
  for (const nothing of [undefined, null, 'x', {}]) for (const clear of [clearTimeout, clearInterval, clearImmediate]) clear(nothing);
  await later(20);
  assert.deepEqual(ran.sort(), ['immediate', 'immediate', 'timeout', 'timeout']);
});
test('a timer or job needs a function', () => {
  for (const start of [setTimeout, setInterval, setImmediate, queueMicrotask, process.nextTick]) {
    for (const [value, shown] of [[undefined, 'undefined'], [null, 'null'], ['x', "type string ('x')"], [{}, 'an instance of Object']]) {
      const { name, code, message } = thrown(() => start(value));
      assert.deepEqual([name, code, message], ['TypeError', 'ERR_INVALID_ARG_TYPE', `The "callback" argument must be of type function. Received ${shown}`]);
    }
  }
});
test('a child that did not start has the error as its exit code', async () => {
  const child = spawn(join(__dirname, 'no-such-program'));
  assert.deepEqual([child.pid, child.exitCode], [undefined, null]);
  const [error] = await once(child, 'error');
  assert.deepEqual([error.code, child.exitCode, child.signalCode], ['ENOENT', error.errno, null]);
});
test('a child has sockets where its stdio is piped', { skip: process.platform !== 'linux' }, async () => {
  for (const fd of [0, 1, 2]) {
    const link = spawnSync('readlink', [`/proc/self/fd/${fd}`], { encoding: 'utf8' }).stdout;
    const later = spawn('sh', ['-c', `readlink /proc/self/fd/${fd} >&3`], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    assert.match(link, /^socket:/);
    assert.match(String((await once(later.stdio[3], 'data'))[0]), /^socket:/);
  }
});
test('a child can write to its stdin', { skip: process.platform !== 'linux' }, async () => {
  const { status, signal, stdout } = spawnSync('sh', ['-c', 'sleep 0.2; echo x >&0; echo $?; cat; echo $?'], { input: 'data\n', encoding: 'utf8' });
  assert.deepEqual([status, signal, stdout], [0, null, '0\ndata\n0\n']);
  // and the loop waits all the same for the child to read
  const child = spawn('sh', ['-c', 'echo x >&0; sleep 1']);
  child.stdin.on('error', () => {});
  child.stdin.write(Buffer.alloc(8 << 20));
  await later(100);
  const before = process.cpuUsage();
  await once(child, 'close');
  const { user, system } = process.cpuUsage(before);
  assert.ok(user + system < 400_000, `${user + system}`);
});
test('spawnSync keeps the read that is more than maxBuffer', () => {
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write("x".repeat(5000)); setTimeout(() => {}, 5000)'], { maxBuffer: 100 });
  assert.deepEqual([child.status, child.signal, child.stdout.length, child.error.code], [null, 'SIGTERM', 5000, 'ENOBUFS']);
  const both = (maxBuffer) => spawnSync('sh', ['-c', 'printf 1234; printf 56 >&2'], { maxBuffer }).error?.code;
  assert.deepEqual([both(0), both(5), both(6)], [undefined, 'ENOBUFS', undefined]);
});
test('what a package does not export', () => {
  const file = (name) => join(__dirname, 'node_modules', name, 'package.json');
  const refused = (spec, code, message) => {
    for (const run of [require, require.resolve]) {
      const error = thrown(() => run(spec));
      assert.deepEqual([error.code, error.message, error.requireStack], [code, message, undefined]);
    }
  };
  const missing = (path) => `Package subpath '${path}' is not defined by "exports" in ${file('small')}`;
  refused('small/hidden', 'ERR_PACKAGE_PATH_NOT_EXPORTED', missing('./hidden'));
  refused('small/package.json', 'ERR_PACKAGE_PATH_NOT_EXPORTED', missing('./package.json'));
  refused('wrong', 'ERR_INVALID_PACKAGE_TARGET', `Invalid "exports" main target "index.js" defined in the package config ${file('wrong')}; targets must start with "./"`);
  const unknown = thrown(() => require('node:nope'));
  assert.deepEqual([unknown.code, unknown.message], ['ERR_UNKNOWN_BUILTIN_MODULE', 'No such built-in module: node:nope']);
  assert.equal(thrown(() => require.resolve('node:nope')).code, 'MODULE_NOT_FOUND');
  assert.equal(thrown(() => require('small2')).code, 'MODULE_NOT_FOUND');
});
test('a required file has its own packages', () => {
  const inner = require('node:module').createRequire(join(__dirname, 'inner', 'file.js'));
  assert.equal(thrown(() => inner('only/hidden')).code, 'ERR_PACKAGE_PATH_NOT_EXPORTED');
  assert.equal(thrown(() => inner.resolve('only/hidden')).code, 'ERR_PACKAGE_PATH_NOT_EXPORTED');
});
