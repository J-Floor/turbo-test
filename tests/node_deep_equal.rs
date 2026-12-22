//! Deep equality of node:assert and node:util on objects that hold more than their own keys, what
//! Node's modules do with a URL, and automocks of modules that export one. Node is the control on
//! the files that need no Vitest.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

fn passes(p: &Project, passed: u64) {
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], passed, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}

fn passes_as_in_node(name: &str, source: &str, passed: u64) {
    let p = Project::new(name);
    p.file("package.json", "{}");
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    let fixture = p.file("fixture.test.cjs", source);
    let node = std::process::Command::new("node")
        .arg("--test")
        .arg(fixture)
        .current_dir(&p.dir)
        .output()
        .unwrap();
    assert!(
        node.status.success(),
        "{}",
        String::from_utf8_lossy(&node.stdout)
    );
    passes(&p, passed);
}

#[test]
fn deep_equality_sees_what_an_object_holds() {
    let source = include_str!("data/node-deep-equal/equal.test.cjs");
    passes_as_in_node("node-deep-equal", source, 13);
}

#[test]
fn node_modules_treat_a_url_as_node_does() {
    let source = include_str!("data/node-deep-equal/url-users.test.cjs");
    passes_as_in_node("node-url-users", source, 5);
}

#[test]
fn an_automock_keeps_urls_dates_and_maps() {
    let p = Project::new("automock-keeps-urls");
    p.file("package.json", r#"{"type":"module"}"#);
    p.file("lib.js", include_str!("data/node-deep-equal/lib.js"));
    p.file(
        "automock.test.js",
        include_str!("data/node-deep-equal/automock.test.js"),
    );
    passes(&p, 2);
}
