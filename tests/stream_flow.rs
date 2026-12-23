//! The flowing states of a readable stream, compared with Node.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn listeners_and_iterators_share_a_stream_as_in_node() {
    let source = include_str!("data/stream-flow/flow.test.cjs");
    modes::matches_node("stream-flow", &[("flow.test.cjs", source)], 6);
}
