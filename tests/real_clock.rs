//! The clock of a test that compares it with the times of files and processes.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn the_clock_agrees_with_files_and_processes() {
    let source = include_str!("data/real-clock/clock.test.cjs");
    modes::matches_node("real-clock", &[("clock.test.cjs", source)], 4);
}
