// Who is trusted over tls.connect and tls.createServer, and which options say so.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const tls = require('node:tls');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Keys are generated per run and never stored in the repository.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-tls-trust-'));
const file = (name) => path.join(directory, name);
const openssl = (...args) => execFileSync('openssl', args, { stdio: 'ignore', cwd: directory });
const read = (name) => fs.readFileSync(file(name));
const newKey = (name) => openssl('genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-out', name + '.key');
const LOCAL = 'subjectAltName=DNS:localhost,IP:127.0.0.1';
const CA = 'basicConstraints=critical,CA:TRUE', LEAF = 'basicConstraints=CA:FALSE';
// a self-signed certificate
function own(name, subject, extensions, key = name) {
  if (key === name) newKey(name);
  openssl('req', '-x509', '-new', '-key', key + '.key', '-days', '3', '-subj', '/CN=' + subject, ...extensions.flatMap((one) => ['-addext', one]), '-out', name + '.pem');
}
// one that `issuer` signed
function issued(name, subject, issuer, serial, extensions) {
  newKey(name);
  fs.writeFileSync(file(name + '.ext'), extensions.join('\n') + '\n');
  openssl('req', '-new', '-key', name + '.key', '-subj', '/CN=' + subject, '-out', name + '.csr');
  openssl('x509', '-req', '-in', name + '.csr', '-CA', issuer + '.pem', '-CAkey', issuer + '.key', '-set_serial', String(serial), '-days', '3', '-extfile', name + '.ext', '-out', name + '.pem');
}
own('plain', 'localhost', [LEAF, LOCAL]);
own('authority', 'localhost', [CA, LOCAL]);
own('renewed', 'localhost', [CA, LOCAL], 'authority');
own('signOnly', 'localhost', [CA, LOCAL, 'keyUsage=critical,keyCertSign']);
own('named', 'Localhost', [LEAF]);
own('root', 'test root', [CA, 'keyUsage=critical,keyCertSign,cRLSign']);
issued('good', 'localhost', 'root', 10, [LEAF, LOCAL]);
issued('revoked', 'localhost', 'root', 11, [LEAF, LOCAL]);
issued('issuedAuthority', 'localhost', 'root', 12, ['basicConstraints=CA:TRUE', LOCAL]);
issued('clientOnly', 'localhost', 'root', 13, [LEAF, LOCAL, 'extendedKeyUsage=clientAuth']);
issued('between', 'between', 'root', 14, [CA]);
issued('far', 'localhost', 'between', 15, [LEAF, LOCAL]);
fs.writeFileSync(file('crl.cnf'), '[ca]\ndefault_ca=c\n[c]\ndatabase=index.txt\ncrlnumber=crlnumber\ndefault_md=sha256\ndefault_crl_days=3\ncrl_extensions=e\n[e]\nauthorityKeyIdentifier=keyid:always\n');
fs.writeFileSync(file('index.txt'), 'R\t490101000000Z\t250101000000Z\t0B\tunknown\t/CN=localhost\n');
fs.writeFileSync(file('crlnumber'), '01\n');
openssl('ca', '-gencrl', '-config', 'crl.cnf', '-keyfile', 'root.key', '-cert', 'root.pem', '-out', 'crl.pem');
const crl = read('crl.pem');
const pair = (name) => ({ key: read((name === 'renewed' ? 'authority' : name) + '.key'), cert: read(name + '.pem') });

// what both ends say of one connection
async function meet(serverOptions, clientOptions) {
  const seen = { client: undefined, server: undefined };
  const server = tls.createServer(serverOptions, (socket) => { socket.on('error', () => {}); seen.server = [socket.authorized, socket.authorizationError]; socket.end(); });
  const failed = new Promise((resolve) => server.on('tlsClientError', (error) => { seen.server = error.code; resolve(); }));
  const secured = new Promise((resolve) => server.on('secureConnection', resolve));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const socket = tls.connect({ port: server.address().port, host: '127.0.0.1', servername: 'localhost', ...clientOptions });
  socket.on('secureConnect', () => { seen.client = [socket.authorized, socket.authorizationError]; });
  socket.on('error', (error) => { seen.client = error.code; seen.message = error.message; });
  socket.resume();
  await new Promise((resolve) => socket.on('close', resolve));
  await Promise.race([failed, secured]);
  await new Promise((resolve) => server.close(resolve));
  return seen;
}
const asked = (name, trusted, options) => meet(pair(name), { ca: trusted && [trusted].flat().map((one) => read(one + '.pem')), ...options });
const YES = [true, null];

