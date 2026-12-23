//! A server answers a request whose body it stopped reading, with Node as the control.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_request_that_is_left_early_can_be_answered() {
    let source = include_str!("data/http-messages/letgo.test.cjs");
    modes::matches_node("http-let-go", &[("letgo.test.cjs", source)], 3);
}
