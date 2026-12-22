const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function inFolder(run) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'file-limit-'));
  try { await run(folder); } finally { fs.rmSync(folder, { recursive: true }); }
}
const PAST = ['-c', 'ulimit -c 0; ulimit -f 1; exec head -c 4000 /dev/zero > big.bin'];

test('spawnSync: a child that writes past its own file size limit is ended by SIGXFSZ', () => inFolder((cwd) => {
  const { status, signal } = spawnSync('/bin/sh', PAST, { cwd });
  assert.deepStrictEqual([status, signal], [null, 'SIGXFSZ']);
}));

test('spawn: the same', () => inFolder(async (cwd) => {
  const child = spawn('/bin/sh', PAST, { cwd, stdio: 'ignore' });
  const end = await new Promise((resolve) => child.on('close', (...result) => resolve(result)));
  assert.deepStrictEqual(end, [null, 'SIGXFSZ']);
}));
