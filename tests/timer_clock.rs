//! Timers beside work that takes real time, with Node as the control.
#![cfg(unix)]

mod common;
mod modes;

#[test]
fn work_counts_for_the_timers_already_set() {
    let source = include_str!("data/timer-clock/clock.test.cjs");
    modes::matches_node("timer-clock", &[("clock.test.cjs", source)], 7);
}
