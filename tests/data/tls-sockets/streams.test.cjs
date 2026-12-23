// TLS over any Duplex: new tls.TLSSocket(stream, options) and tls.connect({ socket }). The order of
// the events is Node's.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const tls = require('node:tls');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const { Duplex } = require('node:stream');
const texts = require('./certificates.json');

const own = { key: texts.peerKey, cert: texts['ok.pem'] };
const other = { key: texts.peerKey, cert: texts['self.pem'] };
const trust = { ca: texts['r.pem'], servername: 'localhost' };
const pause = (time) => new Promise((resolve) => setTimeout(resolve, time));
const event = (emitter, name) => new Promise((resolve) => emitter.once(name, resolve));
// two streams: what one writes the other reads
function pair(options) {
  const ends = [];
  const end = (at) => new Duplex({
    ...options,
    read() { const go = this.waits; this.waits = null; go?.(); },
    write(chunk, encoding, done) { const peer = ends[1 - at]; if (peer.push(chunk)) setImmediate(done); else peer.waits = done; },
    final(done) { ends[1 - at].push(null); done(); },
    destroy(error, done) { setImmediate(() => ends[1 - at].destroy()); done(error); },
  });
  ends.push(end(0), end(1));
  return ends;
}
const NAMES = ['connect', 'secureConnect', 'secure', 'end', 'finish', 'error', 'close', 'timeout'];
function watch(log, name, emitter) {
  for (const one of NAMES) emitter.on(one, (value) => log.push(`${name} ${one}${one === 'error' ? ' ' + (value.code || value.message) : ''}`));
  return emitter;
}
// a server's and a client's end over a pair, with everything that they tell
function meet({ server = own, client = trust, raw = false } = {}) {
  const log = [], [near, far] = pair();
  if (raw) { watch(log, 'near', near); watch(log, 'far', far); }
  const served = watch(log, 'server', new tls.TLSSocket(far, { isServer: true, ...server }));
  const socket = watch(log, 'client', tls.connect({ socket: near, ...client }));
  return { log, near, far, served, socket };
}
const OPEN = ['client secureConnect', 'client secure', 'server secure'];

test('both ways, with ALPN, and what the sockets say', async () => {
  const { log, served, socket } = meet({ server: { ...own, ALPNProtocols: ['a', 'b'] }, client: { ...trust, ALPNProtocols: ['b'] }, raw: true });
  served.on('data', (data) => { log.push('server ' + data); served.write('pong'); });
  socket.on('data', (data) => { log.push('client ' + data); socket.end(); });
  assert.equal(socket.write('ping', () => log.push('written')), true);
  await pause(80);
  assert.deepEqual(log, [...OPEN, 'server ping', 'client pong', 'written', 'server end', 'far end', 'near finish', 'client finish']);
  assert.deepEqual([served.servername, served.alpnProtocol, served.authorized, served.authorizationError, served.encrypted, served.getProtocol()], ['localhost', 'b', false, null, true, 'TLSv1.3']);
  assert.deepEqual([socket.alpnProtocol, socket.authorized, socket.connecting, socket.remoteAddress, socket.allowHalfOpen], ['b', true, false, undefined, true]);
  served.destroy();
});

test('one side ends, the other still answers', async () => {
  const { log, served, socket } = meet();
  served.resume();
  served.on('end', () => setTimeout(() => served.end('late'), 10));
  socket.on('data', (data) => log.push('client ' + data));
  socket.end('x');
  await pause(100);
  const order = log.filter((one) => !one.endsWith('close') && one !== 'server finish');
  assert.deepEqual(order, [...OPEN, 'server end', 'client finish', 'client late', 'client end']);
  assert.ok(served.destroyed && socket.destroyed);
});

test('allowHalfOpen is the stream\'s', async () => {
  for (const allowHalfOpen of [undefined, true, false]) {
    const stream = new Duplex({ allowHalfOpen, read() {}, write(chunk, encoding, done) { done(); } });
    const socket = new tls.TLSSocket(stream);
    assert.deepEqual([stream.allowHalfOpen, socket.allowHalfOpen], [allowHalfOpen !== false, allowHalfOpen !== false]);
    stream.resume(); stream.push(null);
    await pause(20);
    assert.equal(stream.writableEnded, allowHalfOpen === false);
    socket.on('error', () => {}).destroy();
  }
});

