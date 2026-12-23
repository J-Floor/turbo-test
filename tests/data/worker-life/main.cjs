const { parentPort } = require('node:worker_threads');
const child = require('./child.cjs');

parentPort.postMessage([module.id, require.main === module, module.parent === null, child.isMain, child.main === module]);
