//! Async crypto calls give the event loop its turn, as in Node.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn async_crypto_results_come_from_the_event_loop() {
    let source = include_str!("data/crypto-turns/turns.test.cjs");
    modes::matches_node("crypto-turns", &[("turns.test.cjs", source)], 6);
}

/// A hash that is still running when its file ends is its file's: an error after it counts there,
/// and the next file in the same isolate has its own.
#[test]
fn a_hash_left_running_ends_with_its_file() {
    let p = common::Project::new("crypto-left");
    p.file("package.json", r#"{"type":"module"}"#);
    p.file("a.test.js", include_str!("data/crypto-left/a.test.js"));
    p.file("b.test.js", include_str!("data/crypto-left/b.test.js"));
    let args = ["--no-isolate", "--jobs", "1"];
    let run = common::turbo_test(&p.dir, &args, &[]);
    assert_eq!(run.code, Some(0), "{}", run.all());

    let p = common::Project::new("crypto-left-error");
    p.file("package.json", r#"{"type":"module"}"#);
    p.file(
        "error.test.js",
        include_str!("data/crypto-left/error.test.js"),
    );
    for call in ["digest", "key", "pbkdf2"] {
        let run = common::turbo_test(&p.dir, &["--jobs", "1"], &[("LATE", call)]);
        assert!(
            run.code != Some(0) && run.all().contains("plum"),
            "{call}\n{}",
            run.all()
        );
    }
}
