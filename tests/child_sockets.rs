//! A child process that takes over a socket, or a pipe of another child, and sockets that start paused.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_child_takes_a_socket_over() {
    let file = include_str!("data/child-sockets/sockets.test.cjs");
    modes::matches_node("child-sockets", &[("sockets.test.cjs", file)], 10);
}
