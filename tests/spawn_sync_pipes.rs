//! spawnSync with pipes beyond stderr, with Node as the control.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn spawn_sync_collects_the_pipes_beyond_stderr() {
    let source = include_str!("data/child-stdio/sync-pipes.test.cjs");
    modes::matches_node("spawn-sync-pipes", &[("sync-pipes.test.cjs", source)], 3);
}
