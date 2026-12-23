// node:https over connections that last, and the options of a request that TLS answers to.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');

// Keys are generated per run and never stored in the repository.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-https-persistent-'));
const file = (name) => path.join(directory, name), read = (name) => fs.readFileSync(file(name));
const openssl = (...args) => execFileSync('openssl', args, { stdio: 'ignore' });
const fresh = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
openssl('req', '-x509', ...fresh, '-days', '2', '-subj', '/CN=test-ca', '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', file('ca.key'), '-out', file('ca.pem'));
for (const [name, usage] of [['server', 'serverAuth'], ['client', 'clientAuth']]) {
  openssl('req', '-new', ...fresh, '-subj', `/CN=${name}.test`, '-keyout', file(name + '.key'), '-out', file(name + '.csr'));
  fs.writeFileSync(file(name + '.ext'), `basicConstraints=CA:FALSE\nsubjectAltName=DNS:${name}.test,IP:127.0.0.1\nextendedKeyUsage=${usage}\n`);
  openssl('x509', '-req', '-in', file(name + '.csr'), '-CA', file('ca.pem'), '-CAkey', file('ca.key'), '-CAcreateserial', '-days', '2', '-extfile', file(name + '.ext'), '-out', file(name + '.pem'));
}
openssl('pkcs8', '-topk8', '-in', file('client.key'), '-out', file('locked.key'), '-passout', 'pass:open sesame');
for (const [name, ...how] of [['modern'], ['older', '-keypbe', 'PBE-SHA1-3DES', '-certpbe', 'PBE-SHA1-3DES'], ['plain', '-keypbe', 'NONE', '-certpbe', 'NONE']]) {
  openssl('pkcs12', '-export', ...how, '-inkey', file('client.key'), '-in', file('client.pem'), '-certfile', file('ca.pem'), '-out', file(name + '.pfx'), '-passout', 'pass:open sesame');
}
const ca = read('ca.pem'), identity = { key: read('server.key'), cert: read('server.pem') };

const once = (emitter, name) => new Promise((resolve) => emitter.once(name, (...args) => resolve(args)));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(ready, what) {
  for (let turn = 0; !ready(); turn++) { assert.ok(turn < 400, `never came: ${what}`); await pause(5); }
}
async function serve(options, handler, run, where = [0, '127.0.0.1']) {
  const server = https.createServer({ ...identity, ...options }, handler);
  const connections = [];
  server.on('secureConnection', (socket) => connections.push(socket));
  server.listen(...where);
  await once(server, 'listening');
  try { return await run({ server, connections, port: server.address().port }); } finally {
    server.closeAllConnections();
    if (server.listening) { server.close(); await once(server, 'close'); }
  }
}
const ask = (port, options = {}) => new Promise((resolve, reject) => {
  const request = https.get({ host: '127.0.0.1', port, ca, ...options }, (response) => {
    let text = '';
    response.on('data', (chunk) => { text += chunk; });
    response.on('end', () => resolve({ text, socket: request.socket, reused: request.reusedSocket }));
  });
  request.on('error', reject);
});
const who = (request, response) => response.end(request.socket.getPeerCertificate().subject?.CN ?? 'nobody');

