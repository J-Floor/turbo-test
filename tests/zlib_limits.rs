#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

/// Node's `maxOutputLength` and `chunkSize` on node:zlib.
#[test]
fn zlib_output_limit_and_chunk_size_follow_node() {
    let p = Project::new("zlib-limits");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"zlib-limits"}"#);
    p.file("jest.config.js", "module.exports={testEnvironment:'node'};");
    p.file(
        "limits.test.cjs",
        include_str!("data/zlib-limits/limits.cjs"),
    );
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    let r = json_report(&run);
    assert_eq!(r["numPassedTests"], 3, "{}", run.all());
    assert_eq!(r["numFailedTests"], 0, "{}", run.all());
}
