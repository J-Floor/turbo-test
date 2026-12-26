//! The options of tests and describes: a test merges its describes' options, its call's chain
//! (`it.skip`) and its own, and has one mode of them. Every expectation was observed with
//! vitest 5.1.2 on the same files (`--reporter json`).
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};
use serde_json::Value;

/// The JSON report of a project with the test file `tests`.
fn report(name: &str, tests: &str, flags: &[&str]) -> Value {
    let p = Project::new(name);
    p.file("a.test.ts", tests);
    let args = [&["--reporter", "json"], flags].concat();
    json_report(&turbo_test(&p.dir, &args, &[]))
}

/// `(fullName, status)` of the tests of a report.
fn outcomes(report: &Value) -> Vec<(&str, &str)> {
    let tests = report["testResults"][0]["assertionResults"].as_array();
    tests
        .unwrap()
        .iter()
        .map(|t| {
            (
                t["fullName"].as_str().unwrap(),
                t["status"].as_str().unwrap(),
            )
        })
        .collect()
}

#[test]
fn a_test_has_one_mode_from_its_merged_options() {
    let tests = "import { describe, it } from 'vitest'
const fail = () => { throw new Error('ran') }
it('skip', { skip: true }, fail)
it('todo', { todo: true }, fail)
it('fails', { fails: true }, fail)
it('skip and todo', { skip: true, todo: true }, fail)
it.skip('chain skip, own false', { skip: false }, () => {})
it.fails('chain fails, own false', { fails: false }, () => {})
it('undefined is not set', { skip: undefined }, () => {})
describe('skipped', { skip: true }, () => { it('bare', fail); it('own false', { skip: false }, fail) })
describe('failing', { fails: true }, () => { it('bare', fail) })
describe('later', { todo: true }, () => { it('bare', fail) })
";
    assert_eq!(
        outcomes(&report("options-one-mode", tests, &[])),
        [
            ("skip", "skipped"),
            ("todo", "todo"),
            ("fails", "passed"),
            ("skip and todo", "skipped"),
            ("chain skip, own false", "passed"),
            ("chain fails, own false", "passed"),
            ("undefined is not set", "passed"),
            ("skipped bare", "skipped"),
            ("skipped own false", "skipped"),
            ("failing bare", "passed"),
            ("later bare", "todo"),
        ]
    );
}

#[test]
fn only_beats_skip_and_todo() {
    let tests = "import { describe, it } from 'vitest'
it('plain', () => {})
it('own only', { only: true }, () => {})
it.skip('chain skip', { only: true }, () => {})
it.todo('todo', { only: true })
it.only('own only false', { only: false }, () => {})
describe('suite', { only: true }, () => { it('inner', () => {}) })
";
    let report = report("options-only-first", tests, &[]);
    assert_eq!(
        outcomes(&report),
        [
            ("plain", "skipped"),
            ("own only", "passed"),
            ("chain skip", "passed"),
            ("todo", "failed"),
            ("own only false", "skipped"),
            ("suite inner", "passed"),
        ]
    );
    let todo = &report["testResults"][0]["assertionResults"][3];
    let message = todo["failureMessages"][0].as_str().unwrap();
    assert!(
        message.starts_with("Error: Test function is not found. Did you add it using `setFn`?"),
        "{message}"
    );
}

#[test]
fn a_timeout_applies_to_every_kind_of_test() {
    let tests = "import { describe, it } from 'vitest'
const sleep = () => new Promise((r) => setTimeout(r, 300))
const extended = it.extend({ page: 1 })
extended('extended', { timeout: 50 }, async ({ page }) => { await sleep() })
extended.fails('extended fails', { timeout: 50 }, async ({ page }) => { await sleep() })
extended.todo('extended todo', { timeout: 50 })
it.fails('fails', { timeout: 50 }, sleep)
it.runIf(true)('runIf', { timeout: 50 }, sleep)
describe('suite', { timeout: 50 }, () => {
  it('inherits', sleep)
  it('own', { timeout: 5000 }, sleep)
  describe('nested', () => { it('inherits', sleep) })
})
function body() { it('test', sleep) }
describe('number', body, 50)
describe.each([1])('each %i', body, 50)
describe.for([1])('for %i', body, 50)
";
    assert_eq!(
        outcomes(&report("options-timeouts", tests, &[])),
        [
            ("extended", "failed"),
            ("extended fails", "passed"),
            ("extended todo", "todo"),
            ("fails", "passed"),
            ("runIf", "failed"),
            ("suite inherits", "failed"),
            ("suite own", "passed"),
            ("suite nested inherits", "failed"),
            ("number test", "failed"),
            ("each 1 test", "failed"),
            ("for 1 test", "failed"),
        ]
    );
}

