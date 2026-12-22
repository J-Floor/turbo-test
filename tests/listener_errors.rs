//! What an event listener or DOM callback throws is reported as an uncaught exception and fails
//! the run, as Vitest does, instead of being dropped.
#![cfg(unix)]
mod common;
use common::{turbo_test, Project};

fn run(name: &str, source: &str) -> (bool, String) {
    let p = Project::new(name);
    p.file("package.json", r#"{"type":"module"}"#);
    p.file("case.test.js", source);
    let run = turbo_test(&p.dir, &[], &[]);
    (run.code == Some(0), run.all())
}

fn assert_reported(name: &str, source: &str, labels: &[&str]) {
    let (passed, output) = run(name, source);
    assert!(!passed, "{output}");
    for label in labels {
        assert!(
            output.contains(&format!("reported: {label}")),
            "{label}: {output}"
        );
    }
}

#[test]
fn node_listeners_report_what_they_throw() {
    let labels = [
        "function listener",
        "object listener",
        "onabort",
        "abort listener",
        "child exit",
        "socket data",
    ];
    assert_reported(
        "listener-node",
        include_str!("data/listener-errors/node.js"),
        &labels,
    );
}

#[test]
fn dom_callbacks_report_what_they_throw() {
    let labels = [
        "element listener",
        "posted message",
        "microtask",
        "mutation observer",
        "abort listener",
    ];
    assert_reported(
        "listener-jsdom",
        include_str!("data/listener-errors/jsdom.js"),
        &labels,
    );
}

#[test]
fn errors_a_test_handles_do_not_fail_the_run() {
    let (passed, output) = run(
        "listener-expected",
        include_str!("data/listener-errors/expected.js"),
    );
    assert!(passed, "{output}");
}

#[test]
fn happy_dom_reports_them_whatever_the_test_listens_to() {
    let labels = ["listener beside an error listener", "file reader"];
    assert_reported(
        "listener-happy",
        include_str!("data/listener-errors/happy-dom.js"),
        &labels,
    );
}

#[test]
fn websocket_listeners_report_what_they_throw() {
    assert_reported(
        "listener-ws-dom",
        include_str!("data/listener-errors/websocket.js"),
        &["websocket message"],
    );
    assert_reported(
        "listener-ws-node",
        include_str!("data/listener-errors/websocket-node.js"),
        &["websocket node message"],
    );
}
