//! `https.createServer` and the client's certificate options, with Node as the control.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn https_servers_behave_as_nodes() {
    let p = Project::new("https-server");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"https-server"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    let fixture = p.file(
        "server.test.cjs",
        include_str!("data/https-server/server.test.cjs"),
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
