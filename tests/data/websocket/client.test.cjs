// The global WebSocket client against a server on node:http's 'upgrade', under Node and turbo-test.
// Node 22 has no global CloseEvent and reports a dropped connection without an 'error' event.
const newer = typeof globalThis.CloseEvent === 'function';
const test = globalThis.test ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHash } = require('node:crypto');

const frame = (first, payload) => Buffer.concat([Buffer.from([first, payload.length]), payload]);
const closeFrame = (code, reason) => {
  const head = Buffer.alloc(2);
  head.writeUInt16BE(code);
  return frame(0x88, Buffer.concat([head, Buffer.from(reason)]));
};
const commands = {
  ping: (socket) => socket.write(frame(0x89, Buffer.from('beat'))),
  fragments: (socket) => { socket.write(frame(0x01, Buffer.from('frag'))); socket.write(frame(0x80, Buffer.from('ments'))); },
  bye: (socket) => socket.write(closeFrame(4001, 'done')),
  twice: (socket) => socket.write(Buffer.concat([closeFrame(4001, 'done'), closeFrame(4002, 'again')])),
  drop: (socket) => socket.destroy(),
  reserved: (socket) => socket.write(frame(0xc1, Buffer.from('x'))),
  badcode: (socket) => socket.write(closeFrame(1005, '')),
  shortclose: (socket) => socket.write(frame(0x88, Buffer.from([3]))),
  badtext: (socket) => socket.write(frame(0x81, Buffer.from([0xff]))),
  big: (socket) => {
    const head = Buffer.alloc(10);
    head[0] = 0x82;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(2 << 20), 2);
    socket.write(head);
    socket.write(Buffer.alloc(2 << 20, 7));
  },
};
// A client frame of up to 65535 bytes, unmasked; null while it is incomplete.
function read(bytes) {
  if (bytes.length < 2) return null;
  const long = (bytes[1] & 127) === 126;
  const start = long ? 4 : 2;
  if (bytes.length < start + 4) return null;
  const length = long ? bytes.readUInt16BE(2) : bytes[1] & 127;
  const end = start + 4 + length;
  if (bytes.length < end) return null;
  const mask = bytes.subarray(start, start + 4);
  const payload = Buffer.from(bytes.subarray(start + 4, end).map((byte, i) => byte ^ mask[i % 4]));
  return { opcode: bytes[0] & 15, payload, end };
}
const closes = [];
function reply(socket, { opcode, payload }) {
  if (opcode === 8) { closes.push(payload.length ? payload.readUInt16BE(0) : 1005); socket.end(frame(0x88, payload.subarray(0, 2))); return; }
  if (opcode === 10) { socket.write(frame(0x81, Buffer.from('pong:' + payload))); return; }
  const command = opcode === 1 && commands[payload.toString()];
  if (command) command(socket);
  else if (payload.length < 126) socket.write(frame(0x80 | opcode, payload));
  else socket.write(Buffer.concat([Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 255]), payload]));
}
function accept(request, socket) {
  const key = request.headers['sec-websocket-key'];
  const hash = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  const protocol = request.headers['sec-websocket-protocol'];
  const chosen = protocol ? 'Sec-WebSocket-Protocol: ' + protocol.split(',')[0] + '\r\n' : '';
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + hash + '\r\n' + chosen + '\r\n');
  let input = Buffer.alloc(0);
  socket.on('error', () => {});
  socket.on('data', (bytes) => {
    input = Buffer.concat([input, bytes]);
    for (let next = read(input); next; next = read(input)) {
      input = input.subarray(next.end);
      reply(socket, next);
    }
  });
}
async function withServer(run) {
  const server = http.createServer((request, response) => { response.writeHead(426); response.end(); });
  server.on('upgrade', accept);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try { await run('ws://127.0.0.1:' + server.address().port + '/socket'); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}
const next = (target, type) => new Promise((resolve) => {
  const listener = (event) => { target.removeEventListener(type, listener); resolve(event); };
  target.addEventListener(type, listener);
});
const messages = (socket, count) => new Promise((resolve) => {
  const seen = [];
  socket.onmessage = (event) => { if (seen.push(event.data) === count) resolve(seen); };
});
function record(socket) {
  const seen = [];
  socket.onopen = () => seen.push('open');
  socket.onmessage = (event) => seen.push(event.data);
  socket.onerror = () => seen.push('error');
  const closed = new Promise((resolve) => {
    socket.onclose = (event) => { seen.push([event.code, event.reason, event.wasClean]); resolve(seen); };
  });
  return closed;
}
// Node 22 reports a connection that never opened with 'error' alone; here, and in newer versions,
// the close event of the specification follows
const node22 = !newer && !globalThis.__ttNodeFeatures;
async function assertNeverOpens(socket) {
  if (node22) await next(socket, 'error');
  else assert.deepEqual(await record(socket), ['error', [1006, '', false]]);
}
async function exchange(url, command) {
  const socket = new WebSocket(url);
  const closed = record(socket);
  await next(socket, 'open');
  socket.send(command);
  return closed;
}

test('messages, protocols, binary types and a clean close', () => withServer(async (url) => {
  const socket = new WebSocket(url, ['chat', 'superchat']);
  assert.equal(socket.readyState, WebSocket.CONNECTING);
  assert.equal(socket.binaryType, 'blob');
  assert.throws(() => socket.send('early'), { name: 'InvalidStateError' });
  await next(socket, 'open');
  assert.deepEqual([socket.readyState, socket.protocol, socket.url, socket.extensions], [WebSocket.OPEN, 'chat', url, '']);
  socket.send('héllo');
  assert.equal(socket.bufferedAmount, 6);
  assert.equal((await next(socket, 'message')).data, 'héllo');
  assert.equal(socket.bufferedAmount, 0);
  socket.send(new Uint8Array([1, 2, 3]));
  assert.deepEqual(Array.from(new Uint8Array(await (await next(socket, 'message')).data.arrayBuffer())), [1, 2, 3]);
  socket.binaryType = 'arraybuffer';
  const both = messages(socket, 2);
  socket.send(new Blob(['blob']));
  socket.send('after');
  const [first, second] = await both;
  assert.deepEqual([Buffer.from(first).toString(), second], ['blob', 'after']);
  const long = 'x'.repeat(300);
  socket.send(long);
  const message = await next(socket, 'message');
  assert.deepEqual([message.data, message instanceof MessageEvent], [long, true]);
  assert.throws(() => socket.close(1001), { name: 'InvalidAccessError' });
  assert.throws(() => socket.close(1000, 'x'.repeat(124)), { name: 'SyntaxError' });
  const closing = next(socket, 'close');
  socket.close(3000, 'finished');
  assert.equal(socket.readyState, WebSocket.CLOSING);
  // an event of the program's own, whose class is the page's in a DOM environment
  const own = next(socket, 'own');
  assert.equal(socket.dispatchEvent(new Event('own')), true);
  assert.ok(await own instanceof Event);
  const event = await closing;
  assert.ok(event instanceof Event);
  assert.equal(event.constructor.name, 'CloseEvent');
  assert.equal(newer && !(event instanceof CloseEvent), false);
  assert.deepEqual([event.code, event.wasClean, socket.readyState], [3000, true, WebSocket.CLOSED]);
}));

test('ping is answered and fragments are joined', () => withServer(async (url) => {
  const socket = new WebSocket(url);
  await next(socket, 'open');
  socket.send('ping');
  assert.equal((await next(socket, 'message')).data, 'pong:beat');
  socket.send('fragments');
  assert.equal((await next(socket, 'message')).data, 'fragments');
  socket.close();
  assert.equal((await next(socket, 'close')).code, 1005);
}));

test('a server close, a dropped connection and a bad frame', () => withServer(async (url) => {
  assert.deepEqual(await exchange(url, 'bye'), ['open', [4001, 'done', true]]);
  assert.deepEqual(await exchange(url, 'twice'), ['open', [4001, 'done', true]]);
  const failed = newer ? ['error'] : [];
  assert.deepEqual(await exchange(url, 'drop'), ['open', ...failed, [1006, '', false]]);
  // Node 22 never closes on this one
  if (!node22) assert.deepEqual(await exchange(url, 'reserved'), ['open', 'error', [1006, '', false]]);
}));

test('a refused handshake, an early close and bad arguments', () => withServer(async (url) => {
  const server = http.createServer((request, response) => { response.writeHead(404); response.end(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  await assertNeverOpens(new WebSocket('ws://127.0.0.1:' + server.address().port));
  await new Promise((resolve) => server.close(resolve));
  const early = new WebSocket(url);
  const failed = assertNeverOpens(early);
  early.close();
  await failed;
  assert.throws(() => new WebSocket('ftp://127.0.0.1'), { name: 'SyntaxError' });
  const converted = new WebSocket(url.replace('ws:', 'http:'));
  assert.equal(converted.url, url);
  const gone = assertNeverOpens(converted);
  converted.close();
  await gone;
  assert.throws(() => new WebSocket(url + '#part'), { name: 'SyntaxError' });
  assert.throws(() => new WebSocket(url, ['a', 'a']), { name: 'SyntaxError' });
}));

test('a protocol failure reaches the peer as its close code', () => withServer(async (url) => {
  if (node22) return;
  for (const [command, code] of [['reserved', 1002], ['badcode', 1002], ['shortclose', 1002], ['badtext', 1007]]) {
    closes.length = 0;
    assert.deepEqual(await exchange(url, command), ['open', 'error', [1006, '', false]], command);
    while (!closes.length) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(closes, [code], command);
  }
}));

test('a message of many chunks arrives whole', () => withServer(async (url) => {
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  await next(socket, 'open');
  socket.send('big');
  const { data } = await next(socket, 'message');
  assert.equal(data.byteLength, 2 << 20);
  assert.ok(new Uint8Array(data).every((byte) => byte === 7));
  const closed = next(socket, 'close');
  socket.close();
  await closed;
}));

