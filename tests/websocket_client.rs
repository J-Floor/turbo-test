//! The global WebSocket client, with Node as the control on the same file.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn global_websocket_behaves_as_nodes() {
    let p = Project::new("websocket-client");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"websocket-client"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    let fixture = p.file(
        "client.test.cjs",
        include_str!("data/websocket/client.test.cjs"),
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
    // The client is Node's in a DOM environment too, whose page has event classes of its own.
    for (features, environment) in [("22", "node"), ("26", "node"), ("24", "jsdom")] {
        let args = [
            "--reporter",
            "json",
            "--node-features",
            features,
            "--environment",
            environment,
        ];
        let run = turbo_test(&p.dir, &args, &[]);
        let report = json_report(&run);
        assert_eq!(report["numPassedTests"], 6, "{environment} {}", run.all());
        assert_eq!(report["numFailedTests"], 0, "{environment} {}", run.all());
    }
}
