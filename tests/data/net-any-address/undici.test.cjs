const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const http = require('node:http'), { request, Agent } = require('undici');

test('undici reads a body that has come before it is asked for', async () => {
  const server = http.createServer((asked, answer) => { answer.write('first '); setTimeout(() => answer.end('second'), 20); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dispatcher = new Agent();
  for (const wait of [0, 10, 60]) {
    const { body } = await request(`http://127.0.0.1:${server.address().port}/`, { dispatcher });
    await new Promise((resolve) => setTimeout(resolve, wait));
    assert.equal(await body.text(), 'first second');
  }
  await dispatcher.close();
  server.close();
});
