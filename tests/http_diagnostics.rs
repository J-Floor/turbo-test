//! The channels of node:http in node:diagnostics_channel, with Node as the control.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn http_tells_the_channels_of_its_requests() {
    let source = include_str!("data/http-messages/diagnostics.test.cjs");
    modes::matches_node("http-diagnostics", &[("diagnostics.test.cjs", source)], 1);
}
