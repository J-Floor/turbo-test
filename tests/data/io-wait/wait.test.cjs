const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

// A server, a child process and a watcher, all quiet.
async function besideHandles(run) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'io-wait-'));
  const watcher = fs.watch(folder, () => {});
  const child = spawn('/bin/sleep', ['30'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const server = net.createServer((socket) => { socket.setNoDelay(true); socket.pipe(socket); }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { return await run({ port: server.address().port, folder, watcher }); } finally {
    watcher.close(); server.close(); child.kill();
    await once(child, 'close');
    fs.rmSync(folder, { recursive: true });
  }
}
async function elapsed(run) {
  const start = process.hrtime.bigint();
  await run();
  return Number(process.hrtime.bigint() - start) / 1e6;
}

test('turns of the loop do not wait while work is queued', () => besideHandles(async () => {
  const immediates = await elapsed(async () => {
    for (let i = 0; i < 3000; i++) await new Promise((resolve) => setImmediate(resolve));
  });
  assert.ok(immediates < 2000, `3000 immediates took ${immediates} ms`);
  const files = await elapsed(async () => { for (let i = 0; i < 2000; i++) await fs.promises.stat('/'); });
  assert.ok(files < 1500, `2000 file operations took ${files} ms`);
}));

test('an answer is not held back by the other handles', () => besideHandles(async ({ port }) => {
  const socket = net.connect(port, '127.0.0.1').setNoDelay(true);
  await once(socket, 'connect');
  const time = await elapsed(async () => {
    for (let i = 0; i < 500; i++) { socket.write('ping'); await once(socket, 'data'); }
  });
  socket.destroy();
  assert.ok(time < 2000, `500 answers took ${time} ms`);
}));

test('the end of a child and a change of a file end the wait', () => besideHandles(async ({ folder, watcher }) => {
  const time = await elapsed(async () => {
    for (let i = 0; i < 20; i++) await once(spawn('/bin/true', [], { stdio: 'ignore' }), 'exit');
  });
  assert.ok(time < 2000, `20 children took ${time} ms`);
  const changed = once(watcher, 'change');
  fs.writeFileSync(path.join(folder, 'new'), 'text');
  assert.strictEqual((await changed)[1], 'new');
}));

test('timers keep the real time, and a quiet wait costs no processor time', () => besideHandles(async () => {
  const before = process.cpuUsage();
  let ticks = 0;
  const interval = setInterval(() => { ticks++; }, 50);
  const time = await elapsed(() => new Promise((resolve) => setTimeout(resolve, 1000)));
  clearInterval(interval);
  const { user, system } = process.cpuUsage(before);
  assert.ok(time >= 995 && time < 1500, `1000 ms took ${time} ms`);
  assert.ok(ticks >= 14 && ticks <= 20, `${ticks} ticks of 50 ms`);
  const busy = (user + system) / 1000;
  assert.ok(busy < 300, `${busy} ms of processor time`);
}));
