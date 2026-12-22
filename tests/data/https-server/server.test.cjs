// https.createServer and the client's certificate and version options, under Node and turbo-test.
const test = globalThis.test ?? require('node:test').test;
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Keys are generated per run and never stored in the repository.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-https-server-'));
const file = (name) => path.join(directory, name);
const openssl = (...args) => execFileSync('openssl', args, { stdio: 'ignore' });
const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
openssl('req', '-x509', ...key, '-days', '2', '-subj', '/CN=test-ca', '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', file('ca.key'), '-out', file('ca.pem'));
function issue(name, host, usage) {
  openssl('req', '-new', ...key, '-subj', '/CN=' + host, '-keyout', file(name + '.key'), '-out', file(name + '.csr'));
  fs.writeFileSync(file(name + '.ext'), 'basicConstraints=CA:FALSE\nsubjectAltName=DNS:' + host + ',IP:127.0.0.1\nextendedKeyUsage=' + usage + '\n');
  openssl('x509', '-req', '-in', file(name + '.csr'), '-CA', file('ca.pem'), '-CAkey', file('ca.key'), '-CAcreateserial', '-days', '2', '-extfile', file(name + '.ext'), '-out', file(name + '.pem'));
  return { key: fs.readFileSync(file(name + '.key')), cert: fs.readFileSync(file(name + '.pem'), 'utf8') };
}
const server = issue('server', 'localhost', 'serverAuth');
const other = issue('other', 'other.test', 'serverAuth');
const client = issue('client', 'client.test', 'clientAuth');
const wildcard = issue('wildcard', '*.other.test', 'serverAuth');
const ca = fs.readFileSync(file('ca.pem'));
openssl('req', '-x509', ...key, '-days', '2', '-subj', '/CN=self', '-addext', 'basicConstraints=CA:FALSE', '-keyout', file('self.key'), '-out', file('self.pem'));
openssl('req', '-x509', ...key, '-days', '2', '-subj', '/CN=other-ca', '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', file('other-ca.key'), '-out', file('other-ca.pem'));
openssl('req', '-new', ...key, '-subj', '/CN=foreign.test', '-keyout', file('foreign.key'), '-out', file('foreign.csr'));
// (with an extension: without one, OpenSSL 3.0 writes a version 1 certificate)
fs.writeFileSync(file('foreign.ext'), 'extendedKeyUsage=clientAuth\n');
openssl('x509', '-req', '-in', file('foreign.csr'), '-CA', file('other-ca.pem'), '-CAkey', file('other-ca.key'), '-CAcreateserial', '-days', '2', '-extfile', file('foreign.ext'), '-out', file('foreign.pem'));
const foreign = { key: fs.readFileSync(file('foreign.key')), cert: fs.readFileSync(file('foreign.pem')) };
const selfSigned = { key: fs.readFileSync(file('self.key')), cert: fs.readFileSync(file('self.pem')) };

async function withServer(options, run, setup = () => {}) {
  const listener = https.createServer({ ...server, ...options }, (request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => response.end([request.method, body, request.socket.encrypted, request.socket.authorized, request.socket.servername].join(' ')));
  });
  setup(listener);
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  try { await run(listener.address().port, listener); }
  finally { await new Promise((resolve) => listener.close(resolve)); }
}
const send = (port, options, body) => new Promise((resolve, reject) => {
  const request = https.request({ host: '127.0.0.1', port, ca, servername: 'localhost', agent: false, method: body ? 'POST' : 'GET', ...options }, (response) => {
    let text = '';
    response.on('data', (chunk) => { text += chunk; });
    response.on('end', () => resolve(text));
  });
  request.on('error', reject);
  request.end(body);
});

test('requests, bodies and the secureConnection event', () => {
  const seen = [];
  return withServer({}, async (port) => {
    assert.equal(await send(port, {}), 'GET  true false localhost');
    assert.equal(await send(port, {}, 'x'.repeat(100000)), 'POST ' + 'x'.repeat(100000) + ' true false localhost');
    assert.deepEqual(seen, ['TLSv1.3', 'TLSv1.3']);
  }, (listener) => listener.on('secureConnection', (socket) => seen.push(socket.getProtocol())));
});

test('a response larger than the socket buffers arrives whole', async () => {
  const listener = https.createServer(server, (request, response) => response.end('y'.repeat(6000000)));
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  assert.equal((await send(listener.address().port, {})).length, 6000000);
  await new Promise((resolve) => listener.close(resolve));
});

