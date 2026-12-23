//! argv0, env, stdio, maxBuffer and the errors of a start.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn options_and_errors_match_node() {
    let source = include_str!("data/child-options/options.test.cjs");
    modes::matches_node("child-options", &[("options.test.cjs", source)], 5);
}
