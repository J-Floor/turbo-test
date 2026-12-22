#![cfg(unix)]
mod common;
use common::{json_report, node_passes, turbo_test, Project};

/// WebCrypto Ed25519 / X25519 and the KeyObject shape key libraries test for, in a DOM file
/// too, where the backend loads on first use.
#[test]
fn webcrypto_curve25519_follows_node_in_both_environments() {
    for environment in ["node", "jsdom"] {
        let p = Project::new(&format!("webcrypto-curve25519-{environment}"));
        p.with_esbuild();
        p.file("package.json", r#"{"name":"webcrypto-curve25519"}"#);
        p.file(
            "jest.config.js",
            &format!("module.exports={{testEnvironment:'{environment}'}};"),
        );
        p.file(
            "webcrypto.test.cjs",
            include_str!("data/crypto-curve25519/webcrypto.cjs"),
        );
        node_passes(&p, "webcrypto.test.cjs");
        let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
        let r = json_report(&run);
        assert_eq!(r["numPassedTests"], 9, "{environment}: {}", run.all());
        assert_eq!(r["numFailedTests"], 0, "{environment}: {}", run.all());
    }
}
