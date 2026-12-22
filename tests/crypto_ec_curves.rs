#![cfg(unix)]
mod common;
use common::{json_report, node_passes, turbo_test, Project};

/// node:crypto's and WebCrypto's EC keys, signatures and ECDH on the NIST curves, against what Node writes.
#[test]
fn ec_curves_interoperate_with_node() {
    for environment in ["node", "jsdom"] {
        let p = Project::new(&format!("crypto-ec-curves-{environment}"));
        p.with_esbuild();
        p.file("package.json", r#"{"name":"crypto-ec-curves"}"#);
        p.file(
            "jest.config.js",
            &format!("module.exports={{testEnvironment:'{environment}'}};"),
        );
        p.file(
            "node-keys.json",
            include_str!("data/crypto-ec-curves/node-keys.json"),
        );
        p.file(
            "curves.test.cjs",
            include_str!("data/crypto-ec-curves/curves.cjs"),
        );
        p.file(
            "ecdh.test.cjs",
            include_str!("data/crypto-ec-curves/ecdh.cjs"),
        );
        node_passes(&p, "curves.test.cjs");
        node_passes(&p, "ecdh.test.cjs");
        let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
        let r = json_report(&run);
        assert_eq!(r["numPassedTests"], 14, "{environment}: {}", run.all());
        assert_eq!(r["numFailedTests"], 0, "{environment}: {}", run.all());
    }
}
