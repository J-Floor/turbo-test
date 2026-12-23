// http.Agent: which socket a request gets and what becomes of it, with fetch beside it.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const { AsyncLocalStorage } = require('node:async_hooks');
const http = require('node:http');
const net = require('node:net');
const { Duplex, finished, pipeline } = require('node:stream');

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const once = (emitter, name) => new Promise((resolve) => emitter.once(name, (...args) => resolve(args)));
async function until(ready, what) {
  for (let turn = 0; !ready(); turn++) { assert.ok(turn < 400, `never came: ${what}`); await pause(5); }
}
async function serve(handler, run, options = {}) {
  const server = http.createServer(options, handler);
  const connections = [];
  server.on('connection', (socket) => connections.push(socket));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  try { return await run({ port, server, connections, name: `127.0.0.1:${port}:` }); } finally {
    server.closeAllConnections();
    if (server.listening) { server.close(); await once(server, 'close'); }
  }
}
// one exchange, read to its end
const ask = (port, options = {}, body) => new Promise((resolve, reject) => {
  const request = http.request({ host: '127.0.0.1', port, ...options }, (response) => {
    let text = '';
    response.setEncoding('utf8');
    response.on('data', (chunk) => { text += chunk; });
    response.on('end', () => resolve({ request, response, text, socket: request.socket, reused: request.reusedSocket }));
    response.on('error', reject);
  });
  request.on('error', (error) => reject(Object.assign(error, { reused: request.reusedSocket })));
  request.end(body);
});
const count = (sets) => Object.fromEntries(Object.entries(sets).map(([name, list]) => [name, list.length]));
const echo = (request, response) => { request.pipe(response); };

