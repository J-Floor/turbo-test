//! `server.listen(otherServer)` and the limits of a server, with Node as the control.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_server_takes_over_the_socket_of_another() {
    let source = include_str!("data/listen-handle/listen.test.cjs");
    modes::matches_node("listen-handle", &[("listen.test.cjs", source)], 4);
}

#[test]
fn a_server_has_a_limit_and_tells_of_lost_connections() {
    let source = include_str!("data/listen-handle/limits.test.cjs");
    modes::matches_node("listen-limits", &[("limits.test.cjs", source)], 3);
}

#[cfg(target_os = "linux")]
#[test]
fn a_server_listens_on_an_abstract_name() {
    let source = include_str!("data/listen-handle/abstract.test.cjs");
    modes::matches_node("listen-abstract", &[("abstract.test.cjs", source)], 3);
}
