const fs = require('node:fs');
const net = require('node:net');
const { once } = require('node:events');

// left open: what the runner writes later must not land in it
const open = (name) => fs.openSync(`${name}.txt`, 'w');

test('a socket over stdout writes in order and leaves it open', async () => {
  const socket = new net.Socket({ fd: 1, readable: false, writable: true });
  socket.write('[socket 1]\n');
  fs.writeSync(1, '[between]\n');
  socket.end(`${'x'.repeat(200000)}\n[socket 2]\n`);
  await once(socket, 'close');
  expect(open('one')).toBeGreaterThan(2);
  fs.writeSync(1, '[after]\n');
});
test('a destroyed socket over stderr leaves it open', async () => {
  const socket = new net.Socket({ fd: 2, readable: false, writable: true });
  socket.write('[socket err]\n');
  socket.destroy();
  await once(socket, 'close');
  expect(open('two')).toBeGreaterThan(2);
  expect(fs.fstatSync(2).isFile()).toBe(false);
});
test('a stream over stdout closes it for this file', async () => {
  const stream = fs.createWriteStream('', { fd: 1 });
  stream.end('[stream]\n');
  await once(stream, 'close');
  expect(open('three')).toBeGreaterThan(2);
  expect(() => fs.writeSync(1, 'lost')).toThrow(expect.objectContaining({ code: 'EBADF' }));
  expect(() => new net.Socket({ fd: 1 })).toThrow(expect.objectContaining({ code: 'ERR_INVALID_FD_TYPE' }));
});
test('closeSync closes stderr once', () => {
  fs.closeSync(2);
  expect(() => fs.closeSync(2)).toThrow(expect.objectContaining({ code: 'EBADF' }));
  expect(() => fs.fstatSync(2)).toThrow(expect.objectContaining({ code: 'EBADF' }));
  expect(open('four')).toBeGreaterThan(2);
});
test('a file opened now is an ordinary one', () => {
  const fd = fs.openSync('five.txt', 'w+');
  fs.writeSync(fd, 'text');
  fs.closeSync(fd);
  expect(fs.readFileSync('five.txt', 'utf8')).toBe('text');
});
