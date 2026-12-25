//! What is ready runs before the loop looks at its sockets again, as in Node.
mod common;
mod modes;
use common::{json_report, turbo_test, Project};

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
    modes::matches_node("ready-sources", &[("sources.test.cjs", file)], 16);
}

#[test]
fn finished_work_keeps_its_async_context_and_tells_errors_first() {
    let file = include_str!("data/ready-work/finished.test.cjs");
    modes::matches_node("ready-finished", &[("finished.test.cjs", file)], 10);
}

#[test]
fn an_error_in_the_callback_of_finished_work_fails_its_test_in_a_jest_project() {
    let p = Project::new("ready-thrown");
    p.with_esbuild();
    p.file("package.json", r#"{"name":"ready-thrown"}"#);
    p.file(
        "jest.config.js",
        "module.exports = { testEnvironment: 'node' };\n",
    );
    p.file(
        "thrown.test.cjs",
        include_str!("data/ready-work/thrown.test.cjs"),
    );
    let r = turbo_test(&p.dir, &["--reporter", "json"], &[]);
    let report = json_report(&r);
    assert_eq!(report["numFailedTests"], 4, "{}", r.all());
    assert_eq!(report["numPassedTests"], 1, "{}", r.all());
}

#[test]
fn a_server_takes_one_connection_in_a_turn() {
    let file = include_str!("data/ready-work/accept.test.cjs");
    modes::matches_node("ready-accept", &[("accept.test.cjs", file)], 3);
}