test('the version range of both ends', async () => {
  await withServer({ minVersion: 'TLSv1.3' }, async (port) => {
    assert.equal(await send(port, { minVersion: 'TLSv1.2' }), 'GET  true false localhost');
    await assert.rejects(send(port, { maxVersion: 'TLSv1.2' }));
  });
  await withServer({ maxVersion: 'TLSv1.2', minVersion: 'TLSv1' }, async (port) => {
    assert.equal(await send(port, {}), 'GET  true false localhost');
    await assert.rejects(send(port, { minVersion: 'TLSv1.3' }));
  });
  assert.throws(() => https.createServer({ ...server, minVersion: 'TLSv9' }).listen(0), /TLS protocol version/);
});

test('a certificate by server name', () => withServer({}, async (port) => {
  assert.equal(await send(port, { servername: 'other.test' }), 'GET  true false other.test');
  await assert.rejects(send(port, { servername: 'third.test' }), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
}, (listener) => listener.addContext('other.test', other)));

test('a client certificate', () => withServer({ requestCert: true, ca }, async (port) => {
  assert.equal(await send(port, client), 'GET  true true localhost');
  await assert.rejects(send(port, {}));
}));

test('a certificate let through without rejectUnauthorized says why it does not count', async () => {
  const listener = https.createServer({ ...server, ca, requestCert: true, rejectUnauthorized: false }, (request, response) => {
    response.end(request.socket.authorized + ' ' + request.socket.authorizationError);
  });
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  assert.equal(await send(port, client), 'true null');
  assert.equal(await send(port, {}), 'false UNABLE_TO_GET_ISSUER_CERT');
  assert.equal(await send(port, selfSigned), 'false DEPTH_ZERO_SELF_SIGNED_CERT');
  await new Promise((resolve) => listener.close(resolve));
});

test('a foreign certificate and TLS 1.2 client certificates', async () => {
  const listener = https.createServer({ ...server, ca, requestCert: true, rejectUnauthorized: false, maxVersion: 'TLSv1.2' }, (request, response) => {
    response.end(request.socket.authorized + ' ' + request.socket.authorizationError);
  });
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  assert.equal(await send(port, client), 'true null');
  assert.equal(await send(port, foreign), 'false UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  await new Promise((resolve) => listener.close(resolve));
});

test('certificates changed while listening', () => withServer({}, async (port, listener) => {
  listener.addContext('*.other.test', wildcard);
  assert.equal(await send(port, { servername: 'a.other.test' }), 'GET  true false a.other.test');
  listener.setSecureContext(other);
  await assert.rejects(send(port, {}), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
}));

test('an upgraded client socket takes timeouts over https', async () => {
  const listener = https.createServer(server);
  let peer;
  listener.on('upgrade', (request, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: raw\r\nConnection: Upgrade\r\n\r\n');
    socket.on('end', () => socket.end());
    peer = socket;
  });
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const socket = await new Promise((resolve, reject) => {
    const request = https.request({ host: '127.0.0.1', port: listener.address().port, ca, servername: 'localhost', headers: { Connection: 'Upgrade', Upgrade: 'raw' } });
    request.on('upgrade', (response, stream) => resolve(stream));
    request.on('error', reject);
    request.end();
  });
  socket.setTimeout(0);
  await new Promise((resolve) => socket.setTimeout(30, resolve));
  const closed = new Promise((resolve) => socket.on('close', resolve));
  socket.resume();
  socket.end();
  await closed;
  assert.ok(peer);
  await new Promise((resolve) => listener.close(resolve));
});

test('a bad or mismatched key throws in createServer', () => {
  assert.throws(() => https.createServer({ key: other.key, cert: server.cert }), { code: 'ERR_OSSL_X509_KEY_VALUES_MISMATCH' });
  assert.throws(() => https.createServer({ key: 'x', cert: server.cert }), { code: 'ERR_OSSL_UNSUPPORTED' });
});

test('a rejected handshake reaches tlsClientError', () => {
  let failed;
  const reported = new Promise((resolve) => { failed = resolve; });
  return withServer({}, async (port) => {
    await assert.rejects(send(port, { ca: other.cert }));
    assert.ok((await reported) instanceof Error);
  }, (listener) => listener.on('tlsClientError', failed));
});
