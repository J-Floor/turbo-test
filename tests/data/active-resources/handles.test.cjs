const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const count = (name) => process.getActiveResourcesInfo().filter((kind) => kind === name).length;

test('an open watcher is an FSEventWrap, unless it is not referenced', () => {
  const watcher = fs.watch(__dirname);
  assert.equal(count('FSEventWrap'), 1);
  assert.equal(watcher.unref(), watcher);
  assert.equal(count('FSEventWrap'), 0);
  watcher.ref();
  const second = fs.watch(__dirname, { persistent: false });
  assert.equal(count('FSEventWrap'), 1);
  second.close();
  watcher.close();
});
test('a server, its sockets and a child process are named', async () => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  assert.equal(count('TCPServerWrap'), 1);
  const client = net.connect(server.address().port, '127.0.0.1');
  const [[accepted]] = await Promise.all([once(server, 'connection'), once(client, 'connect')]);
  assert.equal(count('TCPSocketWrap'), 2);
  accepted.destroy();
  client.destroy();
  server.close();
  const child = spawn('sleep', ['5']);
  assert.equal(count('ProcessWrap'), 1);
  child.kill();
  await once(child, 'exit');
});
