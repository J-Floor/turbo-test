//! When the test goes on after `await expect(promise).rejects`, counted in promise jobs, as in
//! Vitest 5.
#![cfg(unix)]
mod common;
mod modes;

const TEST: &str = "import { expect, it } from 'vitest';
const jobs = async (run) => {
  let count = 0, waiting = true;
  (async () => { while (waiting && count < 100) { await null; count++; } })();
  try { await run(); } catch {}
  waiting = false;
  return count;
};
const refused = () => Promise.reject(new Error('refused')), given = () => Promise.resolve(1);
it('takes the jobs it takes in Vitest', async () => {
  expect(await jobs(() => expect(refused()).rejects.toThrow('refused'))).toBe(7);
  expect(await jobs(() => expect(refused()).rejects.toMatchObject({ message: 'refused' }))).toBe(7);
  expect(await jobs(() => expect(given()).resolves.toBe(1))).toBe(7);
  expect(await jobs(() => expect(given()).resolves.toBe(2))).toBe(7);
  expect(await jobs(() => expect.soft(given()).resolves.toBe(1))).toBe(8);
});
it('comes after what the failed code clears', async () => {
  const running = new Map();
  const read = async () => { throw new Error('refused'); };
  const load = () => {
    if (!running.has('key')) {
      const pending = (async () => await (async () => await read())())();
      running.set('key', pending);
      const forget = () => running.delete('key');
      pending.then(forget, forget);
    }
    return running.get('key');
  };
  await expect(load()).rejects.toThrow('refused');
  expect(running.size).toBe(0);
});
";

#[test]
fn an_awaited_assertion_settles_as_in_vitest() {
    for mode in modes::MODES {
        let project = modes::project("async-expect-order", &[("a.test.js", TEST)]);
        modes::passes_in(&project, mode, 2);
    }
}
