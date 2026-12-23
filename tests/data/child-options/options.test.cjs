const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');

// The same child by spawn and by spawnSync: what it writes.
async function both(file, args, options) {
  const result = spawnSync(file, args, { ...options, encoding: 'utf8' });
  if (result.error) throw result.error;
  const child = spawn(file, args, options);
  let text = '';
  child.stdout.setEncoding('utf8').on('data', (part) => { text += part; });
  await new Promise((resolve) => child.on('close', resolve));
  assert.strictEqual(text, result.stdout);
  return text;
}

test('argv0 is the name the child sees', async () => {
  const shown = ['-c', 'echo "$0"; tr "\\0" "|" < /proc/$$/cmdline'];
  assert.strictEqual(await both('/bin/sh', shown, { argv0: 'mine' }), `mine\nmine|${shown.join('|')}|`);
  assert.strictEqual(await both('echo $0', [], { argv0: 'mine', shell: true }), 'mine\n');
  assert.strictEqual((await both('/bin/sh', shown, { argv0: '' })).startsWith('\n|-c|'), true);
  const child = spawn('/bin/true', ['a'], { argv0: 'mine' });
  assert.deepStrictEqual([child.spawnfile, child.spawnargs], ['/bin/true', ['mine', 'a']]);
  await new Promise((resolve) => child.on('close', resolve));
  for (const start of [spawn, spawnSync]) {
    assert.throws(() => start('/bin/true', [], { argv0: 5 }), { code: 'ERR_INVALID_ARG_TYPE', message: 'The "options.argv0" property must be of type string. Received type number (5)' });
    assert.throws(() => start('/bin/true', [], { argv0: 'a\0b' }), { code: 'ERR_INVALID_ARG_VALUE', message: "The property 'options.argv0' must be a string without null bytes. Received 'a\\x00b'" });
  }
});

test('the environment has the inherited properties too', async () => {
  const env = Object.create({ INHERITED: 'yes', SHADOWED: 'no' });
  Object.assign(env, { OWN: 1, SHADOWED: undefined });
  Object.defineProperty(env, 'HIDDEN', { value: 'x', enumerable: false });
  assert.strictEqual(await both('/usr/bin/env', [], { env }), 'OWN=1\nINHERITED=yes\n');
});

test('-1 in stdio makes a pipe', async () => {
  assert.strictEqual(await both('/bin/echo', ['x'], { stdio: ['ignore', -1, 'ignore'] }), 'x\n');
  for (const start of [spawn, spawnSync]) for (const stdio of [-1, 5, {}]) assert.throws(() => start('/bin/true', [], { stdio }), { name: 'TypeError', code: 'ERR_INVALID_ARG_VALUE' });
});

test('spawn throws an error that is not about a missing or refused file', () => {
  const cases = [
    [['/bin/true', ['x'.repeat(200000)]], 'E2BIG', -7],
    [[`${__filename}/x`], 'ENOTDIR', -20],
    [['/bin/true', [], { cwd: __filename }], 'ENOTDIR', -20],
  ];
  for (const [args, code, errno] of cases) {
    let error;
    try { spawn(...args); } catch (thrown) { error = thrown; }
    assert.deepStrictEqual({ ...error }, { errno, code, syscall: 'spawn' });
    assert.strictEqual(error.message, `spawn ${code}`);
    assert.strictEqual(spawnSync(...args).error.code, code);
  }
});

test('a child that writes more than maxBuffer gets the signal', () => {
  const { status, signal, error } = spawnSync('/bin/sh', ['-c', 'echo too much; sleep 20'], { maxBuffer: 3 });
  assert.deepStrictEqual([status, signal, error.code], [null, 'SIGTERM', 'ENOBUFS']);
  assert.strictEqual(spawnSync('yes', [], { maxBuffer: 3, killSignal: 'SIGINT' }).signal, 'SIGINT');
});
