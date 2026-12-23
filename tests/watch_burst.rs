//! `fs.watch` when many files change at once.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn a_watcher_keeps_a_burst() {
    let source = include_str!("data/watch-burst/burst.test.cjs");
    modes::matches_node("watch-burst", &[("burst.test.cjs", source)], 2);
}
