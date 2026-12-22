const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http'), https = require('node:https'), net = require('node:net'), path = require('node:path');
const { once } = require('node:events');
const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };
const listen = async (server) => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };
const text = async (stream) => { let all = ''; for await (const chunk of stream) all += chunk; return all; };
const answer = (request) => new Promise((resolve, reject) => { request.on('response', (response) => text(response).then((body) => resolve({ response, body }), reject)); request.on('error', reject); });

test('appendHeader and setHeaders', async () => {
  const server = http.createServer((request, response) => {
    assert.equal(response.setHeaders(new Headers([['x-one', '1'], ['set-cookie', 'a=1'], ['set-cookie', 'b=2']])), response);
    response.setHeaders(new Map([['x-two', '2']]));
    assert.equal(response.appendHeader('Set-Cookie', 'c=3').appendHeader('X-One', ['3', '4']), response);
    assert.deepEqual([response.getHeader('set-cookie'), response.getHeader('x-one')], [['a=1', 'b=2', 'c=3'], ['1', '3', '4']]);
    assert.throws(() => response.setHeaders([]), code('ERR_INVALID_ARG_TYPE'));
    assert.throws(() => response.appendHeader('a b', '1'), code('ERR_INVALID_HTTP_TOKEN'));
    assert.throws(() => response.appendHeader('a'), code('ERR_HTTP_INVALID_HEADER_VALUE'));
    assert.throws(() => response.appendHeader('a', '\n'), code('ERR_INVALID_CHAR'));
    response.end(request.headers['x-sent']);
    assert.throws(() => response.appendHeader('late', '1'), code('ERR_HTTP_HEADERS_SENT'));
    assert.throws(() => response.setHeaders(new Map()), code('ERR_HTTP_HEADERS_SENT'));
  });
  const port = await listen(server);
  const request = http.request({ port, host: '127.0.0.1', agent: false });
  request.appendHeader('x-sent', 'p').appendHeader('x-sent', 'q');
  const answered = answer(request);
  request.end();
  const { response, body } = await answered;
  assert.equal(body, 'p, q');
  assert.deepEqual([response.headers['set-cookie'], response.headers['x-one'], response.headers['x-two']], [['a=1', 'b=2', 'c=3'], '1, 3, 4', '2']);
  server.close();
});

test('an http request asks its lookup for the address', async () => {
  const server = http.createServer(async (request, response) => response.end(request.headers.host + ' ' + await text(request)));
  const port = await listen(server), asked = [];
  const lookup = (host, options, callback) => {
    asked.push([host, options.all]);
    setTimeout(() => (options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4)), 5);
  };
  const request = http.request({ host: 'made-up.example', port, method: 'POST', lookup, agent: false });
  const answered = answer(request);
  request.write('one '); request.end('two');
  assert.equal((await answered).body, `made-up.example:${port} one two`);
  const agent = new http.Agent({ lookup });
  const viaAgent = http.get({ host: 'other.example', port, agent, family: 4 });
  assert.equal((await answer(viaAgent)).body, `other.example:${port} `);
  const direct = http.get({ host: '127.0.0.1', port, lookup, agent: false });
  await answer(direct);
  assert.deepEqual(asked, [['made-up.example', true], ['other.example', undefined]]);
  agent.destroy(); server.close();
});

test('an http lookup that fails, gives a dead address first, or is not waited for', async () => {
  const server = http.createServer((request, response) => response.end('up'));
  const port = await listen(server);
  const failing = http.get({ host: 'made-up.example', port, agent: false, lookup: (host, options, callback) => callback(Object.assign(new Error('no such name'), { code: 'ENOTFOUND' })) });
  await assert.rejects(answer(failing), code('ENOTFOUND'));
  const second = http.get({ host: 'made-up.example', port, agent: false, lookup: (host, options, callback) => setImmediate(callback, null, [{ address: '127.0.0.2', family: 4 }, { address: '127.0.0.1', family: 4 }]) });
  assert.equal((await answer(second)).body, 'up');
  const dropped = http.get({ host: 'made-up.example', port, agent: false, lookup() {} });
  const failed = answer(dropped);
  setImmediate(() => dropped.destroy());
  await assert.rejects(failed, code('ECONNRESET'));
  assert.throws(() => http.get({ host: 'made-up.example', port, agent: false, lookup: 'x' }), code('ERR_INVALID_ARG_TYPE'));
  server.close();
});

test('an https request asks its lookup, and checks the name it was given', async () => {
  const { key, cert } = JSON.parse(fs.readFileSync(path.join(__dirname, 'certificate.json'), 'utf8'));
  const server = https.createServer({ key, cert }, (request, response) => response.end(request.headers.host));
  const port = await listen(server);
  const lookup = (host, options, callback) => setImmediate(callback, null, options.all ? [{ address: '127.0.0.2', family: 4 }, { address: '127.0.0.1', family: 4 }] : '127.0.0.1', 4);
  const get = (host) => answer(https.get({ host, port, lookup, ca: cert, agent: false }));
  assert.equal((await get('made-up.example')).body, `made-up.example:${port}`);
  await assert.rejects(get('other.example'), code('ERR_TLS_CERT_ALTNAME_INVALID'));
  server.close();
});

test('resetAndDestroy resets the connection', async () => {
  const server = net.createServer();
  const port = await listen(server);
  const accepted = once(server, 'connection');
  const client = net.connect(port, '127.0.0.1');
  assert.equal(client.readyState, 'opening');
  const [peer] = await accepted;
  if (client.connecting) await once(client, 'connect');
  assert.equal(client.readyState, 'open');
  const failed = once(peer, 'error'), closed = once(client, 'close');
  peer.resume();
  assert.equal(client.resetAndDestroy(), client);
  assert.equal((await failed)[0].code, 'ECONNRESET');
  assert.deepEqual(await closed, [false]);
  assert.equal(client.readyState, 'closed');
  // before the connection: once it is made
  const early = net.connect(port, '127.0.0.1'), other = once(server, 'connection');
  early.resetAndDestroy();
  const [second] = await other;
  second.resume();
  assert.equal((await once(second, 'error'))[0].code, 'ECONNRESET');
  const unused = new net.Socket(), refused = once(unused, 'error');
  unused.resetAndDestroy();
  assert.equal((await refused)[0].code, 'ERR_SOCKET_CLOSED');
  server.close();
});

test('destroySoon sends what is written first', async () => {
  const server = net.createServer((socket) => { socket.write('all of it'); socket.destroySoon(); });
  const port = await listen(server);
  assert.equal(await text(net.connect(port, '127.0.0.1')), 'all of it');
  server.close();
});

test('an http server resets a request, and counts its connections', async () => {
  let count;
  const server = http.createServer((request) => server.getConnections((error, connections) => { count = connections; request.socket.resetAndDestroy(); }));
  const port = await listen(server);
  await assert.rejects(answer(http.get({ host: '127.0.0.1', port, agent: false })), code('ECONNRESET'));
  assert.equal(count, 1);
  server.close();
});
