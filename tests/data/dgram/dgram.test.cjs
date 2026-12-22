// node:dgram and os.networkInterfaces, with Node as the control on the same file.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const dns = require('node:dns');
const net = require('node:net');
const os = require('node:os');
const { AsyncLocalStorage } = require('node:async_hooks');
const { once } = require('node:events');

const LOCAL = '127.0.0.1';
async function bound(options = 'udp4', address = LOCAL) {
  const socket = dgram.createSocket(options);
  socket.bind(0, address);
  await once(socket, 'listening');
  return socket;
}
const closed = (...sockets) => Promise.all(sockets.map((socket) => new Promise((resolve) => socket.close(resolve))));
const message = async (socket) => { const [bytes, from] = await once(socket, 'message'); return { text: String(bytes), from }; };
const sent = (socket, ...args) => new Promise((resolve, reject) => socket.send(...args, (error, bytes) => (error ? reject(error) : resolve(bytes))));

test('a message arrives with the address of its sender', async () => {
  const server = await bound();
  const client = await bound({ type: 'udp4', reuseAddr: true });
  const { address, family, port } = server.address();
  assert.deepEqual({ address, family }, { address: LOCAL, family: 'IPv4' });
  assert.ok(port > 0);
  const received = message(server);
  assert.equal(await sent(client, 'héllo', port, LOCAL), 6);
  assert.deepEqual(await received, { text: 'héllo', from: { address: LOCAL, family: 'IPv4', port: client.address().port, size: 6 } });
  const answer = message(client);
  server.send(Buffer.from('back'), client.address().port, LOCAL);
  assert.equal((await answer).text, 'back');
  assert.ok(server instanceof dgram.Socket && server.type === 'udp4');
  assert.equal(dgram.Socket.name, 'Socket');
  await closed(server, client);
});

test('bind takes its forms, and its callback runs once', async () => {
  const calls = [];
  const forms = [
    (socket, done) => socket.bind(done),
    (socket, done) => socket.bind(0, done),
    (socket, done) => socket.bind(0, LOCAL, done),
    (socket, done) => socket.bind({ port: 0, address: LOCAL, exclusive: true }, done),
    (socket, done) => socket.bind({}, done),
  ];
  for (const form of forms) {
    const socket = dgram.createSocket('udp4');
    let later = false;
    await new Promise((resolve) => {
      assert.equal(form(socket, function() { calls.push([this === socket, later]); resolve(); }), socket);
      later = true;
    });
    assert.ok(socket.address().port > 0);
    assert.throws(() => socket.bind(0), { code: 'ERR_SOCKET_ALREADY_BOUND', message: 'Socket is already bound' });
    await closed(socket);
  }
  assert.deepEqual(calls, forms.map(() => [true, true]));
});

test('send takes its overloads, and binds an unbound socket', async () => {
  const server = await bound();
  const { port } = server.address();
  const client = dgram.createSocket('udp4');
  const bytes = Buffer.from('0123456789');
  const sends = [
    [['abc', port], 'abc'],
    [['abc', port, LOCAL], 'abc'],
    [['abc', port, 'localhost'], 'abc'],
    [[bytes, 2, 3, port, LOCAL], '234'],
    [[bytes, 8, 2, port], '89'],
    [[['a', bytes.subarray(0, 2), new Uint8Array([98])], port], 'a01b'],
    [[new DataView(bytes.buffer, bytes.byteOffset + 1, 2), port, LOCAL], '12'],
    [[[], port, LOCAL], ''],
    [['', port, LOCAL], ''],
  ];
  for (const [args, text] of sends) {
    const received = message(server);
    assert.equal(await sent(client, ...args), text.length);
    const { text: got, from } = await received;
    assert.deepEqual([got, from.size, from.port], [text, text.length, client.address().port]);
  }
  const received = message(server);
  client.sendto(bytes, 0, 1, port, LOCAL);
  assert.equal((await received).text, '0');
  await closed(server, client);
});

