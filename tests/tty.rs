//! node:tty over real terminals.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn terminals_read_write_and_change_mode() {
    let source = include_str!("data/tty/tty.test.cjs");
    modes::matches_node("tty", &[("tty.test.cjs", source)], 5);
}
