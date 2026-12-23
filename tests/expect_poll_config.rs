//! `expect.poll`: the defaults of `test.expect.poll`, and the promise steps it takes. Expected
//! values are Vitest 5's.
#![cfg(unix)]

mod common;
mod modes;

const CONFIG: &str = "export default { test: { expect: { poll: { timeout: 3000, interval: 20 } }, provide: { town: 'Berne' } } };\n";
const SOURCE: &str = r##"import { expect, inject, it } from 'vitest';
const steps = async (promise) => {
  let n = 0, done = false;
  const end = promise.then(() => { done = true; });
  while (!done && n < 200) { await null; n++; }
  await end;
  return n;
};
it('waits as long as the config says', async () => {
  let ready = false;
  setTimeout(() => { ready = true; }, 1500);
  await expect.poll(() => ready).toBe(true);
});
it('asks again at the interval of the config', async () => {
  let asked = 0;
  await expect.poll(() => ++asked).toBeGreaterThan(40);
});
it('its own options win', async () => {
  const error = await expect.poll(() => 0, { timeout: 100 }).toBe(1).catch((e) => e);
  expect([error.message, error.cause.message]).toEqual(['expected +0 to be 1 // Object.is equality', 'Matcher did not succeed in time.']);
});
it('a function that never answers', async () => {
  let given;
  const error = await expect.poll(({ signal }) => { given = signal; return new Promise(() => {}); }, { timeout: 100 }).toBe(1).catch((e) => e);
  expect([error.message, given.aborted]).toEqual(["expect.poll() function didn't resolve in time.", true]);
});
it('the promise steps', async () => {
  expect([await steps(expect.poll(() => 1).toBe(1)), await steps(expect.poll(async () => 1).toBe(1))]).toEqual([11, 13]);
});
it('what the config provides', () => { expect(inject('town')).toBe('Berne'); });
"##;

#[test]
fn the_config_gives_the_defaults() {
    for mode in modes::MODES {
        let files = [("a.test.mjs", SOURCE), ("vitest.config.mjs", CONFIG)];
        let p = modes::project("expect-poll-config", &files);
        modes::passes_in(&p, mode, 6);
    }
}

#[test]
fn reset_config_gives_the_default_time_back() {
    let source = r#"import { expect, test, vi } from 'vitest';
test('reset', async () => {
  vi.setConfig({ expect: { poll: { timeout: 60 } } });
  vi.resetConfig();
  const start = Date.now();
  await expect(expect.poll(() => 1, { interval: 20 }).toBe(2)).rejects.toThrow();
  expect(Date.now() - start).toBeGreaterThan(900);
});"#;
    for mode in modes::MODES {
        let p = modes::project("expect-poll-reset", &[("a.test.mjs", source)]);
        modes::passes_in(&p, mode, 1);
    }
}