test('messages sent before the bind go out in order', async () => {
  const server = await bound();
  const texts = [];
  server.on('message', (bytes) => texts.push(String(bytes)));
  const client = dgram.createSocket('udp4');
  for (const text of ['one', 'two', 'three']) client.send(text, server.address().port, LOCAL);
  while (texts.length < 3) await once(server, 'message');
  assert.deepEqual(texts, ['one', 'two', 'three']);
  // a close that waits for the bind too overtakes the lookup of the address
  const hasty = dgram.createSocket('udp4');
  hasty.send('lost', server.address().port, LOCAL, () => assert.fail('sent'));
  hasty.close();
  await once(hasty, 'close');
  await closed(server, client);
});

test('a connected socket sends without an address and hears its peer only', async () => {
  const server = await bound();
  const stranger = await bound();
  const client = dgram.createSocket('udp4');
  const { port } = server.address();
  assert.throws(() => client.remoteAddress(), { code: 'ERR_SOCKET_DGRAM_NOT_CONNECTED', message: 'Not connected' });
  await new Promise((resolve) => client.connect(port, LOCAL, resolve));
  assert.deepEqual(client.remoteAddress(), { address: LOCAL, family: 'IPv4', port });
  assert.throws(() => client.connect(port), { code: 'ERR_SOCKET_DGRAM_IS_CONNECTED', message: 'Already connected' });
  assert.throws(() => client.send('x', 0, 1, port, LOCAL), { code: 'ERR_SOCKET_DGRAM_IS_CONNECTED' });
  for (const [args, text] of [[['whole'], 'whole'], [[Buffer.from('slice'), 1, 2], 'li'], [[['a', 'b']], 'ab']]) {
    const received = message(server);
    assert.equal(await sent(client, ...args), text.length);
    assert.equal((await received).text, text);
  }
  const heard = message(client);
  await sent(stranger, 'no', client.address().port, LOCAL);
  await sent(server, 'yes', client.address().port, LOCAL);
  assert.equal((await heard).text, 'yes');
  client.disconnect();
  assert.throws(() => client.disconnect(), { code: 'ERR_SOCKET_DGRAM_NOT_CONNECTED' });
  assert.throws(() => client.send('x'), { code: 'ERR_SOCKET_BAD_PORT' });
  await closed(server, stranger, client);
});

test('udp6 has its own addresses', async () => {
  const server = await bound({ type: 'udp6', ipv6Only: true }, '::1');
  const client = dgram.createSocket('udp6');
  const received = message(server);
  client.send('six', server.address().port);
  const { text, from } = await received;
  assert.deepEqual([text, from.address, from.family], ['six', '::1', 'IPv6']);
  await closed(server, client);
});

test('a refused bind is an error event, after which the socket can bind again', async () => {
  const server = await bound();
  const { port } = server.address();
  const socket = dgram.createSocket('udp4');
  let listened = 0;
  socket.bind(port, LOCAL, () => listened++);
  const [error] = await once(socket, 'error');
  assert.equal(error.message, `bind EADDRINUSE ${LOCAL}:${port}`);
  assert.deepEqual([error.code, error.syscall, error.address, error.port], ['EADDRINUSE', 'bind', LOCAL, port]);
  assert.equal(error.errno, { linux: -98, darwin: -48 }[process.platform]);
  socket.bind(0, '::1');
  assert.equal((await once(socket, 'error'))[0].message, 'bind EINVAL ::1');
  socket.bind(0, LOCAL);
  await once(socket, 'listening');
  assert.equal(listened, 0);
  await closed(server, socket);
});

test('reuseAddr lets two sockets have one address', async () => {
  const first = await bound({ type: 'udp4', reuseAddr: true });
  const second = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  await new Promise((resolve) => second.bind(first.address().port, LOCAL, resolve));
  assert.deepEqual(second.address(), first.address());
  await closed(first, second);
});

