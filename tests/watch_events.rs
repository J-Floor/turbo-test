//! `fs.watch` on Linux reports what Node reports, and as soon.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn the_events_of_a_watcher_match_node() {
    let source = include_str!("data/watch-events/events.test.cjs");
    modes::matches_node("watch-events", &[("events.test.cjs", source)], 10);
}
