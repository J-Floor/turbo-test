//! `performance.now()` and `process.hrtime()` in parts of a millisecond, with Node as the control.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn clocks_tell_parts_of_a_millisecond() {
    let source = include_str!("data/precise-clock/clock.test.cjs");
    modes::matches_node("precise-clock", &[("clock.test.cjs", source)], 6);
}
