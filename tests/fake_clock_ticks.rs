//! Timers of 0 ms set while the fake clock ticks. Expected values are Vitest's.
#![cfg(unix)]

mod common;
mod modes;
use common::{json_report, turbo_test, Project};

#[test]
fn a_chain_of_timers_moves_one_step_each_ms() {
    for environment in ["node", "jsdom", "happy-dom"] {
        let p = modes::project("a-chain-of-timers-moves-one-st", &[]);
        p.file("package.json", r#"{"name":"fixture","type":"module"}"#);
        p.file(
            "vitest.config.mjs",
            &format!("export default {{ test: {{ environment: '{environment}' }} }};\n"),
        );
        p.file("a.test.js", r##"import { afterEach, beforeEach, expect, it, vi } from 'vitest';
beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); });
const chain = (set, seen, n = 4) => { const step = (i) => { seen.push([i, Date.now() - start]); if (i < n) set(() => step(i + 1)); }; const start = Date.now(); set(() => step(1)); };
it('a chain of 0 ms timers moves one step each ms (sync)', () => { const seen = []; chain((f) => setTimeout(f, 0), seen); vi.advanceTimersByTime(0); expect(seen).toEqual([[1, 0]]); vi.advanceTimersByTime(1); expect(seen).toEqual([[1, 0], [2, 1]]); vi.advanceTimersByTime(5); expect(seen.length).toBe(4); });
it('async too, also from a promise', async () => { const seen = []; chain((f) => setTimeout(() => Promise.resolve().then(f), 0), seen); await vi.advanceTimersByTimeAsync(0); expect(seen).toEqual([[1, 0]]); await vi.advanceTimersByTimeAsync(1); expect(seen).toEqual([[1, 0], [2, 1]]); await vi.advanceTimersByTimeAsync(10); expect(seen.length).toBe(4); });
it('immediates', () => { const seen = []; chain((f) => setImmediate(f), seen); vi.advanceTimersByTime(0); expect(seen).toEqual([[1, 0]]); vi.advanceTimersByTime(2); expect(seen.length).toBe(3); });
it('next and runAll', () => { const seen = []; chain((f) => setTimeout(f), seen); vi.advanceTimersToNextTimer(); expect(seen).toEqual([[1, 0]]); vi.advanceTimersToNextTimer(); expect(seen).toEqual([[1, 0], [2, 1]]); vi.runAllTimers(); expect(seen.at(-1)).toEqual([4, 3]); });
it('only pending', () => { const seen = []; chain((f) => setTimeout(f, 0), seen); vi.runOnlyPendingTimers(); expect(seen).toEqual([[1, 0]]); });
it('a timer that throws leaves the clock at rest', () => { setTimeout(() => { throw new Error('x'); }, 0); expect(() => vi.advanceTimersByTime(0)).toThrow('x'); const f = vi.fn(); setTimeout(f, 0); vi.advanceTimersByTime(0); expect(f).toHaveBeenCalledTimes(1); });
"##);
        let r = turbo_test(&p.dir, &["--reporter", "json"], &[("TURBO_VITE_HOST", "1")]);
        assert_eq!(
            json_report(&r)["numPassedTests"],
            6,
            "{environment}: {}",
            r.all()
        );
        assert_eq!(r.code, Some(0), "{environment}: {}", r.all());
    }
}

/// A tick that throws, or that is still running when the clock goes, leaves nothing behind for the
/// next one, and the jobs of a timer belong to its tick.
#[test]
fn a_tick_ends_with_its_call() {
    let source = include_str!("data/fake-clock/ticks.test.js");
    for env in modes::MODES {
        let files = [("ticks.test.js", source)];
        modes::passes_in(&modes::project("fake-clock-ticks", &files), env, 11);
    }
}

/// (Jest is the reference.)
#[test]
fn the_legacy_timers_of_jest_have_no_step() {
    let p = Project::new("fake-clock-legacy");
    p.file("package.json", r#"{"name":"fake-clock-legacy"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    p.file(
        "legacy.test.js",
        include_str!("data/fake-clock/legacy.test.js"),
    );
    let r = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    assert_eq!(json_report(&r)["numPassedTests"], 2, "{}", r.all());
}

/// A formatter that is given no date formats the time of the fake clock.
#[test]
fn intl_formats_the_fake_time() {
    let test = r##"import { afterEach, expect, it, vi } from 'vitest';
const real = Intl;
const year = (...date) => new Intl.DateTimeFormat('en', { timeZone: 'UTC', year: 'numeric' }).format(...date);
const day = () => new Intl.DateTimeFormat('en', { timeZone: 'UTC', day: 'numeric' }).formatToParts()[0].value;
afterEach(() => { vi.useRealTimers(); });
it('formats the fake time', () => {
  vi.useFakeTimers({ now: Date.UTC(1999, 4, 6) });
  expect([year(), day(), year(Date.UTC(2005, 0))]).toEqual(['1999', '6', '2005']);
  vi.advanceTimersByTime(864e5);
  expect(day()).toBe('7');
  vi.setSystemTime(Date.UTC(2010, 1, 3));
  expect([year(), day()]).toEqual(['2010', '3']);
  expect(new Intl.NumberFormat('en').format(1234)).toBe('1,234');
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(real.DateTimeFormat().resolvedOptions().timeZone);
});
it('gives the real one back', () => {
  vi.useFakeTimers({ now: 0 });
  vi.useFakeTimers({ now: 0 });
  vi.useRealTimers();
  expect(Intl).toBe(real);
});
it('takes the real one where a test has put another', () => {
  for (const stub of [undefined, { NumberFormat: real.NumberFormat }]) {
    vi.stubGlobal('Intl', stub);
    vi.useFakeTimers({ now: Date.UTC(1999, 4, 6) });
    expect(year()).toBe('1999');
    vi.useRealTimers();
    expect(Intl).toBe(stub);
    vi.unstubAllGlobals();
  }
  expect(Intl).toBe(real);
});
it('leaves it when it is not to be faked', () => {
  vi.useFakeTimers({ now: 0, toFake: ['Date'] });
  expect(Intl).toBe(real);
  vi.useFakeTimers({ now: 0, toNotFake: ['Intl'] });
  expect(Intl).toBe(real);
});
"##;
    for mode in modes::MODES {
        modes::passes_in(
            &modes::project("fake-intl", &[("a.test.js", test)]),
            mode,
            4,
        );
    }
}
