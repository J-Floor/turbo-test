// Clients of node:net and what stands on it, to any address. Nothing here needs the internet: the
// addresses are the host's own, or reserved ones that nobody answers, and no resolver is asked for a
// name with an empty part.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const net = require('node:net'), http = require('node:http'), dns = require('node:dns'), os = require('node:os');
const { once } = require('node:events');

const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) => list.map((one) => ({ ...one, name })));
const own = all.find(({ family, internal }) => family === 'IPv4' && !internal)?.address;
const link = all.find(({ family, address, internal }) => family === 'IPv6' && !internal && address.startsWith('fe80'));
const v6 = all.some(({ address }) => address === '::1');
const second = process.platform === 'linux'; // all of 127.0.0.0/8 is there
const when = (there, name, run) => test(name, there ? run : () => {});
const code = (name) => os.constants.errno[name];
const shown = ({ message, code: name, errno, syscall, address, port, localAddress, localPort }) => ({ message, code: name, errno, syscall, address, port, localAddress, localPort });
const expected = (name, syscall, place, rest) => ({ message: `${syscall} ${name} ${place}`, code: name, errno: -code(name), syscall, port: undefined, localAddress: undefined, localPort: undefined, ...rest });
const failure = (options) => new Promise((resolve, reject) => {
  const socket = net.connect(options);
  socket.on('connect', () => { socket.destroy(); reject(new Error('connected')); });
  socket.on('error', resolve);
});
// A server that tells each client which address it sees.
async function telling(place, run) {
  const server = net.createServer((socket) => { socket.on('error', () => {}); socket.end(JSON.stringify([socket.remoteAddress, socket.remoteFamily, socket.localAddress])); });
  server.listen(place);
  await once(server, 'listening');
  try { return await run(server.address().port, server); } finally { await new Promise((resolve) => server.close(resolve)); }
}
async function told(options) {
  const socket = net.connect(options);
  let text = '';
  socket.on('data', (data) => { text += data; });
  await once(socket, 'close');
  return JSON.parse(text);
}
const closedPort = () => telling({ port: 0, host: '127.0.0.1' }, (port) => port);
const answering = (...found) => (host, options, done) => process.nextTick(done, null, found.map((address) => ({ address, family: net.isIP(address) })));
const webServer = (host) => new Promise((resolve) => { const server = http.createServer((request, response) => response.end(request.socket.remoteAddress)).listen(0, host, () => resolve(server)); });
const asked = (options) => new Promise((resolve, reject) => { http.get({ agent: false, ...options }, async (response) => resolve(String(Buffer.concat(await response.toArray())))).on('error', reject); });

