// Node's verdict on many chains (cases.json, by make-certificates.sh), over tls.connect, https.get and client certificates.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const tls = require('node:tls');
const https = require('node:https');
const { X509Certificate } = require('node:crypto');
const cases = require('./cases.json').filter(({ weak, moved }) => !weak && !moved);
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
