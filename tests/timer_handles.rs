//! The timer functions return what Node returns: a `Timeout` from setTimeout/setInterval and an
//! `Immediate` from setImmediate, with ref/unref/hasRef (all Node 22 LTS, no `--node-features`
//! gate), on the real and the fake clock, in every environment (as under Vitest). The runner's
//! requestAnimationFrame keeps numeric ids.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

const NODE_FILE: &str = r#"import { test, expect, vi, afterEach } from 'vitest'
import * as timers from 'node:timers'
afterEach(() => { vi.useRealTimers() })
test('setTimeout returns a Timeout with Node refs', () => {
  const t = setTimeout(() => {}, 1)
  expect(typeof t).toBe('object')
  expect(t.constructor.name).toBe('Timeout')
  expect(t.hasRef()).toBe(true)
  expect(t.unref()).toBe(t)
  expect(t.hasRef()).toBe(false)
  expect(t.ref()).toBe(t)
  expect(t.hasRef()).toBe(true)
  expect(t.refresh()).toBe(t)
  clearTimeout(t)
  const i = setInterval(() => {}, 1)
  expect(i.constructor.name).toBe('Timeout')
  clearInterval(i)
  const im = setImmediate(() => {})
  expect(typeof im).toBe('object')
  expect(im.constructor.name).toBe('Immediate')
  expect(im.hasRef()).toBe(true)
  expect(im.unref().hasRef()).toBe(false)
  expect(im.ref().hasRef()).toBe(true)
  clearImmediate(im)
  expect(timers.setTimeout).toBe(setTimeout)
  expect([clearTimeout, clearInterval, clearImmediate].map((f) => f.name)).toEqual(['clearTimeout', 'clearInterval', 'clearImmediate'])
})
test('the handle converts to its numeric id', async () => {
  const log = []
  const t = setTimeout(() => log.push('number'), 5)
  const id = Number(t)
  expect(typeof id).toBe('number')
  expect(+t).toBe(id)
  const keyed = { [t]: 1 }
  expect(Object.keys(keyed)).toEqual([String(id)])
  clearTimeout(id)
  const u = setTimeout(() => log.push('handle'), 5)
  clearTimeout(u)
  const c = setTimeout(() => log.push('close'), 5)
  expect(c.close()).toBe(c)
  const d = setTimeout(() => log.push('dispose'), 5)
  d[Symbol.dispose]()
  const im = setImmediate(() => log.push('immediate'))
  im[Symbol.dispose]()
  const iv = setInterval(() => log.push('interval'), 1)
  clearTimeout(iv)
  await new Promise((r) => setTimeout(r, 30))
  expect(log).toEqual([])
})
test('a timer is cleared by its id as a string, and only as its own kind', async () => {
  const log = []
  clearTimeout(String(Number(setTimeout(() => log.push('string id'), 5))))
  const im = setImmediate(() => log.push('immediate'))
  clearTimeout(im)
  clearInterval(im)
  const t = setTimeout(() => log.push('timeout'), 5)
  clearImmediate(t)
  clearImmediate(Number(t))
  await new Promise((r) => setTimeout(r, 30))
  expect(log).toEqual(['immediate', 'timeout'])
})
test('refresh leaves a cleared timer cleared', async () => {
  const log = []
  const clears = [clearTimeout, (t) => clearTimeout(Number(t)), (t) => t.close(), (t) => t[Symbol.dispose]()]
  for (const [i, clear] of clears.entries()) {
    const t = setTimeout(() => log.push(i), 5)
    clear(t)
    t.refresh()
  }
  await new Promise((r) => setTimeout(r, 30))
  expect(log).toEqual([])
  for (const [i, clear] of clears.entries()) {
    const t = setTimeout(() => { log.push(i); if (log.length < 20) { clear(t); t.refresh() } }, 2)
  }
  await new Promise((r) => setTimeout(r, 60))
  expect(log.sort()).toEqual([0, 1, 2, 3])
})
test('a callback has its handle as this', async () => {
  const seen = []
  function callback() { seen.push(this) }
  const t = setTimeout(callback, 1)
  const im = setImmediate(callback)
  await new Promise((r) => setTimeout(r, 30))
  expect(seen).toHaveLength(2)
  expect(seen.includes(t) && seen.includes(im)).toBe(true)
})
test('unref does not change when a callback fires; refresh restarts the timer', async () => {
  const log = []
  setTimeout((a, b) => log.push(['unref', a, b]), 50, 1, 2).unref()
  setImmediate(() => log.push('immediate')).unref()
  const t = setTimeout(() => log.push('refreshed'), 200)
  await new Promise((r) => setTimeout(r, 120))
  t.refresh()
  await new Promise((r) => setTimeout(r, 120))
  expect(log).toEqual(['immediate', ['unref', 1, 2]])
  await new Promise((r) => setTimeout(r, 200))
  expect(log).toEqual(['immediate', ['unref', 1, 2], 'refreshed'])
  const once = setTimeout(() => log.push('again'), 10)
  await new Promise((r) => setTimeout(r, 100))
  once.refresh()
  await new Promise((r) => setTimeout(r, 100))
  expect(log.slice(3)).toEqual(['again', 'again'])
})
test('refresh inside the callback re-arms the timer, and runs after later timers due together', async () => {
  let n = 0
  const t = setTimeout(() => { if (++n < 3) t.refresh() }, 30)
  await new Promise((r) => setTimeout(r, 300))
  expect(n).toBe(3)
  const log = []
  const a = setTimeout(() => log.push('a'), 50)
  setTimeout(() => log.push('b'), 50)
  a.refresh()
  await new Promise((r) => setTimeout(r, 200))
  expect(log).toEqual(['b', 'a'])
})
test('an interval keeps running after refresh and stops on close', async () => {
  let n = 0
  const iv = setInterval(() => { n++ }, 50)
  await new Promise((r) => setTimeout(r, 220))
  iv.refresh()
  await new Promise((r) => setTimeout(r, 220))
  iv.close()
  const seen = n
  expect(seen).toBeGreaterThanOrEqual(6)
  await new Promise((r) => setTimeout(r, 200))
  expect(n).toBe(seen)
})
test('fake refresh re-arms a fired timer, works in the callback and sorts after later timers', () => {
  vi.useFakeTimers()
  let n = 0
  const t = setTimeout(() => { if (++n < 3) t.refresh() }, 10)
  vi.advanceTimersByTime(100)
  expect(n).toBe(3)
  const log = []
  const a = setTimeout(() => log.push('a'), 10)
  setTimeout(() => log.push('b'), 10)
  a.refresh()
  vi.advanceTimersByTime(10)
  expect(log).toEqual(['b', 'a'])
})
test('an assertion about a handle is about that one', () => {
  for (const use of [vi.useRealTimers, vi.useFakeTimers]) {
    use()
    const a = setTimeout(() => {}, 1000)
    const b = setTimeout(() => {}, 1000)
    const clear = vi.spyOn(globalThis, 'clearTimeout')
    clearTimeout(b)
    expect(clear).toHaveBeenCalledWith(b)
    expect(clear).not.toHaveBeenCalledWith(a)
    expect(a).toEqual(a)
    expect(a).not.toEqual(b)
    expect({ timer: a }).toMatchObject({ timer: a })
    expect({ timer: a }).not.toMatchObject({ timer: b })
    clear.mockRestore()
    clearTimeout(a)
  }
})
test('a handle of a fake clock that has ended starts nothing on the next one', () => {
  vi.useFakeTimers()
  let ran = 0
  const t = setTimeout(() => { ran++ }, 10)
  vi.useRealTimers()
  t.refresh()
  vi.useFakeTimers()
  t.refresh()
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(50)
  expect(ran).toBe(0)
})
test('fake timers return handles too', () => {
  vi.useFakeTimers()
  const log = []
  const t = setTimeout(() => log.push('t'), 100)
  expect(t.hasRef()).toBe(true)
  expect(t.unref().hasRef()).toBe(false)
  vi.advanceTimersByTime(60)
  expect(t.refresh()).toBe(t)
  vi.advanceTimersByTime(60)
  expect(log).toEqual([])
  vi.advanceTimersByTime(40)
  expect(log).toEqual(['t'])
  expect(t.refresh()).toBe(t)
  vi.advanceTimersByTime(200)
  expect(log).toEqual(['t', 't'])
  const iv = setInterval(() => log.push('i'), 10)
  vi.advanceTimersByTime(25)
  clearInterval(Number(iv))
  const im = setImmediate(() => log.push('im'))
  expect(im.unref().hasRef()).toBe(false)
  vi.advanceTimersByTime(1)
  clearImmediate(im)
  const gone = setTimeout(() => log.push('gone'), 5)
  clearTimeout(gone)
  vi.advanceTimersByTime(50)
  expect(log).toEqual(['t', 't', 'i', 'i', 'im'])
  expect(vi.getTimerCount()).toBe(0)
})
"#;

