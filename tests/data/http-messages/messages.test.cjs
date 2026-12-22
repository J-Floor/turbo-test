const test = globalThis.it ?? require('node:test').test; const assert = require('node:assert/strict');
const net = require('node:net'), http = require('node:http');
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const once = (e, n) => new Promise((ok, no) => { e.once(n, (...a) => ok(a)); if (n !== 'error') e.once('error', no); });
const raw = async (lines) => {
  let seen; const s = http.createServer((q, r) => { seen = q; r.end(); }); const port = await listen(s);
  const c = net.connect(port, '127.0.0.1'); c.write('GET / HTTP/1.1\r\n' + lines.map((l) => l + '\r\n').join('') + 'Connection: close\r\n\r\n'); c.resume(); await once(c, 'close'); s.close(); return seen;
};
function call(port, method, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, headers, agent: false }, (res) => {
      let text = ''; res.on('data', (c) => { text += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text })); res.on('error', reject);
    });
    req.on('error', reject); req.end(body);
  });
}
test('repeated request headers', async () => {
  const q = await raw(['Host: a', 'Cookie: a=1', 'Cookie: b=2', 'X-Many: 1', 'x-many: 2', 'Content-Type: text/plain', 'Content-Type: text/html', 'Set-Cookie: s=1', 'Set-Cookie: t=2', 'User-Agent: u1', 'User-Agent: u2']);
  assert.deepEqual({ ...q.headers }, { host: 'a', cookie: 'a=1; b=2', 'x-many': '1, 2', 'content-type': 'text/plain', 'set-cookie': ['s=1', 't=2'], 'user-agent': 'u1', connection: 'close' });
  assert.deepEqual({ ...q.headersDistinct }, { host: ['a'], cookie: ['a=1', 'b=2'], 'x-many': ['1', '2'], 'content-type': ['text/plain', 'text/html'], 'set-cookie': ['s=1', 't=2'], 'user-agent': ['u1', 'u2'], connection: ['close'] });
  assert.equal(q.headersDistinct.missing, undefined); assert.deepEqual({ ...q.trailers }, {}); assert.deepEqual({ ...q.trailersDistinct }, {}); assert.deepEqual(q.rawTrailers, []);
});
test('informational responses reach the client before the response', async () => {
  const s = http.createServer((q, r) => { r.writeProcessing(); r.writeEarlyHints({ link: ['</a.css>; rel=preload', '</b.css>; rel=preload'], 'x-trace': 'z' }, () => setTimeout(() => r.end('ok'), 10)); }); const port = await listen(s);
  const got = []; const q = http.request({ port, host: '127.0.0.1' }); q.on('information', (i) => got.push([i.statusCode, i.statusMessage, i.httpVersion, { ...i.headers }, i.rawHeaders])); q.end(); const [r] = await once(q, 'response'); r.resume(); await once(r, 'end'); s.close();
  assert.deepEqual(got, [[102, 'Processing', '1.1', {}, []], [103, 'Early Hints', '1.1', { link: '</a.css>; rel=preload, </b.css>; rel=preload', 'x-trace': 'z' }, ['Link', '</a.css>; rel=preload, </b.css>; rel=preload', 'x-trace', 'z']]]); assert.equal(r.statusCode, 200);
});
test('early hints need a valid link and nothing more', () => {
  return new Promise((done, fail) => { const s = http.createServer((q, r) => { try { r.writeEarlyHints({}); assert.throws(() => r.writeEarlyHints({ link: 'bad link' }), { code: 'ERR_INVALID_ARG_VALUE' }); assert.throws(() => r.writeEarlyHints('x'), { code: 'ERR_INVALID_ARG_TYPE' }); r.end(); s.close(); done(); } catch (e) { r.end(); s.close(); fail(e); } }); listen(s).then((port) => http.get({ port, host: '127.0.0.1' }, (r) => r.resume())); });
});
const gone = async (options, body) => {
  const seen = []; let over; const done = new Promise((r) => { over = r; });
  const s = http.createServer((q, r) => { if (options.read) q.resume(); r.writeProcessing(); q.on('aborted', () => seen.push('aborted')); q.on('error', (e) => seen.push('error:' + e.code)); q.on('close', () => seen.push('request:' + q.complete)); r.on('close', () => { seen.push('response:' + r.writableEnded + ':' + r.destroyed); setTimeout(over, 10); }); }); const port = await listen(s);
  const q = http.request({ port, host: '127.0.0.1', method: 'POST', headers: options.headers }); q.on('error', () => {}); q.once('information', () => q.destroy()); if (options.open) q.write(body); else q.end(body); await done; s.close(); return seen.sort();
};
test('a client that goes away closes the response, body read', async () => { assert.deepEqual(await gone({ read: true }, 'gone'), ['request:true', 'response:false:true']); });
test('a client that goes away closes the response, body not read', async () => { assert.deepEqual(await gone({}, 'gone'), ['aborted', 'error:ECONNRESET', 'request:true', 'response:false:true']); });
test('a client that goes away in its body aborts the request', async () => { assert.deepEqual(await gone({ read: true, open: true, headers: { 'content-length': 10 } }, 'half'), ['aborted', 'error:ECONNRESET', 'request:false', 'response:false:true']); });
test('trailers arrive with the end of the message', async () => {
  const s = http.createServer((q, r) => { q.resume(); q.on('end', () => { r.writeHead(200, { trailer: 'x-sum' }); r.write('body'); r.addTrailers({ 'X-Sum': q.trailers['x-in'], 'x-two': 'b' }); r.end(); }); }); const port = await listen(s);
  const q = http.request({ port, host: '127.0.0.1', method: 'POST', headers: { trailer: 'x-in' } }); q.write('a'); q.addTrailers({ 'x-in': '42' }); q.end(); const [r] = await once(q, 'response'); r.resume(); await once(r, 'end'); s.close();
  assert.deepEqual({ ...r.trailers }, { 'x-sum': '42', 'x-two': 'b' }); assert.deepEqual(r.rawTrailers, ['X-Sum', '42', 'x-two', 'b']); assert.deepEqual({ ...r.trailersDistinct }, { 'x-sum': ['42'], 'x-two': ['b'] });
});
test('Expect: 100-continue refused by checkContinue', async () => {
  let sent = 0;
  const s = http.createServer((req, res) => { req.resume(); res.writeHead(400).end(); });
  s.on('checkContinue', (req, res) => { req.on('data', (c) => { sent += c.length; }); res.writeHead(401, { connection: 'close' }).end('no'); });
  const port = await listen(s);
  const got = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'PUT', headers: { expect: '100-continue', 'content-length': 1000 }, agent: false }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('continue', () => req.end(Buffer.alloc(1000))); req.on('error', reject); req.flushHeaders();
  });
  assert.equal(got, 401); assert.equal(sent, 0); s.close();
});
test('deleting from headersDistinct sticks', async () => {
  let seen;
  const s = http.createServer((req, res) => { for (const n of Object.keys(req.headersDistinct)) if (n === 'x-door') delete req.headersDistinct[n]; delete req.headers['x-door']; seen = { d: { ...req.headersDistinct }, h: { ...req.headers } }; res.end(); });
  const port = await listen(s); await call(port, 'GET', { 'x-door': 'bad' });
  assert.equal(seen.d['x-door'], undefined); assert.equal(seen.h['x-door'], undefined); s.close();
});
for (const size of [413, 300000]) test('Expect: 100-continue through a proxy, refused after the go-ahead, ' + size, async () => {
  const up = http.createServer((req, res) => { res.writeHead(413, { connection: 'close' }).end(); });
  const upPort = await listen(up); const log = [];
  const front = http.createServer((req, res) => {
    const out = http.request(`http://127.0.0.1:${upPort}/`, { method: 'PUT', headers: { expect: '100-continue', 'content-length': req.headers['content-length'] } });
    let answered = false;
    out.on('continue', () => { log.push('continue'); req.pipe(out); });
    out.on('error', (e) => { log.push('error ' + e.code + ' ' + answered); if (!answered) res.writeHead(502).end(); });
    out.on('response', (a) => { answered = true; log.push('response ' + a.statusCode); req.unpipe(out); req.pause(); res.once('finish', () => { req.destroy(); out.destroy(); }); res.writeHead(a.statusCode, { connection: 'close' }); a.pipe(res); });
  });
  const port = await listen(front);
  for (let i = 0; i < 5; i++) {
    log.length = 0;
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'PUT', headers: { 'content-length': String(size) } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject); req.end(Buffer.alloc(size));
    });
    assert.equal(status, 413, log.join(', ')); assert.ok(log.includes('continue') && log.includes('response 413'), log.join(', '));
  }
  up.close(); front.close();
});
test('a server on a socket path', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sock-'));
  const get = (socketPath) => new Promise((done, fail) => http.get({ socketPath, path: '/x' }, (res) => { let all = ''; res.on('data', (c) => { all += c; }); res.on('end', () => done(all)); }).on('error', fail));
  for (const [name, form] of [['a', (p, cb) => [p, cb]], ['b', (p, cb) => [{ path: p }, cb]]]) {
    const file = path.join(dir, name), server = http.createServer((req, res) => res.end(req.url + ' ' + req.headers.host)); await new Promise((r) => server.listen(...form(file, r)));
    assert.equal(server.address(), file); assert.ok(fs.statSync(file).isSocket()); assert.equal(await get(file), '/x localhost'); assert.equal(await get(file), '/x localhost');
    const second = http.createServer(); second.listen(file); const [error] = await new Promise((r) => second.once('error', (...a) => r(a))); assert.equal(error.code, 'EADDRINUSE');
    await new Promise((r) => server.close(r)); assert.equal(fs.existsSync(file), false);
  }
  fs.rmSync(dir, { recursive: true });
});
