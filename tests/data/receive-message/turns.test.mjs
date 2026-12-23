// What one turn of the event loop delivers to a MessagePort, and what a close stops.
import assert from 'node:assert/strict';
import { MessageChannel, test, timer, wait } from './open.mjs';

// how many of `count` messages arrive; `hear` runs in the listener, `after` once all are sent
async function delivered(count, { hear = () => {}, after = () => {} }) {
  await timer(1);
  const { port1, port2 } = new MessageChannel();
  const events = [];
  let heard = 0;
  port2.on('message', () => hear(++heard, port1, port2));
  port1.on('close', () => events.push(`sender after ${heard}`));
  port2.on('close', () => events.push(`receiver after ${heard}`));
  for (let i = 0; i < count; i++) port1.postMessage(i);
  after(port1, port2);
  await wait(50);
  port1.close();
  await wait(5);
  return [heard, ...events];
}

test('all that waits comes in one turn, with the jobs of each message, before an immediate', async () => {
  const { port1, port2 } = new MessageChannel();
  const order = [];
  port2.on('message', (value) => {
    order.push(value);
    process.nextTick(() => order.push(`tick ${value}`));
    Promise.resolve().then(() => order.push(`job ${value}`));
    if (value === 0) setImmediate(() => order.push('immediate'));
  });
  for (const value of [0, 1, 2]) port1.postMessage(value);
  await wait(20);
  assert.deepEqual(order, [0, 'tick 0', 'job 0', 1, 'tick 1', 'job 1', 2, 'tick 2', 'job 2', 'immediate']);
  port1.close();
});
test('a close of the sender comes after what it sent', async () => {
  assert.deepEqual(await delivered(5, { after: (sender) => sender.close() }), [5, 'sender after 5', 'receiver after 5']);
  assert.deepEqual(await delivered(2500, { after: (sender) => sender.close() }), [2500, 'sender after 2500', 'receiver after 2500']);
});
test('a close of the receiver before the turn drops the messages', async () => {
  assert.deepEqual(await delivered(5, { after: (sender, receiver) => receiver.close() }), [0, 'receiver after 0', 'sender after 0']);
});
test('a close in the listener does not stop the turn', async () => {
  for (const count of [5, 2500]) {
    assert.deepEqual(await delivered(count, { hear: (heard, sender, receiver) => { if (heard === 2) receiver.close(); } }), [count, `receiver after ${count}`, `sender after ${count}`]);
    assert.deepEqual(await delivered(count, { hear: (heard, sender) => { if (heard === 2) sender.close(); } }), [count, `sender after ${count}`, `receiver after ${count}`]);
  }
});
test('a transfer in the listener stops the turn: the new port gets the rest', async () => {
  const { port1, port2 } = new MessageChannel();
  const old = [];
  const rest = [];
  port2.on('message', (value) => {
    old.push(value);
    if (value === 1) structuredClone(port2, { transfer: [port2] }).on('message', (next) => rest.push(next));
  });
  for (const value of [0, 1, 2, 3]) port1.postMessage(value);
  await wait(30);
  assert.deepEqual([old, rest], [[0, 1], [2, 3]]);
  port1.close();
});
test('without its listener the port keeps the rest', async () => {
  assert.equal((await delivered(5, { hear: (heard, sender, receiver) => { if (heard === 2) receiver.removeAllListeners('message'); } }))[0], 2);
});
test('two ports that answer each other do not stop the timers', async () => {
  const { port1, port2 } = new MessageChannel();
  port1.on('message', () => port1.postMessage(0));
  port2.on('message', () => port2.postMessage(0));
  port1.postMessage(0);
  await wait(10);
  port1.close();
});
test('a long backlog takes no longer for each message', async () => {
  const { port1, port2 } = new MessageChannel();
  let heard = 0;
  const all = new Promise((resolve) => port2.on('message', (value) => { assert.equal(value, heard); if (++heard === 150000) resolve(); }));
  for (let i = 0; i < 150000; i++) port1.postMessage(i);
  const start = Date.now();
  await all;
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
  port1.close();
});
