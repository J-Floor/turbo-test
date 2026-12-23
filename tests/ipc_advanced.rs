//! `fork` with V8's message format, and the channel object.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn a_forked_child_exchanges_cloned_values() {
    let files = [
        (
            "ipc.test.cjs",
            include_str!("data/ipc-advanced/ipc.test.cjs"),
        ),
        ("child.cjs", include_str!("data/ipc-advanced/child.cjs")),
        ("views.cjs", include_str!("data/ipc-advanced/views.cjs")),
    ];
    modes::matches_node("ipc-advanced", &files, 5);
}
