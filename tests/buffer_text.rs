//! Text to bytes and back in Buffer, TextEncoder, TextDecoder, StringDecoder, btoa and atob:
//! broken UTF-8, half surrogate pairs, odd lengths, offsets and writes without enough room.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn text_conversions_match_node() {
    let source = include_str!("data/buffer-text/text.test.cjs");
    modes::matches_node("buffer-text", &[("text.test.cjs", source)], 10);
}
