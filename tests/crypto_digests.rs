#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

/// Every digest of `getHashes()` over every input type and output encoding.
#[test]
fn digests_and_keyed_hashes_follow_node_in_both_environments() {
    for environment in ["node", "jsdom"] {
        let p = Project::new(&format!("crypto-digests-{environment}"));
        p.with_esbuild();
        p.file("package.json", r#"{"name":"crypto-digests"}"#);
        p.file(
            "jest.config.js",
            &format!("module.exports={{testEnvironment:'{environment}'}};"),
        );
        p.file(
            "digests.test.cjs",
            include_str!("data/crypto-digests/digests.cjs"),
        );
        let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
        let r = json_report(&run);
        assert_eq!(r["numPassedTests"], 6, "{environment}: {}", run.all());
        assert_eq!(r["numFailedTests"], 0, "{environment}: {}", run.all());
    }
}
