const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { once } = require('node:events');

async function listening(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
async function received(answer) {
  const server = net.createServer(answer);
  const client = net.connect(await listening(server), '127.0.0.1');
  const chunks = [];
  client.on('data', (chunk) => chunks.push(chunk));
  await once(client, 'close');
  server.close();
  return Buffer.concat(chunks);
}

test('what a socket wrote before destroy() reaches the peer', async () => {
  assert.equal(String(await received((socket) => { socket.write('one'); socket.destroy(); })), 'one');
  assert.equal(String(await received((socket) => { socket.write('one,'); socket.write('two'); socket.destroy(); })), 'one,two');
  assert.equal(String(await received((socket) => { socket.end('last'); socket.destroy(); })), 'last');
  assert.equal((await received((socket) => { socket.write(Buffer.alloc(100000)); socket.destroy(); })).length, 100000);
});
test('a server that refuses an upgrade and destroys the socket has answered', async () => {
  const server = http.createServer();
  server.on('upgrade', (request, socket) => {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 2\r\n\r\nno');
    socket.destroy();
  });
  const request = http.request({ port: await listening(server), host: '127.0.0.1', headers: { Connection: 'Upgrade', Upgrade: 'made-up' } }).end();
  const [response] = await once(request, 'response');
  assert.equal(response.statusCode, 403);
  assert.equal(String(Buffer.concat(await response.toArray())), 'no');
  server.close();
});
test('a small write is out, and its callback called, before the peer can answer', async () => {
  const events = [];
  const server = net.createServer((socket) => socket.write('hello', () => events.push('written')));
  const client = net.connect(await listening(server), '127.0.0.1');
  await once(client, 'data');
  assert.deepEqual(events, ['written']);
  client.destroy();
  server.close();
});
