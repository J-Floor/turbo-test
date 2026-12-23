const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const net = require('node:net');
const { once } = require('node:events');
const { spawn } = require('node:child_process');

const block = (ms) => { for (const end = performance.now() + ms; performance.now() < end;); };

test('timers that are due together run before a socket is read', async () => {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = net.connect(server.address().port, '127.0.0.1');
  const [served] = await once(server, 'connection');
  const order = [];
  client.on('data', () => order.push('read'));
  for (let i = 0; i < 5; i++) setTimeout(() => { order.push(i); if (i === 0) served.write('a'); block(5); }, 1);
  block(5);
  await once(client, 'data');
  client.destroy();
  server.close();
  assert.deepStrictEqual(order, [0, 1, 2, 3, 4, 'read']);
});

test('timers that are due together run before the end of a process is told', async () => {
  const order = [];
  let child;
  for (let i = 0; i < 5; i++) {
    setTimeout(() => {
      order.push(i);
      if (i === 0) child = spawn('true').on('exit', () => order.push('exit'));
      block(20);
    }, 1);
  }
  block(5);
  await new Promise((resolve) => setTimeout(resolve, 10));
  if (child.exitCode === null) await once(child, 'exit');
  assert.deepStrictEqual(order, [0, 1, 2, 3, 4, 'exit']);
});

test('ticks and promise jobs run between two timers', async () => {
  const order = [];
  for (const name of ['a', 'b']) {
    setTimeout(() => {
      order.push(name);
      process.nextTick(() => order.push(name + ' tick'));
      Promise.resolve().then(() => order.push(name + ' job'));
    }, 1);
  }
  block(5);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepStrictEqual(order, ['a', 'a tick', 'a job', 'b', 'b tick', 'b job']);
});

test('a timer set by a timer waits for the immediates', async () => {
  const order = [];
  setTimeout(() => {
    order.push('first');
    setTimeout(() => order.push('set by it'), 0);
    setImmediate(() => order.push('immediate'));
  }, 1);
  setTimeout(() => order.push('second'), 1);
  block(5);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepStrictEqual(order, ['first', 'second', 'immediate', 'set by it']);
});

test('processes that timers start together run side by side', async () => {
  let most = 0, open = 0;
  const one = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    const child = spawn('true');
    most = Math.max(most, ++open);
    block(10);
    await once(child, 'close');
    open--;
  };
  const all = Array.from({ length: 12 }, one);
  block(5);
  await Promise.all(all);
  assert.strictEqual(most, 12);
});
