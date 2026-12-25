// Servers of node:net and what stands on it, on any address of the host; dns.lookup, which finds it.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const net = require('node:net'), http = require('node:http'), dns = require('node:dns'), os = require('node:os'), util = require('node:util');
const { once } = require('node:events');

const all = Object.values(os.networkInterfaces()).flat();
const own = all.find(({ family, internal }) => family === 'IPv4' && !internal)?.address;
const v6 = all.some(({ address }) => address === '::1');
const when = (there, name, run) => test(name, there ? run : () => {});
const shown = ({ message, code, errno, syscall, address, port }) => ({ message, code, errno, syscall, address, port });
const closing = (server) => new Promise((resolve) => server.close(resolve));
async function open(...place) {
  const server = net.createServer((socket) => socket.on('error', () => {}).end(JSON.stringify([socket.remoteAddress, socket.localAddress]))).listen(...place);
  await once(server, 'listening');
  return server;
}
async function seen(port, host) {
  const socket = net.connect(port, host);
  const [data] = await once(socket, 'data');
  socket.destroy();
  return JSON.parse(data);
}
const refusal = (...place) => new Promise((resolve) => net.createServer().on('error', resolve).listen(...place));

when(v6, 'a server without a host takes both families, and knows its address at once', async () => {
  for (const place of [[], [0], [{ port: 0 }], [{ port: undefined }], [null], [0, 5]]) {
    const server = net.createServer().listen(...place);
    assert.equal(server.listening, true);
    const { address, family, port } = server.address();
    assert.deepEqual([address, family, port > 0], ['::', 'IPv6', true]);
    await closing(server);
  }
  const server = await open(0), { port } = server.address();
  assert.deepEqual(await seen(port, '127.0.0.1'), ['::ffff:127.0.0.1', '::ffff:127.0.0.1']);
  assert.deepEqual(await seen(port, '::1'), ['::1', '::1']);
  if (own) assert.deepEqual(await seen(port, own), [`::ffff:${own}`, `::ffff:${own}`]);
  await closing(server);
});
test('0.0.0.0 and one address of the host', async () => {
  for (const host of ['0.0.0.0', ...(own ? [own] : []), ...(process.platform === 'linux' ? ['127.0.0.2'] : [])]) {
    const server = await open(0, host), { port } = server.address();
    assert.deepEqual(server.address(), { address: host, family: 'IPv4', port });
    const to = host === '0.0.0.0' ? '127.0.0.1' : host;
    assert.equal((await seen(port, to))[1], to);
    await closing(server);
  }
});
when(v6, 'ipv6Only leaves the port of the other family free', async () => {
  // (another process can have the port of the other family: then with a new one)
  let server, other, port;
  for (let left = 5; !other; left -= 1) {
    server = await open({ port: 0, ipv6Only: true });
    ({ port } = server.address());
    assert.equal(server.address().address, '::');
    other = await open(port, '0.0.0.0').catch(async (error) => { await closing(server); if (left === 1) throw error; });
  }
  assert.equal((await seen(port, '127.0.0.1'))[1], '127.0.0.1');
  assert.equal((await seen(port, '::1'))[1], '::1');
  await closing(other); await closing(server);
});
test('a server with a host is not open yet when listen returns', async () => {
  const server = net.createServer(), order = [];
  server.on('listening', () => order.push('listening'));
  assert.equal(server.listen(0, '127.0.0.1'), server);
  assert.deepEqual([server.listening, server.address()], [false, null]);
  process.nextTick(() => order.push('tick'));
  await once(server, 'listening');
  assert.deepEqual([server.listening, server.address().address, order], [true, '127.0.0.1', ['tick', 'listening']]);
  await closing(server);
});
test('a server closed before it was open never opens', async () => {
  const server = net.createServer(), order = [];
  server.on('listening', () => order.push('listening')).on('close', () => order.push('close'));
  server.listen(0, '127.0.0.1');
  const error = await closing(server);
  assert.deepEqual([error.code, error.message], ['ERR_SERVER_NOT_RUNNING', 'Server is not running.']);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual([order, server.listening], [['close'], false]);
});
test('names are looked up by dns.lookup, and no link-local address is taken', async () => {
  const original = dns.lookup, asked = [];
  dns.lookup = (host, options, done) => { asked.push([host, options]); process.nextTick(done, null, [{ address: 'fe80::1', family: 6 }, { address: '127.0.0.1', family: 4 }]); };
  try {
    const server = await open(0, 'server.example');
    assert.equal(server.address().address, '127.0.0.1');
    await closing(server);
  } finally { dns.lookup = original; }
  assert.deepEqual(asked, [['server.example', { all: true }]]);
  const error = await refusal(0, 'nobody..invalid');
  assert.deepEqual([error.syscall, error.hostname], ['getaddrinfo', 'nobody..invalid']);
});
test('an address that the host does not have, and one in use', async () => {
  const { errno } = os.constants;
  assert.deepEqual(shown(await refusal(0, '192.0.2.1')), { message: 'listen EADDRNOTAVAIL: address not available 192.0.2.1', code: 'EADDRNOTAVAIL', errno: -errno.EADDRNOTAVAIL, syscall: 'listen', address: '192.0.2.1', port: undefined });
  const server = await open(0, '127.0.0.1'), { port } = server.address();
  const inUse = (address, place) => ({ message: `listen EADDRINUSE: address already in use ${place}:${port}`, code: 'EADDRINUSE', errno: -errno.EADDRINUSE, syscall: 'listen', address, port });
  assert.deepEqual(shown(await refusal(port, '127.0.0.1')), inUse('127.0.0.1', '127.0.0.1'));
  if (v6) assert.deepEqual(shown(await refusal(port)), inUse('::', '::'));
  await closing(server);
  assert.throws(() => net.createServer().listen(70000), { code: 'ERR_SOCKET_BAD_PORT', message: 'options.port should be >= 0 and < 65536. Received type number (70000).' });
  const twice = await open(0);
  assert.throws(() => twice.listen(0), { code: 'ERR_SERVER_ALREADY_LISTEN', message: 'Listen method has been called more than once without closing.' });
  await closing(twice);
});
when(own, 'http, fetch and WebSocket on an address of the host', async () => {
  const server = http.createServer((request, response) => response.end(`${request.headers.host} ${request.socket.remoteAddress}`)).listen(0, own);
  await once(server, 'listening');
  const { port } = server.address(), url = `http://${own}:${port}/`;
  assert.equal(await (await fetch(url)).text(), `${own}:${port} ${own}`);
  const [response] = await once(http.get(url, { agent: false }), 'response');
  assert.equal(String(Buffer.concat(await response.toArray())), `${own}:${port} ${own}`);
  const upgraded = new Promise((resolve) => server.on('upgrade', (request, socket) => { resolve(request.headers.host); socket.destroy(); }));
  const socket = new WebSocket(url.replace('http', 'ws'));
  const closed = new Promise((resolve) => socket.addEventListener('close', resolve));
  assert.equal(await upgraded, `${own}:${port}`);
  await closed;
  server.closeAllConnections();
  await closing(server);
});

