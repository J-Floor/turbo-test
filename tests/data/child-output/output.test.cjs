const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');
const { existsSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { spawn } = require('node:child_process');

const dir = mkdtempSync(join(require('node:os').tmpdir(), 'child-output-'));
const closed = (child) => new Promise((resolve) => child.on('close', resolve));
// No part of it repeats at the distance of a read, and it has bytes that are not text.
const bytes = Buffer.alloc(1_500_000);
for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + (i >> 8) * 7 + (i >> 16)) & 255;
const file = join(dir, 'bytes');
writeFileSync(file, bytes);
(globalThis.afterAll ?? require('node:test').after)(() => rmSync(dir, { recursive: true, force: true }));

test('one read takes what the pipe holds, up to 64 KB', async () => {
  const marker = join(dir, 'written');
  const child = spawn('/bin/sh', ['-c', 'head -c 32768 "$0"; : > "$1"', file, marker]);
  const parts = [];
  child.stdout.on('data', (part) => parts.push(part.length));
  const limit = Date.now() + 10_000;
  while (!existsSync(marker) && Date.now() < limit);
  await closed(child);
  assert.deepStrictEqual(parts, [32768]);
});

test('stdout, stderr and another pipe each get their own bytes', async () => {
  const child = spawn('/bin/sh', ['-c', 'cat "$0" >&2 & cat "$0" >&3 & cat "$0"; wait', file], { stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  const parts = [1, 2, 3].map((fd) => {
    const list = [];
    child.stdio[fd].on('data', (part) => list.push(part));
    return list;
  });
  assert.strictEqual(await closed(child), 0);
  for (const list of parts) {
    assert.ok(Buffer.concat(list).equals(bytes));
    assert.ok(list.every((part) => part.length <= 65536));
  }
});

test('a listener that starts another child loses nothing', async () => {
  const child = spawn('/bin/sh', ['-c', 'cat "$0" >&2 & cat "$0"; wait', file]);
  const parts = { stdout: [], stderr: [] };
  const others = [];
  for (const name of ['stdout', 'stderr']) {
    child[name].on('data', (part) => {
      parts[name].push(part);
      if (others.length < 3) others.push(closed(spawn('/bin/sh', ['-c', 'head -c 9000 "$0"', file])));
    });
  }
  await closed(child);
  await Promise.all(others);
  assert.ok(Buffer.concat(parts.stdout).equals(bytes));
  assert.ok(Buffer.concat(parts.stderr).equals(bytes));
});

test('a slow reader gets everything', async () => {
  const child = spawn('/bin/cat', [file]);
  const parts = [];
  for await (const part of child.stdout) {
    parts.push(part);
    if (parts.length % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.ok(Buffer.concat(parts).equals(bytes));
});
