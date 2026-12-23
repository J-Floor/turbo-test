//! `server.listen(otherServer)` takes over an open socket, with Node as the control.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_server_takes_over_the_socket_of_another() {
    let source = include_str!("data/listen-handle/listen.test.cjs");
    modes::matches_node("listen-handle", &[("listen.test.cjs", source)], 3);
}
