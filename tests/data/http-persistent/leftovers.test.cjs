// Leaves everything open on purpose; run twice in one worker. Node needs --test-force-exit for it.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');

const get = (port, path) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path }, (response) => { response.resume(); response.on('end', resolve); }).on('error', reject));
test('no agent starts with a socket of another file', () => {
  for (const sets of [http.globalAgent.sockets, http.globalAgent.freeSockets, http.globalAgent.requests]) assert.deepEqual(Object.keys(sets), []);
  assert.equal(http.globalAgent.totalSocketCount, 0);
});
test('a server, an idle connection, a request without an answer and a raw socket stay behind', async () => {
  let waiting = 0;
  const server = http.createServer((request, response) => { if (request.url === '/never') waiting++; else response.end('x'); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await get(port, '/');
  http.get({ host: '127.0.0.1', port, path: '/never' }).on('error', () => {});
  net.connect(port, '127.0.0.1');
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'x');
  while (!waiting) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(Object.keys(http.globalAgent.sockets).length, 1);
});
