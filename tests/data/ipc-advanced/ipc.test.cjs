const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const path = require('node:path');
const { once, EventEmitter } = require('node:events');
const { fork } = require('node:child_process');
const { MessageChannel } = require('node:worker_threads');
const views = require('./views.cjs');

const start = (serialization) => fork(path.join(__dirname, 'child.cjs'), [serialization], { serialization, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], execArgv: [] });
async function answer(child, message) {
  const got = once(child, 'message');
  child.send(message);
  return (await got)[0];
}

test('advanced messages keep their types both ways', async () => {
  const child = start('advanced');
  const message = {
    bytes: Buffer.from('ab'), words: new Uint16Array([1, 500]), floats: new Float64Array([0.5]), longs: new BigInt64Array([-1n]),
    big: 5n, none: undefined, nan: NaN, date: new Date(0), pattern: /a/gi, map: new Map([[1, new Set(['two'])]]), list: [Buffer.from('c'), null],
  };
  message.itself = message;
  const reply = await answer(child, message);
  assert.deepEqual(reply.seen, ['Buffer', 'ab']);
  assert.equal(reply.big, 2n ** 70n);
  assert.deepEqual(reply.message, message);
  assert.ok(Buffer.isBuffer(reply.message.bytes) && Buffer.isBuffer(reply.message.list[0]));
  assert.equal((await answer(child, 'text')).message, 'text');
  // many at once, and one larger than a read
  const long = 'x'.repeat(200000);
  const all = new Promise((resolve) => { const got = []; child.on('message', (m) => { got.push(m.message); if (got.length === 51) resolve(got); }); });
  for (let i = 0; i < 50; i++) child.send(i);
  child.send(long);
  assert.deepEqual(await all, [...Array(50).keys(), long]);
  child.disconnect();
  await once(child, 'exit');
});

test('every byte view keeps its class and its identity both ways', async () => {
  const child = start('advanced');
  assert.equal(await answer(child, views.message()), 'nothing');
  assert.equal(views.problem(await answer(child, 'views')), 'nothing');
  child.disconnect();
  await once(child, 'exit');
});

test('another host object is sent as a plain copy', async () => {
  const child = start('advanced');
  const { env, again, port, itself, ...rest } = await answer(child, 'hosts');
  assert.equal(env.PATH, process.env.PATH);
  assert.equal(again, env);
  assert.equal(Object.getPrototypeOf(port), Object.prototype);
  assert.equal(itself.env, env);
  assert.deepEqual(rest, {});
  const { port1, port2 } = new MessageChannel();
  const { message } = await answer(child, { port: port1, env: process.env, ports: [port1] });
  assert.equal(message.port, message.ports[0]);
  assert.deepEqual([Object.getPrototypeOf(message.port), message.env.PATH], [Object.prototype, process.env.PATH]);
  port1.close();
  port2.close();
  child.disconnect();
  await once(child, 'exit');
});

test('what cannot be sent throws at once', async () => {
  const child = start('advanced');
  assert.throws(() => child.send({ run() {} }), { message: 'run() {} could not be cloned.' });
  assert.throws(() => child.send(undefined), { name: 'TypeError', code: 'ERR_MISSING_ARGS', message: 'The "message" argument must be specified' });
  assert.throws(() => child.send(Symbol('s')), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' });
  assert.equal((await answer(child, { still: 'open' })).message.still, 'open');
  child.kill();
  await once(child, 'exit');
  assert.throws(() => start('other'), { name: 'TypeError', code: 'ERR_INVALID_ARG_VALUE' });
});

test('the channel is there until the child is disconnected', async () => {
  const child = start('json');
  assert.ok(child.channel instanceof EventEmitter);
  child.unref();
  child.channel.unref();
  child.channel.ref();
  assert.deepEqual((await answer(child, { a: 1 })).message, { a: 1 });
  child.disconnect();
  assert.equal(child.connected, false);
  assert.equal(child.channel, null);
});
