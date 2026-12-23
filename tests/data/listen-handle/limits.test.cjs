const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { setTimeout: wait } = require('node:timers/promises');
const tls = require('node:tls');

const listen = (server) => new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });

test('maxConnections closes the connections past it, and tells of them', async () => {
  const server = net.createServer();
  server.maxConnections = 1;
  const seen = [];
  server.on('connection', () => seen.push('connection'));
  server.on('drop', (data) => seen.push(`drop ${data.remoteAddress} ${Object.keys(data).length}`));
  const port = await listen(server);
  const first = net.connect(port, '127.0.0.1');
  await wait(30);
  const second = net.connect(port, '127.0.0.1');
  second.on('error', () => {});
  await new Promise((resolve) => { second.on('close', resolve); });
  first.destroy();
  await wait(30);
  const third = net.connect(port, '127.0.0.1');
  await wait(30);
  assert.deepEqual(seen, ['connection', 'drop 127.0.0.1 6', 'connection']);
  third.destroy();
  server.close();
});

test('an HTTP server has it too', async () => {
  const server = http.createServer((request, response) => response.end());
  server.maxConnections = 0;
  const port = await listen(server);
  const code = await new Promise((resolve) => { http.get({ port, agent: false }, resolve).on('error', (error) => resolve(error.code)); });
  assert.equal(code, 'ECONNRESET');
  server.close();
});

test('a client that leaves before the connection is secure is told by the server only', async () => {
  const server = tls.createServer();
  const seen = [];
  server.on('connection', (socket) => {
    socket.on('error', () => seen.push('error'));
    socket.on('close', () => seen.push('close'));
  });
  server.on('tlsClientError', ({ code }, { destroyed }) => seen.push(`${code} ${destroyed}`));
  const client = net.connect(await listen(server), '127.0.0.1');
  await wait(50);
  client.destroy();
  await wait(50);
  assert.deepEqual(seen.sort(), ['ECONNRESET true', 'close']);
  server.close();
});
