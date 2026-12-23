//! process.env keeps strings, as in Node.
#![cfg(unix)]
mod common;
mod modes;
use common::{json_report, turbo_test, Project};

#[test]
fn writes_become_strings_as_in_node() {
    let source = include_str!("data/process-env/env.test.cjs");
    modes::matches_node("process-env", &[("env.test.cjs", source)], 9);
}

#[test]
fn stubs_and_import_meta_env_write_strings() {
    let source = include_str!("data/process-env/stub.test.mjs");
    for env in modes::MODES {
        let project = modes::project("process-env-stub", &[("stub.test.mjs", source)]);
        modes::passes_in(&project, env, 2);
    }
}

/// jest-util's createProcessEnv copies the environment into an ordinary object.
#[test]
fn a_jest_test_gets_an_ordinary_object() {
    let p = Project::new("process-env-jest");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"process-env-jest"}"#);
    p.file("jest.config.js", "module.exports = {};\n");
    p.file(
        "a.test.js",
        "test('a number', () => { process.env.X = 5; expect(process.env.X).toBe(5); });\n",
    );
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    assert_eq!(json_report(&run)["numPassedTests"], 1, "{}", run.all());
}
