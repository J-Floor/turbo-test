//! scrypt, HKDF, RSA, HMAC, KeyObject and CryptoKey together, and jose over them: they come from
//! separate pieces of the runtime that have to agree.
#![cfg(unix)]
mod common;
use common::{json_report, repo_root, turbo_test, Project};

#[test]
fn the_crypto_surfaces_agree_and_carry_jose_in_both_environments() {
    for environment in ["node", "jsdom"] {
        let p = Project::new(&format!("crypto-merge-{environment}"));
        p.with_esbuild();
        p.file("package.json", r#"{"type":"module"}"#);
        p.file(
            "vitest.config.mjs",
            &format!("export default {{ test: {{ environment: '{environment}' }} }};\n"),
        );
        p.file(
            "crypto.test.js",
            include_str!("data/crypto-merge/crypto.test.js"),
        );
        std::fs::create_dir_all(p.path("node_modules")).unwrap();
        std::os::unix::fs::symlink(
            repo_root().join("node_modules/jose"),
            p.path("node_modules/jose"),
        )
        .unwrap();
        let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
        let report = json_report(&run);
        assert_eq!(report["numPassedTests"], 7, "{environment}: {}", run.all());
        assert_eq!(report["numFailedTests"], 0, "{environment}: {}", run.all());
    }
}
