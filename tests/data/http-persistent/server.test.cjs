// One connection carries many requests: what a server does with it, seen from a raw socket.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');

const GET = (path, headers = '', version = '1.1') => `GET ${path} HTTP/${version}\r\nHost: a.test\r\n${headers}\r\n`;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const once = (emitter, name) => new Promise((resolve) => emitter.once(name, (...args) => resolve(args)));
async function until(ready, what) {
  for (let turn = 0; !ready(); turn++) { assert.ok(turn < 400, `never came: ${what}`); await pause(5); }
}
async function serve(options, handler, run) {
  const server = http.createServer(options, handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const sockets = [];
  // a raw client that collects what the server sends
  const dial = async () => {
    const socket = net.connect(server.address().port, '127.0.0.1');
    const peer = { socket, text: '', ended: false, wait: (pattern) => until(() => (typeof pattern === 'string' ? peer.text.includes(pattern) : pattern.test(peer.text)), pattern), end: () => until(() => peer.ended, 'the end') };
    socket.on('data', (bytes) => { peer.text += bytes.toString('latin1'); });
    socket.on('end', () => { peer.ended = true; });
    socket.on('error', (error) => { peer.error = error; peer.ended = true; });
    sockets.push(socket);
    await once(socket, 'connect');
    return peer;
  };
  try { return await run({ server, dial, port: server.address().port }); } finally {
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    if (server.listening) { server.close(); await once(server, 'close'); }
  }
}
const headOf = (text) => text.split('\r\n\r\n')[0].split('\r\n').filter((line) => !line.startsWith('Date: '));

test('two requests share a connection and its socket', () => {
  const seen = [];
  return serve({}, (request, response) => { seen.push(request.socket); response.end(request.url); }, async ({ dial }) => {
    const peer = await dial();
    peer.socket.write(GET('/one'));
    await peer.wait('/one');
    assert.deepEqual(headOf(peer.text), ['HTTP/1.1 200 OK', 'Connection: keep-alive', 'Keep-Alive: timeout=5', 'Content-Length: 4']);
    assert.match(peer.text, /\r\nDate: \w{3}, \d\d \w{3} \d{4} \d\d:\d\d:\d\d GMT\r\n/);
    peer.socket.write(GET('/two'));
    await peer.wait('/two');
    assert.equal(peer.ended, false);
    assert.equal(seen.length, 2);
    assert.equal(seen[0], seen[1]);
    assert.equal(seen[0].remoteAddress, '127.0.0.1');
    assert.equal(seen[0].remotePort, peer.socket.localPort);
  });
});
test('the version and the Connection header decide whether the connection stays', () => serve({}, (request, response) => { if (request.url === '/sized') response.setHeader('Content-Length', 2); response.end('ok'); }, async ({ dial }) => {
  const ask = async (text) => {
    const peer = await dial();
    peer.socket.write(text);
    await peer.wait('ok');
    await pause(30);
    return [headOf(peer.text).find((line) => line.startsWith('Connection')), peer.ended];
  };
  assert.deepEqual(await ask(GET('/')), ['Connection: keep-alive', false]);
  assert.deepEqual(await ask(GET('/', 'Connection: close\r\n')), ['Connection: close', true]);
  assert.deepEqual(await ask(GET('/', '', '1.0')), ['Connection: close', true]);
  // an old client learns the length only from an explicit header
  assert.deepEqual(await ask(GET('/', 'Connection: keep-alive\r\n', '1.0')), ['Connection: close', true]);
  assert.deepEqual(await ask(GET('/sized', 'Connection: keep-alive\r\n', '1.0')), ['Connection: keep-alive', false]);
}));
test('an answer can end the connection by itself', () => serve({}, (request, response) => {
  if (request.url === '/close') response.setHeader('Connection', 'close');
  if (request.url === '/flag') response.shouldKeepAlive = false;
  response.end('ok');
}, async ({ dial }) => {
  for (const path of ['/close', '/flag']) {
    const peer = await dial();
    peer.socket.write(GET('/stay'));
    await peer.wait('ok');
    peer.text = '';
    peer.socket.write(GET(path));
    await peer.end();
    assert.ok(headOf(peer.text).includes('Connection: close'), path);
    assert.ok(peer.text.endsWith('ok'));
  }
}));
test('pipelined requests are answered in their order', () => {
  const order = [];
  return serve({}, (request, response) => {
    order.push(request.url);
    setTimeout(() => response.end(`<${request.url}>`), request.url === '/slow' ? 40 : 1);
  }, async ({ dial }) => {
    const peer = await dial();
    peer.socket.write(GET('/slow') + GET('/quick') + 'POST /body HTTP/1.1\r\nHost: a\r\nContent-Length: 3\r\n\r\nabc' + GET('/last', 'Connection: close\r\n'));
    await peer.end();
    assert.deepEqual(order, ['/slow', '/quick', '/body', '/last']);
    assert.deepEqual(peer.text.match(/<[^>]+>/g), ['</slow>', '</quick>', '</body>', '</last>']);
  });
});
test('a body nobody read makes way for the next request', () => serve({}, (request, response) => { response.statusCode = request.method === 'POST' ? 400 : 200; response.end(request.url); }, async ({ dial }) => {
  const peer = await dial();
  peer.socket.write('POST /refused HTTP/1.1\r\nHost: a\r\nContent-Length: 300000\r\n\r\n' + 'x'.repeat(100000));
  await peer.wait('/refused');
  assert.ok(headOf(peer.text).includes('Connection: keep-alive'));
  peer.socket.write('x'.repeat(200000) + GET('/next'));
  await peer.wait('/next');
  assert.match(peer.text, /HTTP\/1.1 400 Bad Request[^]*HTTP\/1.1 200 OK/);
}));
test('an answer before the body arrives whole reaches a client that still sends', () => serve({}, (request, response) => {
  if (request.method === 'GET') { response.end('fine'); return; }
  response.writeHead(413, { Connection: 'close' });
  response.end('too much');
}, async ({ dial }) => {
  const peer = await dial();
  peer.socket.write(GET('/'));
  await peer.wait('fine');
  peer.socket.write('POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 90000000\r\n\r\n');
  await peer.wait('too much');
  await peer.end();
  assert.equal(peer.error, undefined);
}));
test('maxRequestsPerSocket announces the limit, then refuses', () => {
  const dropped = [];
  return serve({}, (request, response) => response.end(`<${request.url}>`), async ({ server, dial }) => {
    server.maxRequestsPerSocket = 2;
    server.on('dropRequest', (request, socket) => dropped.push([request.url, socket instanceof net.Socket]));
    const peer = await dial();
    peer.socket.write(GET('/1'));
    await peer.wait('</1>');
    assert.ok(headOf(peer.text).includes('Keep-Alive: timeout=5, max=2'));
    peer.text = '';
    peer.socket.write(GET('/2') + GET('/3'));
    await peer.wait('503 Service Unavailable');
    assert.equal(headOf(peer.text)[1], 'Connection: close');
    assert.ok(peer.text.includes('</2>'));
    assert.deepEqual(dropped, [['/3', true]]);
  });
});
test('an idle connection closes after keepAliveTimeout, a busy one does not', () => serve({ keepAliveTimeout: 40, keepAliveTimeoutBuffer: 0 }, (request, response) => {
  if (request.url === '/slow') setTimeout(() => response.end('late'), 150);
  else response.end('soon');
}, async ({ dial }) => {
  const [idle, busy] = [await dial(), await dial()];
  busy.socket.write(GET('/') + GET('/slow'));
  idle.socket.write(GET('/'));
  await idle.end();
  assert.ok(idle.text.endsWith('soon'));
  assert.equal(busy.ended, false);
  await busy.wait('late');
  await busy.end();
}));
test('closeIdleConnections and close end what is idle and wait for what is busy', () => {
  let answer;
  return serve({}, (request, response) => { if (request.url === '/busy') answer = () => response.end('done'); else response.end('idle'); }, async ({ server, dial }) => {
    const [idle, busy] = [await dial(), await dial()];
    idle.socket.write(GET('/'));
    await idle.wait('idle');
    busy.socket.write(GET('/') + GET('/busy'));
    await until(() => answer, 'the busy request');
    server.closeIdleConnections();
    await idle.end();
    assert.equal(busy.ended, false);
    let closed = false;
    server.close(() => { closed = true; });
    await pause(30);
    assert.equal(closed, false);
    answer();
    await busy.wait('done');
    await until(() => closed || busy.ended === false, 'the answer');
    busy.socket.end();
    await until(() => closed, 'the close');
  });
});
test('what is no request is answered with 400, 431 or 408', () => serve({ headersTimeout: 40, requestTimeout: 60, connectionsCheckingInterval: 10 }, (request, response) => response.end(), async ({ dial }) => {
  const ask = async (text) => {
    const peer = await dial();
    peer.socket.write(text);
    await peer.end();
    return peer.text;
  };
  const bare = (status) => `HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`;
  assert.equal(await ask('what is this\r\n\r\n'), bare('400 Bad Request'));
  assert.equal(await ask('GET / HTTP/1.1\r\nBad Name: x\r\n\r\n'), bare('400 Bad Request'));
  assert.equal(await ask(`GET / HTTP/1.1\r\nX: ${'x'.repeat(20000)}\r\n\r\n`), bare('431 Request Header Fields Too Large'));
  assert.equal(await ask('GET / HTTP/1.1\r\nHost'), bare('408 Request Timeout'));
}));
test('clientError gets a socket that still writes', () => {
  const errors = [];
  return serve({}, (request) => request.on('error', () => {}).resume(), async ({ server, dial }) => {
    server.on('clientError', (error, socket) => {
      errors.push([error.code, error.message, Buffer.isBuffer(error.rawPacket), socket.writable, socket instanceof net.Socket]);
      socket.end('HTTP/1.1 400 Bad Request\r\nX-Own: yes\r\n\r\n');
    });
    const line = await dial();
    line.socket.write('NOPE / HTTP/1.1\r\n\r\n');
    await line.end();
    assert.equal(line.text, 'HTTP/1.1 400 Bad Request\r\nX-Own: yes\r\n\r\n');
    const chunk = await dial();
    chunk.socket.write('POST / HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n');
    await pause(20);
    chunk.socket.write('zz\r\n');
    await chunk.end();
    assert.equal(chunk.text, 'HTTP/1.1 400 Bad Request\r\nX-Own: yes\r\n\r\n');
    assert.deepEqual(errors, [
      ['HPE_INVALID_METHOD', 'Parse Error: Invalid method encountered', true, true, true],
      ['HPE_INVALID_CHUNK_SIZE', 'Parse Error: Invalid character in chunk size', true, true, true],
    ]);
  });
});
test('a request of HTTP/1.1 needs a Host, and an expectation somebody who meets it', () => serve({}, (request, response) => request.resume().on('end', () => response.end('<met>')), async ({ dial }) => {
  const peer = await dial();
  peer.socket.write('GET / HTTP/1.1\r\n\r\n');
  await peer.end();
  assert.match(peer.text, /^HTTP\/1.1 400 Bad Request\r\nConnection: close\r\n/);
  const other = await dial();
  other.socket.write(GET('/', 'Expect: magic\r\n'));
  await other.wait('417 Expectation Failed');
  other.socket.write('POST / HTTP/1.1\r\nHost: a\r\nExpect: 100-continue\r\nContent-Length: 1\r\n\r\n');
  await other.wait('HTTP/1.1 100 Continue\r\n\r\n');
  other.socket.write('x');
  await other.wait('<met>');
}));
test('an upgraded socket counts its bytes and is a socket in every way', () => serve({}, () => {}, async ({ server, dial }) => {
  let own;
  server.on('upgrade', (request, socket, head) => {
    own = socket;
    assert.equal(head.toString(), 'early');
    assert.ok(socket instanceof net.Socket);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n');
    socket.write(head);
    socket.pipe(socket);
  });
  const peer = await dial();
  const request = GET('/', 'Connection: Upgrade\r\nUpgrade: echo\r\n') + 'early';
  peer.socket.write(request);
  await peer.wait('early');
  assert.equal(own.bytesRead, request.length);
  const written = own.bytesWritten;
  assert.equal(written, peer.text.length);
  peer.socket.write('later');
  await peer.wait('later');
  assert.equal(own.bytesRead, request.length + 5);
  assert.equal(own.bytesWritten, written + 5);
  assert.equal(own.setKeepAlive(true), own);
  assert.equal(own.setNoDelay(true), own);
  assert.equal(own.setTimeout(20), own);
  const [idle] = await Promise.all([once(own, 'timeout').then(() => own.destroyed)]);
  assert.equal(idle, false);
  own.destroy();
  await peer.end();
}));
test('close waits for an upgraded connection', () => serve({}, (request, response) => response.end('first'), async ({ server, dial }) => {
  let own, closed = false;
  server.on('connect', (request, socket) => { own = socket; socket.write('HTTP/1.1 200 OK\r\n\r\n'); });
  const peer = await dial();
  peer.socket.write(GET('/'));
  await peer.wait('first');
  peer.text = '';
  peer.socket.write('CONNECT a.test:1 HTTP/1.1\r\nHost: a.test:1\r\n\r\n');
  await peer.wait('200 OK');
  server.close(() => { closed = true; });
  server.closeAllConnections();
  await pause(20);
  assert.equal(closed, false);
  own.end();
  peer.socket.end();
  await until(() => closed, 'the close');
}));
test('listen names the reason and the place', async () => {
  const failure = (...args) => new Promise((resolve) => http.createServer().on('error', resolve).listen(...args));
  await serve({}, () => {}, async ({ port }) => {
    const taken = await failure(port, '127.0.0.1');
    assert.equal(taken.message, `listen EADDRINUSE: address already in use 127.0.0.1:${port}`);
    assert.deepEqual([taken.code, taken.syscall, taken.address, taken.port], ['EADDRINUSE', 'listen', '127.0.0.1', port]);
    assert.ok(taken.errno < 0);
  });
  if (process.platform === 'win32') return;
  const folder = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'keep-'));
  try {
    const missing = await failure(`${folder}/none/a.sock`);
    assert.equal(missing.message, `listen EACCES: permission denied ${folder}/none/a.sock`);
    assert.equal(missing.code, 'EACCES');
    const long = await failure(`${folder}/${'x'.repeat(200)}`);
    assert.deepEqual([long.message, long.syscall, long.errno], [`listen EINVAL: invalid argument ${folder}/${'x'.repeat(200)}`, 'listen', -require('node:os').constants.errno.EINVAL]);
    const occupied = await failure(folder);
    assert.equal(occupied.message, `listen EADDRINUSE: address already in use ${folder}`);
  } finally { require('node:fs').rmSync(folder, { recursive: true }); }
});
test('listening and close are told after the promises that are due', async () => {
  const server = http.createServer(), turns = [];
  const count = async (which) => { for (turns[which] = 0; turns[which] < 50; turns[which]++) await null; };
  await Promise.all([new Promise((resolve) => server.listen(0, '127.0.0.1', () => { turns.push(turns[0]); resolve(); })), count(0)]);
  assert.deepEqual(turns.splice(0), [50, 50]);
  await Promise.all([new Promise((resolve) => server.close(() => { turns.push(turns[0]); resolve(); })), count(0)]);
  assert.deepEqual(turns, [50, 50]);
});
