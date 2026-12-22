//! A process that a child left in the background outlives the child.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn background_processes_outlive_their_shell() {
    let source = include_str!("data/child-leftovers/leftovers.test.cjs");
    modes::matches_node("child-leftovers", &[("leftovers.test.cjs", source)], 2);
}
