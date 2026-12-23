//! With `isolate: false` the files of a worker share a window, and a setup file runs once: what it
//! has defined there is there for every file. Neither jsdom nor happy-dom has a `Worker`.
#![cfg(unix)]
mod common;
mod modes;

fn shares_its_window(environment: &str, isolate: bool) {
    let config = format!(
        "export default {{ test: {{ environment: '{environment}', isolate: {isolate}, setupFiles: ['./setup.js'] }} }};\n"
    );
    let test = include_str!("data/kept-window/file.test.js");
    let files = [
        ("package.json", r#"{"name":"kept-window","type":"module"}"#),
        ("vitest.config.mjs", &config),
        ("setup.js", include_str!("data/kept-window/setup.js")),
        ("a.test.js", test),
        ("b.test.js", test),
        ("c.test.js", test),
    ];
    // the config is read by the Vite host
    for env in &modes::MODES[1..] {
        modes::passes_in(&modes::project("kept-window", &files), env, 3);
    }
}

#[test]
fn a_kept_window_keeps_what_a_setup_file_defines() {
    for environment in ["jsdom", "happy-dom"] {
        shares_its_window(environment, false);
    }
}

#[test]
fn an_isolated_file_runs_its_setup_file() {
    for environment in ["jsdom", "happy-dom"] {
        shares_its_window(environment, true);
    }
}
