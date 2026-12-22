//! Exchanges that once left a connection or a promise open, with Node as the control.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn every_exchange_ends_so_that_close_finishes() {
    let p = Project::new("http-server-close");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"http-server-close"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    let fixture = p.file(
        "close.test.cjs",
        include_str!("data/http-close/close.test.cjs"),
    );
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
    for features in ["22", "24"] {
        let run = turbo_test(
            &p.dir,
            &["--reporter", "json", "--node-features", features],
            &[],
        );
        let report = json_report(&run);
        assert_eq!(report["numPassedTests"], 13, "{}", run.all());
        assert_eq!(report["numFailedTests"], 0, "{}", run.all());
    }
}
