//! stream.duplexPair when one side is destroyed, with Node as the control.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn the_other_side_learns_of_a_destroyed_one() {
    let source = include_str!("data/duplex-pair/pair.test.cjs");
    modes::matches_node("duplex-pair", &[("pair.test.cjs", source)], 2);
}
