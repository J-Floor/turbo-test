const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { join } = require('node:path');

// Two copies of this file run one after the other: the first leaves calls that wait, the second ends them.
const { O_RDONLY, O_WRONLY, O_NONBLOCK } = fs.constants;
const names = ['read', 'open', 'stream', 'data'];
const path = (name) => join(__dirname, `${name}.pipe`);
const record = join(__dirname, 'told.txt');
const told = (name) => () => { fs.appendFileSync(record, `${name}\n`); };
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function leave() {
  for (const name of names) execFileSync('mkfifo', [path(name)]);
  fs.promises.readFile(path('read')).then(told('read'), told('read'));
  fs.open(path('open'), 'r', told('open'));
  fs.createReadStream(path('stream')).on('open', told('stream')).on('error', told('stream'));
  const first = fs.openSync(path('data'), O_RDONLY | O_NONBLOCK);
  fs.openSync(path('data'), 'w');
  const output = fs.openSync(path('data'), 'r');
  fs.closeSync(first);
  fs.read(output, Buffer.alloc(9), 0, 9, null, told('data'));
  await sleep(20);
}
// a pipe without a reader refuses the bytes
async function lastReader(fd) {
  for (;;) {
    try { fs.writeSync(fd, 'x'); } catch (error) { if (error.code === 'EPIPE') return; throw error; }
    await sleep(2);
  }
}
async function find() {
  send('data');
  for (const name of ['read', 'open', 'stream']) {
    // (the call of the other file still waits, so the pipe has a reader)
    const fd = fs.openSync(path(name), O_WRONLY | O_NONBLOCK);
    await lastReader(fd);
    fs.closeSync(fd);
  }
  await fs.promises.readFile(__filename);
  await sleep(50);
  expect(fs.existsSync(record)).toBe(false);
}
function send(name) {
  const fd = fs.openSync(path(name), O_WRONLY | O_NONBLOCK);
  fs.writeSync(fd, 'x');
  fs.closeSync(fd);
}

test('a file hears nothing of the calls of the file before, whose descriptors close', () => (fs.existsSync(path('data')) ? find() : leave()));
