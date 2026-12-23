//! Pending promises and ticks run between the pieces of a request's body.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_request_is_complete_when_node_says_so() {
    let source = include_str!("data/http-turns/turns.test.cjs");
    modes::matches_node("http-turns", &[("turns.test.cjs", source)], 9);
}
