// Where a worker on a thread of the test process is not as in Node: what it cannot do throws an error that
// names it, and one turn of the loop takes 1000 messages at most.
import assert from 'node:assert/strict';
import { BlockList } from 'node:net';
import { MessageChannel, SHARE_ENV, Worker } from 'node:worker_threads';

const cells = new Int32Array(new SharedArrayBuffer(4));
const start = (options, code = '') => new Worker(code, { eval: true, workerData: cells, ...options });
const names = (part) => (error) => error.code === 'ERR_WORKER_UNSUPPORTED' && error.message.includes(part);

it('options', () => {
  assert.throws(() => start({ env: SHARE_ENV }), names('SHARE_ENV'));
  assert.throws(() => start({ resourceLimits: { stackSizeMb: 8 } }), names('resourceLimits.stackSizeMb'));
  assert.throws(() => start({ execArgv: ['--expose-gc'] }), names('--expose-gc'));
  assert.throws(() => start({ workerData: { cells, list: new BlockList() } }), names('BlockList'));
});
it('readings', async () => {
  const worker = start({}, 'setInterval(() => {}, 1000)');
  assert.throws(() => worker.performance.eventLoopUtilization(), names('eventLoopUtilization'));
  for (const name of ['getHeapStatistics', 'cpuUsage', 'getHeapSnapshot']) await assert.rejects(worker[name](), names(name));
  await worker.terminate();
});
it('a value that the worker sends', async () => {
  const worker = start({}, `require('node:worker_threads').parentPort.postMessage(new (require('node:net').BlockList)())`);
  const error = await new Promise((resolve) => worker.once('error', resolve));
  assert.ok(names('BlockList')(error), error.message);
});

// Node takes all that waits in one turn: a side that sends faster than the other hears stops the timers there.
const COUNT = 5000;
const heardAtTimer = (source) => new Promise((resolve) => {
  let heard = 0;
  // (from the first one on: on a busy machine a timer can be due before it)
  source.on('message', () => { if (heard++ === 0) setTimeout(() => resolve(heard), 1); });
});
for (const way of ['the worker', 'a port']) {
  it(`the timers of the test run between the messages of ${way}`, async () => {
    const { port1, port2 } = new MessageChannel();
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(`const { parentPort, workerData: { port, flag, way } } = require('node:worker_threads');
      for (let i = 0; i < ${COUNT}; i++) (way === 'a port' ? port : parentPort).postMessage(i);
      Atomics.store(flag, 0, 1); Atomics.notify(flag, 0); setInterval(() => {}, 1000);`, { eval: true, workerData: { port: port2, flag, way }, transferList: [port2] });
    Atomics.wait(flag, 0, 0, 4000);
    const heard = await heardAtTimer(way === 'a port' ? port1 : worker);
    assert.ok(heard > 0 && heard < COUNT, `${heard}`);
    await worker.terminate();
  });
}
it('the timers of the worker run between the messages of the test', async () => {
  const worker = start({}, `const { parentPort, workerData } = require('node:worker_threads'); Atomics.wait(workerData, 0, 0);
    let heard = 0; parentPort.on('message', () => { if (heard++ === 0) setTimeout(() => parentPort.postMessage(heard), 1); });`);
  for (let i = 0; i < COUNT; i++) worker.postMessage(i);
  Atomics.store(cells, 0, 1); Atomics.notify(cells, 0);
  const heard = await new Promise((resolve) => worker.once('message', resolve));
  assert.ok(heard > 0 && heard < COUNT, `${heard}`);
  await worker.terminate();
});
