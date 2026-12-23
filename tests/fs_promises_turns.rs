//! fs.promises settles from the event loop: a loop that awaits it does not stop the timers.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn file_operations_take_turns_with_the_event_loop() {
    let source = include_str!("data/fs-promises-turns/turns.test.cjs");
    modes::matches_node("fs-promises-turns", &[("turns.test.cjs", source)], 5);
}
