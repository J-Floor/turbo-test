//! The open handles process.getActiveResourcesInfo names.
#![cfg(target_os = "linux")]
mod common;
mod modes;

#[test]
fn open_handles_are_named() {
    let source = include_str!("data/active-resources/handles.test.cjs");
    modes::matches_node("open-handles", &[("handles.test.cjs", source)], 2);
}
