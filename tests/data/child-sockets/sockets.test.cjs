const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { connect, createServer } = require('node:net');

// What a client gets back from a server that treats its socket with `serve`.
async function answer(options, serve, sent = '') {
  const server = createServer(options, serve).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = connect(server.address().port, '127.0.0.1');
  client.write(sent);
  const parts = [];
  client.on('data', (part) => parts.push(part));
  await once(client, 'end');
  client.destroy();
  server.close();
  return Buffer.concat(parts).toString('latin1');
}
const whenDone = (child, socket) => child.on('close', () => socket.destroy());

test('a child writes to a socket', async () => {
  const text = await answer({}, (socket) => whenDone(spawn('echo', ['pear'], { stdio: ['ignore', socket, 'inherit'] }), socket));
  assert.strictEqual(text, 'pear\n');
});

test('a child has the pipe of its parent as null', async () => {
  let stdout;
  await answer({}, (socket) => {
    const child = spawn('echo', ['pear'], { stdio: ['ignore', socket, 'inherit'] });
    stdout = child.stdout;
    whenDone(child, socket);
  });
  assert.strictEqual(stdout, null);
});

test('a child writes more than a socket holds', async () => {
  const text = await answer({}, (socket) => whenDone(spawn('head', ['-c', '3000000', '/dev/zero'], { stdio: ['ignore', socket, 'inherit'] }), socket));
  assert.strictEqual(text.length, 3000000);
});

test('a paused socket is read by the child alone', async () => {
  const text = await answer({ pauseOnConnect: true }, (socket) => {
    assert.strictEqual(socket.isPaused(), true);
    // the bytes of the client have come before the child starts
    setTimeout(() => whenDone(spawn('head', ['-c', '5'], { stdio: [socket, socket, 'inherit'] }), socket), 50);
  }, 'apple');
  assert.strictEqual(text, 'apple');
});

test('a paused socket gives its data after resume', async () => {
  const seen = [];
  const text = await answer({ pauseOnConnect: true }, (socket) => {
    socket.on('data', (part) => { seen.push(String(part)); socket.end('done'); });
    setTimeout(() => { seen.push('resume'); socket.resume(); }, 50);
  }, 'apple');
  assert.deepStrictEqual([text, seen], ['done', ['resume', 'apple']]);
});

test('a child reads what another one writes', async () => {
  const first = spawn('sh', ['-c', 'sleep 0.2; echo one; echo two']);
  const second = spawn('grep', ['two'], { stdio: [first.stdout, 'pipe', 'inherit'] });
  let text = '';
  second.stdout.on('data', (part) => { text += part; });
  await once(second, 'close');
  assert.strictEqual(text, 'two\n');
});

test('a socket that is closed cannot be given', () => {
  const { Socket } = require('node:net');
  assert.throws(() => spawn('echo', [], { stdio: ['ignore', new Socket(), 'ignore'] }), { code: 'ERR_INVALID_ARG_VALUE' });
});

test('a slow child gets all that a child that is over has written', async () => {
  const first = spawn('head', ['-c', '30000', '/dev/zero']);
  const second = spawn('sh', ['-c', 'sleep 0.5; wc -c'], { stdio: [first.stdout, 'pipe', 'inherit'] });
  let text = '';
  second.stdout.on('data', (part) => { text += part; });
  await once(second, 'close');
  assert.strictEqual(text.trim(), '30000');
});

test('a socket that a child had does not hold up the parent', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = connect({ port: server.address().port, host: '127.0.0.1', allowHalfOpen: true });
  const [socket] = await once(server, 'connection');
  client.resume();
  await once(spawn('echo', ['pear'], { stdio: ['ignore', socket, 'inherit'] }), 'close');
  socket.destroySoon();
  await new Promise((resolve) => setTimeout(resolve, 100));
  client.destroy();
  server.close();
});

test('a child that cannot be started leaves the socket as it was', async () => {
  const text = await answer({}, (socket) => {
    assert.throws(() => spawn('echo', [], { stdio: ['ignore', socket, {}] }), { code: 'ERR_INVALID_ARG_VALUE' });
    socket.once('data', (part) => socket.end(part));
  }, 'apple');
  assert.strictEqual(text, 'apple');
});
