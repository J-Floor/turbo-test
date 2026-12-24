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

const DROPPED: &str = "import { expect, it } from 'vitest';
const later = (settle) => new Promise((resolve, reject) => setTimeout(() => settle(resolve, reject), 20));
const one = () => later((resolve) => resolve(1));
it.fails('waits when something is chained', () => { expect(one()).resolves.toBe(2).then(() => {}); });
it.fails('and for a soft one', () => { expect.soft(one()).resolves.toBe(2).then(() => {}); });
it.fails('and when the error is caught', () => { expect(one()).resolves.toBe(2).catch(() => {}); });
it('passes when it holds', () => { expect(one()).resolves.toBe(1).then(() => {}); });
it('leaves an awaited failure to the test', async () => {
  await expect(expect(one()).resolves.toBe(2)).rejects.toThrow('expected 1 to be 2');
});
";

/// An assertion that fails after the end of the test's function fails the test.
#[test]
fn an_assertion_that_is_not_waited_for_still_counts() {
    for mode in modes::MODES {
        let project = modes::project("async-expect-dropped", &[("a.test.js", DROPPED)]);
        modes::passes_in(&project, mode, 5);
    }
}
