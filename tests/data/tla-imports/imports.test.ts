import { expect, test, vi } from 'vitest';
import { order, runs, token } from './shared';

test('the runner’s modules are the ones it already has', async () => {
  const waits = await import('./waits');
  expect(waits.seen).toBe(token);
  expect(waits.got).toBe('real');
  expect(runs).toMatchObject({ shared: 1, waits: 1 });
  expect((await import('./above')).seen).toBe(token);
  expect(await import('./waits')).toBe(waits);
  expect(runs).toMatchObject({ shared: 1, waits: 1 });
  expect(order).toEqual(['shared', 'early', 'waits', 'late']);
});

test('an export assigned after the await, and later, is read live', async () => {
  const waits = await import('./waits');
  expect(waits.live).toBe('after');
  waits.change('later');
  expect(waits.live).toBe('later');
});

test('a module that fails before or after its await rejects every import, and runs once', async () => {
  for (const [load, name] of [[() => import('./fails-early'), 'early'], [() => import('./fails-late'), 'late']] as const) {
    const first = await load().catch((error) => error);
    expect(first.message).toBe(name + ' failure');
    expect(await load().catch((error) => error)).toBe(first);
    expect(runs['fails-' + name]).toBe(1);
  }
  const above = () => import('./above-failure');
  await expect(above()).rejects.toThrow('late failure');
  await expect(above()).rejects.toThrow('late failure');
  expect(runs['fails-late']).toBe(1);
});

test('imports at once share one evaluation', async () => {
  const both = await Promise.all([import('./each'), import('./each')]);
  expect(both[0]).toBe(both[1]);
  expect(both[0].all).toEqual([1, 2]);
  expect(runs.each).toBe(1);
});

test('a static dependency waits for a promise, a timer or a file', async () => {
  expect((await import('./over-tick')).over).toBe('over s');
  expect((await import('./over-disk')).over).toBe('over f');
  const [over, beside] = await Promise.all([import('./over-timer'), import('./beside-timer')]);
  expect([over.over, beside.beside]).toEqual(['over t', 'beside t']);
  expect(runs.timer).toBe(1);
});

test('an import() inside a module waits for one that is running', async () => {
  const { each } = await import('./asks-later');
  const loads = await Promise.all([import('./slow'), each(), each()]);
  expect(loads.map((slow) => slow.value)).toEqual(['slow', 'slow', 'slow']);
  expect(runs.slow).toBe(1);
});

test('rings through a module that waits', async () => {
  const a = await import('./ring-a');
  const b = await import('./ring-b');
  expect(a.a).toBe('a after b');
  expect([a.viaB(), b.readA()]).toEqual([a.a, a.a]);
  expect(runs['ring-b']).toBe(1);
  const plain = await import('./ring-plain');
  expect(plain.plain).toBe('plain after waited');
  expect((await import('./ring-waits')).readPlain()).toBe(plain.plain);
});

test('a ring above a module that waits', async () => {
  const one = await import('./ring-one');
  expect([one.readTwo(), (await import('./ring-two')).readOne()]).toEqual(['two', 'one']);
});

test('two imports at once that meet in a ring', async () => {
  const [left, right] = await Promise.all([import('./meet-left'), import('./meet-right')]);
  expect([left.left, right.right]).toEqual(['left', 'right']);
  expect([left.readRight(), right.readLeft()]).toEqual(['right', 'left']);
  expect([runs.left, runs.right]).toEqual([1, 1]);
});

test('a module that awaits an import of one that imports it', async () => {
  const asks = await import('./asks');
  expect(asks.answered).toBe('asked by object');
  expect((await import('./asked')).back()).toBe('asks');
  expect((await import('./asks-early')).value).toBe('then asked at first');
});

test('vi.resetModules runs it again', async () => {
  const before = await import('./waits');
  vi.resetModules();
  const [after, shared] = await Promise.all([import('./waits'), import('./shared')]);
  expect(after).not.toBe(before);
  expect(after.seen).toBe(shared.token);
  expect(after.seen).not.toBe(token);
  await expect(import('./fails-late')).rejects.toThrow('late failure');
  expect(shared.runs['fails-late']).toBe(2);
});
