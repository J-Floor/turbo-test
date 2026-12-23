//! `atob` and `btoa`, with Node as the control.
#![cfg(unix)]

mod common;
mod modes;

#[test]
fn base64_globals_match_node() {
    let source = include_str!("data/base64/base64.test.cjs");
    modes::matches_node("base64-globals", &[("base64.test.cjs", source)], 4);
}
