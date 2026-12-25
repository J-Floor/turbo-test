//! What a test can put its own in the place of, on Node's modules and on `process`.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn builtins_can_be_replaced_as_in_node() {
    let file = include_str!("data/overwritable/overwritable.test.cjs");
    modes::matches_node("overwritable", &[("overwritable.test.cjs", file)], 14);
}
