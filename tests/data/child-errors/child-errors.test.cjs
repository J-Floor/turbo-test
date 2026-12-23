const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { constants } = require('node:os');
const { execFile, execFileSync, execSync, spawnSync } = require('node:child_process');
const { promisify } = require('node:util');

const NODE = process.execPath;
const FAILS = ['-e', 'console.error("why"); process.exit(3)'];
const thrown = (run) => {
  try { run(); } catch (error) { return error; }
  throw new Error('nothing was thrown');
};

test('a failed command names its arguments and what it wrote to stderr', () => {
  const error = thrown(() => execFileSync(NODE, FAILS, { stdio: 'pipe', encoding: 'utf8' }));
  assert.equal(error.message, `Command failed: ${NODE} ${FAILS.join(' ')}\nwhy\n`);
  assert.deepEqual([error.status, error.signal, error.stderr], [3, null, 'why\n']);
  assert.equal(thrown(() => execSync('echo why >&2; exit 4', { stdio: 'pipe' })).message, 'Command failed: echo why >&2; exit 4\nwhy\n');
});

test('nothing is added when stderr was not read', () => {
  const error = thrown(() => execFileSync(NODE, FAILS, { stdio: 'ignore' }));
  assert.equal(error.message, `Command failed: ${NODE} ${FAILS.join(' ')}`);
});

test('a program that does not exist', () => {
  const { error, output, pid, status, stderr, stdout } = spawnSync('no-such-program', ['a']);
  assert.equal(error.message, 'spawnSync no-such-program ENOENT');
  assert.deepEqual({ ...error }, { errno: -2, code: 'ENOENT', syscall: 'spawnSync no-such-program', path: 'no-such-program', spawnargs: ['a'] });
  assert.deepEqual([output, pid, status, stderr, stdout], [null, 0, null, undefined, undefined]);
  assert.equal(thrown(() => execFileSync('no-such-program', ['a'])).code, 'ENOENT');
});

test('a child ended for its time or its output has the number of the system', () => {
  const late = spawnSync(NODE, ['-e', 'setTimeout(() => {}, 60000)'], { timeout: 50 }).error;
  assert.deepEqual([late.code, late.errno], ['ETIMEDOUT', -constants.errno.ETIMEDOUT]);
  const loud = spawnSync(NODE, ['-e', 'console.log("x".repeat(100))'], { maxBuffer: 10 }).error;
  assert.deepEqual([loud.code, loud.errno], ['ENOBUFS', -constants.errno.ENOBUFS]);
});

test('execFile gives stdout and stderr on the error only when promisified', async () => {
  const error = await new Promise((resolve) => { execFile(NODE, FAILS, resolve); });
  assert.equal(error.message, `Command failed: ${NODE} ${FAILS.join(' ')}\nwhy\n`);
  assert.equal('stderr' in error, false);
  const promised = await promisify(execFile)(NODE, FAILS).catch((reason) => reason);
  assert.deepEqual([promised.code, promised.stdout, promised.stderr], [3, '', 'why\n']);
});

test('os.constants has the error numbers of this system', () => {
  const { ECANCELED, ECONNREFUSED, ENOENT, ENOTEMPTY } = constants.errno;
  assert.deepEqual([ENOENT, ENOTEMPTY, ECONNREFUSED, ECANCELED], process.platform === 'linux' ? [2, 39, 111, 125] : [2, 66, 61, 89]);
});
