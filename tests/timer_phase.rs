//! All timers that are due run before the event loop polls, as in Node.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn due_timers_run_in_one_phase() {
    let source = include_str!("data/timer-phase/phase.test.cjs");
    modes::matches_node("timer-phase", &[("phase.test.cjs", source)], 5);
}
