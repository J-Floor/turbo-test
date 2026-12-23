//! The JSON reporter keeps a file-level hook error and a timed-out test's message
//! (turbo-test#426). Oracle: vitest 4.1.12's JSON reporter (turbo-test's vitest target) on these
//! files, except a timeout's failureMessages entry: the registration stack headed by the timeout's
//! message, as vitest 5 writes it (vitest 4 left the internal `STACK_TRACE_ERROR` there). A file's
//! `message` is the first error of the file task (its top-level beforeAll / afterAll hooks), and a
//! nested suite's hook error stays on that suite (the file message is empty).
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

const TIMEOUT_HINT: &str = "If this is a long-running test, pass a timeout value as the last argument or configure it globally with \"testTimeout\".";
const HOOK_HINT: &str = "If this is a long-running hook, pass a timeout value as the last argument or configure it globally with \"hookTimeout\".";

fn file_result<'a>(report: &'a serde_json::Value, name: &str) -> &'a serde_json::Value {
    report["testResults"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"].as_str().unwrap().ends_with(name))
        .unwrap_or_else(|| panic!("no {name} in {report}"))
}

#[test]
fn json_reporter_keeps_timeout_text_and_file_hook_errors() {
    let p = Project::new("json-reporter-426");
    p.with_esbuild();
    p.file("package.json", r#"{"type":"module"}"#);
    p.file(
        "vitest.config.js",
        "export default { test: { environment: 'node' } };",
    );
    p.file(
        "t.test.js",
        r#"import { it, describe, afterAll, expect } from 'vitest';
it('times out', async () => { await new Promise(() => {}); }, 50);
it('ok', () => { expect(1).toBe(1); });
describe('s', () => {
  afterAll(() => { throw new Error('after all boom'); });
  it('inner ok', () => {});
});
"#,
    );
    p.file(
        "u.test.js",
        r#"import { it, afterAll } from 'vitest';
afterAll(() => { throw new Error('root after all boom'); });
it('only ok', () => {});
"#,
    );
    p.file(
        "w.test.js",
        r#"import { it, beforeAll, afterAll } from 'vitest';
beforeAll(() => { throw 'a thrown string'; });
afterAll(() => { throw new TypeError('second error'); });
it('skipped by the failed beforeAll', () => {});
"#,
    );
    p.file(
        "x.test.js",
        r#"import { it, beforeAll, describe } from 'vitest';
beforeAll(async () => { await new Promise(() => {}); }, 30);
describe('d', () => { it('never runs', () => {}); });
"#,
    );
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    let report = json_report(&run);
    let t = file_result(&report, "t.test.js");
    let timeout = t["assertionResults"][0]["failureMessages"][0]
        .as_str()
        .unwrap();
    let head = format!("Error: Test timed out in 50ms.\n{TIMEOUT_HINT}\n    at ");
    assert!(timeout.starts_with(&head), "{timeout}");
    assert_eq!(t["status"], "failed");
    assert_eq!(t["message"], "");
    let messages: Vec<(&str, &str)> = ["u.test.js", "w.test.js", "x.test.js"]
        .iter()
        .map(|n| {
            let r = file_result(&report, n);
            (
                r["status"].as_str().unwrap(),
                r["message"].as_str().unwrap(),
            )
        })
        .collect();
    let hook = format!("Hook timed out in 30ms.\n{HOOK_HINT}");
    assert_eq!(
        messages,
        vec![
            ("failed", "root after all boom"),
            ("failed", "a thrown string"),
            ("failed", hook.as_str()),
        ],
        "{}",
        run.all()
    );
    assert_eq!(report["numFailedTests"], 1, "{}", run.all());
    assert_eq!(report["numPendingTests"], 2, "{}", run.all());
}

#[test]
fn json_reporter_heads_a_timeout_with_its_message_in_a_jest_project() {
    let p = Project::new("json-reporter-426-jest");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"json-reporter-426-jest"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };",
    );
    p.file(
        "t.test.js",
        "it('times out', async () => { await new Promise(() => {}); }, 50);\n",
    );
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    let report = json_report(&run);
    let timeout = file_result(&report, "t.test.js")["assertionResults"][0]["failureMessages"][0]
        .as_str()
        .unwrap()
        .to_string();
    assert!(
        timeout.starts_with(&format!(
            "Error: Test timed out in 50ms.\n{TIMEOUT_HINT}\n    at "
        )),
        "{timeout}"
    );
}

/// The errors that carry a captured stack keep their own message in its header, also when it
/// holds `$&`, which a plain string replacement would expand to the internal placeholder.
#[test]
fn a_captured_stack_is_headed_by_the_errors_own_message() {
    let p = Project::new("json-reporter-captured-stack");
    p.with_esbuild();
    p.file("package.json", r#"{"type":"module"}"#);
    p.file(
        "s.test.js",
        r#"import { it, vi, expect } from 'vitest';
it('poll', async () => { await expect.poll(() => 'a', { timeout: 20 }).toBe('$&'); });
it('waitFor', async () => { await vi.waitFor(() => new Promise(() => {}), { timeout: 20 }); });
it('soft then timeout', async () => { expect.soft(1).toBe(2); await new Promise(() => {}); }, 30);
"#,
    );
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    let report = json_report(&run);
    let heads: Vec<&str> = file_result(&report, "s.test.js")["assertionResults"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|a| a["failureMessages"].as_array().unwrap())
        .map(|m| m.as_str().unwrap())
        .map(|m| m.lines().next().unwrap())
        .collect();
    assert_eq!(
        heads,
        vec![
            "Error: expected 'a' to be '$&' // Object.is equality",
            "Error: Timed out in waitFor!",
            "AssertionError: expected 1 to be 2 // Object.is equality",
            "Error: Test timed out in 30ms.",
        ]
    );
}