test('destroyed: from above, with an error, and from below', async () => {
  for (const [stop, tail] of [
    [({ socket }) => socket.destroy(), ['near close', 'far close', 'client close', 'server close']],
    [({ socket }) => socket.destroy(new Error('own')), ['near close', 'client error own', 'client close', 'far close', 'server close']],
    [({ near }) => near.destroy(), ['near close', 'client close', 'far close', 'server close']],
    [({ near }) => near.destroy(new Error('below')), ['near error below', 'client error below', 'near close', 'client close', 'far close', 'server close']],
  ]) {
    const both = meet({ raw: true });
    both.socket.on('secureConnect', () => stop(both));
    await pause(60);
    assert.deepEqual(both.log.slice(0, 2), OPEN.slice(0, 2));
    // (each end closes in its own time)
    const rest = both.log.slice(2).filter((one) => one !== 'server secure');
    for (const end of ['near', 'client', 'server']) assert.deepEqual(rest.filter((one) => one.startsWith(end)), tail.filter((one) => one.startsWith(end)));
    assert.ok(rest.indexOf('near close') < rest.indexOf('client close'));
  }
});

test('a peer that is not trusted, that is no TLS, and that leaves', async () => {
  const refused = meet({ client: { ca: [], servername: 'localhost' } });
  await pause(60);
  assert.ok(refused.log.includes('client error UNABLE_TO_VERIFY_LEAF_SIGNATURE'));
  assert.ok(!refused.log.includes('client secureConnect') && !refused.log.includes('server secure'));
  assert.equal(refused.served.destroyed, true);

  const log = [], [near, far] = pair();
  watch(log, 'server', new tls.TLSSocket(far, { isServer: true, ...own }));
  near.on('error', () => {}).write('no client hello at all\r\n');
  await pause(40);
  assert.match(log[0], /^server error ERR_SSL_/);
  assert.deepEqual(log.slice(1), ['server close']);

  const gone = [], [left, right] = pair();
  watch(gone, 'server', new tls.TLSSocket(right, { isServer: true, ...own }));
  left.resume(); left.end();
  await pause(40);
  assert.deepEqual(gone, ['server end']);

  const early = [], [mine, theirs] = pair();
  watch(early, 'client', tls.connect({ socket: mine, ...trust }));
  theirs.resume(); theirs.end();
  await pause(40);
  assert.deepEqual(early.filter((one) => one !== 'client end'), ['client error ECONNRESET', 'client close']);
});

test('a client without tls.connect begins with its first write, and judges nobody', async () => {
  const log = [], [near, far] = pair();
  const served = watch(log, 'server', new tls.TLSSocket(far, { isServer: true, ...own }));
  const socket = watch(log, 'client', new tls.TLSSocket(near));
  served.on('data', (data) => { log.push('server ' + data); served.end('bye'); });
  socket.on('data', (data) => log.push('client ' + data));
  await pause(30);
  assert.deepEqual(log, []);
  socket.write('hi');
  await pause(60);
  assert.deepEqual(log.slice(0, 3), ['client secure', 'server secure', 'server hi']);
  assert.ok(log.includes('client bye'));
  assert.deepEqual([socket.authorized, socket.authorizationError, socket.getPeerCertificate().subject.CN, socket.servername, served.servername], [false, null, 'localhost', false, false]);
  socket.destroy();
});

test('client certificates are shown, not judged', async () => {
  for (const options of [{ requestCert: true, ca: texts['r.pem'] }, { requestCert: true, ca: texts['self.pem'], rejectUnauthorized: true }, {}]) {
    const { log, served, socket } = meet({ server: { ...own, ...options }, client: { ...trust, ...own } });
    await pause(40);
    assert.deepEqual(log, OPEN);
    assert.deepEqual([served.authorized, served.authorizationError, served.getPeerCertificate().subject?.CN], [false, null, options.requestCert && 'localhost']);
    socket.destroy();
  }
  const none = meet({ server: { ...own, requestCert: true, rejectUnauthorized: true, ca: texts['r.pem'] } });
  none.socket.resume();
  await pause(40);
  assert.deepEqual(none.log.filter((one) => one.startsWith('server')), ['server error ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE', 'server close']);
});