test('close ends a socket', async () => {
  const socket = await bound();
  const order = [];
  socket.on('close', () => order.push('event'));
  await new Promise((resolve) => { assert.equal(socket.close(() => { order.push('callback'); resolve(); }), socket); order.push('returned'); });
  assert.deepEqual(order, ['returned', 'event', 'callback']);
  for (const call of [() => socket.close(), () => socket.address(), () => socket.bind(0), () => socket.send('x', 9), () => socket.addMembership('224.0.0.114')]) {
    assert.throws(call, { code: 'ERR_SOCKET_DGRAM_NOT_RUNNING', message: 'Not running' });
  }
  assert.throws(() => socket.getSendQueueSize(), { name: 'TypeError', message: "Cannot read properties of null (reading 'getSendQueueSize')" });
  assert.equal(socket.ref(), socket);
  assert.equal(socket.unref(), socket);
  const disposed = await bound();
  await disposed[Symbol.asyncDispose]();
  await disposed[Symbol.asyncDispose]();
  assert.throws(() => disposed.address(), { code: 'ERR_SOCKET_DGRAM_NOT_RUNNING' });
});

test('a signal closes the socket', async () => {
  const controller = new AbortController();
  const socket = await bound({ type: 'udp4', signal: controller.signal });
  const shut = once(socket, 'close');
  controller.abort();
  await shut;
  assert.throws(() => socket.address(), { code: 'ERR_SOCKET_DGRAM_NOT_RUNNING' });
  await once(dgram.createSocket({ type: 'udp4', signal: AbortSignal.abort() }), 'close');
  assert.throws(() => dgram.createSocket({ type: 'udp4', signal: 1 }), { code: 'ERR_INVALID_ARG_TYPE', message: 'The "options.signal" property must be an instance of AbortSignal. Received type number (1)' });
});

test('names are looked up, by the lookup option or dns.lookup', async () => {
  const asked = [];
  const lookup = (host, family, callback) => { asked.push([host, family]); process.nextTick(callback, null, LOCAL, 4); };
  const server = await bound({ type: 'udp4', lookup }, 'server.example');
  const client = dgram.createSocket({ type: 'udp4', lookup });
  const received = message(server);
  client.send('named', server.address().port, 'other.example');
  assert.equal((await received).text, 'named');
  assert.deepEqual(asked, [['server.example', 4], ['0.0.0.0', 4], ['other.example', 4]]);
  const failure = Object.assign(new Error('no such name'), { code: 'ENOTFOUND' });
  const lost = dgram.createSocket({ type: 'udp4', lookup: (host, family, callback) => callback(host === '0.0.0.0' ? null : failure, host) });
  await assert.rejects(sent(lost, 'x', 9, 'lost.example'), failure);
  lost.send('x', 9, 'lost.example');
  assert.equal((await once(lost, 'error'))[0], failure);
  await assert.rejects(new Promise((resolve, reject) => lost.connect(9, 'lost.example', reject)), failure);
  const original = dns.lookup;
  dns.lookup = lookup;
  try {
    const mocked = dgram.createSocket('udp4');
    const second = message(server);
    mocked.send('mocked', server.address().port, 'mocked.example');
    assert.equal((await second).text, 'mocked');
    await closed(mocked);
  } finally { dns.lookup = original; }
  assert.deepEqual(asked.at(-1), ['mocked.example', 4]);
  await closed(server, client, lost);
});

test('datagrams to one host name leave in the order of their send, with one callback each', async () => {
  const server = await bound();
  const client = await bound();
  const { port } = server.address();
  // Node asks the resolver once for each, on several threads, and so keeps the order mostly
  const got = globalThis.it ? (texts) => texts : (texts) => texts.sort();
  for (let round = 0; round < 40; round++) {
    const texts = [];
    const all = new Promise((resolve) => {
      server.removeAllListeners('message').on('message', (bytes) => { if (texts.push(String(bytes)) === 4) resolve(); });
    });
    for (const text of ['0', '1', '2', '3']) client.send(text, port, 'localhost');
    await all;
    assert.deepEqual(got(texts), ['0', '1', '2', '3']);
  }
  server.removeAllListeners('message');
  // more than there can be open handles
  let called = 0;
  await new Promise((resolve, reject) => {
    for (let index = 0; index < 4200; index++) client.send('x', port, 'localhost', (error) => { if (error) reject(error); else if (++called === 4200) resolve(); });
  });
  await closed(server, client);
});