test('an agent keeps TLS connections, apart for each set of options', () => serve({}, (request, response) => response.end(request.headers.connection), async ({ port, connections, server }) => {
  const agent = new https.Agent({ keepAlive: true, ca });
  const first = await ask(port, { agent });
  assert.deepEqual([first.text, first.reused], ['keep-alive', false]);
  assert.ok(first.socket instanceof tls.TLSSocket && first.socket.authorized);
  await until(() => Object.keys(agent.freeSockets).length, 'the free socket');
  const second = await ask(port, { agent });
  assert.deepEqual([second.reused, second.socket === first.socket], [true, true]);
  await pause(5);
  assert.equal((await ask(port, { agent, maxVersion: 'TLSv1.2' })).reused, false);
  assert.equal(connections.length, 2);
  assert.ok(server instanceof tls.Server && agent instanceof http.Agent);
  agent.destroy();
}));
test('the global agent keeps connections and names them as Node does', () => serve({}, who, async ({ port }) => {
  assert.deepEqual([https.globalAgent.keepAlive, https.globalAgent.options.timeout, https.globalAgent.defaultPort, https.globalAgent.protocol], [true, 5000, 443, 'https:']);
  await ask(port);
  await pause(10);
  assert.equal((await ask(port)).reused, true);
  assert.match(new https.Agent().getName({ host: 'a.test', port: 1, servername: 'b.test', rejectUnauthorized: false }), /^a\.test:1:{8}false:b\.test:+$/);
}));
test('checkServerIdentity has the last word about the server', () => serve({}, who, async ({ port }) => {
  const asked = [];
  const agent = new https.Agent({ keepAlive: true });
  const checkServerIdentity = (host, certificate) => { asked.push([host, certificate.subject.CN]); };
  const first = await ask(port, { agent, checkServerIdentity, servername: 'other.test' });
  assert.deepEqual(asked, [['other.test', 'server.test']]);
  assert.equal(first.socket.authorized, true);
  // a check of its own keeps the connection from serving another request
  await until(() => first.socket.destroyed, 'the close');
  const refused = await ask(port, { agent, checkServerIdentity: () => Object.assign(new Error('not that one'), { code: 'PINNED' }) }).catch((error) => error);
  assert.deepEqual([refused.message, refused.code], ['not that one', 'PINNED']);
  const wrong = await ask(port, { servername: 'other.test' }).catch((error) => error);
  assert.equal(wrong.code, 'ERR_TLS_CERT_ALTNAME_INVALID');
}));
test('lookup finds the address, and the Host header the name of the server', () => serve({}, (request, response) => response.end(request.socket.servername), async ({ port }) => {
  const asked = [];
  const lookup = (host, options, done) => { asked.push(host); if (options.all) done(null, [{ address: '127.0.0.1', family: 4 }]); else done(null, '127.0.0.1', 4); };
  assert.equal((await ask(port, { host: 'server.test', lookup })).text, 'server.test');
  assert.deepEqual(asked, ['server.test']);
  assert.equal((await ask(port, { headers: { Host: 'server.test:99' } })).text, 'server.test');
}));
test('socketPath leads to a server on a path', async () => {
  if (process.platform === 'win32') return;
  await serve({}, (request, response) => response.end(request.headers.host), async () => {
    assert.equal((await ask(undefined, { socketPath: file('a.sock'), host: undefined, servername: 'server.test' })).text, 'localhost');
  }, [file('a.sock')]);
});
test('a client shows its certificate, however it is given', () => serve({ ca, requestCert: true, rejectUnauthorized: false }, who, async ({ port }) => {
  const names = [];
  for (const options of [
    {},
    { cert: read('client.pem'), key: read('client.key') },
    { cert: read('client.pem'), key: read('locked.key'), passphrase: 'open sesame' },
    { cert: read('client.pem'), key: [{ pem: read('locked.key'), passphrase: 'open sesame' }] },
    { pfx: read('modern.pfx'), passphrase: 'open sesame' },
    { pfx: [{ buf: read('older.pfx'), passphrase: 'open sesame' }] },
    { pfx: read('plain.pfx'), passphrase: 'open sesame' },
    { secureContext: tls.createSecureContext({ ca, cert: read('client.pem'), key: read('client.key') }) },
  ]) names.push((await ask(port, { agent: false, ...options })).text);
  assert.deepEqual(names, ['nobody', ...Array(7).fill('client.test')]);
  const failure = (options) => { try { https.request({ port, ...options }).on('error', () => {}).destroy(); } catch (error) { return error; } return undefined; };
  assert.equal(failure({ pfx: read('modern.pfx'), passphrase: 'wrong' }).message, 'mac verify failure');
  assert.equal(failure({ cert: read('client.pem'), key: read('locked.key'), passphrase: 'wrong' }).code, 'ERR_OSSL_BAD_DECRYPT');
}));
test('ciphers choose what is agreed on', () => serve({}, (request, response) => response.end(request.socket.getCipher().name), async ({ port }) => {
  const agreed = async (options) => (await ask(port, { agent: false, ...options })).text;
  assert.equal(await agreed({ ciphers: 'ECDHE-ECDSA-AES128-GCM-SHA256', maxVersion: 'TLSv1.2' }), 'ECDHE-ECDSA-AES128-GCM-SHA256');
  assert.equal(await agreed({ ciphers: 'ECDHE+AESGCM:!AES128', maxVersion: 'TLSv1.2' }), 'ECDHE-ECDSA-AES256-GCM-SHA384');
  assert.equal(await agreed({ ciphers: 'TLS_AES_128_GCM_SHA256' }), 'TLS_AES_128_GCM_SHA256');
  assert.match(await agreed({ ciphers: 'HIGH:!aNULL' }), /^TLS_AES_256/);
  assert.throws(() => https.get({ port, ciphers: 'NOTHING' }), { code: 'ERR_SSL_NO_CIPHER_MATCH' });
  assert.throws(() => https.get({ port, ciphers: 5 }), { code: 'ERR_INVALID_ARG_TYPE' });
}));
test('a client that is no TLS client is a clientError', () => serve({}, who, async ({ port, server }) => {
  const failed = once(server, 'clientError');
  const plain = http.get({ host: '127.0.0.1', port }).on('error', () => {});
  const [error, socket] = await failed;
  assert.ok(error instanceof Error && socket instanceof tls.TLSSocket);
  plain.destroy();
}));
test('an upgrade over TLS hands over a socket that counts', () => serve({}, who, async ({ port, server }) => {
  server.on('upgrade', (request, socket) => { socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n'); socket.pipe(socket); });
  const request = https.get({ host: '127.0.0.1', port, ca, headers: { Connection: 'Upgrade', Upgrade: 'echo' } });
  const [, socket] = await once(request, 'upgrade');
  const before = [socket.bytesRead, socket.bytesWritten];
  assert.ok(before.every((size) => size > 50), String(before));
  socket.write('hello');
  assert.equal(String((await once(socket, 'data'))[0]), 'hello');
  // (Node counts the records, this runner the bytes in them)
  assert.ok(socket.bytesRead >= before[0] + 5 && socket.bytesWritten >= before[1] + 5);
  socket.end();
  await once(socket, 'close');
}));
// A proxy that opens tunnels to `port`, and what it was asked for.
async function proxied(port, run) {
  const asked = [], ends = [], clients = [];
  const proxy = http.createServer((request, response) => response.writeHead(403).end());
  proxy.on('connect', (request, client) => {
    asked.push(request.url);
    clients.push(client);
    const upstream = net.connect(port, '127.0.0.1', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      client.pipe(upstream).pipe(client);
    });
    for (const socket of [client, upstream]) socket.on('error', () => {});
    client.on('close', () => { ends.push('client'); upstream.destroy(); });
    upstream.on('close', () => client.destroy());
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const tunnel = () => new Promise((resolve, reject) => {
    http.request({ port: proxy.address().port, host: '127.0.0.1', method: 'CONNECT', path: 'server.test:443', agent: false }).on('connect', (response, socket) => resolve(socket)).on('error', reject).end();
  });
  try { await run({ asked, ends, tunnel }); } finally { for (const client of clients) client.destroy(); proxy.closeAllConnections(); proxy.close(); await once(proxy, 'close'); }
}
test('a request goes through the tunnel of a proxy', () => serve({}, (request, response) => response.end(`${request.headers.host} ${request.socket.servername}`), ({ port }) => proxied(port, async ({ asked, ends, tunnel }) => {
  const raw = await tunnel(), wire = tls.connect({ socket: raw, servername: 'server.test', ca });
  await once(wire, 'secureConnect');
  assert.deepEqual([wire.authorized, wire.connecting, wire.remoteAddress, wire.remotePort], [true, false, '127.0.0.1', raw.remotePort]);
  const answer = await ask(443, { host: 'server.test', createConnection: () => wire });
  // (without an agent nothing says that 443 is the usual port)
  assert.equal(answer.text, 'server.test:443 server.test');
  await until(() => raw.destroyed && wire.destroyed && ends.length, 'the end of the tunnel');
  assert.deepEqual(asked, ['server.test:443']);
})));
test('TLS over a socket waits for it, judges the server, and ends with it', () => serve({}, (request, response) => response.end('x'), async ({ port }) => {
  const early = tls.connect({ socket: net.connect(port, '127.0.0.1'), servername: 'server.test', ca });
  await once(early, 'secureConnect');
  early._parent.destroy();
  await once(early, 'close');
  const raw = net.connect(port, '127.0.0.1');
  await once(raw, 'connect');
  const [refused] = await once(tls.connect({ socket: raw, servername: 'other.test', ca }), 'error');
  assert.equal(refused.code, 'ERR_TLS_CERT_ALTNAME_INVALID');
  await until(() => raw.destroyed, 'the end of the socket');
}));
