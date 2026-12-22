#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

/// node:zlib's Zstd API (Node 22.15) under the baseline and the Node 24 feature set.
#[test]
fn zstd_follows_node_with_and_without_newer_features() {
    for features in ["22", "24"] {
        let p = Project::new(&format!("zstd-{features}"));
        p.with_esbuild();
        p.file("package.json", r#"{"name":"zstd"}"#);
        p.file("jest.config.js", "module.exports={testEnvironment:'node'};");
        p.file("zstd.test.cjs", include_str!("data/zstd/zstd.cjs"));
        let run = turbo_test(
            &p.dir,
            &[
                "--jobs",
                "1",
                "--reporter",
                "json",
                "--node-features",
                features,
            ],
            &[],
        );
        let r = json_report(&run);
        assert_eq!(r["numPassedTests"], 7, "{features}: {}", run.all());
        assert_eq!(r["numFailedTests"], 0, "{features}: {}", run.all());
    }
}
