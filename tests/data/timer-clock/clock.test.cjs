const test = globalThis.it ?? require('node:test').test;
const assert = require('node:assert');

const work = (ms) => { for (const end = performance.now() + ms; performance.now() < end;); };
const turn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a chain of short timers with work in each does not hold up a timer that is due', async () => {
  for (const step of [0, 1]) {
    let fired = false;
    setTimeout(() => { fired = true; }, 40);
    let steps = 0;
    while (!fired) { await turn(step); work(5); steps++; }
    assert.ok(steps <= 14, `${steps} steps of 5 ms before a timer of 40 ms`);
  }
});

test('timers run in the order of their times, also after work', async () => {
  const order = [];
  // (far apart: on a busy machine the work takes longer)
  setTimeout(() => order.push('80'), 80);
  work(25);
  setTimeout(() => order.push('25 + 100'), 100);
  setTimeout(() => order.push('25 + 1'), 1);
  await turn(200);
  assert.deepStrictEqual(order, ['25 + 1', '80', '25 + 100']);
});

test('immediates come before the timers of their turn', async () => {
  for (const ms of [0, 0.4, 0.8, 1, 3]) {
    for (let round = 0; round < 20; round++) {
      const order = [];
      await turn(0);
      await new Promise((resolve) => setTimeout(() => {
        setImmediate(() => order.push('immediate 1'));
        setTimeout(() => order.push('timer 1'), 0);
        work(ms);
        setTimeout(() => order.push('timer 2'), 0);
        setImmediate(() => order.push('immediate 2'));
        setTimeout(resolve, 5);
      }, 0));
      assert.deepStrictEqual(order, ['immediate 1', 'immediate 2', 'timer 1', 'timer 2']);
    }
  }
});

test('an immediate set by an immediate comes after the timers that are due', async () => {
  const order = [];
  await new Promise((resolve) => setImmediate(() => {
    setTimeout(() => order.push('timer'), 2);
    work(10);
    setImmediate(() => { order.push('immediate'); resolve(); });
  }));
  assert.deepStrictEqual(order, ['timer', 'immediate']);
});

test('an interval that is cleared by its own immediate runs once', async () => {
  let ticks = 0;
  const interval = setInterval(() => {
    ticks++;
    work(15);
    setTimeout(() => {}, 50);
    setImmediate(() => clearInterval(interval));
  }, 5);
  await turn(60);
  assert.strictEqual(ticks, 1);
});

test('an interval keeps its pace beside the chain', async () => {
  let ticks = 0;
  const interval = setInterval(() => { ticks++; }, 20);
  for (const end = performance.now() + 200; performance.now() < end;) { await turn(0); work(4); }
  clearInterval(interval);
  assert.ok(ticks >= 5, `${ticks} ticks of 20 ms in 200 ms`);
});

test('a wait takes the time it asks for', async () => {
  const start = performance.now();
  await turn(50);
  assert.ok(performance.now() - start >= 48);
});