test('a function that passes on to dns.lookup gets the answer of the system', async () => {
  const original = dns.lookup;
  const asked = [];
  dns.lookup = function(...args) { asked.push(args.slice(0, 2)); return original.apply(this, args); };
  try {
    // a short form of an address: a name for Node, and known to the resolver without a server
    const name = process.platform === 'linux' ? '127.2' : '127.1';
    const socket = await bound('udp4', name);
    assert.equal(socket.address().address, process.platform === 'linux' ? '127.0.0.2' : LOCAL);
    assert.deepEqual(asked, [[name, 4]]);
    await closed(socket);
  } finally { dns.lookup = original; }
});

test('a function in the place of dns.lookup may ask it in every form', async () => {
  const original = dns.lookup;
  const answers = [];
  const forms = {
    'two arguments': (host, family, callback) => original('127.0.0.1', (...answer) => { answers.push(answer); callback(...answer); }),
    'a name in two arguments': (host, family, callback) => original(host, (error, address, kind) => { answers.push([error, kind === 4 || kind === 6]); callback(error, LOCAL, 4); }),
    all: (host, family, callback) => original(host, { family: 4, all: true }, (error, found) => { answers.push([error, found[0]]); callback(error, found[0].address, found[0].family); }),
    'family in options': (host, family, callback) => original(host, { family }, (...answer) => { answers.push(answer); callback(...answer); }),
    later: (host, family, callback) => setTimeout(() => original('127.0.0.1', { all: true }, (error, found) => { answers.push([error, found]); callback(error, found[0].address, 4); }), 2),
  };
  const server = await bound();
  const client = await bound();
  const { port } = server.address();
  try {
    for (const form of Object.values(forms)) {
      dns.lookup = form;
      const message = new Promise((resolve) => server.once('message', resolve));
      await new Promise((resolve, reject) => client.send('x', port, 'localhost', (error) => (error ? reject(error) : resolve())));
      assert.equal(String(await message), 'x');
    }
    dns.lookup = (host) => original(host);
    assert.throws(() => client.send('x', port, 'localhost'), { code: 'ERR_INVALID_ARG_TYPE' });
  } finally { dns.lookup = original; }
  const local = { address: LOCAL, family: 4 };
  assert.deepEqual(answers, [[null, LOCAL, 4], [null, true], [null, local], [null, LOCAL, 4], [null, [local]]]);
  // the names after it are answered too
  await new Promise((resolve, reject) => client.send('x', port, 'localhost', (error) => (error ? reject(error) : resolve())));
  await closed(server, client);
});

