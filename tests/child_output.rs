//! The output of a child process: how much one read takes, and that every byte arrives.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn output_arrives_whole_and_in_large_parts() {
    let source = include_str!("data/child-output/output.test.cjs");
    modes::matches_node("child-output", &[("output.test.cjs", source)], 4);
}

#[test]
fn the_pipes_are_read_in_the_order_of_the_writes() {
    let source = include_str!("data/child-output/order.test.cjs");
    modes::matches_node("child-output-order", &[("order.test.cjs", source)], 7);
}
