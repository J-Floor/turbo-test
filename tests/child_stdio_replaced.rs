//! A test may put a stream of its own in a child's stdio array.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn a_replaced_child_pipe_keeps_its_data() {
    let source = include_str!("data/child-stdio-replaced/stdio.test.cjs");
    modes::matches_node("child-stdio-replaced", &[("stdio.test.cjs", source)], 2);
}