test('SNICallback', async () => {
  const chosen = tls.createSecureContext(other);
  const lax = { rejectUnauthorized: false };
  for (const [answer, servername, issuer] of [
    [(done) => done(null, chosen), 'localhost', 'localhost'], [(done) => setTimeout(done, 10, null, chosen), 'localhost', 'localhost'],
    [(done) => done(null, null), 'localhost', 'Root'], [(done) => done(null), 'localhost', 'Root'], [(done) => done(null, chosen), '', 'Root'],
  ]) {
    const asked = [];
    const { served, socket } = meet({ server: { ...own, SNICallback(name, done) { asked.push(name); assert.equal(this, served); answer(done); } }, client: { ...lax, servername } });
    await event(socket, 'secureConnect');
    assert.equal(socket.getPeerCertificate().issuer.CN, issuer);
    await pause(10);
    assert.deepEqual([asked, served.servername], servername ? [[servername], servername] : [[], false]);
    socket.destroy();
  }
  for (const [answer, message] of [[(done) => done(new Error('no')), 'no'], [(done) => done(null, {}), 'Invalid SNI context']]) {
    const { log, served, socket } = meet({ server: { ...own, SNICallback(name, done) { answer(done); } }, client: { ...lax, servername: 'localhost' } });
    const failure = await event(served, 'error');
    assert.equal(failure.message, message);
    assert.equal(served.servername, 'localhost');
    await pause(20);
    assert.ok(socket.destroyed && !log.includes('client secureConnect'));
  }
});

test('a slow reader holds the writer back, and nothing is lost', async () => {
  const { served, socket } = meet();
  await event(socket, 'secureConnect');
  const part = Buffer.alloc(65536), COUNT = 150;
  let written = 0, seen = 0, next = 0;
  for (let at = 0; at < COUNT; at++) { part.fill(at); socket.write(Buffer.from(part), () => { written++; }); }
  await pause(60);
  assert.ok(written < COUNT / 2 && socket.writableLength > part.length * COUNT / 2, `${written} written`);
  served.on('data', (data) => { for (let at = 0; at < data.length; at += 4099) assert.equal(data[at], Math.floor((seen + at) / part.length)); seen += data.length; if (++next % 50 === 0) { served.pause(); setImmediate(() => served.resume()); } });
  socket.end();
  await event(served, 'end');
  assert.equal(seen, part.length * COUNT);
  await pause(10);
  assert.equal(written, COUNT);
  socket.destroy();
});

test('TLS in TLS, and a stream of texts', async () => {
  const [near, far] = pair();
  const outer = new tls.TLSSocket(far, { isServer: true, ...own }), carrier = tls.connect({ socket: near, ...trust });
  const served = new tls.TLSSocket(outer, { isServer: true, ...own }), socket = tls.connect({ socket: carrier, ...trust });
  served.on('data', (data) => served.end(String(data).toUpperCase()));
  socket.write('inside');
  assert.equal(String(await event(socket, 'data')), 'INSIDE');
  socket.destroy();
  await pause(40);
  assert.ok(near.destroyed && far.destroyed);
  outer.destroy(); served.destroy();

  const both = pair();
  both[0].setEncoding('utf8');
  const failing = tls.connect({ socket: both[0], ...trust });
  new tls.TLSSocket(both[1], { isServer: true, ...own }).on('error', () => {});
  assert.equal((await event(failing, 'error')).code, 'ERR_STREAM_WRAP');
});

test('time limits', async () => {
  const [, far] = pair();
  const waiting = new tls.TLSSocket(far, { isServer: true, ...own, handshakeTimeout: 20 });
  await event(waiting, 'timeout');
  waiting.destroy();
  const { socket } = meet();
  await event(socket, 'secureConnect');
  socket.setTimeout(20);
  await event(socket, 'timeout');
  assert.equal(socket.destroyed, false);
  socket.destroy();
});

// ---- over sockets of the system ----
async function listening(server) { await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); return server.address().port; }

test('a plain connection becomes a secure one, after CONNECT and with bytes that were read already', async () => {
  const log = [];
  const server = net.createServer((raw) => {
    raw.once('data', (data) => {
      log.push(String(data));
      raw.write('go');
      raw.pause();
      // the client's first bytes wait in the raw socket
      setTimeout(() => {
        const served = new tls.TLSSocket(raw, { isServer: true, ...own });
        served.on('data', (text) => { log.push('server ' + text); served.end('bye'); });
        served.on('close', () => log.push('server close'));
      }, 30);
    });
  });
  const port = await listening(server);
  const raw = net.connect(port, '127.0.0.1');
  raw.write('CONNECT');
  await event(raw, 'data');
  const socket = tls.connect({ socket: raw, ...trust });
  raw.on('close', () => log.push('raw close'));
  socket.on('close', () => log.push('client close'));
  socket.write('hello');
  assert.equal(String(await event(socket, 'data')), 'bye');
  await event(socket, 'close');
  await pause(20);
  assert.deepEqual(log.slice(0, 4), ['CONNECT', 'server hello', 'raw close', 'client close']);
  assert.deepEqual(log.slice(4), ['server close']);
  server.close();
});

