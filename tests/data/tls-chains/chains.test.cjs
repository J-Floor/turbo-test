// Node's verdict on many chains (cases.json, by make-certificates.sh), over tls.connect, https.get and client certificates.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const tls = require('node:tls');
const https = require('node:https');
const { X509Certificate } = require('node:crypto');
const all = require('./cases.json').filter(({ weak, moved }) => !weak && !moved);
// a list that cannot be read is a mistake in the options, before any connection
const UNREADABLE = 'ERR_CRYPTO_OPERATION_FAILED';
const cases = all.filter(({ server }) => server !== UNREADABLE);
const { peerKey: key, ...texts } = require('./certificates.json');

const pem = (names) => names.map((name) => texts[name + '.pem']);
const plain = { key, cert: texts['self.pem'] };
const once = (emitter, name) => new Promise((resolve) => emitter.once(name, resolve));
// what the side that judges is given
const judge = ({ ca, crl, partial }) => ({ ca: pem(ca), ...(crl.length && { crl: crl.map((name) => texts[name + '.crl']) }), ...(partial && { allowPartialTrustChain: true }) });
async function serve(module, options, listener) {
  const server = module.createServer(options, listener);
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port, host: '127.0.0.1' };
}
async function connected(options) {
  const socket = tls.connect(options);
  const verdict = await new Promise((resolve) => {
    socket.on('error', (error) => resolve(error.code));
    socket.on('secureConnect', () => resolve(socket.authorizationError));
  });
  socket.destroy();
  return verdict;
}
async function each(verdict) {
  const wrong = [];
  for (const row of cases) {
    const [found, expected] = await verdict(row);
    if (found !== expected) wrong.push(`${row.name}: ${found}, not ${expected}`);
  }
  assert.deepEqual(wrong, []);
}
const identity = ({ chain }) => ({ key: texts[chain[0] + '.key'] ?? key, cert: pem(chain).join('') });
const skipsNames = { checkServerIdentity() {} };

test('servers, over tls.connect', () => each(async (row) => {
  const { server, ...address } = await serve(tls, identity(row));
  const strict = await connected({ ...address, ...judge(row), ...skipsNames });
  const lax = await connected({ ...address, ...judge(row), ...skipsNames, rejectUnauthorized: false });
  server.close();
  return [strict === lax ? strict : `${strict} but ${lax}`, row.server];
}), 60000);

test('servers, over https.get, with the host name', () => each(async (row) => {
  const { server, ...address } = await serve(https, identity(row), (request, response) => response.end());
  const mismatch = tls.checkServerIdentity('localhost', new X509Certificate(pem(row.chain)[0]).toLegacyObject());
  const found = await new Promise((resolve) => {
    const request = https.get({ ...address, ...judge(row), servername: 'localhost', agent: false }, (response) => { response.resume(); response.on('end', () => resolve(null)); });
    request.on('error', (error) => resolve(error.code));
  });
  server.close();
  return [found, row.server ?? mismatch?.code ?? null];
}), 60000);

test('client certificates', () => each(async (row) => {
  const { server, ...address } = await serve(tls, { ...plain, ...judge(row), requestCert: true, rejectUnauthorized: false });
  const accepted = once(server, 'secureConnection');
  // (an empty ca keeps the client from sending issuers of its own)
  const socket = tls.connect({ ...address, ...identity(row), ca: [], rejectUnauthorized: false });
  const verdict = (await accepted).authorizationError;
  socket.destroy();
  server.close();
  return [verdict ?? null, row.client];
}), 60000);

test('a certificate alone is sent with its issuers from ca', async () => {
  const { server, ...address } = await serve(tls, { ...identity({ chain: ['l8'] }), ca: pem(['r', 'i']) });
  assert.equal(await connected({ ...address, ca: pem(['r']), ...skipsNames }), null);
  server.close();
});

test('a revocation list that cannot be read', () => {
  const rows = all.filter((row) => !cases.includes(row));
  assert.ok(rows.length > 0);
  for (const row of rows) for (const use of [(options) => tls.connect({ port: 1, ...options }), (options) => https.get({ port: 1, agent: false, ...options }).on('error', () => {}), (options) => tls.createServer({ ...plain, ...options })]) {
    assert.throws(() => use(judge(row)), { code: UNREADABLE });
  }
});

// what the server says of a client that asks for localhost, and what comes back when it is strict
async function greeted(module, client, prepare) {
  const seen = [];
  for (const rejectUnauthorized of [false, true]) {
    const listener = module === https ? (request, response) => response.end(String(request.socket.authorizationError)) : (socket) => { socket.on('error', () => {}); socket.end(String(socket.authorizationError)); };
    const server = module.createServer({ ...plain, ca: pem(['r']), requestCert: true, rejectUnauthorized }, listener);
    server.on('tlsClientError', () => {});
    prepare(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const options = { port: server.address().port, host: '127.0.0.1', servername: 'localhost', rejectUnauthorized: false, ...client };
    seen.push(await new Promise((resolve) => {
      const read = (stream) => { let text = ''; stream.on('data', (bytes) => { text += bytes; }); stream.on('end', () => resolve(text)); };
      if (module === https) https.get({ ...options, agent: false }, read).on('error', () => resolve('closed'));
      else read(tls.connect(options).on('error', () => resolve('closed')));
    }));
    server.close();
  }
  return seen.map((text) => text || 'closed');
}
const contexts = async (module) => {
  const good = { ...identity({ chain: ['ok'] }), ca: [] }, own = { key, cert: texts['self.pem'], ca: [] };
  const ask = (client, name, context) => greeted(module, client, (server) => server.addContext(name, context));
  // the context of the name has a store of its own: the public roots, unless it has a ca
  for (const context of [plain, tls.createSecureContext(plain)]) assert.deepEqual(await ask(good, 'localhost', context), ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'closed']);
  assert.deepEqual(await ask(good, 'other.test', plain), ['null', 'null']);
  assert.deepEqual(await ask(good, 'localhost', { ...plain, ca: pem(['self']) }), ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'closed']);
  assert.deepEqual(await ask(own, 'localhost', { ...plain, ca: pem(['self']) }), ['null', 'null']);
  assert.deepEqual(await ask(own, 'other.test', { ...plain, ca: pem(['self']) }), ['DEPTH_ZERO_SELF_SIGNED_CERT', 'closed']);
  assert.deepEqual(await ask(good, 'localhost', { ...plain, ca: pem(['r']), crl: texts['revokes.crl'] }), ['CERT_REVOKED', 'closed']);
  assert.deepEqual(await ask(good, 'localhost', tls.createSecureContext({ ...plain, ca: pem(['r']), crl: texts['clean.crl'] })), ['null', 'null']);
  // the last one that fits the name counts, also once the server listens
  assert.deepEqual(await greeted(module, good, (server) => {
    server.addContext('*', { ...plain, ca: pem(['r']) });
    server.on('listening', () => server.addContext('local*', plain));
  }), ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'closed']);
};
test('clients of an added context, over tls', () => contexts(tls), 30000);
test('clients of an added context, over https', () => contexts(https), 30000);

test('what a peer shows of an identifier that cannot be read', async () => {
  const { server, ...address } = await serve(tls, identity({ chain: ['authoritySerialEmpty'] }));
  const socket = tls.connect({ ...address, ca: pem(['odd']), rejectUnauthorized: false });
  await once(socket, 'secureConnect');
  const shown = socket.getPeerCertificate(true);
  assert.equal(shown.subject.CN, 'localhost');
  assert.equal(shown.issuerCertificate, undefined);
  socket.destroy();
  server.close();
});
