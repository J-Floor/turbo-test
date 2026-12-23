const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const net = require('node:net');
const { once } = require('node:events');

async function pair(options = {}) {
  const server = net.createServer(options).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = net.connect(server.address().port, '127.0.0.1');
  const [[served]] = await Promise.all([once(server, 'connection'), once(client, 'connect')]);
  return { server, client, served };
}
const closed = (server) => new Promise((resolve) => server.close(resolve));

test('a paused socket hears the end of the other side', async () => {
  const { server, client, served } = await pair();
  served.pause();
  client.end();
  await once(served, 'end');
  await closed(server);
});

test('a socket whose pipe is gone closes with its peer', async () => {
  const back = await pair();
  const front = await pair();
  front.served.pipe(back.client).pipe(front.served);
  front.client.resume();
  back.served.end();
  await once(front.client, 'close');
  await Promise.all([closed(front.server), closed(back.server)]);
});

test('a paused socket keeps what has come, and stops the sender at some point', async () => {
  const { server, client, served } = await pair();
  served.pause();
  const all = 32 * 1024 * 1024;
  let sent = false;
  client.end(Buffer.alloc(all, 1), () => { sent = true; });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.strictEqual(sent, false);
  assert.ok(served.readableLength > 0 && served.readableLength < all, String(served.readableLength));
  let got = 0;
  for await (const chunk of served) got += chunk.length;
  assert.strictEqual(got, all);
  await closed(server);
});
