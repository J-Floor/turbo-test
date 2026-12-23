//! A test that keeps the event loop turning for long.
mod common;

#[test]
fn a_test_takes_millions_of_turns() {
    let p = common::Project::new("loop-turns");
    p.file(
        "turns.test.cjs",
        include_str!("data/loop-turns/turns.test.cjs"),
    );
    common::node_passes(&p, "turns.test.cjs");
    let args = ["--globals", "--testTimeout", "120000", "--reporter", "json"];
    let run = common::turbo_test(&p.dir, &args, &[]);
    assert_eq!(
        common::json_report(&run)["numPassedTests"],
        1,
        "{}",
        run.all()
    );
}
