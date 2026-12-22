//! `new net.Socket({ fd })` over a pipe.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_socket_takes_over_a_descriptor() {
    let source = include_str!("data/socket-fd/fd.test.cjs");
    modes::matches_node("socket-fd", &[("fd.test.cjs", source)], 4);
}
