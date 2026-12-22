//! crypto.X509Certificate: its names, facts and checks, against what Node says of the same
//! certificates.
#![cfg(unix)]
mod common;
use common::{json_report, node_passes, turbo_test, Project};

#[test]
fn certificates_read_and_check_as_in_node() {
    for environment in ["node", "jsdom"] {
        let p = Project::new(&format!("x509-certificate-{environment}"));
        p.with_esbuild();
        p.file("package.json", r#"{"name":"x509-certificate"}"#);
        p.file(
            "jest.config.js",
            &format!("module.exports={{testEnvironment:'{environment}'}};"),
        );
        p.file(
            "certificates.json",
            include_str!("data/x509/certificates.json"),
        );
        p.file("x509.test.cjs", include_str!("data/x509/x509.cjs"));
        node_passes(&p, "x509.test.cjs");
        let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
        let r = json_report(&run);
        assert_eq!(r["numPassedTests"], 8, "{environment}: {}", run.all());
        assert_eq!(r["numFailedTests"], 0, "{environment}: {}", run.all());
    }
}