#[test]
fn a_describes_retry_reaches_its_tests_and_0_beats_the_runs() {
    let tests = "import { describe, it } from 'vitest'
const flaky = (n) => { let runs = 0; return () => { if (runs++ < n) throw new Error('again') } }
it('default', flaky(1))
it('own', { retry: 0 }, flaky(1))
describe('suite', { retry: 0 }, () => { it('inherits', flaky(1)); it('own', { retry: 1 }, flaky(1)) })
describe('twice', { retry: 2 }, () => { it('inherits', flaky(2)) })
";
    assert_eq!(
        outcomes(&report("options-retry", tests, &["--retry=1"])),
        [
            ("default", "passed"),
            ("own", "failed"),
            ("suite inherits", "failed"),
            ("suite own", "passed"),
            ("twice inherits", "passed"),
        ]
    );
}

#[test]
fn a_test_without_a_function_is_a_todo_and_a_skipped_one_stays_skipped() {
    let tests = "import { describe, it } from 'vitest'
it('no function')
it.each([1])('each %i')
it.for([1])('for %i', { timeout: 5 })
it.skip.each([1])('skip each %i')
it.skipIf(false).each([1])('if each %i')
it.extend({}).for([1])('extended for %i')
describe('option', { todo: true }, () => {
  it.skip('skip', () => {})
  it('run', () => {})
  describe('nested', () => { it.skip('skip', () => {}) })
})
describe.todo('chain', () => {
  it.skip('skip', () => {})
  it('run', () => {})
  it.todo('todo')
})
";
    assert_eq!(
        outcomes(&report("options-no-function", tests, &[])),
        [
            ("no function", "todo"),
            ("each 1", "todo"),
            ("for 1", "todo"),
            ("skip each 1", "skipped"),
            ("if each 1", "todo"),
            ("extended for 1", "todo"),
            ("option skip", "skipped"),
            ("option run", "todo"),
            ("option nested skip", "skipped"),
            ("chain skip", "skipped"),
            ("chain run", "todo"),
            ("chain todo", "todo"),
        ]
    );
}

#[test]
fn run_if_and_skip_if_chain_into_each_and_for() {
    let tests = "import { describe, it, test } from 'vitest'
test.runIf(true).each([[1, 2], [3, 4]])('run each %i %i', (a, b) => {})
test.skipIf(true).each([1])('skip each %i', () => {})
it.skipIf(false).each([{ a: 'x' }])('plain each $a', () => {})
it.runIf(true).for([[1, 2]])('run for %i', ([a, b]) => {})
it.runIf(false).for([1])('not run for %i', () => {})
describe.skipIf(false).for([1])('suite for %i', () => { it('inner', () => {}) })
describe.runIf(false).for([1])('skipped suite for %i', () => { it('inner', () => {}) })
";
    assert_eq!(
        outcomes(&report("options-conditional", tests, &[])),
        [
            ("run each 1 2", "passed"),
            ("run each 3 4", "passed"),
            ("skip each 1", "skipped"),
            ("plain each x", "passed"),
            ("run for 1", "passed"),
            ("not run for 1", "skipped"),
            ("suite for 1 inner", "passed"),
            ("skipped suite for 1 inner", "skipped"),
        ]
    );
}

#[test]
fn meta_merges_from_the_describes_to_the_test() {
    let tests = "import { describe, expect, it } from 'vitest'
it('none', () => {})
describe('outer', { meta: { b: 'outer', c: 'outer' } }, () => {
  describe('inner', { meta: { c: 'inner' } }, () => {
    it('all', { meta: { own: true } }, ({ task }) => {
      expect({ ...task.suite.meta }).toEqual({ b: 'outer', c: 'inner' })
      task.meta.late = 'set by the test'
    })
    it.skip('skipped', () => {})
  })
})
";
    let report = report("options-meta", tests, &[]);
    let tests = report["testResults"][0]["assertionResults"].as_array();
    let meta: Vec<&Value> = tests.unwrap().iter().map(|t| &t["meta"]).collect();
    assert_eq!(
        meta,
        [
            &serde_json::json!({}),
            &serde_json::json!({ "b": "outer", "c": "inner", "own": true, "late": "set by the test" }),
            &serde_json::json!({ "b": "outer", "c": "inner" }),
        ]
    );
    assert_eq!(report["numPassedTests"], 2);
}