test('a socket that is still connecting', async () => {
  const server = tls.createServer(own, (socket) => socket.end('hey'));
  const port = await listening(server);
  const raw = net.connect(port, '127.0.0.1'), socket = tls.connect({ socket: raw, ...trust });
  const connected = event(socket, 'connect');
  assert.equal(socket.connecting, true);
  assert.equal(String(await event(socket, 'data')), 'hey');
  await connected;
  await event(socket, 'close');
  server.close();
});

test('HTTPS through a proxy that ends TLS itself', async () => {
  const answers = http.createServer((request, response) => response.end(`${request.method} ${request.url} ${request.socket.encrypted}`));
  const proxy = http.createServer().on('connect', (request, raw, head) => {
    raw.write('HTTP/1.1 200 OK\r\n\r\n');
    const bridge = new Duplex({
      read() { raw.resume(); },
      write(chunk, encoding, done) { raw.write(chunk, encoding, done); },
      final(done) { raw.end(done); },
      destroy(error, done) { raw.destroy(); done(error); },
    });
    raw.on('data', (chunk) => { if (!bridge.push(chunk)) raw.pause(); }).on('end', () => bridge.push(null)).on('close', () => bridge.destroy()).on('error', () => {});
    if (head.length) bridge.push(head);
    answers.emit('connection', new tls.TLSSocket(bridge, { isServer: true, SNICallback: (name, done) => done(null, tls.createSecureContext(own)) }));
  });
  const port = await listening(proxy);
  const connecting = http.request({ port, host: '127.0.0.1', method: 'CONNECT', path: 'localhost:443' });
  connecting.end();
  const raw = await new Promise((resolve) => connecting.on('connect', (response, socket) => resolve(socket)));
  const agent = new https.Agent({ keepAlive: true });
  agent.createConnection = () => tls.connect({ socket: raw, ...trust });
  for (const path of ['/one', '/two']) {
    const text = await new Promise((resolve, reject) => https.get({ host: 'localhost', path, agent }, (response) => { let all = ''; response.on('data', (part) => { all += part; }); response.on('end', () => resolve(all)); }).on('error', reject));
    assert.equal(text, `GET ${path} true`);
  }
  agent.destroy();
  await event(raw, 'close');
  proxy.close();
});

test('the raw socket says whom it was opened for', async () => {
  const server = tls.createServer(own, (served) => { served.on('error', () => {}); served.end(); });
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const lookup = (host, options, answer) => (options.all ? answer(null, [{ address: '127.0.0.1', family: 4 }]) : answer(null, '127.0.0.1', 4));
  const told = {};
  for (const host of ['other.test', 'localhost', '127.0.0.1']) {
    const raw = net.connect({ port: server.address().port, host, lookup });
    const socket = tls.connect({ socket: raw, ca: trust.ca });
    told[host] = await new Promise((resolve) => { socket.on('secureConnect', () => resolve(socket.authorized)); socket.on('error', (error) => resolve(error.code)); });
    socket.destroy();
  }
  assert.deepEqual(told, { 'other.test': 'ERR_TLS_CERT_ALTNAME_INVALID', localhost: true, '127.0.0.1': true });
  await new Promise((resolve) => server.close(resolve));
});
test('a stream that was paused runs again', async () => {
  const [near, far] = pair();
  near.pause(); far.pause();
  const served = new tls.TLSSocket(far, { isServer: true, ...own }), socket = tls.connect({ socket: near, ...trust });
  served.on('data', (data) => served.end('got ' + data));
  socket.write('hi');
  assert.equal(String(await event(socket, 'data')), 'got hi');
  socket.destroy();
});
test('a client that leaves before it says anything', async () => {
  const log = [];
  const server = net.createServer((raw) => watch(log, 'server', new tls.TLSSocket(raw, { isServer: true, ...own })));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  net.connect(server.address().port, '127.0.0.1', function () { this.end(); }).resume();
  await event(server, 'connection');
  await new Promise((resolve) => server.close(resolve));
  await pause(20);
  assert.deepEqual(log, ['server end', 'server finish', 'server close']);
});
test('a server on a connection that this side opened, with a client that was faster', async () => {
  const peer = net.createServer((raw) => { tls.connect({ socket: raw, ...trust }).on('error', () => {}).write('hi'); });
  await new Promise((resolve) => peer.listen(0, '127.0.0.1', resolve));
  const raw = net.connect(peer.address().port, '127.0.0.1');
  const heard = new Promise((resolve, reject) => {
    raw.on('connect', () => {
      const served = new tls.TLSSocket(raw, { isServer: true, ...own });
      served.on('error', reject);
      served.on('data', (data) => { resolve(String(data)); served.destroy(); });
    });
  });
  assert.equal(await heard, 'hi');
  await new Promise((resolve) => peer.close(resolve));
});
