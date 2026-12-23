//! `import()` of modules with a top-level await at or below them. The files under
//! `data/tla-imports` pass in Vitest.
mod common;
mod modes;

#[test]
fn an_import_waits_for_a_top_level_await_with_the_runners_own_modules() {
    let data = common::repo_root().join("tests/data/tla-imports");
    let read = |entry: std::io::Result<std::fs::DirEntry>| {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        (name, std::fs::read_to_string(path).unwrap())
    };
    let files: Vec<_> = std::fs::read_dir(data).unwrap().map(read).collect();
    let files: Vec<_> = files
        .iter()
        .map(|(n, s)| (n.as_str(), s.as_str()))
        .collect();
    for env in modes::MODES {
        modes::passes_in(&modes::project("tla-imports", &files), env, 15);
    }
}
