//! The options net.connect and listen take from HTTP client packages, and performance's resource
//! timing, with Node as the control on the same file.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn connect_options_and_resource_timing_match_node() {
    let p = Project::new("tcp-connect-options");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"tcp-connect-options"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    let fixture = p.file(
        "options.test.cjs",
        include_str!("data/tcp-connect-options/options.test.cjs"),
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
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 11, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}
