//! node:os about the real machine and user.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn os_describes_this_machine() {
    let source = include_str!("data/node-os-facts/os.test.cjs");
    modes::matches_node("os-facts", &[("os.test.cjs", source)], 4);
}
