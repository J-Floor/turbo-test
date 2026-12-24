//! `exec` and `execFile` stop a child at `maxBuffer` and `timeout`, also when it started others.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_child_past_its_limits_ends_the_call() {
    let source = include_str!("data/child-exec/limits.test.cjs");
    modes::matches_node("child-exec-limits", &[("limits.test.cjs", source)], 12);
}
