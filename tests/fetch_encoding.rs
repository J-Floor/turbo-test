//! The content codings of fetch, with Node as the control on the same file.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};
use std::process::Command;

#[test]
fn fetch_decodes_response_bodies_like_nodes() {
    let p = Project::new("fetch-encoding");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"fetch-encoding"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    p.file(
        "encoding.test.cjs",
        include_str!("data/fetch-encoding/encoding.test.cjs"),
    );
    let node = Command::new("node")
        .args(["--test", "encoding.test.cjs"])
        .current_dir(&p.dir)
        .output()
        .unwrap();
    assert!(
        node.status.success(),
        "{}",
        String::from_utf8_lossy(&node.stdout)
    );
    let run = turbo_test(
        &p.dir,
        &[
            "--jobs",
            "1",
            "--node-features",
            "24",
            "--reporter",
            "json",
            "--testTimeout",
            "30000",
        ],
        &[],
    );
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 17, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}
