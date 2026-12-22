import { test, expect } from 'vitest';
import net from 'node:net';
import { spawn } from 'node:child_process';

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
const fail = (label) => () => { throw new Error('reported: ' + label); };

test('reports what listeners throw and runs the other listeners', async () => {
  const target = new EventTarget();
  let others = 0;
  target.addEventListener('x', fail('function listener'));
  target.addEventListener('x', { handleEvent: fail('object listener') });
  target.addEventListener('x', () => { others++; });
  expect(target.dispatchEvent(new Event('x'))).toBe(true);
  const controller = new AbortController();
  controller.signal.onabort = fail('onabort');
  controller.signal.addEventListener('abort', fail('abort listener'));
  controller.abort();
  await settle();
  expect(others).toBe(1);
});

// each listener lets the test go on before it throws: what Node does next with the emitter is
// not the point here
const thenFail = (label, done) => () => { done(); fail(label)(); };

test('reports what a child or socket listener throws', async () => {
  await new Promise((resolve) => spawn('true').on('exit', thenFail('child exit', resolve)));
  const server = net.createServer((socket) => socket.end('x'));
  await new Promise((resolve) => server.listen(0, resolve));
  const client = net.connect(server.address().port, '127.0.0.1');
  await new Promise((resolve) => client.on('data', thenFail('socket data', resolve)));
  await settle();
  client.destroy();
  server.close();
});

test('runs the listeners after one that throws on a message port and an AbortSignal', async () => {
  const channel = new MessageChannel();
  let others = 0;
  channel.port1.addEventListener('message', fail('port listener'));
  channel.port1.addEventListener('message', () => { others++; });
  channel.port1.onmessage = () => { others++; };
  channel.port2.postMessage(1);
  const controller = new AbortController();
  controller.signal.addEventListener('abort', null);
  controller.abort();
  await settle();
  channel.port1.close();
  expect(others).toBe(2);
});

test('reports what the last listener of the file throws', () => {
  const target = new EventTarget();
  target.addEventListener('x', fail('last listener'));
  target.dispatchEvent(new Event('x'));
});
