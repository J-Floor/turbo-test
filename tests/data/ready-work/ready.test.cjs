const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { once } = require('node:events');
const { createServer, get } = require('node:http');
const net = require('node:net');
const { Worker } = require('node:worker_threads');

async function order(work) {
  const seen = [];
  const server = createServer((_request, response) => {
    work((name) => () => seen.push(name));
    const start = performance.now();
    while (performance.now() - start < 15);
    response.end('ok');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  for (let run = 0; run < 10; run += 1) {
    const [response] = await once(get({ port: server.address().port, host: '127.0.0.1' }), 'response');
    seen.push('reply');
    await once(response.resume(), 'end');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  server.close();
  server.closeAllConnections();
  return seen.join(' ');
}
const tenTimes = (text) => Array(10).fill(text).join(' ');

test('immediates run before the client has the reply', async () => {
  const work = (done) => { for (const name of ['a', 'b', 'c']) setImmediate(done(name)); };
  assert.strictEqual(await order(work), tenTimes('a b c reply'));
});

test('a hash that is done comes before the reply', async () => {
  const work = (done) => { crypto.subtle.digest('SHA-256', new Uint8Array(4)).then(done('hash')); };
  assert.strictEqual(await order(work), tenTimes('hash reply'));
});

test('timers that are due come before the reply', async () => {
  const work = (done) => { setTimeout(done('timer'), 1); setImmediate(done('next')); };
  assert.strictEqual(await order(work), tenTimes('next timer reply'));
});

test('a chain of immediates does not hold up a server', async () => {
  let running = true;
  const again = () => { if (running) setImmediate(again); };
  again();
  assert.strictEqual(await order(() => {}), tenTimes('reply'));
  running = false;
});

let garbage = [];
const litter = () => { garbage = Array.from({ length: 40000 }, (_, i) => ({ i, list: [i] })); };

// (with much garbage V8 has tasks of its own between two looks at the sockets)
for (const [when, work, runs] of [['', () => {}, 10], [' while V8 collects garbage', litter, 300]]) test(`an immediate runs before the greeting of a new connection${when}`, async () => {
  const seen = [];
  const server = net.createServer((socket) => { work(); setImmediate(() => seen.push('next')); socket.end('hello'); }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  for (let run = 0; run < runs; run += 1) {
    const client = net.connect(server.address().port, '127.0.0.1');
    client.on('data', () => seen.push('hello'));
    work();
    await once(client, 'close');
  }
  server.close();
  assert.strictEqual(seen.join(' '), Array(runs).fill('next hello').join(' '));
});

test('an answer to an upload that is not over arrives', async () => {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => { socket.write('too large'); socket.destroy(); });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  for (let run = 0; run < 10; run += 1) {
    const client = net.connect(server.address().port, '127.0.0.1');
    let text = '';
    client.on('data', (part) => { text += part; }).on('error', () => {});
    client.write(Buffer.alloc(20e6));
    await new Promise((resolve) => client.on('close', resolve));
    assert.strictEqual(text, 'too large');
  }
  server.close();
});

test('many WebAssembly modules at once are compiled next to a server and a worker', async () => {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const worker = new Worker('setInterval(() => {}, 1e6)', { eval: true });
  await once(worker, 'online');
  const empty = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
  let going = true;
  const chains = Array.from({ length: 1000 }, async () => { while (going) await WebAssembly.compile(empty); });
  await new Promise((resolve) => setTimeout(resolve, 50));
  going = false;
  const late = new Promise((resolve) => setTimeout(resolve, 3000, 'late'));
  assert.notStrictEqual(await Promise.race([Promise.all(chains), late]), 'late');
  server.close();
  await worker.terminate();
});
