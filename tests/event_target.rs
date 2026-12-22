//! The listener rules of Event and EventTarget, and of what Node builds on them: AbortSignal,
//! MessagePort, performance and node:events. Node is the control on the same files, and every way
//! a project is loaded runs them. A DOM environment brings its own EventTarget.
#![cfg(unix)]
mod common;
use common::{json_report, node_passes, repo_root, turbo_test, Project};

const MODES: [&[(&str, &str)]; 3] = [
    &[],
    &[("TURBO_VITE_HOST", "1")],
    &[("TURBO_VITE_MODULES", "1")],
];

const ARGS: [&str; 5] = ["--jobs", "1", "--globals", "--reporter", "json"];

/// The fixture, with the repo's installed packages: the Vite host loads vitest from the project.
fn project(file: &str, source: &str) -> Project {
    let p = Project::new("event-target");
    p.file("package.json", r#"{"name":"event-target"}"#);
    p.file(file, source);
    std::os::unix::fs::symlink(repo_root().join("node_modules"), p.path("node_modules")).unwrap();
    p
}

fn passes(file: &str, source: &str, tests: u64) {
    for env in MODES {
        let p = project(file, source);
        let run = turbo_test(&p.dir, &ARGS, env);
        let report = json_report(&run);
        assert_eq!(report["numPassedTests"], tests, "{env:?} {}", run.all());
        assert_eq!(report["numFailedTests"], 0, "{env:?} {}", run.all());
    }
}

#[test]
fn events_and_their_targets_match_node() {
    let source = include_str!("data/event-target/target.test.cjs");
    node_passes(&project("target.test.cjs", source), "target.test.cjs");
    passes("target.test.cjs", source, 16);
}

#[test]
fn signals_ports_and_performance_match_node() {
    let source = include_str!("data/event-target/builtins.test.cjs");
    node_passes(&project("builtins.test.cjs", source), "builtins.test.cjs");
    passes("builtins.test.cjs", source, 11);
}

#[test]
fn a_dom_environment_has_its_own_targets() {
    let source = include_str!("data/event-target/dom.test.js");
    for environment in ["jsdom", "happy-dom"] {
        let source = format!("// @vitest-environment {environment}\n{source}");
        passes("dom.test.js", &source, 3);
    }
}
