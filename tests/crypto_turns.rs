//! Async crypto calls give the event loop its turn, as in Node.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn async_crypto_results_come_from_the_event_loop() {
    let source = include_str!("data/crypto-turns/turns.test.cjs");
    modes::matches_node("crypto-turns", &[("turns.test.cjs", source)], 4);
}
