const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// `files`: name to [text, mode]
async function inFolder(files, run) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'child-program-')));
  for (const [name, [text, mode]] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text, { mode });
  }
  try { await run(folder); } finally { fs.rmSync(folder, { recursive: true }); }
}
// The same child by spawn and by spawnSync: what it writes, or the code of the error.
async function both(file, args, options) {
  const { error, stdout } = spawnSync(file, args, { ...options, encoding: 'utf8' });
  const child = spawn(file, args, options);
  let text = '';
  child.stdout.setEncoding('utf8').on('data', (part) => { text += part; });
  const later = await new Promise((resolve) => {
    child.on('error', ({ code }) => resolve(code));
    child.on('close', (code) => { if (code === 0) resolve(text); });
  });
  assert.strictEqual(later, error ? error.code : stdout);
  return later;
}
const HELLO = ['#!/bin/sh\necho "hello $1"\n', 0o755];

test('a program is looked for in the PATH of the given environment', () => inFolder({ 'bin/greet-x': HELLO }, async (folder) => {
  const env = { PATH: `/nowhere:${folder}/bin:/bin` };
  assert.strictEqual(await both('greet-x', ['you'], { env }), 'hello you\n');
  assert.strictEqual(await both('greet-x', ['you'], {}), 'ENOENT');
}));

test('a relative directory of the PATH starts at the working directory of the child', () => inFolder({ 'bin/greet-x': HELLO, 'here-x': HELLO }, async (cwd) => {
  assert.strictEqual(await both('greet-x', ['you'], { cwd, env: { PATH: 'bin' } }), 'hello you\n');
  assert.strictEqual(await both('here-x', ['you'], { cwd, env: { PATH: '/nowhere:' } }), 'hello you\n');
  assert.strictEqual(await both('bin/greet-x', ['you'], { cwd }), 'hello you\n');
}));

test('a file that may not run is passed over, and is the error when it is the only one', () => inFolder({ 'one/greet-x': ['', 0o644], 'two/greet-x': HELLO }, async (folder) => {
  const one = `${folder}/one`;
  assert.strictEqual(await both('greet-x', ['you'], { env: { PATH: `${one}:${folder}/two` } }), 'hello you\n');
  assert.strictEqual(await both('greet-x', [], { env: { PATH: `${one}:/nowhere` } }), 'EACCES');
  assert.strictEqual(await both(`${one}/greet-x`, [], {}), 'EACCES');
}));

test('a script that names no interpreter runs in the shell', () => inFolder({ plain: ['echo "$0 $1"\n', 0o755] }, async (folder) => {
  assert.strictEqual(await both(`${folder}/plain`, ['you'], {}), `${folder}/plain you\n`);
}));

test('an empty directory of the PATH is the working directory, and adds nothing to the name', () => inFolder({ plain: ['echo "$0 $1"\n', 0o755] }, async (cwd) => {
  assert.strictEqual(await both('plain', ['you'], { cwd, env: { PATH: '/nowhere:' } }), 'plain you\n');
}));

test('a directory of the PATH that may not be searched is the error', { skip: process.getuid() === 0 }, () => inFolder({ 'locked/greet-x': HELLO }, async (folder) => {
  fs.chmodSync(`${folder}/locked`, 0);
  try { assert.strictEqual(await both('greet-x', [], { env: { PATH: `${folder}/locked:/nowhere` } }), 'EACCES'); }
  finally { fs.chmodSync(`${folder}/locked`, 0o755); }
}));

test('the working directory must exist', () => inFolder({}, async (folder) => {
  assert.strictEqual(await both('pwd', [], { cwd: folder }), `${folder}\n`);
  assert.strictEqual(await both('pwd', [], { cwd: `${folder}/none` }), 'ENOENT');
}));

test('the environment is the given one, in its order', async () => {
  assert.strictEqual(await both('/usr/bin/env', [], { env: { Z: '1', A: 'a=b', M: '' } }), 'Z=1\nA=a=b\nM=\n');
});

test('a detached child leads a session', async () => {
  const child = spawn('/bin/sh', ['-c', 'cut -d" " -f6 /proc/$$/stat'], { detached: true });
  let text = '';
  child.stdout.on('data', (part) => { text += part; });
  await new Promise((resolve) => child.on('close', resolve));
  assert.strictEqual(Number(text), child.pid);
});

test('a child blocks and ignores no signal', async () => {
  const text = await both('/bin/grep', ['-E', 'Sig(Blk|Ign)', '/proc/self/status'], {});
  // The C library keeps signals 32 and 33 for itself: nobody can reset one that was already ignored.
  const reserved = 0x180000000n;
  const signals = [...text.matchAll(/Sig(Blk|Ign):\t(\w+)/g)].map(([, name, set]) => [name, BigInt(`0x${set}`) & ~reserved]);
  assert.deepStrictEqual(signals, [['Blk', 0n], ['Ign', 0n]]);
});
