// Bytes, ends, errors and options of TLS connections.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const tls = require('node:tls');
const net = require('node:net');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Keys are generated per run and never stored in the repository.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-tls-transport-'));
const file = (name) => path.join(directory, name);
function selfSigned(name) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=' + name,
    '-addext', 'subjectAltName=DNS:' + name + ',IP:127.0.0.1', '-addext', 'basicConstraints=CA:FALSE', '-keyout', file(name + '.key'), '-out', file(name + '.pem')], { stdio: 'ignore' });
  return { key: fs.readFileSync(file(name + '.key')), cert: fs.readFileSync(file(name + '.pem')) };
}
const identity = selfSigned('localhost');
const other = selfSigned('other.test');
const host = '127.0.0.1';
const listen = (server) => new Promise((resolve) => server.listen(0, host, () => resolve(server.address().port)));
const event = (emitter, name) => new Promise((resolve) => emitter.once(name, (...values) => resolve(values[0])));
const connect = (port, options) => tls.connect({ port, host, ca: identity.cert, ...options });
async function using(server, run) {
  const port = await listen(server);
  try { return await run(port, server); } finally { await new Promise((resolve) => server.close(resolve)); }
}
const quiet = (socket) => socket.on('error', () => {});

test('more bytes than every buffer holds, echoed while they are written', () => using(tls.createServer(identity, (socket) => { quiet(socket); socket.pipe(socket); }), async (port) => {
  const socket = connect(port);
  const body = Buffer.alloc(20e6, 'turbo');
  const chunks = [];
  socket.on('data', (chunk) => chunks.push(chunk));
  socket.end(body);
  const failure = await Promise.race([event(socket, 'close').then(() => null), event(socket, 'error')]);
  assert.equal(failure, null);
  assert.equal(Buffer.concat(chunks).equals(body), true);
}), 30000);

test('both ends write before either reads', () => using(tls.createServer(identity, (socket) => {
  quiet(socket);
  let size = 0;
  socket.write(Buffer.alloc(8e6));
  socket.on('data', (chunk) => { size += chunk.length; });
  socket.on('end', () => socket.end(String(size)));
}), async (port) => {
  const socket = connect(port);
  let size = 0, last;
  socket.end(Buffer.alloc(9e6));
  socket.on('data', (chunk) => { size += chunk.length; last = chunk; });
  await event(socket, 'end');
  assert.equal(size, 8e6 + 7);
  assert.equal(last.subarray(-7).toString(), '9000000');
}), 30000);

test('a large https body both ways at once', () => using(https.createServer(identity, (request, response) => request.pipe(response)), async (port) => {
  const request = https.request({ port, host, ca: identity.cert, servername: 'localhost', method: 'POST', agent: false });
  const answered = event(request, 'response');
  request.end(Buffer.alloc(12e6, 1));
  let size = 0;
  const response = await answered;
  response.on('data', (chunk) => { size += chunk.length; });
  await event(response, 'end');
  assert.equal(size, 12e6);
}), 30000);

test('a peer that leaves during the handshake', async () => {
  await using(net.createServer((socket) => { quiet(socket); socket.end(); socket.resume(); }), async (port) => {
    const error = await event(connect(port), 'error');
    assert.deepEqual([error.code, error.message], ['ECONNRESET', 'Client network socket disconnected before secure TLS connection was established']);
  });
  await using(tls.createServer(identity), async (port, server) => {
    const plain = net.connect(port, host, () => plain.end());
    plain.resume();
    const error = await event(server, 'tlsClientError');
    assert.deepEqual([error.code, error.message], ['ECONNRESET', 'socket hang up']);
  });
  await using(net.createServer((socket) => { quiet(socket); socket.resume(); socket.write('220 hello\r\n'); }), async (port) => {
    assert.equal((await event(connect(port), 'error')).code, 'ERR_SSL_WRONG_VERSION_NUMBER');
  });
});