test('an agent with keepAlive uses its socket again', () => serve(echo, async ({ port, connections, name }) => {
  const agent = new http.Agent({ keepAlive: true });
  const first = await ask(port, { agent, method: 'POST' }, 'one');
  assert.deepEqual([first.text, first.reused, first.response.headers.connection], ['one', false, 'keep-alive']);
  await until(() => agent.freeSockets[name], 'the free socket');
  assert.deepEqual([count(agent.sockets), count(agent.freeSockets), agent.totalSocketCount], [{}, { [name]: 1 }, 1]);
  assert.equal(agent.freeSockets[name][0], first.socket);
  const second = await ask(port, { agent, method: 'POST' }, 'two');
  assert.deepEqual([second.text, second.reused, second.socket === first.socket, connections.length], ['two', true, true, 1]);
  await until(() => agent.freeSockets[name], 'the free socket');
  agent.destroy();
  await until(() => agent.totalSocketCount === 0 && connections[0].destroyed, 'the end of the socket');
  assert.deepEqual(count(agent.freeSockets), {});
}));
test('an agent without keepAlive, and no agent at all, close after one exchange', () => serve((request, response) => response.end(request.headers.connection), async ({ port, connections }) => {
  const agent = new http.Agent();
  for (const chosen of [agent, false]) {
    const { text, socket } = await ask(port, { agent: chosen });
    assert.equal(text, 'close');
    await until(() => socket.destroyed, 'the close');
  }
  assert.equal(connections.length, 2);
  assert.deepEqual([count(agent.sockets), count(agent.freeSockets)], [{}, {}]);
  assert.ok(connections.every((socket) => socket.destroyed && socket.bytesRead > 0 && socket.bytesWritten > 0));
  const own = await ask(port, { createConnection: (options) => net.connect(options) });
  assert.equal(own.text, 'close');
}));
test('the global agent keeps connections, as documented', () => serve((request, response) => response.end(request.headers.connection), async ({ port, connections }) => {
  const { keepAlive, scheduling, options, maxSockets, maxFreeSockets, maxTotalSockets, protocol, defaultPort } = http.globalAgent;
  assert.deepEqual([keepAlive, scheduling, options.timeout, maxSockets, maxFreeSockets, maxTotalSockets, protocol, defaultPort], [true, 'lifo', 5000, Infinity, 256, Infinity, 'http:', 80]);
  assert.equal((await ask(port)).text, 'keep-alive');
  await pause(10);
  assert.equal((await ask(port)).reused, true);
  assert.equal(connections.length, 1);
}));
test('maxSockets makes requests wait for a socket', () => {
  const order = [];
  return serve((request, response) => { order.push(request.url); setTimeout(() => response.end(request.url), 10); }, async ({ port, connections, name }) => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 2 });
    const all = ['/a', '/b', '/c', '/d', '/e'].map((path) => ask(port, { agent, path }));
    assert.deepEqual([count(agent.sockets), count(agent.requests)], [{ [name]: 2 }, { [name]: 3 }]);
    assert.deepEqual((await Promise.all(all)).map(({ text }) => text), ['/a', '/b', '/c', '/d', '/e']);
    assert.deepEqual([order.length, connections.length, count(agent.requests)], [5, 2, {}]);
    agent.destroy();
  });
});
test('maxSockets without keepAlive still hands its socket to the requests that wait', () => serve((request, response) => response.end(request.headers.connection), async ({ port, connections }) => {
  const agent = new http.Agent({ maxSockets: 1 });
  const all = await Promise.all([1, 2, 3].map(() => ask(port, { agent })));
  assert.deepEqual([all.map(({ text }) => text), connections.length], [['keep-alive', 'keep-alive', 'keep-alive'], 1]);
  await until(() => agent.totalSocketCount === 0, 'the end of the socket nobody waits for');
}));
test('maxFreeSockets and scheduling choose among the idle sockets', () => serve((request, response) => setTimeout(() => response.end('x'), 5), async ({ port, name }) => {
  for (const [scheduling, at] of [['lifo', 1], ['fifo', 0]]) {
    const agent = new http.Agent({ keepAlive: true, maxFreeSockets: 2, scheduling });
    await Promise.all([1, 2, 3].map(() => ask(port, { agent })));
    await until(() => agent.totalSocketCount === 2, 'the third socket to go');
    const free = [...agent.freeSockets[name]];
    assert.equal(free.length, 2);
    assert.equal((await ask(port, { agent })).socket, free[at], scheduling);
    agent.destroy();
  }
  assert.throws(() => new http.Agent({ scheduling: 'random' }), { code: 'ERR_INVALID_ARG_VALUE' });
}));
test('an idle socket goes after the timeout of the agent, or the one the server names', () => serve((request, response) => response.end('x'), async ({ port, name, server }) => {
  const agent = new http.Agent({ keepAlive: true, timeout: 50 });
  await ask(port, { agent });
  await until(() => agent.freeSockets[name], 'the free socket');
  await until(() => agent.totalSocketCount === 0, 'the timeout');
  server.keepAliveTimeout = 1000;
  const hinted = new http.Agent({ keepAlive: true });
  await ask(port, { agent: hinted });
  await until(() => hinted.totalSocketCount === 0, 'the close');
}));
test('a reused socket that the server closed fails with ECONNRESET, and says that it was reused', () => {
  let served = 0;
  return serve((request, response) => { if (++served === 2) request.socket.destroy(); else response.end('x'); }, async ({ port }) => {
    const agent = new http.Agent({ keepAlive: true });
    await ask(port, { agent });
    await pause(10);
    const error = await ask(port, { agent }).catch((failure) => failure);
    assert.deepEqual([error.message, error.code, error.reused], ['socket hang up', 'ECONNRESET', true]);
    const again = await ask(port, { agent });
    assert.deepEqual([again.text, again.reused], ['x', false]);
    agent.destroy();
  });
});
test('an idle socket that the server closes leaves the agent', () => serve((request, response) => response.end('x'), async ({ port, server }) => {
  const agent = new http.Agent({ keepAlive: true });
  await ask(port, { agent });
  await until(() => Object.keys(agent.freeSockets).length, 'the free socket');
  server.close();
  await until(() => agent.totalSocketCount === 0, 'the close');
  assert.deepEqual(count(agent.freeSockets), {});
}));
test('a response cut short closes the connection', () => serve((request, response) => { response.writeHead(200, { 'Content-Length': 10 }); response.write('part'); setTimeout(() => request.socket.destroy(), 10); }, async ({ port }) => {
  const error = await ask(port).catch((failure) => failure);
  assert.deepEqual([error.message, error.code], ['aborted', 'ECONNRESET']);
}));
test('a request that is destroyed gives back nothing', () => serve((request, response) => setTimeout(() => response.end('x'), 20), async ({ port, name }) => {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const lost = http.get({ host: '127.0.0.1', port, agent });
  const next = ask(port, { agent });
  setTimeout(() => lost.destroy(), 5);
  const [error] = await once(lost, 'error');
  assert.deepEqual([error.message, error.code], ['socket hang up', 'ECONNRESET']);
  assert.equal((await next).text, 'x');
  await until(() => agent.freeSockets[name]?.length === 1, 'the free socket');
  agent.destroy();
}));
test('the events of an exchange come in their order', () => serve(echo, async ({ port }) => {
  const seen = [], agent = new http.Agent({ keepAlive: true });
  agent.on('free', () => seen.push('agent free'));
  const request = http.request({ host: '127.0.0.1', port, agent, method: 'POST' });
  for (const name of ['socket', 'finish', 'response', 'close']) request.on(name, () => seen.push(name));
  request.on('response', (response) => { for (const name of ['end', 'close']) response.on(name, () => seen.push('response ' + name)); response.resume(); });
  request.end('x');
  await once(agent, 'free');
  await pause(5);
  assert.deepEqual(seen, ['socket', 'finish', 'response', 'response end', 'close', 'agent free', 'response close']);
  agent.destroy();
}));
test('a socket of the client is a net.Socket that counts', () => serve(echo, async ({ port }) => {
  const agent = new http.Agent({ keepAlive: true });
  const { socket, response } = await ask(port, { agent, method: 'POST' }, 'hello');
  assert.ok(socket instanceof net.Socket);
  assert.deepEqual([socket.remoteAddress, socket.remotePort, socket.destroyed, socket.writable], ['127.0.0.1', port, false, true]);
  assert.ok(socket.bytesRead > 100 && socket.bytesWritten > 50);
  assert.equal(response.socket, null);
  assert.equal(socket.address().port, socket.localPort);
  agent.destroy();
}));
test('localAddress binds the client', () => serve((request, response) => response.end(request.socket.remoteAddress), async ({ port }) => {
  const where = process.platform === 'linux' ? '127.0.0.2' : '127.0.0.1';
  const agent = new http.Agent({ keepAlive: true, localAddress: where });
  assert.equal((await ask(port, { agent })).text, where);
  await until(() => agent.freeSockets[`127.0.0.1:${port}:${where}`], 'the free socket');
  agent.destroy();
}));
test('an agent of one\'s own gives any duplex stream', async () => {
  class Canned extends http.Agent {
    createConnection() {
      const duplex = new Duplex({ read() {}, write(chunk, encoding, done) { done(); } });
      setImmediate(() => duplex.push('HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\ncanned'));
      return duplex;
    }
  }
  assert.equal((await ask(1, { agent: new Canned() })).text, 'canned');
  assert.deepEqual([http.STATUS_CODES[418], http.STATUS_CODES[431]], ["I'm a Teapot", 'Request Header Fields Too Large']);
});
test('a server takes connections it did not accept itself', () => serve((request, response) => response.end('hi'), async ({ server }) => {
  const sent = [];
  const duplex = new Duplex({ read() {}, write(chunk, encoding, done) { sent.push(chunk.toString('latin1')); done(); } });
  server.emit('connection', duplex);
  duplex.push('GET / HTTP/1.1\r\nHost: a\r\nConnection: close\r\n\r\n');
  await until(() => sent.join('').endsWith('hi'), 'the answer');
}));
test('each request keeps the context it was made in, on one socket', () => serve((request, response) => response.end('x'), async ({ port, connections }) => {
  const storage = new AsyncLocalStorage(), agent = new http.Agent({ keepAlive: true, maxSockets: 1 }), seen = [];
  await Promise.all(['a', 'b', 'c'].map((name) => storage.run(name, () => new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, agent }, (response) => {
      seen.push([name, storage.getStore()]);
      response.on('data', () => seen.push([name, storage.getStore()])).on('end', resolve);
    });
  }))));
  assert.deepEqual([seen.length, connections.length], [6, 1]);
  for (const [made, found] of seen) assert.equal(found, made);
  agent.destroy();
}));
test('finished and pipeline work on requests and responses', () => {
  const told = [];
  return serve((request, response) => {
    if (request.url !== '/cut') { pipeline(request, response, (error) => told.push(error)); return; }
    finished(response, (error) => told.push(error?.code));
    response.write('x');
    setTimeout(() => request.socket.destroy(), 5);
  }, async ({ port }) => {
    assert.equal((await ask(port, { method: 'POST' }, 'piped')).text, 'piped');
    await until(() => told.length === 1, 'the end of the pipeline');
    await ask(port, { path: '/cut' }).catch(() => {});
    await until(() => told.length === 2, 'the end of the response');
    assert.deepEqual(told, [undefined, 'ERR_STREAM_PREMATURE_CLOSE']);
  });
});
test('finished waits for the answer to a request', () => serve((request, response) => { if (request.url !== '/never') setTimeout(() => response.end('x'), 20); }, async ({ port }) => {
  const told = [];
  const send = (path) => {
    const request = http.get({ host: '127.0.0.1', port, path, agent: false }, (response) => response.resume());
    for (const name of ['finish', 'error', 'close']) request.on(name, () => told.push(name));
    finished(request, (error) => told.push(`finished: ${error?.message}`));
    return request;
  };
  await once(send('/'), 'close');
  await until(() => told.length === 3, 'the end of the request');
  assert.deepEqual(told.splice(0), ['finish', 'close', 'finished: undefined']);
  const request = send('/never');
  await once(request, 'finish');
  request.destroy(new Error('enough'));
  await once(request, 'close');
  assert.deepEqual(told, ['finish', 'error', 'finished: enough', 'close']);
}));
test('a request can carry many cookies, and headers from a list', () => serve((request, response) => response.end(JSON.stringify([request.headers.cookie, request.rawHeaders])), async ({ port }) => {
  const [cookie] = JSON.parse((await ask(port, { headers: { Cookie: ['a=1', 'b=2'] } })).text);
  assert.equal(cookie, 'a=1; b=2');
  const [, raw] = JSON.parse((await ask(port, { headers: ['Host', 'own', 'X-One', '1', 'X-One', '2'] })).text);
  assert.deepEqual(raw, ['Host', 'own', 'X-One', '1', 'X-One', '2', 'Connection', 'keep-alive']);
}));
test('fetch keeps its connection, and finds a server that came back', async () => {
  const connections = [];
  let port = 0;
  for (const turn of [1, 2]) {
    const server = http.createServer((request, response) => response.end(String(turn)));
    server.on('connection', () => connections.push(turn));
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    ({ port } = server.address());
    for (let n = 0; n < 5; n++) assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), String(turn));
    await new Promise((resolve) => server.close(resolve));
    // fetch must have seen the end of its connection
    await pause(100);
  }
  // (Node's first connection is not free yet when the second request comes)
  assert.ok(connections.length <= 4, String(connections));
});
test('a signal ends a request', () => serve((request, response) => { if (request.url === '/fast') response.end('done'); }, async ({ port }) => {
  const controller = new AbortController(), waiting = ask(port, { agent: false, signal: controller.signal });
  setTimeout(() => controller.abort(new Error('enough')), 20);
  await assert.rejects(waiting, (error) => error.name === 'AbortError' && error.code === 'ABORT_ERR' && error.cause.message === 'enough');
  await assert.rejects(ask(port, { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal((await ask(port, { path: '/fast', signal: AbortSignal.timeout(5000) })).text, 'done');
}));
// Node 26 keeps it.
const givesUp = (globalThis.__ttNodeFeatures ?? Number(process.versions.node.split('.')[0])) < 26;
test('fetch up to Node 24 closes a connection that was made while the one before it closed', () => serve((request, response) => response.end(), async ({ port, connections }) => {
  const send = async (method) => { await (await fetch(`http://127.0.0.1:${port}/`, { method })).arrayBuffer(); };
  if (!givesUp) return;
  // the connection of a HEAD request always closes
  await send('HEAD');
  await send('POST');
  await until(() => connections.length === 2 && connections[1].destroyed, 'the end of the second connection');
  await send('POST');
  await pause(30);
  await send('POST');
  assert.deepEqual([connections.length, connections[2].destroyed], [3, false]);
}));