test('a self-signed certificate counts when ca names exactly it', async () => {
  for (const name of ['plain', 'authority', 'named']) {
    assert.deepEqual((await asked(name, name)).client, YES, name);
    const refused = await asked(name);
    assert.deepEqual([refused.client, refused.server], ['DEPTH_ZERO_SELF_SIGNED_CERT', 'ECONNRESET'], name);
    assert.match(refused.message, /^self-signed certificate/);
    assert.deepEqual((await asked(name, undefined, { rejectUnauthorized: false })).client, [false, 'DEPTH_ZERO_SELF_SIGNED_CERT'], name);
  }
  assert.equal((await asked('renewed', 'authority')).client, 'DEPTH_ZERO_SELF_SIGNED_CERT');
  assert.equal((await asked('signOnly', 'signOnly')).client, 'INVALID_PURPOSE');
});

test('a chain counts when ca has its root', async () => {
  assert.deepEqual((await asked('good', 'root')).client, YES);
  assert.deepEqual((await asked('issuedAuthority', 'root')).client, YES);
  assert.deepEqual((await asked('far', ['between', 'root'])).client, YES);
  assert.equal((await asked('good', 'plain')).client, 'UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  assert.equal((await asked('issuedAuthority', 'authority')).client, 'UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  assert.equal((await asked('clientOnly', 'root')).client, 'INVALID_PURPOSE');
  assert.notDeepEqual((await asked('far', 'between')).client, YES);
  assert.deepEqual((await asked('far', 'between', { allowPartialTrustChain: true })).client, YES);
});

test('client certificates by the same rules', async () => {
  for (const maxVersion of ['TLSv1.2', 'TLSv1.3']) {
    const client = (name, trusted, options) => meet({ ...pair('plain'), requestCert: true, ca: read(trusted + '.pem'), maxVersion, ...options }, { ca: read('plain.pem'), ...(name && pair(name)) });
    for (const [name, trusted] of [['authority', 'authority'], ['plain', 'plain'], ['clientOnly', 'root'], ['issuedAuthority', 'root']]) {
      assert.deepEqual((await client(name, trusted)).server, YES, name);
    }
    for (const [name, trusted] of [['authority', 'root'], ['renewed', 'authority'], ['good', 'authority'], ['signOnly', 'signOnly']]) {
      assert.equal((await client(name, trusted)).server, 'ECONNRESET', name);
    }
    assert.equal((await client(undefined, 'root')).server, 'ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE');
    const lax = { rejectUnauthorized: false };
    assert.deepEqual((await client('authority', 'root', lax)).server, [false, 'DEPTH_ZERO_SELF_SIGNED_CERT']);
    assert.deepEqual((await client(undefined, 'root', lax)).server, [false, 'UNABLE_TO_GET_ISSUER_CERT']);
  }
});

test('crl on either end', async () => {
  const ca = read('root.pem');
  assert.deepEqual((await asked('good', 'root', { crl })).client, YES);
  const { client, message } = await asked('revoked', 'root', { crl });
  assert.deepEqual([client, message], ['CERT_REVOKED', 'certificate revoked']);
  const server = { ...pair('plain'), requestCert: true, ca, crl };
  assert.deepEqual((await meet(server, { ca: read('plain.pem'), ...pair('good') })).server, YES);
  assert.equal((await meet(server, { ca: read('plain.pem'), ...pair('revoked') })).server, 'ECONNRESET');
  assert.throws(() => tls.createSecureContext({ crl: 'junk' }), { code: 'ERR_CRYPTO_OPERATION_FAILED' });
});

test('checkServerIdentity', () => {
  const verdict = (host, names, CN) => tls.checkServerIdentity(host, { subject: CN === undefined ? {} : { CN }, subjectaltname: names })?.reason;
  const cases = [
    ['a.test', 'DNS:a.test'], ['A.TEST.', 'DNS:a.test'], ['a.test', 'DNS:b.test', 'a.test'], ['a.b.test', 'DNS:*.b.test'], ['b.test', 'DNS:*.b.test'], ['a.a.b.test', 'DNS:*.b.test'],
    ['a.test', 'DNS:*.test'], ['fooz.b.test', 'DNS:f*z.b.test'], ['fz.b.test', 'DNS:f*zz.b.test'], ['xn--a.b.test', 'DNS:xn--*.b.test'], ['a.b.test', 'DNS:**.b.test'], ['a.b.test', 'DNS:a.*.test'],
    ['127.0.0.1', 'IP Address:127.0.0.1'], ['127.0.0.1', 'DNS:127.0.0.1'], ['::1', 'IP Address:0:0:0:0:0:0:0:1'], ['::2', 'DNS:x, IP Address:0:0:0:0:0:0:0:1'], ['127.0.0.1', undefined, '127.0.0.1'],
    ['a.test', undefined, 'a.test'], ['a.b.test', undefined, ['x.test', '*.b.test']], ['a.test', undefined, 'b.test'], ['a.test', undefined, undefined], ['a.test', 'URI:http://a.test/', 'a.test'],
    ['good.test', 'DNS:"bad.test, DNS:good.test"'], ['bad.test', 'DNS:"bad.test", DNS:other.test'], ['a..b.test', 'DNS:a..b.test'], ['bücher.b.test', 'DNS:xn--bcher-kva.b.test'],
  ];
  // Node 24's answers
  const expected = [
    undefined, undefined, "Host: a.test. is not in the cert's altnames: DNS:b.test", undefined, "Host: b.test. is not in the cert's altnames: DNS:*.b.test", "Host: a.a.b.test. is not in the cert's altnames: DNS:*.b.test",
    "Host: a.test. is not in the cert's altnames: DNS:*.test", undefined, "Host: fz.b.test. is not in the cert's altnames: DNS:f*zz.b.test", "Host: xn--a.b.test. is not in the cert's altnames: DNS:xn--*.b.test", "Host: a.b.test. is not in the cert's altnames: DNS:**.b.test", "Host: a.b.test. is not in the cert's altnames: DNS:a.*.test",
    undefined, "IP: 127.0.0.1 is not in the cert's list: ", undefined, "IP: ::2 is not in the cert's list: ::1", "IP: 127.0.0.1 is not in the cert's list: ",
    undefined, undefined, "Host: a.test. is not cert's CN: b.test", 'Cert does not contain a DNS name', undefined,
    'Host: good.test. is not in the cert\'s altnames: DNS:"bad.test, DNS:good.test"', undefined, "Host: a..b.test. is not in the cert's altnames: DNS:a..b.test", undefined,
  ];
  cases.forEach((one, at) => assert.equal(verdict(...one), expected[at], JSON.stringify(one)));
  const cert = { subject: { CN: 'b.test' } };
  const error = tls.checkServerIdentity('a.test.', cert);
  assert.deepEqual([error.code, error.host, error.cert === cert], ['ERR_TLS_CERT_ALTNAME_INVALID', 'a.test', true]);
  assert.throws(() => tls.checkServerIdentity('a.test', { subjectaltname: 'DNS:"a' }), { code: 'ERR_TLS_CERT_ALTNAME_FORMAT' });
});

test('the identity check of a connection, the default one and the caller\'s', async () => {
  const other = await asked('plain', 'plain', { servername: 'other.test' });
  assert.deepEqual([other.client, other.server], ['ERR_TLS_CERT_ALTNAME_INVALID', 'ECONNRESET']);
  assert.match(other.message, /Host: other\.test\. is not in the cert's altnames: DNS:localhost, IP Address:127\.0\.0\.1$/);
  const calls = [];
  const checkServerIdentity = (host, certificate) => { calls.push([host, certificate.subject.CN]); return undefined; };
  assert.deepEqual((await asked('plain', 'plain', { servername: 'other.test', checkServerIdentity })).client, YES);
  assert.deepEqual(calls, [['other.test', 'localhost']]);
  const pinned = await asked('plain', 'plain', { checkServerIdentity: () => new Error('pin') });
  assert.deepEqual([pinned.client, pinned.message, pinned.server], [undefined, 'pin', 'ECONNRESET']);
  await asked('plain', undefined, { checkServerIdentity: () => { throw new Error('asked about an untrusted chain'); } });
});

test('contexts and their mistakes', async () => {
  const code = (options) => { try { tls.createSecureContext(options); return 'fine'; } catch (error) { return error.code; } };
  assert.equal(code({ key: 'x', cert: 'y' }), 'ERR_OSSL_PEM_NO_START_LINE');
  assert.equal(code({ key: 'x' }), 'ERR_OSSL_UNSUPPORTED');
  assert.equal(code({ key: read('plain.key'), cert: read('good.pem') }), 'ERR_OSSL_X509_KEY_VALUES_MISMATCH');
  assert.equal(code({ cert: read('good.pem') }), 'fine');
  assert.equal(code({ secureProtocol: 'odd' }), 'ERR_TLS_INVALID_PROTOCOL_METHOD');
  assert.equal(code({ secureProtocol: 'TLS_method', minVersion: 'TLSv1.2' }), 'ERR_TLS_PROTOCOL_VERSION_CONFLICT');
  assert.throws(() => tls.connect({ port: 1, checkServerIdentity: 3 }), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => tls.connect({ port: 1, ALPNProtocols: ['x'.repeat(256)] }), { code: 'ERR_OUT_OF_RANGE' });
  const secureContext = tls.createSecureContext({ ca: new Uint8Array(read('plain.pem')) });
  assert.deepEqual((await asked('plain', undefined, { secureContext })).client, YES);
});
