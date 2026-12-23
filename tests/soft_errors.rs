//! Each failure of `expect.soft` is an error of its own in every report, as in Vitest 5.1.2.
#![cfg(unix)]
mod common;
mod modes;
use common::json_report;
use serde_json::Value;

const SOURCE: &str = include_str!("data/soft-errors/soft.test.mjs");
/// `[name, status, [[message, line:column], ...]]` of each test, from Vitest's JSON report.
const EXPECTED: &str = include_str!("data/soft-errors/vitest-5.1.2.json");
const FILE: &str = "soft.test.mjs:";

/// The message of an entry of `failureMessages`, and where its first frame in the test file is.
fn shown(entry: &Value) -> Value {
    let text = entry.as_str().unwrap();
    let message = text.split("\n    at ").next().unwrap();
    let place = text.split(FILE).nth(1).map(|rest| {
        let end = |c: char| !c.is_ascii_digit() && c != ':';
        rest.split(end).next().unwrap()
    });
    serde_json::json!([message, place])
}

#[test]
fn the_json_report_has_every_failure() {
    let expected: Vec<Value> = serde_json::from_str(EXPECTED).unwrap();
    for env in modes::MODES {
        let p = modes::project("soft-errors", &[("soft.test.mjs", SOURCE)]);
        let args = ["--jobs", "1", "--reporter", "json"];
        let run = common::turbo_test(&p.dir, &args, env);
        let report = json_report(&run);
        let tests = report["testResults"][0]["assertionResults"].as_array();
        let tests = tests.unwrap_or_else(|| panic!("{env:?} {}", run.all()));
        assert_eq!(tests.len(), expected.len(), "{env:?} {}", run.all());
        for (test, expected) in tests.iter().zip(&expected) {
            let failures = test["failureMessages"].as_array().unwrap();
            let failures: Vec<Value> = failures.iter().map(shown).collect();
            let actual = serde_json::json!([test["fullName"], test["status"], failures]);
            assert_eq!(&actual, expected, "{env:?}");
        }
    }
}
