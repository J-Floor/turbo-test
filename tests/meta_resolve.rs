//! `import.meta.resolve` in every way a project is loaded. Expected values are Vitest's.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn import_meta_resolve_is_node_s() {
    let files = [
        (
            "resolve.test.mjs",
            include_str!("data/meta-resolve/resolve.test.mjs"),
        ),
        (
            "folder/module.js",
            "export const resolveHere = (path) => import.meta.resolve(path);",
        ),
        (
            "node_modules/dual-build/package.json",
            r#"{"exports":{"import":"./i.mjs","require":"./r.js"}}"#,
        ),
        ("node_modules/dual-build/i.mjs", ""),
        ("node_modules/dual-build/r.js", ""),
    ];
    for mode in modes::MODES {
        modes::passes_in(&modes::project("meta-resolve", &files), mode, 3);
    }
}
