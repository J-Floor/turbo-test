// The ways an exchange ends on node:http, under Node and turbo-test: each must let close() finish.
const test = globalThis.test ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');

const host = '127.0.0.1';
async function withServer(handler, run, setup = () => {}) {
  const server = http.createServer(handler);
  setup(server);
  await new Promise((resolve) => server.listen(0, host, resolve));
  try { await run(server.address().port, server); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}
const body = (response) => new Promise((resolve) => {
  let text = '';
  response.on('data', (chunk) => { text += chunk; });
  response.on('end', () => resolve([response.statusCode, text]));
});

test('a request destroyed before the response fails and closes', () => withServer(() => {}, async (port) => {
  const seen = [];
  await new Promise((resolve) => {
    const request = http.request({ port, host });
    request.on('error', (error) => seen.push([error.code, error.message]));
    request.on('close', resolve);
    request.end();
    setTimeout(() => request.destroy(), 20);
  });
  assert.deepEqual(seen, [['ECONNRESET', 'socket hang up']]);
}));

test('a response that answers before the body is read arrives whole', () => withServer((request, response) => {
  response.writeHead(413);
  response.end('too large');
}, async (port) => {
  const answer = await new Promise((resolve, reject) => {
    const request = http.request({ port, host, method: 'POST' }, (response) => resolve(body(response)));
    request.on('error', reject);
    request.end('x'.repeat(200000));
  });
  assert.deepEqual(answer, [413, 'too large']);
}));

test('a request waiting for 100 Continue gets it', () => withServer((request, response) => {
  let text = '';
  request.on('data', (chunk) => { text += chunk; });
  request.on('end', () => response.end(text));
}, async (port) => {
  const answer = await new Promise((resolve, reject) => {
    const request = http.request({ port, host, method: 'POST', headers: { Expect: '100-continue' } }, (response) => resolve(body(response)));
    request.on('continue', () => request.end('after'));
    request.on('error', reject);
  });
  assert.deepEqual(answer, [200, 'after']);
}));

test('CONNECT reaches its listener', () => withServer(() => {}, async (port) => {
  const answer = await new Promise((resolve) => {
    const socket = net.connect(port, host);
    let text = '';
    socket.on('data', (chunk) => { text += chunk; });
    socket.on('close', () => resolve(text));
    socket.write('CONNECT example.test:1 HTTP/1.1\r\nHost: example.test:1\r\n\r\n');
  });
  assert.equal(answer, 'HTTP/1.1 200 OK\r\n\r\nexample.test:1');
}, (server) => server.on('connect', (request, socket) => socket.end('HTTP/1.1 200 OK\r\n\r\n' + request.url))));

// Node 22 and 24 leave such a connection open until its headers timeout; Node 26 closes it.
const closesUnused = globalThis.__ttNodeFeatures !== undefined || Number(process.versions.node.split('.')[0]) >= 26;
test('close() ends a connection that never sent a request', async () => {
  if (!closesUnused) return;
  const server = http.createServer(() => {});
  await new Promise((resolve) => server.listen(0, host, resolve));
  const socket = net.connect(server.address().port, host);
  const closed = new Promise((resolve) => socket.on('close', resolve));
  socket.on('error', () => {});
  await new Promise((resolve) => server.on('connection', resolve));
  await new Promise((resolve) => server.close(resolve));
  await closed;
});

test('the upgrade event, with and without a listener', () => {
  const headers = { Connection: 'Upgrade', Upgrade: 'raw' };
  return withServer((request, response) => response.end('plain'), async (port, server) => {
    const plain = await new Promise((resolve) => http.get({ port, host, headers }, (response) => resolve(body(response))));
    assert.deepEqual(plain, [200, 'plain']);
    server.on('upgrade', (request, socket) => {
      socket.setNoDelay(true);
      // what the `ws` package reads of a socket
      assert.deepEqual([socket._readableState.endEmitted, socket._writableState.finished, socket._writableState.errorEmitted, socket._writableState.length], [false, false, false, 0]);
      socket.on('error', () => {});
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: raw\r\nConnection: Upgrade\r\n\r\nfirst');
      socket.on('data', (chunk) => socket.end('echo:' + chunk));
      socket.on('end', () => socket.end());
    });
    const raw = await new Promise((resolve) => {
      http.request({ port, host, headers }).on('upgrade', (response, socket, head) => {
        // Node passes the bytes that came with the headers as `head`; they may also follow as data
        let text = String(head);
        let asked = false;
        const ask = () => { if (!asked && text === 'first') { asked = true; socket.write('ping'); } };
        socket.on('data', (chunk) => { text += chunk; ask(); });
        socket.on('close', () => resolve([response.statusCode, response.headers.upgrade, text]));
        ask();
      }).end();
    });
    assert.deepEqual(raw, [101, 'raw', 'firstecho:ping']);
    await new Promise((resolve) => http.request({ port, host, headers }).on('close', resolve).on('error', () => {}).end());
  });
});

// An outside server, so that the reset or the close is real.
async function against(action, check) {
  const source = `const net = require('node:net'); const server = net.createServer((s) => s.once('data', () => s.${action}())); server.listen(0, '127.0.0.1', () => console.log(server.address().port));`;
  const child = spawn('node', ['-e', source], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((resolve) => child.stdout.once('data', (text) => resolve(Number(String(text)))));
  try { check(await new Promise((resolve) => http.get({ port, host }).on('error', resolve))); }
  finally { child.kill(); }
}

test('a reset connection fails as a read error', () => against('resetAndDestroy', (error) => {
  assert.deepEqual([error.code, error.syscall, error.message], ['ECONNRESET', 'read', 'read ECONNRESET']);
}));

test('a connection closed without an answer is a hang up', () => against('destroy', (error) => {
  assert.deepEqual([error.code, error.message], ['ECONNRESET', 'socket hang up']);
}));

test('the crypto and util helpers the ws package imports', () => {
  const { randomFillSync } = require('node:crypto');
  const { types } = require('node:util');
  const pool = new Uint32Array(8);
  assert.equal(randomFillSync(pool, 2, 4), pool);
  assert.deepEqual([pool[0], pool[1], pool[6], pool[7]], [0, 0, 0, 0]);
  assert.ok(pool.subarray(2, 6).some((word) => word !== 0));
  assert.ok(randomFillSync(Buffer.alloc(16)).some((byte) => byte !== 0));
  assert.throws(() => randomFillSync(pool, 6, 4), { code: 'ERR_OUT_OF_RANGE' });
  assert.deepEqual([types.isUint8Array(Buffer.alloc(1)), types.isUint8Array(pool)], [true, false]);
  const { Writable } = require('node:stream');
  const sink = new Writable({ write(chunk, encoding, callback) { callback(); } });
  assert.deepEqual([sink._writableState.finished, sink._writableState.errorEmitted, sink._writableState.length], [false, false, 0]);
});

const upgrade = { Connection: 'Upgrade', Upgrade: 'raw' };
const switched = 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: raw\r\nConnection: Upgrade\r\n\r\n';
const ended = (emitter, name) => new Promise((resolve) => emitter.on(name, resolve));

test('an upgraded connection outlives close(), which waits for it', async () => {
  const server = http.createServer();
  let serverSide;
  server.on('upgrade', (request, socket) => {
    socket.write(switched);
    socket.on('data', (chunk) => socket.write('echo:' + chunk));
    socket.on('end', () => socket.end());
    serverSide = socket;
  });
  await new Promise((resolve) => server.listen(0, host, resolve));
  const socket = await new Promise((resolve) => {
    http.request({ port: server.address().port, host, headers: upgrade }).on('upgrade', (response, stream) => resolve(stream)).end();
  });
  let closed = false;
  const done = new Promise((resolve) => server.close(() => { closed = true; resolve(); }));
  server.closeIdleConnections();
  server.closeAllConnections();
  const reply = new Promise((resolve) => socket.once('data', resolve));
  socket.write('still here');
  assert.equal(String(await reply), 'echo:still here');
  assert.equal(closed, false);
  const both = Promise.all([ended(serverSide, 'end'), ended(serverSide, 'close'), ended(socket, 'close')]);
  socket.end();
  await both;
  await done;
});

test('a half-closed upgraded socket still writes, and times out when idle', async () => {
  const server = http.createServer();
  const answered = new Promise((resolve) => server.on('upgrade', (request, socket) => {
    socket.write(switched);
    socket.on('end', () => socket.end('after your end'));
    socket.setTimeout(30, () => resolve('timeout'));
  }));
  await new Promise((resolve) => server.listen(0, host, resolve));
  const port = server.address().port;
  const client = net.connect({ port, host, allowHalfOpen: true });
  let text = '';
  client.on('data', (chunk) => { text += chunk; });
  client.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: raw\r\n\r\n');
  assert.equal(await answered, 'timeout');
  const over = ended(client, 'end');
  client.end();
  await over;
  assert.equal(text, switched + 'after your end');
  await new Promise((resolve) => server.close(resolve));
});

test('an upgrade request with a body and no listener keeps its body', () => withServer((request, response) => {
  let text = '';
  request.on('data', (chunk) => { text += chunk; });
  request.on('end', () => response.end(text));
}, async (port) => {
  const answer = await new Promise((resolve, reject) => {
    const request = http.request({ port, host, method: 'POST', headers: { ...upgrade, 'Content-Length': 100000 } }, (response) => resolve(body(response)));
    request.on('error', reject);
    request.end('x'.repeat(100000));
  });
  assert.deepEqual(answer, [200, 'x'.repeat(100000)]);
}));

test("a client's CONNECT emits 'connect'", () => withServer(() => {}, async (port) => {
  const seen = await new Promise((resolve, reject) => {
    const request = http.request({ port, host, method: 'CONNECT', path: 'example.test:1' });
    request.on('connect', (response, socket, head) => {
      let text = String(head);
      socket.on('data', (chunk) => { text += chunk; });
      socket.on('close', () => resolve([response.statusCode, text]));
    });
    request.on('response', () => reject(new Error('response instead of connect')));
    request.on('error', reject);
    request.end();
  });
  assert.deepEqual(seen, [200, 'through']);
}, (server) => server.on('connect', (request, socket) => socket.end('HTTP/1.1 200 OK\r\n\r\nthrough'))));

