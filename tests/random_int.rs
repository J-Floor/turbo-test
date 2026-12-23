//! crypto.randomInt: its range, its callback and its errors.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn random_integers_are_nodes() {
    let source = include_str!("data/random-int/random-int.test.cjs");
    modes::matches_node("random-int", &[("random-int.test.cjs", source)], 1);
}