test('options of the socket', async () => {
  const socket = await bound({ type: 'udp4', recvBufferSize: 20000, sendBufferSize: 30000 }, undefined);
  assert.ok(socket.getRecvBufferSize() >= 20000);
  assert.ok(socket.getSendBufferSize() >= 30000);
  socket.setRecvBufferSize(12000);
  assert.ok([12000, 24000].includes(socket.getRecvBufferSize()));
  assert.equal(socket.setTTL(16), 16);
  assert.equal(socket.setMulticastTTL(2), 2);
  assert.equal(socket.setMulticastLoopback(true), true);
  assert.equal(socket.setBroadcast(true), undefined);
  assert.deepEqual([socket.getSendQueueSize(), socket.getSendQueueCount()], [0, 0]);
  assert.throws(() => socket.setTTL(300), { code: 'EINVAL', syscall: 'setTTL', message: 'setTTL EINVAL' });
  // the range is checked before there is a descriptor
  const fresh = dgram.createSocket('udp4');
  for (const each of [socket, fresh]) {
    for (const ttl of [-1, 256]) assert.throws(() => each.setMulticastTTL(ttl), { code: 'EINVAL', message: 'setMulticastTTL EINVAL' });
    assert.throws(() => each.setTTL(0), { code: 'EINVAL' });
  }
  assert.throws(() => fresh.setMulticastTTL(1), { code: 'EBADF' });
  await closed(fresh);
  assert.throws(() => socket.setTTL('1'), { code: 'ERR_INVALID_ARG_TYPE', message: `The "ttl" argument must be of type number. Received type string ('1')` });
  assert.throws(() => socket.setRecvBufferSize(-1), { name: 'TypeError', code: 'ERR_SOCKET_BAD_BUFFER_SIZE' });
  assert.throws(() => socket.setRecvBufferSize(2 ** 31), { code: 'ERR_SOCKET_BUFFER_SIZE', message: 'Could not get or set buffer size: uv_recv_buffer_size returned EINVAL (invalid argument)' });
  await closed(socket);
  const unbound = dgram.createSocket('udp4');
  assert.throws(() => unbound.setBroadcast(true), { code: 'EBADF', message: 'setBroadcast EBADF' });
  assert.throws(() => unbound.address(), { code: 'EBADF', message: 'getsockname EBADF' });
  assert.throws(() => unbound.getRecvBufferSize(), {
    name: 'SystemError', code: 'ERR_SOCKET_BUFFER_SIZE', message: 'Could not get or set buffer size: uv_recv_buffer_size returned EBADF (bad file descriptor)',
  });
  await closed(unbound);
});

test('multicast membership', async () => {
  const group = '239.255.77.7';
  const socket = await bound({ type: 'udp4', reuseAddr: true }, '0.0.0.0');
  socket.addMembership(group, LOCAL);
  assert.throws(() => socket.addMembership(group, LOCAL), { code: 'EADDRINUSE', message: 'addMembership EADDRINUSE' });
  socket.setMulticastInterface(LOCAL);
  const received = message(socket);
  await sent(socket, 'group', socket.address().port, group);
  assert.equal((await received).text, 'group');
  socket.dropMembership(group, LOCAL);
  assert.throws(() => socket.dropMembership(group, LOCAL), { code: 'EADDRNOTAVAIL' });
  socket.addSourceSpecificMembership(LOCAL, '232.1.1.7', LOCAL);
  socket.dropSourceSpecificMembership(LOCAL, '232.1.1.7', LOCAL);
  assert.throws(() => socket.addMembership(), { name: 'TypeError', code: 'ERR_MISSING_ARGS', message: 'The "multicastAddress" argument must be specified' });
  assert.throws(() => socket.addMembership('example'), { code: 'EINVAL' });
  assert.throws(() => socket.addMembership(LOCAL), { code: 'EINVAL' });
  const six = await bound('udp6', '::1');
  assert.throws(() => six.addMembership('ff02::1:7', LOCAL), { code: 'EINVAL' });
  await closed(socket, six);
});

