//! node:dgram and os.networkInterfaces, with Node as the control on the same file.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};
use serde_json::Value;
use std::path::Path;

fn interfaces(path: &Path) -> Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

#[test]
fn datagram_sockets_and_interfaces_match_node() {
    let p = Project::new("dgram");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"dgram"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    let fixture = p.file("dgram.test.cjs", include_str!("data/dgram/dgram.test.cjs"));
    let (by_node, by_turbo) = (p.dir.join("node.json"), p.dir.join("turbo.json"));
    let node = std::process::Command::new("node")
        .arg("--test")
        .arg(fixture)
        .env("INTERFACES_OUT", &by_node)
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
        &["--jobs", "1", "--reporter", "json"],
        &[("INTERFACES_OUT", by_turbo.to_str().unwrap())],
    );
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 21, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
    assert_eq!(interfaces(&by_turbo), interfaces(&by_node));
}
