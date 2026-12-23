// What is cut off: writes that a destroy overtakes, and what comes after a complete response.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { stat } = require('node:fs/promises');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const MIB = 1024 * 1024;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const once = (emitter, name) => new Promise((resolve) => emitter.once(name, (...args) => resolve(args)));
async function until(ready, what) {
  for (let turn = 0; !ready(); turn++) { assert.ok(turn < 600, `never came: ${what}`); await pause(5); }
}
async function serve(server, run) {
  const sockets = [];
  server.on('connection', (socket) => { sockets.push(socket); socket.on('error', () => {}); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { return await run(server.address().port); } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
    await once(server, 'close');
  }
}
const deaf = () => net.createServer((socket) => socket.pause());

test('a destroy cancels the write under way and the ones behind it, ahead of close', () => serve(deaf(), async (port) => {
  for (const size of [8 * MIB, 40 * MIB]) {
    const told = [], socket = net.connect(port, '127.0.0.1');
    await once(socket, 'connect');
    socket.on('error', (error) => told.push(`error ${error.code}`));
    socket.on('close', (failed) => told.push(`close ${failed}`));
    const write = (name, bytes) => socket.write(bytes, (error) => told.push(`${name} ${error?.code} ${error?.syscall}`));
    write('first', Buffer.alloc(size));
    write('second', 'x');
    await pause(20);
    socket.destroy();
    assert.deepEqual(told, []);
    await until(() => told.length === 3, 'the end of the socket');
    assert.deepEqual(told, ['first ECANCELED write', 'second ECANCELED write', 'close false']);
    assert.equal(socket.bytesWritten >= size, true);
  }
}));
test('a write that waits for the connection fails with it', () => serve(deaf(), async (port) => {
  const socket = net.connect(port, '127.0.0.1');
  const told = new Promise((resolve) => socket.write('x', (error) => resolve(error.code)));
  socket.destroy();
  assert.equal(await told, 'ERR_SOCKET_CLOSED_BEFORE_CONNECTION');
}));
test('a destroy with much unsent is silent', () => serve(deaf(), async (port) => {
  const uncaught = [], heard = (error) => uncaught.push(error.code);
  process.on('uncaughtException', heard);
  try {
    const socket = net.connect(port, '127.0.0.1');
    await once(socket, 'connect');
    for (let part = 0; part < 3; part++) socket.write(Buffer.alloc(24 * MIB));
    await pause(20);
    socket.destroy();
    await once(socket, 'close');
    const upload = http.request({ port, host: '127.0.0.1', method: 'POST', agent: false }), failed = once(upload, 'error');
    upload.write(Buffer.alloc(64 * MIB));
    await once(upload, 'socket');
    await pause(50);
    upload.destroy();
    assert.equal((await failed)[0].code, 'ECONNRESET');
    await pause(20);
  } finally { process.off('uncaughtException', heard); }
  assert.deepEqual(uncaught, []);
}));
test('a response that is cut off tells its writes', async () => {
  for (const [how, cut] of [['write', (server) => server.closeAllConnections()], ['end', (server) => server.closeAllConnections()], ['write', (server, client) => client.destroy()]]) {
    const told = [], server = http.createServer((request, response) => {
      response.on('close', () => told.push('close'));
      response[how](Buffer.alloc(8 * MIB), (error) => told.push(error?.code));
    });
    await serve(server, async (port) => {
      const client = net.connect(port, '127.0.0.1');
      client.on('error', () => {});
      client.pause();
      client.write('GET / HTTP/1.1\r\nHost: a\r\n\r\n');
      await pause(50);
      cut(server, client);
      await until(() => told.length === 2, 'the end of the response');
      client.destroy();
    });
    assert.deepEqual(told, ['ECANCELED', 'close'], how);
  }
});
test('a second response in the same bytes leaves the first one whole', () => {
  const answer = (text) => `HTTP/1.1 200 OK\r\nContent-Length: ${text.length}\r\n\r\n${text}`;
  return serve(net.createServer((socket) => socket.once('data', () => socket.write(answer('first') + answer('second')))), async (port) => {
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'first');
    const agent = new http.Agent({ keepAlive: true });
    for (const chosen of [agent, false]) {
      const [response] = await once(http.get({ port, host: '127.0.0.1', agent: chosen }), 'response');
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('error', (error) => { text += error.code; });
      await once(response, 'close');
      assert.deepEqual([text, response.complete], ['first', true]);
    }
    agent.destroy();
  });
});
test('fetch does not go through a replaced http.request', () => serve(http.createServer((request, response) => response.end('real')), async (port) => {
  const { request, get } = http;
  http.request = http.get = () => { throw new Error('replaced'); };
  try { assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'real'); } finally { Object.assign(http, { request, get }); }
}));

