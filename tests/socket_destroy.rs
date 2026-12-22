//! `socket.write(data); socket.destroy()`: the data is sent, over net and on an upgraded socket.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn writes_before_destroy_reach_the_peer() {
    let source = include_str!("data/socket-destroy/destroy.test.cjs");
    modes::matches_node("socket-destroy", &[("destroy.test.cjs", source)], 3);
}