test('alerts before and after the client is secure', async () => {
  const failures = [];
  const watched = (options) => tls.createServer({ ...identity, ...options }, quiet).on('tlsClientError', (error) => failures.push(error.code));
  await using(watched({ requestCert: true, ca: other.cert }), async (port) => {
    const socket = connect(port);
    await event(socket, 'secureConnect');
    assert.equal((await event(socket, 'error')).code, 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED');
  });
  await using(watched({ ALPNProtocols: ['h2'] }), async (port) => {
    assert.equal((await event(connect(port, { ALPNProtocols: ['x'] }), 'error')).code, 'ERR_SSL_TLSV1_ALERT_NO_APPLICATION_PROTOCOL');
  });
  await using(watched({ minVersion: 'TLSv1.3' }), async (port) => {
    assert.equal((await event(connect(port, { maxVersion: 'TLSv1.2' }), 'error')).code, 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION');
  });
  assert.deepEqual(failures, ['ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE', 'ERR_SSL_NO_APPLICATION_PROTOCOL', 'ERR_SSL_UNSUPPORTED_PROTOCOL']);
});

test('ALPNProtocols in every form', () => using(tls.createServer({ ...identity, ALPNProtocols: Buffer.from('\x02h2\x01x') }, (socket) => socket.end()), async (port) => {
  for (const [names, agreed] of [[Buffer.from('\x01x'), 'x'], [new Uint8Array([1, 120, 2, 104, 50]), 'h2'], [['x'], 'x'], [undefined, false]]) {
    const socket = connect(port, { ALPNProtocols: names });
    socket.resume();
    await event(socket, 'secureConnect');
    assert.equal(socket.alpnProtocol, agreed);
    await event(socket, 'close');
  }
}));

test('options that ask for nothing, servername and secureProtocol', () => {
  const names = [];
  return using(tls.createServer(identity, (socket) => { names.push(socket.servername); socket.end(); }), async (port) => {
    const finish = async (options) => { const socket = connect(port, options); socket.resume(); await event(socket, 'secureConnect'); const protocol = socket.getProtocol(); await event(socket, 'close'); return protocol; };
    assert.equal(await finish({ host: 'localhost', socket: null, session: null, localAddress: null, crl: null, pfx: null }), 'TLSv1.3');
    assert.equal(await finish({ servername: 'localhost', secureProtocol: 'TLSv1_2_method' }), 'TLSv1.2');
    assert.deepEqual(names, [false, 'localhost']);
  });
});

test('a server without a certificate, until it gets one', () => using(tls.createServer({}, (socket) => socket.end()), async (port, server) => {
  const failed = event(server, 'tlsClientError');
  assert.match((await event(connect(port), 'error')).code, /^ERR_SSL_/);
  assert.match((await failed).code, /^ERR_SSL_/);
  server.setSecureContext(identity);
  server.addContext('*.test', other);
  for (const options of [{}, { servername: 'other.test', ca: other.cert }]) {
    const socket = connect(port, options);
    socket.resume();
    await event(socket, 'secureConnect');
    await event(socket, 'close');
  }
}));

test('what a socket says of the connection', () => using(tls.createServer(identity, (socket) => socket.end()), async (port) => {
  const socket = connect(port, { maxVersion: 'TLSv1.2' });
  assert.equal(socket instanceof tls.TLSSocket && socket instanceof net.Socket, true);
  await event(socket, 'secureConnect');
  const cipher = socket.getCipher();
  assert.match(cipher.name, /^ECDHE-ECDSA-(AES\d+-GCM-SHA\d+|CHACHA20-POLY1305)$/);
  assert.match(cipher.standardName, /^TLS_ECDHE_ECDSA_WITH_/);
  assert.equal(cipher.version, 'TLSv1.2');
  const legacy = socket.getPeerCertificate(true), certificate = socket.getPeerX509Certificate();
  assert.deepEqual([legacy.subject.CN, legacy.subjectaltname, legacy.fingerprint], ['localhost', 'DNS:localhost, IP Address:127.0.0.1', certificate.fingerprint]);
  assert.equal(legacy.issuerCertificate, legacy);
  assert.equal(socket.isSessionReused(), false);
  socket.resume();
  await event(socket, 'close');
}));

test('handshakeTimeout and a Unix path', async () => {
  await using(tls.createServer({ ...identity, handshakeTimeout: 60 }), async (port, server) => {
    const plain = net.connect(port, host);
    plain.resume();
    quiet(plain);
    assert.equal((await event(server, 'tlsClientError')).code, 'ERR_TLS_HANDSHAKE_TIMEOUT');
    plain.destroy();
  });
  const server = tls.createServer(identity, (socket) => socket.end('over a path'));
  await new Promise((resolve) => server.listen(file('socket'), resolve));
  const socket = tls.connect({ path: file('socket'), ca: identity.cert });
  assert.equal(String(await event(socket, 'data')), 'over a path');
  await new Promise((resolve) => server.close(resolve));
});

test('a connection listener that destroys the socket keeps the client from being secure', () => using(tls.createServer(identity), async (port, server) => {
  server.on('connection', (socket) => socket.destroy());
  for (let round = 0; round < 12; round++) {
    const seen = [];
    const socket = connect(port);
    for (const name of ['secureConnect', 'error']) socket.on(name, (error) => seen.push(error?.code ?? name));
    await event(socket, 'close');
    assert.deepEqual(seen, ['ECONNRESET']);
  }
}));

test('the secure event and the issuer of a trusted certificate', () => {
  const order = [];
  const server = tls.createServer(identity, (socket) => { order.push('secureConnection'); socket.on('secure', () => order.push('server secure')); quiet(socket); socket.end(); });
  return using(server, async (port) => {
    const socket = connect(port);
    socket.on('secure', () => order.push('secure'));
    socket.on('secureConnect', () => order.push('secureConnect'));
    socket.resume();
    await event(socket, 'secureConnect');
    assert.equal(socket.getPeerCertificate(true).issuerCertificate.fingerprint256, socket.getPeerCertificate().fingerprint256);
    await event(socket, 'close');
    assert.ok(order.indexOf('secureConnect') < order.indexOf('secure'));
  });
});

test('contexts by a pattern', () => using(tls.createServer(identity, (socket) => socket.end()), async (port, server) => {
  const named = async (servername) => {
    const socket = connect(port, { servername, rejectUnauthorized: false });
    socket.resume();
    await event(socket, 'secureConnect');
    const { CN } = socket.getPeerCertificate().subject;
    await event(socket, 'close');
    return CN;
  };
  server.addContext('q*.test', other);
  assert.deepEqual([await named('QX.test'), await named('q.x.test'), await named('x.test')], ['other.test', 'localhost', 'localhost']);
  server.addContext('*', other);
  assert.deepEqual([await named('localhost'), await named('a.b'), await named('')], ['other.test', 'localhost', 'localhost']);
}));

test('values that ask for nothing, and values that are mistakes', async () => {
  for (const requestCert of [1, {}, 'yes']) {
    await using(tls.createServer({ ...identity, requestCert }, (socket) => socket.end('fine')), async (port) => {
      assert.equal(String(await event(connect(port), 'data')), 'fine');
    });
  }
  for (const [options, code] of [
    [{ crl: '' }, 'ERR_CRYPTO_OPERATION_FAILED'], [{ checkServerIdentity: null }, 'ERR_INVALID_ARG_TYPE'], [{ ca: 5 }, 'ERR_INVALID_ARG_TYPE'],
    [{ ALPNProtocols: Buffer.from([5, 97]) }, 'ERR_INVALID_ARG_VALUE'], [{ ALPNProtocols: Buffer.from([1, 97, 0]) }, 'ERR_INVALID_ARG_VALUE'], [{ ALPNProtocols: [''] }, 'ERR_INVALID_ARG_VALUE'],
  ]) assert.throws(() => tls.connect({ port: 1, ...options }), { code });
});

test('ca with text that is no certificate, and rejectUnauthorized against the environment', () => using(https.createServer(identity, (request, response) => response.end()), async (port) => {
  const ask = (options) => new Promise((resolve) => {
    https.get({ port, host, servername: 'localhost', agent: false, ...options }, (response) => { response.resume(); response.on('end', () => resolve('answered')); }).on('error', (error) => resolve(error.code));
  });
  assert.equal(await ask({ ca: ['text', identity.cert] }), 'answered');
  assert.equal(await ask({ ca: 'text' }), 'DEPTH_ZERO_SELF_SIGNED_CERT');
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  try {
    assert.equal(await ask({}), 'answered');
    assert.equal(await ask({ rejectUnauthorized: undefined }), 'DEPTH_ZERO_SELF_SIGNED_CERT');
  } finally { delete process.env.NODE_TLS_REJECT_UNAUTHORIZED; }
}));

test('an error of a secure socket that nobody listens to', async () => {
  const failures = [];
  const server = tls.createServer(identity).on('tlsClientError', (error) => failures.push(error.message));
  await using(server, async (port) => {
    const accepted = event(server, 'secureConnection');
    const client = quiet(connect(port));
    const socket = await accepted;
    const closed = event(socket, 'close');
    socket.destroy(new Error('lost'));
    assert.equal(await closed, true);
    client.destroy();
  });
  assert.deepEqual(failures, []);
});
