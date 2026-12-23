//! Text with half a surrogate pair reaches native code as in Node.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn half_a_surrogate_pair_is_replaced() {
    let source = include_str!("data/half-characters/half.test.cjs");
    modes::matches_node("half-characters", &[("half.test.cjs", source)], 2);
}
