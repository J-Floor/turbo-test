const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const channels = require('node:diagnostics_channel');
const http = require('node:http');

const NAMES = ['server.request.start', 'server.response.created', 'server.response.finish', 'client.request.created', 'client.request.start', 'client.request.error', 'client.response.finish'];

test('HTTP tells node:diagnostics_channel of its requests', async () => {
  const told = {};
  const listeners = NAMES.map((name) => [`http.${name}`, (data) => { (told[name] ??= []).push({ ...data, port: data.socket?.localPort }); }]);
  for (const [name, listener] of listeners) channels.subscribe(name, listener);
  const server = http.createServer((request, response) => { response.statusCode = 405; response.end(); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  await new Promise((resolve) => { http.get({ port, agent: false }, (response) => response.resume().on('end', resolve)); });
  await new Promise((resolve) => { server.close(resolve); });
  const failed = await new Promise((resolve) => { http.get({ port, agent: false }).on('error', resolve); });
  for (const [name, listener] of listeners) channels.unsubscribe(name, listener);
  assert.deepEqual(Object.fromEntries(NAMES.map((name) => [name, told[name].length])), {
    'server.request.start': 1, 'server.response.created': 1, 'server.response.finish': 1, 'client.request.created': 2, 'client.request.start': 2, 'client.request.error': 1, 'client.response.finish': 1,
  });
  const [finish] = told['server.response.finish'];
  assert.deepEqual([finish.response.statusCode, finish.server === server, finish.port], [405, true, port]);
  assert.equal(told['client.request.error'][0].error, failed);
});
