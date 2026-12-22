//! Buffer.concat follows `totalLength` and validates its arguments as Node 22 (turbo-test#453's
//! baseline). The data file also passes under `node --test`.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn buffer_concat_follows_total_length() {
    let p = Project::new("buffer-concat-length");
    p.file("package.json", "{}");
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    p.file(
        "concat.test.cjs",
        include_str!("data/buffer-concat/concat.cjs"),
    );
    let run = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 3, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}
