//! What is ready runs before the loop looks at its sockets again, as in Node.
mod common;
mod modes;

#[test]
fn it_comes_before_the_reply_that_follows_it() {
    let file = include_str!("data/ready-work/ready.test.cjs");
    modes::matches_node("ready-work", &[("ready.test.cjs", file)], 7);
}

#[test]
fn a_wait_counts_once() {
    let file = include_str!("data/ready-work/clock.test.cjs");
    modes::matches_node("ready-clock", &[("clock.test.cjs", file)], 1);
}

#[test]
fn it_comes_before_the_sockets_after_other_events_too() {
    let file = include_str!("data/ready-work/sources.test.cjs");
    modes::matches_node("ready-sources", &[("sources.test.cjs", file)], 12);
}
