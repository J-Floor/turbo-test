const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const near = (time, now) => assert.ok(Math.abs(time - now) < 400, `${time} is ${time - now} ms from ${now}`);

test('after a wait, a new file is as old as the clock says', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'real-clock-')), 'file');
  fs.writeFileSync(file, 'one');
  const first = fs.statSync(file);
  await sleep(600);
  fs.writeFileSync(file, 'two');
  near(fs.statSync(file).mtimeMs, Date.now());
  assert.ok(fs.statSync(file).mtimeMs - first.mtimeMs >= 590);
  fs.rmSync(path.dirname(file), { recursive: true });
});

test('after a wait, a child process has the same time', async () => {
  const time = () => Number(execFileSync('date', ['+%s%3N']));
  near(time(), Date.now());
  await sleep(600);
  near(time(), Date.now());
});

test('timers that fall due together do not move the clock ahead', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'real-clock-')), 'file');
  execFileSync('true');
  const work = () => { for (const start = performance.now(); performance.now() - start < 0.3;); };
  for (let round = 0; round < 150; round++) {
    await Promise.all([6, 5, 4, 3].map((ms) => { const wait = sleep(ms); work(); return wait; }));
  }
  const ahead = Array.from({ length: 9 }, () => {
    const now = Date.now();
    fs.writeFileSync(file, 'x');
    return now - fs.statSync(file).mtimeMs;
  });
  assert.ok(Math.min(...ahead) < 20, `${ahead}`);
  fs.rmSync(path.dirname(file), { recursive: true });
});

test('the time origin is the start of the process', () => {
  const now = Date.now();
  assert.ok(Math.abs(performance.timeOrigin - (now - process.uptime() * 1000)) < 100);
  assert.ok(Math.abs(performance.timeOrigin + performance.now() - now) < 100);
});
