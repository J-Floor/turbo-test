//! `readable.read()` without a size: before Node 26 a paused stream gives all it has buffered, from
//! Node 26 on its first chunk (`--node-features`).
mod common;
use common::{json_report, turbo_test, Project};

fn read_gives(features: &str, read: &str) {
    let p = Project::new(&format!("readable-read-{read}"));
    p.file("package.json", r#"{"name":"readable-read"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    p.file(
        "read.test.cjs",
        include_str!("data/readable-read-all/read.test.cjs"),
    );
    let args = ["--reporter", "json", "--node-features", features];
    let run = turbo_test(&p.dir, &args, &[("READ", read)]);
    assert_eq!(json_report(&run)["numPassedTests"], 6, "{}", run.all());
}

#[test]
fn a_paused_stream_gives_all_before_node_26() {
    read_gives("22", "all");
    read_gives("24", "all");
}

#[test]
fn a_paused_stream_gives_one_chunk_from_node_26() {
    read_gives("26", "first");
}
