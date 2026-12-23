//! The padding option of RSA signatures.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn signatures_take_the_padding_as_node_does() {
    let source = include_str!("data/rsa-padding/padding.test.cjs");
    modes::matches_node("rsa-padding", &[("padding.test.cjs", source)], 2);
}
