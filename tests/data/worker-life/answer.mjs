import { parentPort, workerData } from 'node:worker_threads';
import { upper } from './upper.cjs';

const { cells, port } = workerData;
await Promise.resolve();
parentPort.on('message', async ({ id, text }) => {
  port.postMessage({ id, text: upper(await text) });
  Atomics.store(cells, 0, id);
  Atomics.notify(cells, 0);
});
