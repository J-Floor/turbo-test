//! The IPC channel of a child has the number of its place in `stdio`.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn the_ipc_channel_keeps_its_place_in_stdio() {
    let source = include_str!("data/child-ipc-place/place.test.cjs");
    modes::matches_node("child-ipc-place", &[("place.test.cjs", source)], 3);
}
