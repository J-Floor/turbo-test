const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');

const listen = (server, ...args) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(...args, resolve);
});
const close = (server) => new Promise((resolve) => { server.close(resolve); });
const answer = (port) => new Promise((resolve) => {
  let text = '';
  net.connect(port, '127.0.0.1')
    .on('data', (chunk) => { text += chunk; })
    .on('error', (error) => resolve(error.code))
    .on('close', () => resolve(text));
});

test('a server takes over the socket of another one', async () => {
  const held = net.createServer((socket) => socket.end('held'));
  await listen(held, 0, '127.0.0.1');
  const { port } = held.address();
  assert.equal(await answer(port), 'held');
  const next = net.createServer((socket) => socket.end('next'));
  await listen(next, held);
  assert.equal(next.address().port, port);
  assert.deepEqual([held.listening, next.listening], [true, true]);
  assert.equal(await answer(port), 'next');
  assert.equal(await close(next), undefined);
  assert.equal(await answer(port), 'ECONNREFUSED');
  assert.equal(await close(held), undefined);
  assert.equal(held.listening, false);
});

test('an HTTP server does so too', async () => {
  const held = http.createServer();
  await listen(held, 0, '127.0.0.1');
  const server = http.createServer((request, response) => response.end(request.url));
  await listen(server, held);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/path`, { headers: { connection: 'close' } });
  assert.equal(await response.text(), '/path');
  await close(server);
  await close(held);
});

test('a server that does not listen has no socket to give', () => {
  assert.throws(() => net.createServer().listen(net.createServer()), { code: 'ERR_INVALID_ARG_VALUE' });
});

test('an object must say where to listen', () => {
  const refused = (target) => { try { net.createServer().listen(target); } catch ({ code, message }) { return `${code} ${message}`; } return 'none'; };
  assert.equal(refused({}), `ERR_INVALID_ARG_VALUE The argument 'options' must have the property "port" or "path". Received {}`);
  assert.equal(refused({ host: 'a' }), `ERR_INVALID_ARG_VALUE The argument 'options' must have the property "port" or "path". Received { host: 'a' }`);
  for (const path of [null, 5, '']) assert.match(refused({ path }), /^ERR_INVALID_ARG_VALUE The argument 'options' is invalid\. Received \{ path: /);
});
