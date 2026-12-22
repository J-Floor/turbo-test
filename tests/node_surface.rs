//! Named exports of Node's built-ins that the runtime lacked: stream.duplexPair and the stream
//! predicates, http header validation, module.isBuiltin, util's type checks and other small names,
//! and the modules that did not exist. All are in Node 22 (turbo-test#453's baseline); the cases
//! outside `unsupported.js` also pass under Node 22 with Vitest.
#![cfg(unix)]
mod common;
use common::{json_report, repo_root, turbo_test, Project};

fn run_cases(name: &str, source: &str, passed: u64) {
    let p = Project::new(name);
    p.file("package.json", r#"{"type":"module"}"#);
    p.file("surface.test.js", source);
    passes(&p, passed, &[]);
}

fn passes(p: &Project, passed: u64, env: &[(&str, &str)]) {
    let run = turbo_test(&p.dir, &["--reporter", "json"], env);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], passed, "{env:?}\n{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{env:?}\n{}", run.all());
}

#[test]
fn builtin_imports_under_the_vite_host_and_module_runner() {
    for variable in ["TURBO_VITE_HOST", "TURBO_VITE_MODULES"] {
        let p = Project::new(&format!("surface-runner-{}", variable.to_lowercase()));
        p.file("package.json", r#"{"type":"module"}"#);
        p.file(
            "surface.test.js",
            include_str!("data/node-surface/module-runner.js"),
        );
        // the Vite host loads vitest from the project
        std::fs::create_dir_all(p.path("node_modules")).unwrap();
        for entry in std::fs::read_dir(repo_root().join("node_modules")).unwrap() {
            let entry = entry.unwrap();
            let link = p.path("node_modules").join(entry.file_name());
            if !link.exists() {
                std::os::unix::fs::symlink(entry.path(), link).unwrap();
            }
        }
        passes(&p, 2, &[(variable, "1")]);
    }
}

#[test]
fn stream_duplex_pair_and_predicates() {
    run_cases(
        "surface-streams",
        include_str!("data/node-surface/streams.js"),
        4,
    );
}

#[test]
fn util_events_module_url_and_buffer_names() {
    run_cases("surface-util", include_str!("data/node-surface/util.js"), 9);
}

#[test]
fn backend_names_and_missing_modules() {
    run_cases(
        "surface-backend",
        include_str!("data/node-surface/backend.js"),
        3,
    );
}

#[test]
fn unsupported_names_import_and_throw_when_used() {
    run_cases(
        "surface-unsupported",
        include_str!("data/node-surface/unsupported.js"),
        2,
    );
}

#[test]
fn legacy_url_and_the_names_callers_check() {
    run_cases(
        "surface-callers",
        include_str!("data/node-surface/callers.js"),
        4,
    );
}

#[test]
fn process_zlib_crypto_and_the_small_names() {
    run_cases("surface-more", include_str!("data/node-surface/more.js"), 2);
}

#[test]
fn process_names_without_an_implementation_stay_off_the_global() {
    run_cases(
        "surface-more-unsupported",
        include_str!("data/node-surface/more-unsupported.js"),
        1,
    );
}