test('arguments are checked as Node checks them', async () => {
  const socket = dgram.createSocket('udp4');
  const bytes = 'of type string or an instance of Buffer, TypedArray, or DataView. Received';
  for (const type of ['udp5', undefined, null, {}, 'toString']) {
    assert.throws(() => dgram.createSocket(type), { name: 'TypeError', code: 'ERR_SOCKET_BAD_TYPE', message: 'Bad socket type specified. Valid types are: udp4, udp6' });
  }
  for (const [port, received] of [[0, 'type number (0)'], [65536, 'type number (65536)'], [-1, 'type number (-1)'], ['', "type string ('')"], [undefined, 'undefined']]) {
    const error = { name: 'RangeError', code: 'ERR_SOCKET_BAD_PORT', message: `Port should be > 0 and < 65536. Received ${received}.` };
    assert.throws(() => socket.send('x', port), error);
    assert.throws(() => socket.connect(port), error);
  }
  assert.throws(() => socket.send(1, 9), { code: 'ERR_INVALID_ARG_TYPE', message: `The "buffer" argument must be ${bytes} type number (1)` });
  assert.throws(() => socket.send(['a', 1], 9), { code: 'ERR_INVALID_ARG_TYPE', message: `The "buffer list arguments" argument must be ${bytes} an instance of Array` });
  assert.throws(() => socket.send('abc', 4, 1, 9), { name: 'RangeError', code: 'ERR_BUFFER_OUT_OF_BOUNDS', message: '"offset" is outside of buffer bounds' });
  assert.throws(() => socket.send('abc', 1, 3, 9), { code: 'ERR_BUFFER_OUT_OF_BOUNDS', message: '"length" is outside of buffer bounds' });
  assert.throws(() => socket.send('abc', 9, 5), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => socket.sendto('abc', 0, 1, 9), { code: 'ERR_INVALID_ARG_TYPE', message: 'The "address" argument must be of type string. Received undefined' });
  assert.throws(() => dgram.createSocket({ type: 'udp4', lookup: 1 }), { code: 'ERR_INVALID_ARG_TYPE', message: 'The "lookup" argument must be of type function. Received type number (1)' });
  assert.throws(() => dgram.createSocket({ type: 'udp4', recvBufferSize: -1 }), { code: 'ERR_OUT_OF_RANGE' });
  assert.throws(() => dgram.createSocket({ type: 'udp4', sendBlockList: {} }), { code: 'ERR_INVALID_ARG_TYPE' });
  await closed(socket);
});

test('block lists drop what they name', async () => {
  const list = new net.BlockList();
  list.addAddress(LOCAL);
  const server = await bound({ type: 'udp4', receiveBlockList: list });
  server.on('message', () => assert.fail('blocked'));
  const client = await bound({ type: 'udp4', sendBlockList: list });
  await assert.rejects(sent(client, 'x', server.address().port, LOCAL), { code: 'ERR_IP_BLOCKED', message: `IP(${LOCAL}) is blocked by net.BlockList` });
  const plain = await bound();
  await sent(plain, 'x', server.address().port, LOCAL);
  await new Promise((resolve) => setTimeout(resolve, 30));
  await closed(server, client, plain);
});

test('a socket keeps its async context, and timers keep running beside it', async () => {
  const storage = new AsyncLocalStorage();
  const server = await bound();
  const seen = new Promise((resolve) => {
    storage.run('context', () => {
      const socket = dgram.createSocket('udp4', () => { resolve(storage.getStore()); socket.close(); });
      socket.bind(0, LOCAL, () => server.send('x', socket.address().port, LOCAL));
    });
  });
  assert.equal(await seen, 'context');
  const start = performance.now();
  await new Promise((resolve) => setTimeout(resolve, 60));
  const took = performance.now() - start;
  assert.ok(took >= 55 && took < 1000, String(took));
  server.unref();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await closed(server);
});

test('networkInterfaces lists the interfaces with their addresses', async () => {
  const all = os.networkInterfaces();
  const loopback = Object.values(all).flat().find(({ address }) => address === LOCAL);
  assert.deepEqual(loopback, { address: LOCAL, netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true, cidr: '127.0.0.1/8' });
  for (const { address, family, mac, cidr, internal, scopeid } of Object.values(all).flat()) {
    assert.equal(net.isIP(address), family === 'IPv4' ? 4 : 6);
    assert.match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/);
    assert.ok(cidr.startsWith(address + '/'));
    assert.equal(typeof internal, 'boolean');
    assert.equal(typeof scopeid, family === 'IPv6' ? 'number' : 'undefined');
  }
  // the Rust test compares the whole with what Node says
  if (process.env.INTERFACES_OUT) require('node:fs').writeFileSync(process.env.INTERFACES_OUT, JSON.stringify(all));
});

// Last: the file ends with this socket open and referenced (node:test needs it unreferenced).
test('a socket left open does not hold the end of the file', async () => {
  const socket = await bound();
  if (!globalThis.it) socket.unref();
  assert.ok(socket.address().port > 0);
});
