//! The event loop waits once for all of its handles and the next timer.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn open_handles_do_not_hold_each_other_back() {
    let source = include_str!("data/io-wait/wait.test.cjs");
    modes::matches_node("io-wait", &[("wait.test.cjs", source)], 4);
}
