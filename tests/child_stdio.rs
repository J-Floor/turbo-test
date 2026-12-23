//! A child's descriptors beyond stderr, kill signals, AbortSignal and fs.constants, with Node as
//! the control on the same file.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn child_stdio_signals_and_open_flags_match_node() {
    let p = Project::new("child-stdio");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"child-stdio"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    let fixture = p.file(
        "stdio.test.cjs",
        include_str!("data/child-stdio/stdio.test.cjs"),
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
    // (the system's crash reporter takes a second or more for each SIGABRT, one after the other)
    let args = [
        "--jobs",
        "1",
        "--reporter",
        "json",
        "--testTimeout",
        "30000",
    ];
    let run = turbo_test(&p.dir, &args, &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 21, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}
