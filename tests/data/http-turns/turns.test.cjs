// When a request is complete, seen from a handler that waits: the order is Node's.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');

const head = 'PUT / HTTP/1.1\r\nHost: a\r\n';
const cases = [
  ['no body', 'GET / HTTP/1.1\r\nHost: a\r\n\r\n', ['now false', 'promise true', 'tick true', 'turn true']],
  ['a length', `${head}Content-Length: 5\r\n\r\naaaaa`, ['now false', 'promise false', 'tick false', 'turn true']],
  ['chunks', `${head}Transfer-Encoding: chunked\r\n\r\n2\r\naa\r\n3\r\nbbb\r\n0\r\n\r\n`, ['now false', 'promise false', 'tick false', 'turn true']],
];
for (const [name, bytes, expected] of cases) {
  test(`${name}: what the handler has waited for runs between the pieces`, async () => {
    const log = [];
    let done;
    const over = new Promise((resolve) => { done = resolve; });
    const server = http.createServer(async (request, response) => {
      const say = (when) => log.push(`${when} ${request.complete}`);
      say('now');
      await null; say('promise');
      await new Promise((resolve) => process.nextTick(resolve)); say('tick');
      await new Promise(setImmediate); say('turn');
      response.end(); done();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const client = net.connect(server.address().port, '127.0.0.1');
    client.write(bytes);
    await over;
    client.destroy(); server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    assert.deepEqual(log, expected);
  });
}
test('a handler that destroys the request between two pieces hears nothing after it', async () => {
  const seen = [];
  let done;
  const over = new Promise((resolve) => { done = resolve; });
  const server = http.createServer(async (request) => {
    request.on('data', (data) => seen.push(String(data)));
    request.on('close', done); request.on('error', () => {});
    await null; request.destroy();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = net.connect(server.address().port, '127.0.0.1');
  client.on('error', () => {});
  client.write(cases[2][1]);
  await over;
  client.destroy();
  await new Promise((resolve) => server.close(resolve));
  // (Node 26 joins the pieces that arrive together)
  assert.equal(seen.length, 1);
});
