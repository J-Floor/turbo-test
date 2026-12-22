//! A development server whose one certificate is self-signed with CA:TRUE, and clients that do and
//! do not name it in `ca`, with Node as the control on the same file.
#![cfg(unix)]
mod common;
use common::{json_report, node_passes, turbo_test, Project};

#[test]
fn a_named_ca_certificate_serves_and_every_other_check_stays() {
    let p = Project::new("tls-ca-server");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"tls-ca-server"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    p.file(
        "certificates.json",
        include_str!("data/tls-ca-server/certificates.json"),
    );
    p.file(
        "server.test.cjs",
        include_str!("data/tls-ca-server/server.cjs"),
    );
    node_passes(&p, "server.test.cjs");
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let r = json_report(&run);
    assert_eq!(r["numPassedTests"], 3, "{}", run.all());
    assert_eq!(r["numFailedTests"], 0, "{}", run.all());
}
