const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const tty = require('node:tty');
const { once } = require('node:events');
const { execFileSync } = require('node:child_process');

// The controlling end of a new terminal. Nothing opens its other end, so it echoes what is written.
const terminal = () => fs.openSync('/dev/ptmx', fs.constants.O_RDWR | fs.constants.O_NOCTTY);
// (the system echoes a little later, and the descriptor of a stream does not wait)
const echo = async (fd) => {
  const bytes = Buffer.alloc(16);
  for (;;) {
    try { return bytes.toString('utf8', 0, fs.readSync(fd, bytes)); } catch (error) { if (error.code !== 'EAGAIN') throw error; }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
};

test('a terminal reads, and gives its descriptor back when it is destroyed', async () => {
  const fd = terminal();
  assert.equal(tty.isatty(fd), true);
  const stream = new tty.ReadStream(fd);
  assert.ok(stream instanceof tty.ReadStream && stream instanceof net.Socket);
  assert.deepEqual([stream.isTTY, stream.isRaw], [true, false]);
  fs.writeSync(fd, 'typed\n');
  const [bytes] = await once(stream, 'data');
  assert.equal(String(bytes), 'typed\r\n');
  stream.destroy();
  assert.deepEqual(await once(stream, 'close'), [false]);
  assert.equal(tty.isatty(fd), false);
});

test('raw mode goes on and off', () => {
  const fd = terminal();
  const flags = () => execFileSync('stty', ['-a'], { stdio: [fd, 'pipe', 'inherit'] }).toString().match(/-?\b(?:icanon|echo|isig|icrnl|onlcr)\b/g).join(' ');
  const before = flags();
  const stream = new tty.ReadStream(fd);
  assert.equal(stream.setRawMode(true), stream);
  assert.equal(stream.isRaw, true);
  assert.equal(flags(), '-icrnl onlcr -isig -icanon -echo');
  assert.equal(stream.setRawMode(false).isRaw, false);
  assert.equal(flags(), before);
  stream.destroy();
});

test('a write stream writes and knows its size', async () => {
  const fd = terminal();
  const stream = new tty.WriteStream(fd);
  assert.deepEqual([stream.isTTY, stream.columns, stream.rows], [true, 0, 0]);
  assert.deepEqual(stream.getWindowSize(), [0, 0]);
  await new Promise((resolve) => stream.write('out\n', resolve));
  assert.equal(await echo(fd), 'out\r\n');
  stream.destroy();
});

test('what is no terminal is refused', () => {
  for (const fd of [-1, 1.5, 'a', 2 ** 31]) {
    assert.equal(tty.isatty(fd), false);
    const wrong = { name: 'RangeError', code: 'ERR_INVALID_FD', message: `"fd" must be a positive integer: ${fd}` };
    assert.throws(() => new tty.ReadStream(fd), wrong);
    assert.throws(() => new tty.WriteStream(fd), wrong);
  }
  const fd = fs.openSync('/dev/null', 'r');
  assert.equal(tty.isatty(fd), false);
  assert.throws(() => new tty.ReadStream(fd), {
    name: 'SystemError', code: 'ERR_TTY_INIT_FAILED', errno: -22, syscall: 'uv_tty_init',
    message: 'TTY initialization failed: uv_tty_init returned EINVAL (invalid argument)',
  });
  fs.closeSync(fd);
});

test('the color depth follows the environment', () => {
  const depth = (env) => tty.WriteStream.prototype.getColorDepth(env);
  const depths = [
    [{}, 1], [{ TERM: 'dumb' }, 1], [{ TERM: 'xterm' }, 4], [{ TERM: 'xterm-256color' }, 8], [{ TERM: 'st' }, 4],
    [{ TERM: 'stx' }, 1], [{ TERM: 'xterm-kitty' }, 24], [{ TERM: 'x-truecolor' }, 24], [{ TERM: 'mosh' }, 24],
    [{ COLORTERM: 'truecolor' }, 24], [{ COLORTERM: '1' }, 4], [{ TMUX: '1', TERM: 'xterm' }, 24],
    [{ TERM: 'xterm-256color', NO_COLOR: '1' }, 1], [{ CI: '1' }, 1], [{ CI: '1', GITHUB_ACTIONS: '1' }, 24],
    [{ CI: '1', TRAVIS: '1' }, 8], [{ CI: '1', CI_NAME: 'codeship' }, 8], [{ TEAMCITY_VERSION: '9.1.0' }, 4],
    [{ TEAMCITY_VERSION: '8.0' }, 1], [{ TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.0' }, 24],
    [{ TERM_PROGRAM: 'iTerm.app' }, 8], [{ TERM_PROGRAM: 'Apple_Terminal' }, 8],
    [{ FORCE_COLOR: '' }, 4], [{ FORCE_COLOR: '1' }, 4], [{ FORCE_COLOR: '2' }, 8], [{ FORCE_COLOR: '3' }, 24],
    [{ FORCE_COLOR: '0' }, 1], [{ TF_BUILD: '1', AGENT_NAME: 'a' }, 4],
  ];
  for (const [env, expected] of depths) assert.equal(depth(env), expected, JSON.stringify(env));
  const has = (...args) => tty.WriteStream.prototype.hasColors.apply(tty.WriteStream.prototype, args);
  assert.equal(has({ TERM: 'xterm' }), true);
  assert.equal(has(256, { TERM: 'xterm' }), false);
  assert.throws(() => has(1), { code: 'ERR_OUT_OF_RANGE', message: 'The value of "count" is out of range. It must be >= 2 && <= 9007199254740991. Received 1' });
  assert.throws(() => has('2'), { code: 'ERR_INVALID_ARG_TYPE', message: 'The "count" argument must be of type number. Received type string (\'2\')' });
});
