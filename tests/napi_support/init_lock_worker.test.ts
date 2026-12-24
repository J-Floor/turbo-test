import { expect, test } from 'vitest';
import { Worker } from 'node:worker_threads';

// Two workers and the test load init_lock.node (one shared library) at the same time.
const LOAD = `
  const { parentPort, workerData: { cells, folder } } = require('node:worker_threads');
  Atomics.add(cells, 0, 1); Atomics.notify(cells, 0);
  Atomics.wait(cells, 1, 0, 5000);
  parentPort.postMessage(require(folder + '/init_lock.node').maxInside());`;

test('addon module init never runs in two workers at once', async () => {
  const cells = new Int32Array(new SharedArrayBuffer(8));
  const start = () => new Worker(LOAD, { eval: true, workerData: { cells, folder: __dirname } });
  const seen = [start(), start()].map((worker) => new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); }));
  while (Atomics.load(cells, 0) < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  Atomics.store(cells, 1, 1); Atomics.notify(cells, 1);
  expect(require('./init_lock.node').maxInside()).toBe(1);
  expect(await Promise.all(seen)).toEqual([1, 1]);
}, 20000);
