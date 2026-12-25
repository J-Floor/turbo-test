//! What the calls of node:fs take as data, flags, encodings and lengths.
mod common;
mod modes;

#[test]
fn arguments_are_those_of_node() {
    let file = include_str!("data/fs-arguments/arguments.test.cjs");
    modes::matches_node("fs-arguments", &[("arguments.test.cjs", file)], 21);
}
