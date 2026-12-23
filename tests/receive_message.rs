//! `worker_threads.receiveMessageOnPort` within one thread.
#![cfg(unix)]
mod common;
mod modes;

const OPEN: (&str, &str) = ("open.mjs", include_str!("data/worker-life/open.mjs"));

#[test]
fn messages_are_taken_from_a_port_as_in_node() {
    let source = include_str!("data/receive-message/receive.test.mjs");
    modes::matches_node("receive-message", &[("receive.test.mjs", source), OPEN], 6);
}

#[test]
fn a_turn_delivers_and_a_close_stops_what_it_does_in_node() {
    let source = include_str!("data/receive-message/turns.test.mjs");
    modes::matches_node("port-turns", &[("turns.test.mjs", source), OPEN], 8);
}
