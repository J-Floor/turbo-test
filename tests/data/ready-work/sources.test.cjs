const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { randomBytes } = require('node:crypto');
const { MessageChannel, Worker } = require('node:worker_threads');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const echo = 'const { parentPort, workerData } = require("worker_threads"); const port = workerData ?? parentPort; port.on("message", (it) => port.postMessage(it))';

// `event` awaits something real and calls `act` in its callback, which sets an immediate and writes to a
// socket of this process.
async function order(event) {
  const seen = [];
  const server = net.createServer((socket) => socket.on('data', () => seen.push('data'))).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = net.connect(server.address().port, '127.0.0.1');
  await once(client, 'connect');
  await wait(10);
  for (let run = 0; run < 10; run += 1) {
    await event(() => { setImmediate(() => seen.push('next')); client.write('x'); });
    while (seen.length < 2 * run + 2) await wait(2);
  }
  client.destroy();
  server.close();
  assert.strictEqual(seen.join(' '), Array(10).fill('next data').join(' '));
}
const told = (emitter, name, act) => new Promise((resolve) => emitter.once(name, () => { act(); resolve(); }));

test('after the output of a child', () => order((act) => told(spawn('echo', ['x']).stdout, 'data', act)));
test('after the exit of a child', () => order((act) => told(spawn('true', [], { stdio: 'ignore' }), 'exit', act)));
test('after a hash', () => order((act) => crypto.subtle.digest('SHA-256', new Uint8Array(4)).then(act)));
test('after a hash that an async function awaits', () => order(async (act) => {
  await crypto.subtle.digest('SHA-256', new Uint8Array(4));
  await null;
  act();
}));
test('after a file has been read', () => order((act) => new Promise((resolve) => fs.readFile(__filename, () => { act(); resolve(); }))));
test('after a file has been read, next to a timer that comes due', () => order((act) => new Promise((resolve) => {
  setTimeout(() => {}, 1);
  fs.readFile(__filename, () => { const start = performance.now(); while (performance.now() - start < 4); });
  fs.readFile(__filename, () => { act(); resolve(); });
})));
test('after WebAssembly has been compiled, next to timers', () => order((act) => {
  for (let run = 0; run < 30; run += 1) setTimeout(() => {}, 1 + (run % 6));
  return WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(act);
}));
// more finished modules than one turn of the loop takes
test('after one of many WebAssembly modules has been compiled, next to timers', () => order((act) => {
  for (let run = 0; run < 6; run += 1) setTimeout(() => {}, 1 + run);
  const modules = Array.from({ length: 400 }, () => WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])));
  const start = performance.now();
  while (performance.now() - start < 8);
  return Promise.all([...modules, modules[200].then(act)]);
}));
test('after a text has been packed', () => order((act) => new Promise((resolve) => zlib.gzip('x', () => { act(); resolve(); }))));
test('after a piece of a file stream', () => order((act) => told(fs.createReadStream(__filename), 'data', act)));
test('after a piece has been written to a file stream', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ready-')), 'out');
  const stream = fs.createWriteStream(file);
  await once(stream, 'open');
  await order((act) => new Promise((resolve) => stream.write('x', () => { act(); resolve(); })));
  await new Promise((resolve) => stream.end(resolve));
  fs.rmSync(path.dirname(file), { recursive: true });
});
test('after random bytes', () => order((act) => new Promise((resolve) => randomBytes(8, () => { act(); resolve(); }))));
test('after a change that fs.watch tells', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ready-'));
  let heard = () => {};
  const watcher = fs.watch(folder, () => heard());
  await wait(20);
  let made = 0;
  await order((act) => new Promise((resolve) => {
    heard = () => { heard = () => {}; act(); resolve(); };
    fs.mkdirSync(path.join(folder, String(made += 1)));
  }));
  watcher.close();
  fs.rmSync(folder, { recursive: true });
});
test('after a message of a worker', async () => {
  const worker = new Worker(echo, { eval: true });
  await once(worker, 'online');
  await order((act) => { worker.postMessage(1); return told(worker, 'message', act); });
  await worker.terminate();
});
test('after a message at a port that a worker has', async () => {
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(echo, { eval: true, workerData: port2, transferList: [port2] });
  await once(worker, 'online');
  await order((act) => { port1.postMessage(1); return told(port1, 'message', act); });
  port1.close();
  await worker.terminate();
});

test('a chain of hashes does not hold up a server, nor does a busy worker', async () => {
  let running = true;
  const again = () => { if (running) crypto.subtle.digest('SHA-256', new Uint8Array(4)).then(again); };
  again();
  const busy = new Worker('const { parentPort } = require("worker_threads"); setInterval(() => { for (let i = 0; i < 50; i += 1) parentPort.postMessage(i); }, 1)', { eval: true });
  busy.on('message', () => {});
  await once(busy, 'online');
  const server = net.createServer((socket) => socket.pipe(socket)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = net.connect(server.address().port, '127.0.0.1');
  for (let run = 0; run < 20; run += 1) { client.write('x'); await once(client, 'data'); }
  running = false;
  client.destroy();
  server.close();
  await busy.terminate();
});

test('a port that is over with a message that nobody reads takes no time', async () => {
  const { port1, port2 } = new MessageChannel();
  const code = 'const { workerData: port } = require("worker_threads"); port.postMessage(1); port.postMessage(2); port.unref()';
  const worker = new Worker(code, { eval: true, workerData: port2, transferList: [port2] });
  const ended = once(worker, 'exit');
  assert.strictEqual((await once(port1, 'message'))[0], 1);
  await ended;
  const start = process.cpuUsage();
  await wait(400);
  const { user, system } = process.cpuUsage(start);
  assert.ok(user + system < 200e3, `${user + system} us`);
  port1.close();
});
