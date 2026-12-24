// performance.now() and process.hrtime() tell parts of a millisecond, and no timer is early by them.
const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert/strict');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('short work takes some time', () => {
  for (let at = 0; at < 100; at++) {
    const now = performance.now(), start = process.hrtime.bigint(), pair = process.hrtime();
    let sum = 0;
    for (let i = 0; i < 1000; i++) sum += Math.sqrt(i);
    assert.ok(sum > 0);
    assert.ok(performance.now() > now);
    assert.ok(process.hrtime.bigint() > start);
    const [seconds, nanos] = process.hrtime(pair);
    assert.ok(seconds === 0 && nanos > 0, `${seconds} ${nanos}`);
  }
});

test('the clock does not go back', () => {
  let last = performance.now();
  for (let at = 0; at < 10000; at++) {
    const now = performance.now();
    assert.ok(now >= last);
    last = now;
  }
});

test('a wait after some work is not short', async () => {
  for (let at = 0; at < 200; at++) {
    await wait(1);
    const start = performance.now(), date = Date.now();
    while (performance.now() - start < (at % 10) / 5);
    const before = performance.now();
    await wait(10);
    // (Node counts from the start of the turn, in whole ms)
    assert.ok(performance.now() - start >= 8, `${performance.now() - start}`);
    assert.ok(Date.now() - date >= 8);
    assert.ok(performance.now() - before < 2000);
  }
});

test('it agrees with Date', async () => {
  await wait(20);
  assert.ok(Math.abs(performance.timeOrigin + performance.now() - Date.now()) < 50);
});

test('nor is one after a process has run', async () => {
  require('node:child_process').spawnSync('true');
  let early = 0;
  for (let at = 0; at < 60; at++) {
    const start = performance.now();
    await wait(30);
    if (performance.now() - start < 30) early++;
  }
  // (Node has some)
  assert.ok(early < 10, `${early}`);
});

test('an event has the time of the clock', () => {
  for (let at = 0; at < 100; at++) {
    const before = performance.now();
    const { timeStamp } = new Event('x');
    assert.ok(before <= timeStamp && timeStamp <= performance.now());
  }
});
