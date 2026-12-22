const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { Duplex } = require('node:stream');
const { execFileSync, spawn } = require('node:child_process');

// both ends of a named pipe, neither of which waits for the other
function pipe() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'socket-fd-'));
  const name = path.join(folder, 'pipe');
  execFileSync('mkfifo', [name]);
  const read = fs.openSync(name, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  const write = fs.openSync(name, 'w');
  fs.rmSync(folder, { recursive: true });
  return { read, write };
}

test('a socket reads a pipe until its last writer is gone', async () => {
  const { read, write } = pipe();
  const socket = new net.Socket({ fd: read, readable: true, writable: false });
  assert.equal(socket.pending, false);
  const chunks = [];
  socket.on('data', (chunk) => chunks.push(chunk));
  const child = spawn('sh', ['-c', 'printf one; sleep 0.05; printf two'], { stdio: ['ignore', write, 'ignore'] });
  fs.closeSync(write);
  await Promise.all([once(socket, 'close'), once(child, 'exit')]);
  assert.equal(String(Buffer.concat(chunks)), 'onetwo');
  assert.throws(() => fs.fstatSync(read), { code: 'EBADF' });
});
test('a socket writes to a pipe', async () => {
  const { read, write } = pipe();
  const socket = new net.Socket({ fd: write, readable: false, writable: true });
  socket.end('text');
  await once(socket, 'close');
  assert.equal(fs.readFileSync(read, 'utf8'), 'text');
  fs.closeSync(read);
});
test('a duplex stream without a readable side is closed when it has finished', async () => {
  const stream = new Duplex({ readable: false, write(chunk, encoding, callback) { callback(); } });
  stream.end('text');
  await once(stream, 'close');
  assert.deepEqual([stream.destroyed, stream.readable, stream.readableEnded], [true, false, true]);
});
test('a file and a bad descriptor are refused', () => {
  const file = fs.openSync(__filename);
  assert.throws(() => new net.Socket({ fd: file }), { name: 'TypeError', code: 'ERR_INVALID_FD_TYPE' });
  fs.closeSync(file);
  assert.throws(() => new net.Socket({ fd: -1 }), { name: 'RangeError', code: 'ERR_OUT_OF_RANGE' });
  assert.throws(() => new net.Socket({ fd: '3' }), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
});
