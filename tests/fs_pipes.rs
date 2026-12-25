//! Async file calls that wait for the other end of a pipe leave the event loop free, as in Node.
mod common;
mod modes;
use common::{json_report, turbo_test};

#[test]
fn the_loop_goes_on_while_a_call_waits_for_the_other_end() {
    let file = include_str!("data/fs-pipes/pipes.test.cjs");
    modes::matches_node("fs-pipes", &[("pipes.test.cjs", file)], 30);
}

#[test]
fn a_callback_can_run_the_loop_itself() {
    let files = [
        (
            "nested.test.js",
            include_str!("data/fs-pipes/nested.test.js"),
        ),
        (
            "slow.mjs",
            "await new Promise((resolve) => { setTimeout(resolve, 30); });\nexport default 'slow';\n",
        ),
        (
            "original.cjs",
            "module.exports = { default: 'original' };\n",
        ),
    ];
    for env in modes::MODES {
        let p = modes::project("fs-pipes-nested", &files);
        let run = turbo_test(&p.dir, &["--jobs", "1"], env);
        let clean = run.code == Some(0) && !run.all().contains("Unhandled");
        assert!(clean && run.all().contains("2 passed"), "{}", run.all());
    }
}

#[test]
fn a_call_that_still_waits_ends_with_its_file() {
    let file = include_str!("data/fs-pipes/left.test.cjs");
    let files = [("one.test.cjs", file), ("two.test.cjs", file)];
    for isolation in ["--isolate", "--no-isolate"] {
        for env in modes::MODES {
            let p = modes::project("fs-pipes-left", &files);
            let args = ["--jobs", "1", "--globals", "--reporter", "json", isolation];
            let run = turbo_test(&p.dir, &args, env);
            let report = json_report(&run);
            let told = std::fs::read_to_string(p.path("told.txt")).unwrap_or_default();
            assert_eq!(report["numPassedTests"], 2, "{env:?} {told} {}", run.all());
        }
    }
}
