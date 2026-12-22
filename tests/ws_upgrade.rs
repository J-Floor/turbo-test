//! Upgraded connections over http and https, with Node as the control on the same file, and what
//! a WebSocket's own listener throws.
#![cfg(unix)]
mod common;
use common::{json_report, repo_root, turbo_test, Project};

/// A node project with the repo's `ws` package.
fn project(name: &str) -> Project {
    let p = Project::new(name);
    p.with_esbuild();
    p.file("package.json", r#"{"name":"ws-upgrade"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    std::fs::create_dir_all(p.path("node_modules")).unwrap();
    std::os::unix::fs::symlink(
        repo_root().join("node_modules/ws"),
        p.path("node_modules/ws"),
    )
    .unwrap();
    p
}

#[test]
fn upgraded_connections_behave_as_nodes() {
    let p = project("ws-upgrade");
    let fixture = p.file(
        "upgrade.test.cjs",
        include_str!("data/ws-upgrade/upgrade.test.cjs"),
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
    assert_eq!(report["numPassedTests"], 5, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}

#[test]
fn a_failing_expect_in_onmessage_fails_the_run() {
    let p = project("ws-onmessage");
    p.file(
        "onmessage.test.cjs",
        r#"const http = require('node:http');
const { WebSocketServer } = require('ws');
test('the message arrives', async () => {
  const server = http.createServer();
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (peer) => peer.send('sent'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = new WebSocket('ws://127.0.0.1:' + server.address().port);
  await new Promise((resolve) => {
    client.onmessage = (event) => { setTimeout(resolve, 20); expect(event.data).toBe('expected in onmessage'); };
  });
  client.close();
  sockets.close();
  server.closeAllConnections();
});
"#,
    );
    let run = turbo_test(&p.dir, &["--jobs", "1"], &[]);
    assert_eq!(run.code, Some(1), "{}", run.all());
    assert!(run.all().contains("expected in onmessage"), "{}", run.all());
}
