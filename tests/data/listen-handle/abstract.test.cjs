const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');

// A name that starts with a zero byte is in Linux's abstract namespace: it has no file.
const name = `\0turbo-abstract-${process.pid}-${Date.now()}`;
const listen = (server, ...args) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(...args, resolve);
});
const read = (stream) => new Promise((resolve, reject) => {
  let text = '';
  stream.on('data', (chunk) => { text += chunk; }).on('end', () => resolve(text)).on('error', reject);
});
const close = (server) => new Promise((resolve) => { server.close(resolve); });

test('a server listens on an abstract name until it closes', async () => {
  const server = net.createServer((socket) => socket.end('hello'));
  await listen(server, name);
  assert.equal(server.address(), name);
  assert.equal(await read(net.connect(name)), 'hello');
  await assert.rejects(listen(net.createServer(), name), { code: 'EADDRINUSE', address: name });
  await close(server);
  await assert.rejects(read(net.connect({ path: name })), { code: 'ECONNREFUSED' });
});

test('an HTTP server does so too', async () => {
  const server = http.createServer((request, response) => response.end(request.url));
  await listen(server, { path: name });
  const response = await new Promise((resolve) => { http.get({ socketPath: name, path: '/a', agent: false }, resolve); });
  assert.equal(await read(response), '/a');
  await close(server);
});

test('its length has a limit, and a file name has no zero byte', async () => {
  const long = net.createServer();
  await listen(long, `\0${'x'.repeat(107)}`);
  await close(long);
  for (const path of [`\0${'x'.repeat(108)}`, '/tmp/a\0b']) await assert.rejects(listen(net.createServer(), path), { code: 'EINVAL' });
});
