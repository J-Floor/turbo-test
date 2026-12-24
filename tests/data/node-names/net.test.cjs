const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { once, EventEmitter } = require('node:events');
const http = require('node:http');
const net = require('node:net');
const tls = require('node:tls');
const { Readable } = require('node:stream');
const certificate = require('./certificate.json');
const own = (object, name) => Object.hasOwn(object, name);
const listening = async (server) => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };

test('the state of a socket is on the prototype', async () => {
  const state = ['pending', 'bufferSize', 'bytesRead', 'remoteAddress', 'remotePort', 'remoteFamily', 'localAddress', 'localPort', 'localFamily'];
  assert.deepStrictEqual(state.filter((name) => typeof Object.getOwnPropertyDescriptor(net.Socket.prototype, name)?.get !== 'function'), []);
  const server = net.createServer((socket) => socket.end('hey'));
  assert.deepStrictEqual([server.listening, own(server, 'listening')], [false, false]);
  const port = await listening(server);
  const socket = net.connect(port, '127.0.0.1');
  assert.deepStrictEqual([server.listening, socket.pending, socket.remoteAddress, socket.bytesRead], [true, true, undefined, 0]);
  await once(socket, 'connect');
  assert.deepStrictEqual([socket.pending, socket.remoteAddress, socket.remotePort, socket.remoteFamily, state.filter((name) => own(socket, name))], [false, '127.0.0.1', port, 'IPv4', []]);
  let text = '';
  socket.on('data', (chunk) => { text += chunk; });
  await once(socket, 'close');
  assert.deepStrictEqual([text, socket.bytesRead], ['hey', 3]);
  await server[Symbol.asyncDispose]();
  assert.strictEqual(server.listening, false);
});

test('a server is closed by its asyncDispose', async () => {
  const server = http.createServer((request, response) => response.end('ok'));
  const port = await listening(server);
  assert.strictEqual(await fetch(`http://127.0.0.1:${port}`).then((response) => response.text()), 'ok');
  await server[Symbol.asyncDispose]();
  assert.strictEqual(server.listening, false);
  assert.strictEqual(typeof tls.Server.prototype[Symbol.asyncDispose], 'function');
});

test('an emitter can catch what its listeners reject', async () => {
  const caught = [];
  const plain = new EventEmitter({ captureRejections: true });
  plain.on('error', (error) => caught.push(error.message));
  plain.on('go', async () => { throw new Error('first'); });
  plain.emit('go');
  const handled = new EventEmitter({ captureRejections: true });
  handled[EventEmitter.captureRejectionSymbol] = (error, name, ...rest) => caught.push([error.message, name, rest]);
  handled.on('go', async () => { throw new Error('second'); });
  handled.emit('go', 1, 2);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepStrictEqual(caught, ['first', ['second', 'go', [1, 2]]]);
  assert.throws(() => new EventEmitter({ captureRejections: 1 }), { code: 'ERR_INVALID_ARG_TYPE' });
  const stream = new Readable({ captureRejections: true, read() {} });
  stream.on('data', async () => { throw new Error('third'); });
  stream.push('a');
  assert.strictEqual((await once(stream, 'error'))[0].message, 'third');
});

test('a request whose listener rejects is answered with 500', async () => {
  EventEmitter.captureRejections = true;
  let server;
  try { server = http.createServer(async () => { throw new Error('inside'); }); } finally { EventEmitter.captureRejections = false; }
  const response = await fetch(`http://127.0.0.1:${await listening(server)}`);
  assert.strictEqual(response.status, 500);
  await response.text();
  await server[Symbol.asyncDispose]();
});

test('the certificate of the own side', async () => {
  const server = tls.createServer(certificate, (socket) => socket.end());
  const seen = once(server, 'secureConnection');
  const client = tls.connect({ port: await listening(server), host: '127.0.0.1', rejectUnauthorized: false });
  client.resume();
  const [socket] = await seen;
  assert.strictEqual(socket.getX509Certificate().fingerprint256, client.getPeerX509Certificate().fingerprint256);
  assert.strictEqual(socket.getCertificate().fingerprint256, client.getPeerCertificate().fingerprint256);
  assert.deepStrictEqual([client.getX509Certificate(), Object.keys(client.getCertificate())], [undefined, []]);
  await once(client, 'close');
  await server[Symbol.asyncDispose]();
});

test('the other names of tls', () => {
  const context = tls.createSecureContext();
  assert.ok(context instanceof tls.SecureContext && new tls.SecureContext() instanceof tls.SecureContext);
  const ciphers = tls.getCiphers();
  assert.ok(ciphers.includes('tls_aes_128_gcm_sha256') && ciphers.includes('ecdhe-rsa-aes128-gcm-sha256'));
  const out = {};
  tls.convertALPNProtocols(['h2', 'http/1.1'], out);
  assert.strictEqual(out.ALPNProtocols.toString('latin1'), '\u0002h2\u0008http/1.1');
  assert.throws(() => tls.convertALPNProtocols(['a'.repeat(300)], {}), { code: 'ERR_OUT_OF_RANGE' });
});

test('keys from a session, and the roots that are trusted', async () => {
  let theirs;
  const server = tls.createServer(certificate, (socket) => {
    theirs = socket.exportKeyingMaterial(20, 'EXPORTER-made-up');
    assert.strictEqual(socket.getEphemeralKeyInfo(), null);
    socket.end();
  });
  const port = await listening(server);
  const connect = (options) => tls.connect({ port, host: '127.0.0.1', ecdhCurve: 'auto', checkServerIdentity() {}, ...options });
  const client = connect({ rejectUnauthorized: false });
  assert.throws(() => client.exportKeyingMaterial(20, 'a'), { code: 'ERR_TLS_INVALID_STATE' });
  await once(client, 'secureConnect');
  const own = [undefined, Buffer.from('context')].map((context) => client.exportKeyingMaterial(20, 'EXPORTER-made-up', context));
  assert.strictEqual(typeof client.getEphemeralKeyInfo(), 'object');
  assert.throws(() => client.exportKeyingMaterial(0, 'a'), { code: 'ERR_OUT_OF_RANGE' });
  client.resume();
  await once(client, 'close');
  assert.deepStrictEqual([theirs.equals(own[0]), own[0].equals(own[1])], [true, false]);
  const roots = tls.getCACertificates();
  try {
    tls.setDefaultCACertificates([certificate.cert, Buffer.from(certificate.cert)]);
    assert.deepStrictEqual(tls.getCACertificates().map((pem) => pem.trim()), [certificate.cert.trim()]);
    const trusting = connect({});
    trusting.resume();
    await once(trusting, 'secureConnect');
    assert.strictEqual(trusting.authorized, true);
    await once(trusting, 'close');
    tls.setDefaultCACertificates([]);
    await assert.rejects(once(connect({}), 'secureConnect'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  } finally { tls.setDefaultCACertificates(roots); }
  await server[Symbol.asyncDispose]();
});
