// tls.connect and tls.createServer, under Node and turbo-test.
const test = globalThis.test ?? require('node:test').test;
const assert = require('node:assert/strict');
const tls = require('node:tls');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Keys are generated per run and never stored in the repository.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-tls-sockets-'));
const file = (name) => path.join(directory, name);
function selfSigned(name, host) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=' + host,
    '-addext', 'subjectAltName=DNS:' + host + ',IP:127.0.0.1', '-addext', 'basicConstraints=CA:FALSE', '-keyout', file(name + '.key'), '-out', file(name + '.pem')], { stdio: 'ignore' });
  return { key: fs.readFileSync(file(name + '.key')), cert: fs.readFileSync(file(name + '.pem'), 'utf8') };
}
const server = selfSigned('server', 'localhost');
const host = '127.0.0.1';

const once = (emitter, name) => new Promise((resolve) => emitter.once(name, resolve));
const collect = (socket) => new Promise((resolve, reject) => {
  const chunks = [];
  socket.on('data', (chunk) => chunks.push(chunk));
  socket.on('end', () => resolve(Buffer.concat(chunks)));
  socket.on('error', reject);
});
async function withServer(options, listener, run) {
  const secure = tls.createServer({ ...server, ...options }, listener);
  await new Promise((resolve) => secure.listen(0, host, resolve));
  try { await run(secure.address().port, secure); }
  finally { await new Promise((resolve) => secure.close(resolve)); }
}
const client = (port, options) => tls.connect({ port, host, ca: server.cert, servername: 'localhost', ...options });

test('bytes both ways, what was agreed and an orderly end', () => {
  const seen = [];
  return withServer({ ALPNProtocols: ['b', 'a'] }, (socket) => {
    seen.push([socket.encrypted, socket.servername, socket.alpnProtocol, socket.getProtocol()]);
    socket.on('data', (chunk) => socket.write(chunk));
    socket.on('end', () => socket.end());
  }, async (port) => {
    const socket = client(port, { ALPNProtocols: ['a', 'b'] });
    const received = collect(socket);
    const body = Buffer.alloc(3000000, 7);
    socket.write('early ');
    await once(socket, 'secureConnect');
    assert.deepEqual([socket.authorized, socket.authorizationError, socket.alpnProtocol, socket.getProtocol()], [true, null, 'b', 'TLSv1.3']);
    assert.equal(socket.getPeerCertificate().subject.CN, 'localhost');
    socket.end(body);
    const echoed = await received;
    assert.equal(echoed.length, 6 + body.length);
    assert.equal(String(echoed.subarray(0, 6)), 'early ');
    assert.deepEqual(seen, [[true, 'localhost', 'b', 'TLSv1.3']]);
  });
});

test('an untrusted server is refused, or let through with the reason', () => {
  const failures = [];
  let served = 0;
  return withServer({}, (socket) => { served++; socket.end('hi'); }, async (port, secure) => {
    secure.on('tlsClientError', (error) => failures.push(error));
    const refused = tls.connect({ port, host, servername: 'localhost' });
    assert.equal((await once(refused, 'error')).code, 'DEPTH_ZERO_SELF_SIGNED_CERT');
    const allowed = tls.connect(port, host, { rejectUnauthorized: false, servername: 'localhost' });
    const received = collect(allowed);
    await once(allowed, 'secureConnect');
    assert.deepEqual([allowed.authorized, allowed.authorizationError], [false, 'DEPTH_ZERO_SELF_SIGNED_CERT']);
    assert.equal(String(await received), 'hi');
    allowed.end();
    while (!failures.length) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(served, 1);
  });
});

test('versions, a client certificate and a plain client', () => {
  const identity = selfSigned('client', 'client.test');
  const failures = [];
  return withServer({ minVersion: 'TLSv1.3', requestCert: true, ca: identity.cert }, (socket) => {
    socket.end(String(socket.authorized) + ' ' + socket.getPeerCertificate().subject.CN);
  }, async (port, secure) => {
    secure.on('tlsClientError', (error) => failures.push(error));
    const socket = client(port, identity);
    const received = collect(socket);
    assert.equal(String(await received), 'true client.test');
    const old = client(port, { maxVersion: 'TLSv1.2' });
    await once(old, 'error');
    const plain = net.connect(port, host, () => plain.end('not tls'));
    plain.on('error', () => {});
    plain.resume();
    while (failures.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  });
});