test('a server that reads slowly gets what a client sent before it cut the request', async () => {
  let done;
  const over = new Promise((resolve) => { done = resolve; });
  const server = http.createServer(async (request) => {
    let size = 0, code = null;
    try {
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        await new Promise(setImmediate);
        size += chunk.length;
      }
    } catch (error) { code = error.code; }
    done([size, code]);
  });
  await serve(server, async (port) => {
    const request = http.request({ host: '127.0.0.1', port, method: 'PATCH' });
    request.on('error', () => {});
    request.write(Buffer.alloc(200_000, 1), () => setImmediate(() => request.destroy(new Error('cut'))));
    const [size, code] = await over;
    assert.equal(code, 'ECONNRESET');
    // (more than a socket's buffer and a request's: the reader was behind when the end came)
    assert.ok(size >= 65_000, `${size} bytes`);
  });
});

test('a cut waits until a server that has not read yet has what came before it', async () => {
  for (const wait of [0, 20]) {
    let done;
    const over = new Promise((resolve) => { done = resolve; });
    const server = http.createServer(async (request) => {
      const told = [];
      request.on('aborted', () => told.push('aborted'));
      await pause(wait);
      const early = [...told];
      let size = 0;
      try { for await (const chunk of request) size += chunk.length; } catch (error) { told.push(error.code); }
      done([size, early, told]);
    });
    await serve(server, async (port) => {
      const request = http.request({ host: '127.0.0.1', port, method: 'PATCH' });
      request.on('error', () => {});
      request.write(Buffer.alloc(70_000), () => setImmediate(() => request.destroy()));
      assert.deepEqual(await over, [70_000, [], ['aborted', 'ECONNRESET']]);
    });
  }
});

// (in Node too the end can overtake a slow reader, but not each time)
test('a client in another process that cuts its request can have all it sent read', async () => {
  const sizes = [];
  for (let turn = 0; turn < 10 && !sizes.includes(70_000); turn++) sizes.push(await cutFromOutside());
  assert.ok(sizes.includes(70_000), `${sizes}`);
});
async function cutFromOutside() {
  let done;
  const over = new Promise((resolve) => { done = resolve; });
  const server = http.createServer(async (request) => {
    let size = 0;
    try { for await (const chunk of request) { await stat('.'); size += chunk.length; } } catch { done(size); }
  });
  return serve(server, async (port) => {
    const client = `const request = require('http').request({ host: '127.0.0.1', port: ${port}, method: 'PATCH' });
      request.on('error', () => {});
      request.write(Buffer.alloc(70_000), () => setImmediate(() => request.destroy()));`;
    spawn(process.execPath, ['-e', client]);
    return over;
  });
}

test('a write that fails comes after everything the other side had sent', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'cut-')), 'socket');
  const server = net.createServer((socket) => socket.once('data', () => {
    socket.pause();
    socket.write(Buffer.alloc(150_000));
    socket.destroy();
  }));
  server.listen(path);
  await once(server, 'listening');
  let size = 0;
  const client = net.connect(path), failed = once(client, 'error');
  client.on('data', (chunk) => { size += chunk.length; });
  client.write(Buffer.alloc(20 * MIB));
  assert.equal((await failed)[0].code, 'EPIPE');
  assert.equal(size, 150_000);
  server.close();
});

test('a half request is answered before its end is told', () => {
  const server = http.createServer(), told = [];
  server.on('connection', (socket) => socket.prependListener('end', () => told.push('end')));
  server.on('connection', (socket) => socket.on('end', () => socket.destroy()));
  server.on('clientError', (error, socket) => { told.push(error.code, socket.writable); socket.write('refused'); });
  return serve(server, async (port) => {
    const client = net.connect(port, '127.0.0.1');
    let text = '';
    client.on('data', (chunk) => { text += chunk; });
    client.end('GET / HTTP/1.1\r\nHos');
    await once(client, 'close');
    assert.deepEqual([text, told], ['refused', ['end', 'HPE_INVALID_EOF_STATE', true]]);
  });
});
