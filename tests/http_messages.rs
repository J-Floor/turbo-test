//! Repeated headers, headersDistinct, trailers, 1xx responses and clients that go away, with Node as
//! the control on the same file.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn http_messages_match_node() {
    let p = Project::new("http-messages");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"http-messages"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    let fixture = p.file(
        "messages.test.cjs",
        include_str!("data/http-messages/messages.test.cjs"),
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
