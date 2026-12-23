// worker_threads.receiveMessageOnPort takes the oldest message of a port, without the event loop.
import assert from 'node:assert/strict';
import { receiveMessageOnPort } from 'node:worker_threads';
import { MessageChannel, test, wait } from './open.mjs';

test('takes one message at each call, in their order, and undefined when there is none', () => {
  const { port1, port2 } = new MessageChannel();
  assert.equal(receiveMessageOnPort(port2), undefined);
  for (const value of ['one', undefined, { two: [2n] }]) port1.postMessage(value);
  assert.deepEqual(receiveMessageOnPort(port2), { message: 'one' });
  assert.deepEqual(receiveMessageOnPort(port2), { message: undefined });
  assert.deepEqual(receiveMessageOnPort(port2), { message: { two: [2n] } });
  assert.equal(receiveMessageOnPort(port2), undefined);
  assert.equal(receiveMessageOnPort(port1), undefined);
  port1.close();
});

test('a message that was taken is no event; those left are', async () => {
  const { port1, port2 } = new MessageChannel();
  const events = [];
  port2.on('message', (value) => events.push(value));
  for (const value of [1, 2, 3]) port1.postMessage(value);
  assert.equal(receiveMessageOnPort(port2).message, 1);
  await wait(20);
  assert.deepEqual(events, [2, 3]);
  port1.close();
});

test('a port in a message works, and shared memory stays shared', () => {
  const { port1, port2 } = new MessageChannel();
  const inner = new MessageChannel();
  const memory = new Int32Array(new SharedArrayBuffer(4));
  port1.postMessage({ port: inner.port1, memory }, [inner.port1]);
  const { message } = receiveMessageOnPort(port2);
  message.port.postMessage('from inside');
  assert.equal(receiveMessageOnPort(inner.port2).message, 'from inside');
  Atomics.store(message.memory, 0, 7);
  assert.equal(memory[0], 7);
  inner.port2.close();
  port1.close();
});

test('a closed port has nothing', async () => {
  const { port1, port2 } = new MessageChannel();
  port1.postMessage('lost');
  port2.close();
  await wait(20);
  assert.equal(receiveMessageOnPort(port2), undefined);
  assert.equal(receiveMessageOnPort(port1), undefined);
});

test('what was sent before the other side closed can still be taken', () => {
  const { port1, port2 } = new MessageChannel();
  port1.postMessage('last words');
  port1.close();
  assert.deepEqual(receiveMessageOnPort(port2), { message: 'last words' });
  assert.equal(receiveMessageOnPort(port2), undefined);
});

test('anything else than a port is refused', () => {
  const { port1 } = new MessageChannel();
  const failure = { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE', message: 'The "port" argument must be a MessagePort instance' };
  for (const value of [undefined, null, 1, 'port', {}, Object.create(port1), new EventTarget()]) assert.throws(() => receiveMessageOnPort(value), failure);
  assert.equal(receiveMessageOnPort.name, 'receiveMessageOnPort');
  port1.close();
});
