import { parentPort } from 'node:worker_threads';

export const { main } = import.meta;
if (main) parentPort.postMessage(main);
