//! A timer that was cleared stays so, by its handle or by its id.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn cleared_timers_match_node() {
    let source = include_str!("data/timer-clear/clear.test.cjs");
    modes::matches_node("timer-clear", &[("clear.test.cjs", source)], 4);
}