const looked = (host, options) => new Promise((resolve, reject) => dns.lookup(host, options, (error, ...found) => (error ? reject(error) : resolve(found))));
test('dns.lookup answers what the system knows', async () => {
  const [found] = await looked('localhost', { all: true });
  assert.ok(found.length && found.every(({ address, family }) => ['127.0.0.1', '::1'].includes(address) && net.isIP(address) === family), JSON.stringify(found));
  const byFamily = (first) => [[...found].sort((a, b) => (a.family - b.family) * first)];
  assert.deepEqual(await looked('localhost', { all: true, order: 'ipv4first' }), byFamily(1));
  assert.deepEqual(await looked('localhost', { all: true, order: 'ipv6first' }), byFamily(-1));
  assert.deepEqual(await looked('localhost', { all: true, verbatim: false }), byFamily(1));
  assert.deepEqual(await looked('localhost', 4), ['127.0.0.1', 4]);
  assert.deepEqual(await looked('localhost', { family: 'IPv4' }), ['127.0.0.1', 4]);
  assert.deepEqual(await looked('localhost', {}), [found[0].address, found[0].family]);
  assert.deepEqual(await looked('192.0.2.7', { family: 6 }), ['192.0.2.7', 4]);
  assert.deepEqual(await looked('::1', { all: true }), [[{ address: '::1', family: 6 }]]);
  assert.deepEqual(await dns.promises.lookup('localhost', { all: true }), found);
  assert.deepEqual(await dns.promises.lookup('localhost', 4), { address: '127.0.0.1', family: 4 });
  assert.deepEqual(await util.promisify(dns.lookup)('localhost', 4), { address: '127.0.0.1', family: 4 });
});
test('dns.lookup says what is wrong', async () => {
  for (const ask of [() => looked('nobody..invalid', {}), () => dns.promises.lookup('nobody..invalid')]) {
    const error = await ask().then(() => null, (reason) => reason);
    assert.deepEqual([error.message, error.syscall, error.hostname, error.errno], [`getaddrinfo ${error.code} nobody..invalid`, 'getaddrinfo', 'nobody..invalid', { ENOTFOUND: -3008, EAI_AGAIN: -3001 }[error.code]]);
  }
  const wrong = (args, code, message) => assert.throws(() => dns.lookup(...args, () => {}), { code, message });
  wrong([5], 'ERR_INVALID_ARG_TYPE', 'The "hostname" argument must be of type string. Received type number (5)');
  wrong(['a\0'], 'ERR_INVALID_ARG_VALUE', "The argument 'hostname' must be a string without null bytes. Received 'a\\x00'");
  wrong(['a', 5], 'ERR_INVALID_ARG_VALUE', "The argument 'family' must be one of: 0, 4, 6. Received 5");
  wrong(['a', { family: 5 }], 'ERR_INVALID_ARG_VALUE', "The property 'options.family' must be one of: 0, 4, 6. Received 5");
  wrong(['a', { hints: 3000 }], 'ERR_INVALID_ARG_VALUE', "The argument 'hints' is invalid. Received 3000");
  wrong(['a', { all: 1 }], 'ERR_INVALID_ARG_TYPE', 'The "options.all" property must be of type boolean. Received type number (1)');
  wrong(['a', { order: 'x' }], 'ERR_INVALID_ARG_VALUE', "The property 'options.order' must be one of: 'verbatim', 'ipv4first', 'ipv6first'. Received 'x'");
  assert.throws(() => dns.lookup('a'), { code: 'ERR_INVALID_ARG_TYPE', message: 'The "callback" argument must be of type function. Received undefined' });
  assert.throws(() => dns.promises.lookup('localhost', { family: 'IPv4' }), { code: 'ERR_INVALID_ARG_VALUE' });
});
