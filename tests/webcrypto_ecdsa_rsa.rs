#![cfg(unix)]
mod common;
use common::{json_report, node_passes, turbo_test, Project};

/// WebCrypto ECDSA and RSA against keys, signatures and ciphertexts written by Node.
#[test]
fn webcrypto_ecdsa_and_rsa_interoperate_with_node() {
    for environment in ["node", "jsdom"] {
        let p = Project::new(&format!("webcrypto-ecdsa-rsa-{environment}"));
        p.with_esbuild();
        p.file("package.json", r#"{"name":"webcrypto-ecdsa-rsa"}"#);
        p.file(
            "jest.config.js",
            &format!("module.exports={{testEnvironment:'{environment}'}};"),
        );
        p.file(
            "node-keys.json",
            include_str!("data/crypto-ecdsa-rsa/node-keys.json"),
        );
        p.file(
            "vectors.json",
            include_str!("data/crypto-ecdsa-rsa/vectors.json"),
        );
        p.file(
            "rsa-4104.json",
            include_str!("data/crypto-ecdsa-rsa/rsa-4104.json"),
        );
        p.file(
            "webcrypto.test.cjs",
            include_str!("data/crypto-ecdsa-rsa/webcrypto.cjs"),
        );
        node_passes(&p, "webcrypto.test.cjs");
        let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
        let r = json_report(&run);
        assert_eq!(r["numPassedTests"], 15, "{environment}: {}", run.all());
        assert_eq!(r["numFailedTests"], 0, "{environment}: {}", run.all());
    }
}
