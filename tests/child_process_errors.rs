//! The errors of failed child processes have Node's texts and fields.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_failed_child_process_is_reported_as_in_node() {
    let source = include_str!("data/child-errors/child-errors.test.cjs");
    modes::matches_node("child-errors", &[("child-errors.test.cjs", source)], 8);
}
