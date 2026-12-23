//! Timers do not go through what a test may replace.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn replaced_prototype_methods_leave_timers_alone() {
    let source = include_str!("data/timer-prototypes/prototypes.test.cjs");
    modes::matches_node("timer-prototypes", &[("prototypes.test.cjs", source)], 5);
}
