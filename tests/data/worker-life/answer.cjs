const { parentPort, workerData: { cells, port } } = require('node:worker_threads');
const { upper } = require('./upper.cjs');

parentPort.on('message', ({ id, text }) => {
  port.postMessage({ id, text: upper(text) });
  Atomics.store(cells, 0, id);
  Atomics.notify(cells, 0);
});
