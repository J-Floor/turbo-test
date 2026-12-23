//! What a paused socket hears and keeps, compared with Node.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_paused_socket_hears_its_peer_as_in_node() {
    let source = include_str!("data/paused-socket/paused.test.cjs");
    modes::matches_node("paused-socket", &[("paused.test.cjs", source)], 3);
}
