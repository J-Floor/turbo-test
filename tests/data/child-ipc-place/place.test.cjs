const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { fork, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHILD = `
process.on('message', (message) => {
  process.send({ message, open: require('node:fs').readdirSync('/proc/self/fd').includes(process.argv[2]) });
  process.disconnect();
});
`;

async function withChild(run) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-place-'));
  const file = path.join(folder, 'child.cjs');
  fs.writeFileSync(file, CHILD);
  try { return await run(file); } finally { fs.rmSync(folder, { recursive: true }); }
}
function answer(child) {
  return new Promise((resolve, reject) => {
    child.on('message', resolve);
    child.on('error', reject);
    child.on('exit', () => reject(new Error('the child ended without an answer')));
    child.send('hello');
  });
}

test('the channel has the number of its place in stdio', () => withChild(async (file) => {
  // the shell shows the variable, which Node takes out of its own environment
  const show = 'echo "$NODE_CHANNEL_FD" >&2; exec "$0" "$1"';
  for (const stdio of [['ignore', 'ignore', 'pipe', 'ipc'], ['ignore', 'ignore', 'pipe', 'ignore', 'pipe', 'ipc']]) {
    const child = spawn('/bin/sh', ['-c', show, process.execPath, file], { stdio });
    let text = '';
    child.stderr.on('data', (chunk) => { text += chunk; });
    const { message } = await answer(child);
    assert.strictEqual(message, 'hello');
    await new Promise((resolve) => (child.exitCode === null ? child.on('close', resolve) : resolve()));
    assert.strictEqual(text.trim(), String(stdio.indexOf('ipc')));
  }
}));

test('a program in between that keeps only descriptor 3 does not cut the channel', () => withChild(async (file) => {
  const close = 'for fd in 4 5 6 7 8 9; do eval "exec $fd>&-"; done; exec "$0" "$1"';
  const child = spawn('/bin/sh', ['-c', close, process.execPath, file], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  assert.strictEqual((await answer(child)).message, 'hello');
}));

test('fork has it at 3', () => withChild(async (file) => {
  const child = fork(file, ['3']);
  const { message, open } = await answer(child);
  assert.deepStrictEqual([message, open], ['hello', true]);
}));
