//! A timer a test sets waits its whole delay while a server is open, however long the work before
//! the test took. The fixture passes under Vitest.
#![cfg(unix)]

mod common;
use common::{json_report, turbo_test, Project};

#[test]
fn a_timer_of_the_next_test_is_not_charged_for_the_last_ones_work() {
    let p = Project::new("test-start-clock");
    p.file("package.json", r#"{"name":"clock","type":"module"}"#);
    p.file(
        "clock.test.ts",
        include_str!("data/test-start-clock/clock.test.ts"),
    );
    let run = turbo_test(&p.dir, &["--jobs", "1", "--reporter", "json"], &[]);
    assert_eq!(json_report(&run)["numPassedTests"], 3, "{}", run.all());
}
