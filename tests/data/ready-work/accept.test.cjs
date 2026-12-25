const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { once } = require('node:events');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const places = {
  'a port': () => [0, '127.0.0.1'],
  'a path': () => [path.join(os.tmpdir(), `accept-${process.pid}-${Date.now()}.sock`)],
};
const addressOf = (server) => (typeof server.address() === 'string' ? { path: server.address() } : { port: server.address().port, host: '127.0.0.1' });

for (const [name, place] of Object.entries(places)) test(`a server at ${name} takes one new connection in a turn of the loop`, async () => {
  let turn = 0;
  let running = true;
  const count = () => { turn += 1; if (running) setImmediate(count); };
  const turns = [];
  const server = net.createServer(() => turns.push(turn)).listen(...place());
  await once(server, 'listening');
  count();
  const clients = Array.from({ length: 8 }, () => net.connect(addressOf(server)));
  while (turns.length < 8) await new Promise((resolve) => setTimeout(resolve, 1));
  running = false;
  for (const client of clients) client.destroy();
  server.close();
  assert.strictEqual(new Set(turns).size, 8, turns.join(' '));
});

test('a request that is under way ends between new ones', async () => {
  const seen = [];
  const inner = http.createServer((request, response) => request.resume().on('end', () => response.end('inner'))).listen(0, '127.0.0.1');
  await once(inner, 'listening');
  const agent = new http.Agent({ keepAlive: true });
  const ask = (server) => new Promise((resolve) => {
    const request = http.request({ ...addressOf(server), method: 'POST', agent, headers: { 'content-length': 2 } }, (response) => response.resume().on('end', resolve));
    request.end('{}');
  });
  const outer = http.createServer(async (request, response) => {
    if (request.headers['content-length'] !== '2') { seen.push('new'); return; }
    await ask(inner);
    response.once('close', () => seen.push('done')).end();
  }).listen(0, '127.0.0.1');
  await once(outer, 'listening');
  await ask(outer);
  await new Promise((resolve) => setTimeout(resolve, 20));
  seen.length = 0;
  const clients = Array.from({ length: 8 }, () => {
    const client = net.connect(addressOf(outer)).on('error', () => {});
    client.write('POST / HTTP/1.1\r\nhost: a\r\ncontent-length: 9\r\n\r\n');
    return client;
  });
  await ask(outer);
  while (seen.length < 9) await new Promise((resolve) => setTimeout(resolve, 1));
  for (const client of clients) client.destroy();
  agent.destroy();
  for (const server of [inner, outer]) { server.closeAllConnections(); server.close(); }
  assert.ok(seen.indexOf('done') < 8, seen.join(' '));
});