const DOM_FILE: &str = r#"import { test, expect } from 'vitest'
test('a DOM environment returns the same handles as Node', () => {
  const t = setTimeout(() => {}, 1)
  const i = setInterval(() => {}, 1)
  const im = setImmediate(() => {})
  expect([t.constructor.name, i.constructor.name, im.constructor.name]).toEqual(['Timeout', 'Timeout', 'Immediate'])
  expect(t.unref().hasRef()).toBe(false)
  expect(window).toBe(globalThis)
  expect(window.setTimeout).toBe(setTimeout)
  clearTimeout(t)
  clearInterval(i)
  clearImmediate(im)
})
test('requestAnimationFrame keeps numeric ids', () => {
  const id = requestAnimationFrame(() => {})
  expect(typeof id).toBe('number')
  cancelAnimationFrame(id)
})
"#;

const HOOKS_FILE: &str = r#"import { test, expect } from 'vitest'
import * as ah from 'node:async_hooks'
test('refresh keeps the async resource: one init, before/after on fire, one destroy', async () => {
  const events = []
  let creating = false
  let tid
  const hook = ah.createHook({
    init(id, type) { if (creating && type === 'Timeout') { tid = id; events.push('init') } },
    before(id) { if (id === tid) events.push('before') },
    after(id) { if (id === tid) events.push('after') },
    destroy(id) { if (id === tid) events.push('destroy') },
  }).enable()
  try {
    creating = true
    const t = setTimeout(() => events.push('fire'), 20)
    creating = false
    await new Promise((r) => setTimeout(r, 10))
    t.refresh()
    await new Promise((r) => setTimeout(r, 15))
    expect(events).toEqual(['init'])
    await new Promise((r) => setTimeout(r, 20))
    await new Promise((r) => setImmediate(r))
    expect(events).toEqual(['init', 'before', 'fire', 'after', 'destroy'])
  } finally { hook.disable() }
})
// what the hooks see of the timers that `body` makes or refreshes in `mine`
const hooked = async (body) => {
  const events = [], ids = new Map()
  let ours = false
  const seen = (name) => (id) => { if (ids.has(id)) events.push(name + ids.get(id)) }
  const init = (id, type) => { if (ours && type === 'Timeout') { ids.set(id, ids.size + 1); events.push('init' + ids.size) } }
  const hook = ah.createHook({ init, before: seen('before'), after: seen('after'), destroy: seen('destroy') }).enable()
  const mine = (run) => { ours = true; try { return run() } finally { ours = false } }
  try { await body(mine, () => events.push('ran')); await new Promise((r) => setTimeout(r, 15)) } finally { hook.disable() }
  return events.join(' ')
}
test('a refresh in the callback keeps the resource', async () => {
  let count = 0
  expect(await hooked(async (mine, ran) => {
    const t = mine(() => setTimeout(() => { ran(); if (++count < 2) mine(() => t.refresh()) }, 5))
    await new Promise((r) => setTimeout(r, 40))
  })).toBe('init1 before1 ran after1 before1 ran after1 destroy1')
})
test('a refresh after the end makes a new resource', async () => {
  const again = (after) => hooked(async (mine, ran) => {
    const t = mine(() => setTimeout(ran, 5))
    await new Promise((r) => setTimeout(r, 20))
    mine(() => t.refresh())
    after(t)
    await new Promise((r) => setTimeout(r, 20))
  })
  const first = 'init1 before1 ran after1 destroy1'
  expect(await again(() => {})).toBe(first + ' init2 before2 ran after2 destroy2')
  expect(await again(clearTimeout)).toBe(first + ' init2 destroy2')
})
"#;

