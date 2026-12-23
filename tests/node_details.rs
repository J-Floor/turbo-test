//! Timers, jobs, child processes and package errors where a runner easily differs from Node.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn details_match_node() {
    let files = [
        (
            "node-details.test.cjs",
            include_str!("data/node-details.test.cjs"),
        ),
        (
            "node_modules/small/package.json",
            r#"{"name":"small","exports":"./other.js"}"#,
        ),
        (
            "inner/node_modules/only/package.json",
            r#"{"name":"only","exports":"./index.js"}"#,
        ),
        ("node_modules/small/other.js", "exports.kind = 'other';"),
        ("node_modules/small/hidden.js", "exports.kind = 'hidden';"),
        (
            "node_modules/wrong/package.json",
            r#"{"name":"wrong","exports":"index.js"}"#,
        ),
        ("node_modules/wrong/index.js", ""),
    ];
    modes::matches_node("node-details", &files, 6);
}
