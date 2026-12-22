import { parentPort, workerData } from 'node:worker_threads';
import { double } from './helper.ts';

const factor: number = workerData.factor;
parentPort!.on('message', (value: number) => {
  parentPort!.postMessage(double(value) * factor);
});