when(own, 'a client reaches an address of the host that is not loopback', () => telling({ port: 0, host: own }, async (port) => {
  assert.deepEqual(await told({ port, host: own }), [own, 'IPv4', own]);
  const socket = net.connect(port, own);
  await once(socket, 'connect');
  assert.deepEqual([socket.remoteAddress, socket.remotePort, socket.remoteFamily, socket.localAddress], [own, port, 'IPv4', own]);
  socket.destroy();
}));
when(second, 'localAddress is any address of the host', async () => {
  await telling({ port: 0, host: '127.0.0.1' }, async (port) => assert.deepEqual(await told({ port, host: '127.0.0.1', localAddress: '127.0.0.2' }), ['127.0.0.2', 'IPv4', '127.0.0.1']));
  const server = await webServer('127.0.0.1');
  assert.equal(await asked({ port: server.address().port, host: '127.0.0.1', localAddress: '127.0.0.2' }), '127.0.0.2');
  server.close();
});
test('an address that the host does not have cannot be its own end', async () => {
  const port = await closedPort();
  assert.deepEqual(shown(await failure({ port, host: '127.0.0.1', localAddress: '192.0.2.1' })), expected('EADDRNOTAVAIL', 'bind', '192.0.2.1', { address: '192.0.2.1' }));
  assert.deepEqual(shown(await failure({ port, host: '127.0.0.1', localAddress: '192.0.2.1', localPort: 45999 })), expected('EADDRNOTAVAIL', 'bind', '192.0.2.1:45999', { address: '192.0.2.1', port: 45999 }));
  assert.deepEqual(shown(await failure({ port, host: '127.0.0.1', localAddress: '::1' })), expected('EINVAL', 'bind', '::1', { address: '::1' }));
});
test('localPort alone takes the port on every address, and an error names the own end', () => telling({ port: 0, host: '127.0.0.1' }, async (port) => {
  const localPort = await closedPort();
  const socket = net.connect({ port, host: '127.0.0.1', localPort });
  await once(socket, 'connect');
  assert.equal(socket.localPort, localPort);
  socket.destroy();
  const dead = await closedPort(), chosen = await closedPort();
  assert.deepEqual(shown(await failure({ port: dead, host: '127.0.0.1', localPort: chosen })),
    expected('ECONNREFUSED', 'connect', `127.0.0.1:${dead} - Local (0.0.0.0:${chosen})`, { address: '127.0.0.1', port: dead, localAddress: '0.0.0.0', localPort: chosen }));
  assert.deepEqual(shown(await failure({ port: dead, host: '127.0.0.1', localPort: port, localAddress: '127.0.0.1' })), expected('EADDRINUSE', 'bind', `127.0.0.1:${port}`, { address: '127.0.0.1', port }));
}));
test('a refusal tells the address', async () => {
  const port = await closedPort(), seen = [];
  const socket = net.connect(port, '127.0.0.1');
  for (const name of ['connectionAttempt', 'connectionAttemptFailed', 'error', 'close']) socket.on(name, (...args) => seen.push([name, ...args.map((one) => one?.code ?? one)]));
  await new Promise((resolve) => socket.on('close', resolve));
  assert.deepEqual(seen, [['connectionAttempt', '127.0.0.1', port, 4], ['connectionAttemptFailed', '127.0.0.1', port, 4, 'ECONNREFUSED'], ['error', 'ECONNREFUSED'], ['close', true]]);
  assert.deepEqual(shown(await failure({ port, host: '127.0.0.1' })), expected('ECONNREFUSED', 'connect', `127.0.0.1:${port}`, { address: '127.0.0.1', port }));
});
test('an address without a route fails at once, and names the end of the socket', async () => {
  const error = await failure({ port: 80, host: '224.0.0.1' });
  assert.deepEqual([error.message, error.code, error.syscall, error.address, error.port], [`connect ${error.code} 224.0.0.1:80 - Local (0.0.0.0:0)`, 'ENETUNREACH', 'connect', '224.0.0.1', 80]);
  assert.equal(error.errno, -code('ENETUNREACH'));
});
test('a connect that nobody answers does not hold the event loop', async () => {
  const socket = net.connect(9, '192.0.2.1');
  socket.on('error', () => {});
  let turns = 0;
  const began = performance.now();
  while (performance.now() - began < 60) { await new Promise((resolve) => setImmediate(resolve)); turns++; }
  assert.ok(turns > 10, `${turns} turns`);
  assert.equal(socket.connecting || socket.destroyed, true);
  socket.destroy();
});
test('setTimeout, a signal and destroy end a connect that nobody answers', async () => {
  const timed = net.connect({ port: 9, host: '192.0.2.1', timeout: 30 });
  let refused = false;
  const ended = new Promise((resolve) => { timed.on('timeout', resolve).on('error', () => { refused = true; resolve(); }); });
  await ended;
  timed.destroy();
  if (refused) return; // a network that refuses such addresses at once
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 20);
  const error = await failure({ port: 9, host: '192.0.2.1', signal: stop.signal });
  assert.deepEqual([error.name, error.code], ['AbortError', 'ABORT_ERR']);
  const request = http.get({ host: '192.0.2.1', port: 9, timeout: 30 });
  request.on('timeout', () => request.destroy(new Error('too late')));
  assert.equal((await once(request, 'error'))[0].message, 'too late');
});
test('a socket destroyed before its connect began never begins', async () => {
  const socket = net.connect(await closedPort(), '127.0.0.1'), seen = [];
  for (const name of ['connectionAttempt', 'lookup', 'connect', 'error']) socket.on(name, () => seen.push(name));
  assert.equal(socket.connecting, true);
  socket.destroy();
  await once(socket, 'close');
  assert.deepEqual(seen, []);
});
test('names are looked up, with the options of Node', () => telling({ port: 0, host: '127.0.0.1' }, async (port) => {
  const seen = [], lookup = (host, options, done) => { seen.push([host, options]); done(null, options.all ? [{ address: '127.0.0.1', family: 4 }] : '127.0.0.1', 4); };
  const hints = process.platform === 'win32' ? 0 : dns.ADDRCONFIG;
  for (const more of [{}, { family: 4 }, { family: 'IPv4' }, { family: 0, hints: dns.V4MAPPED }, { autoSelectFamily: false }, { localAddress: '127.0.0.1' }]) await told({ port, host: 'server.example', lookup, ...more });
  assert.deepEqual(seen, [
    ['server.example', { family: undefined, hints, all: true }], ['server.example', { family: 4, hints: 0 }], ['server.example', { family: 4, hints: 0 }],
    ['server.example', { family: 0, hints: dns.V4MAPPED, all: true }], ['server.example', { family: undefined, hints }], ['server.example', { family: undefined, hints }],
  ]);
}));
test('dns.lookup, also one that a test put there, finds the names of net and http', async () => {
  const server = await webServer('127.0.0.1'), { port } = server.address();
  const original = dns.lookup, seen = [];
  dns.lookup = (host, options, done) => { seen.push(host); answering('127.0.0.1')(host, options, done); };
  try {
    for (const host of ['server.example', undefined]) { const socket = net.connect({ port, host }); await once(socket, 'connect'); socket.destroy(); }
    assert.equal(await asked({ port, host: 'web.example' }), '127.0.0.1');
  } finally { dns.lookup = original; server.close(); }
  assert.deepEqual(seen, ['server.example', 'localhost', 'web.example']);
});
test('a name that nobody has', async () => {
  const error = await failure({ port: 80, host: 'nobody..invalid' });
  assert.ok(['ENOTFOUND', 'EAI_AGAIN'].includes(error.code), error.code);
  assert.deepEqual([error.message, error.syscall, error.hostname], [`getaddrinfo ${error.code} nobody..invalid`, 'getaddrinfo', 'nobody..invalid']);
  await assert.rejects(asked({ host: 'nobody..invalid' }), { syscall: 'getaddrinfo' });
});
test('what a lookup must not answer', async () => {
  const wrong = async (found, more) => { const error = await failure({ port: 80, host: 'server.example', lookup: (host, options, done) => done(...found), ...more }); return [error.name, error.code, error.message]; };
  assert.deepEqual(await wrong([null, 'nowhere', 4], { family: 4 }), ['TypeError', 'ERR_INVALID_IP_ADDRESS', 'Invalid IP address: nowhere']);
  assert.deepEqual(await wrong([null, '127.0.0.1', 5], { family: 4 }), ['RangeError', 'ERR_INVALID_ADDRESS_FAMILY', 'Invalid address family: 5 server.example:80']);
  assert.deepEqual(await wrong([null, [{ address: 'nowhere', family: 4 }]]), ['TypeError', 'ERR_INVALID_IP_ADDRESS', 'Invalid IP address: nowhere']);
  assert.deepEqual(await wrong([null, [{ address: '127.0.0.1', family: 5 }]]), ['RangeError', 'ERR_INVALID_ADDRESS_FAMILY', 'Invalid address family: 5 server.example:80']);
});
test('the families take turns, each address once, and one that answers ends it', () => telling({ port: 0, host: '127.0.0.1' }, async (port) => {
  const lookup = answering('224.0.0.1', '224.0.0.2', '224.0.0.1', 'ff0e::1', '127.0.0.1', 'ff0e::2'), tried = [], failed = [];
  const socket = net.connect({ port, host: 'server.example', lookup });
  socket.on('connectionAttempt', (address, to, family) => tried.push([address, to, family]));
  socket.on('connectionAttemptFailed', (address, to, family, error) => failed.push([address, error.address]));
  await once(socket, 'connect');
  const order = ['224.0.0.1', 'ff0e::1', '224.0.0.2', 'ff0e::2', '127.0.0.1'];
  assert.deepEqual(tried, order.map((address) => [address, port, net.isIP(address)]));
  assert.ok(failed.length && failed.every(([address, named]) => address === named), JSON.stringify(failed));
  assert.deepEqual(socket.autoSelectFamilyAttemptedAddresses, order.map((address) => `${address}:${port}`));
  socket.destroy();
}));
when(second, 'an attempt that takes too long is given up for the next address', () => telling({ port: 0, host: '127.0.0.1' }, async (port) => {
  const late = [], began = performance.now();
  let refused = false;
  const socket = net.connect({ port, host: 'server.example', lookup: answering('192.0.2.1', '127.0.0.1'), autoSelectFamilyAttemptTimeout: 40 });
  socket.on('connectionAttemptTimeout', (...args) => late.push(args)).on('connectionAttemptFailed', () => { refused = true; });
  await once(socket, 'connect');
  assert.equal(socket.remoteAddress, '127.0.0.1');
  socket.destroy();
  const dead = await closedPort();
  const error = await failure({ port: dead, host: 'server.example', lookup: answering('192.0.2.1', '127.0.0.1'), autoSelectFamilyAttemptTimeout: 10 });
  assert.deepEqual([error.name, error.message, error.errors.length, error.errors[1].message], ['AggregateError', '', 2, `connect ECONNREFUSED 127.0.0.1:${dead}`]);
  assert.equal(error.code, error.errors[0].code);
  if (refused) return; // a network that refuses such addresses at once
  assert.deepEqual(late, [['192.0.2.1', port, 4]]);
  assert.ok(performance.now() - began >= 38);
  assert.deepEqual(shown(error.errors[0]), expected('ETIMEDOUT', 'connect', `192.0.2.1:${dead}`, { address: '192.0.2.1', port: dead }));
}));
test('a socket destroyed between two attempts stops there', async () => {
  const socket = net.connect({ port: await closedPort(), host: 'server.example', lookup: answering('127.0.0.1', '224.0.0.1') }), seen = [];
  socket.on('error', () => seen.push('error')).on('connectionAttempt', (address) => seen.push(address)).on('connectionAttemptFailed', () => socket.destroy());
  await once(socket, 'close');
  assert.deepEqual(seen, ['127.0.0.1']);
});
test('a write that waited for a connection that never came is told so', async () => {
  const socket = net.connect(await closedPort(), '127.0.0.1'), seen = [];
  socket.on('error', (error) => seen.push(error.code)).write('x', (error) => seen.push(error.code));
  await new Promise((resolve) => socket.on('close', resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(seen.sort(), ['ECONNREFUSED', 'ERR_SOCKET_CLOSED_BEFORE_CONNECTION']);
});
when(link, 'a link-local address with its zone', async () => {
  const host = `${link.address}%${link.name}`;
  await telling({ port: 0, host }, async (port, server) => {
    assert.deepEqual(server.address(), { address: host, family: 'IPv6', port });
    assert.deepEqual(await told({ port, host }), [host, 'IPv6', host]);
  });
});
when(v6, 'IPv6 loopback, by its address and in a URL', async () => {
  const server = await webServer('::1'), { port } = server.address();
  assert.equal(await (await fetch(`http://[::1]:${port}/`)).text(), '::1');
  assert.equal((await failure({ port: await closedPort(), host: '::1' })).address, '::1');
  server.closeAllConnections();
  server.close();
});
test('arguments of connect', () => {
  const wrong = (options, name, message) => assert.throws(() => net.connect(options), { code: name, message });
  wrong({}, 'ERR_MISSING_ARGS', 'The "options" or "port" or "path" argument must be specified');
  wrong({ port: 70000 }, 'ERR_SOCKET_BAD_PORT', 'Port should be >= 0 and < 65536. Received type number (70000).');
  wrong({ port: 'x', host: 'server.example' }, 'ERR_SOCKET_BAD_PORT', "Port should be >= 0 and < 65536. Received type string ('x').");
  wrong({ port: {} }, 'ERR_INVALID_ARG_TYPE', 'The "options.port" property must be one of type number or string. Received an instance of Object');
  wrong({ port: 1, host: 5 }, 'ERR_INVALID_ARG_TYPE', 'The "options.host" property must be of type string. Received type number (5)');
  wrong({ port: 1, host: 'a\0' }, 'ERR_INVALID_ARG_VALUE', "The property 'options.host' must be a string without null bytes. Received 'a\\x00'");
  wrong({ port: 1, localAddress: 'server.example' }, 'ERR_INVALID_IP_ADDRESS', 'Invalid IP address: server.example');
  wrong({ port: 1, localPort: 'x' }, 'ERR_INVALID_ARG_TYPE', "The \"options.localPort\" property must be of type number. Received type string ('x')");
  wrong({ port: 1, autoSelectFamily: 1 }, 'ERR_INVALID_ARG_TYPE', 'The "options.autoSelectFamily" property must be of type boolean. Received type number (1)');
  wrong({ port: 1, autoSelectFamilyAttemptTimeout: 0 }, 'ERR_OUT_OF_RANGE', 'The value of "options.autoSelectFamilyAttemptTimeout" is out of range. It must be >= 1 && <= 2147483647. Received 0');
});