#[test]
fn node_timers_return_timeout_and_immediate_handles() {
    let p = Project::new("timer-handles-node");
    p.file("package.json", r#"{"name":"timer-handles-node"}"#);
    p.file("handles.test.js", NODE_FILE);
    for reuse in ["TURBO_NO_REUSE", "TURBO_REUSE_ISOLATE"] {
        let run = turbo_test(&p.dir, &["--reporter", "json"], &[(reuse, "1")]);
        assert_eq!(run.code, Some(0), "reuse={reuse}\n{}", run.all());
        assert_eq!(json_report(&run)["numPassedTests"], 12, "{}", run.all());
    }
}

#[test]
fn dom_environments_return_the_same_handles() {
    for environment in ["turbo-dom", "jsdom", "happy-dom"] {
        let p = Project::new("timer-handles-dom");
        p.file("package.json", r#"{"name":"timer-handles-dom"}"#);
        p.file(
            "vitest.config.js",
            &format!("export default {{test:{{environment:{environment:?}}}}};"),
        );
        p.file("ids.test.js", DOM_FILE);
        let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
        assert_eq!(run.code, Some(0), "{environment}: {}", run.all());
        assert_eq!(json_report(&run)["numPassedTests"], 2, "{}", run.all());
    }
}

#[test]
fn refresh_keeps_the_async_hooks_resource() {
    let p = Project::new("timer-handles-hooks");
    p.file("package.json", r#"{"name":"timer-handles-hooks"}"#);
    p.file("hooks.test.js", HOOKS_FILE);
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    assert_eq!(run.code, Some(0), "{}", run.all());
    assert_eq!(json_report(&run)["numPassedTests"], 3, "{}", run.all());
}

#[test]
fn a_timer_that_a_shared_package_keeps_works_in_the_next_file() {
    let p = Project::new("timer-handles-shared");
    p.file("package.json", r#"{"name":"timer-handles-shared"}"#);
    p.file(
        "node_modules/later/package.json",
        r#"{"name":"later","main":"index.js"}"#,
    );
    p.file(
        "node_modules/later/index.js",
        "let timer, waiting = []; exports.later = (run) => { waiting.push(run); if (timer) timer.refresh(); else timer = setTimeout(() => { for (const next of waiting.splice(0)) next(); }, 5); };",
    );
    for name in ["a", "b"] {
        p.file(
            &format!("{name}.test.js"),
            "import { test } from 'vitest'\nimport { later } from 'later'\ntest('runs', () => new Promise((resolve) => later(resolve)), 2000)\n",
        );
    }
    for reuse in ["TURBO_NO_REUSE", "TURBO_REUSE_ISOLATE"] {
        let run = turbo_test(
            &p.dir,
            &["--jobs", "1", "--reporter", "json"],
            &[(reuse, "1")],
        );
        assert_eq!(run.code, Some(0), "reuse={reuse}\n{}", run.all());
        assert_eq!(json_report(&run)["numPassedTests"], 2, "{}", run.all());
    }
}
