use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

fn project() -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let next = NEXT.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("tt-module-ids-{}-{next}", std::process::id()));
    let package = dir.join("node_modules/kit");
    std::fs::create_dir_all(&package).unwrap();
    let write = |file: PathBuf, text: &str| std::fs::write(file, text).unwrap();
    write(dir.join("m.js"), "export const a = 1;");
    write(package.join("package.json"), r#"{"name":"kit"}"#);
    write(package.join("esm.mjs"), "export const a = 1;");
    write(package.join("old.cjs"), "exports.a = 1;");
    crate::canon::canonicalize(&dir).unwrap()
}

fn id(spec: &str, file: &Path, dir: &Path) -> Option<String> {
    script_id(spec, file, dir).map(|id| {
        let folder = file.parent().unwrap();
        id.strip_prefix(folder).unwrap().display().to_string()
    })
}

#[test]
fn an_app_module_has_an_id_for_each_query() {
    let dir = project();
    let file = dir.join("m.js");
    for (spec, expected) in [
        ("./m.js?b", "m.js?b"),
        ("./m?b", "m.js?b"),
        ("./m.js?z=1&y=2", "m.js?z=1&y=2"),
        ("./m.js?q#h", "m.js?q#h"),
        ("./m.js#h", "m.js#h"),
        ("./m.js?a/b", "m.js?a%2Fb"),
        // what Vite removes
        ("./m.js?t=1234567890123", "m.js"),
        ("./m.js?t=1234567890123&x", "m.js?x"),
        ("./m.js?x&t=1234567890123", "m.js?x"),
        ("./m.js?t=123456789012", "m.js?t=123456789012"),
        ("./m.js?t=123456789012x", "m.js?t=123456789012x"),
        ("./m.js?import", "m.js"),
        ("./m.js?", "m.js"),
        ("./m.js?b?__tt_ns", "m.js?b"),
    ] {
        assert_eq!(id(spec, &file, &dir).as_deref(), Some(expected), "{spec}");
    }
    let queried = script_id("./m.js?a/b", &file, &dir).unwrap();
    assert_eq!(&*file_of(&queried), file);
    assert_eq!(node_url(&queried), None);
    assert!(!is_node_module(&queried));
}

#[test]
fn other_requests_have_no_id_of_their_own() {
    let dir = project();
    let file = dir.join("m.js");
    for spec in [
        "./m.js",
        "#m",
        "./m.js?raw",
        "./m.js?url",
        "./m.js?__tt_star",
    ] {
        assert_eq!(id(spec, &file, &dir), None, "{spec}");
    }
    assert_eq!(id("./a.svg?react", &file, &dir), None);
    assert_eq!(id("./a.json?x", &dir.join("a.json"), &dir), None);
    assert_eq!(id("./a#b.js", &dir.join("a#b.js"), &dir), None);
    assert_eq!(&*file_of(&file), file);
}

#[test]
fn a_package_follows_node() {
    let dir = project();
    let package = dir.join("node_modules/kit");
    let file = package.join("esm.mjs");
    let own = script_id("./esm.mjs?t=1234567890123", &file, &package).unwrap();
    let url = node_url(&own).unwrap();
    assert!(url.starts_with("file:///"), "{url}");
    assert!(url.ends_with("/kit/esm.mjs?t=1234567890123"), "{url}");
    // (it stays a part of the package)
    assert!(!is_node_module(&own));
    // an app module imports it through Vite, which removes the timestamp
    let spec = "kit/esm.mjs?t=1234567890123";
    assert_eq!(id(spec, &file, &dir).as_deref(), Some("esm.mjs"));
    let spaced = script_id("kit/esm.mjs?a b", &file, &dir).unwrap();
    assert!(node_url(&spaced).unwrap().ends_with("?a%20b"));
    let common = package.join("old.cjs");
    assert_eq!(
        id("./old.cjs?a", &common, &package).as_deref(),
        Some("old.cjs")
    );
}

#[test]
fn node_has_an_instance_of_its_own_of_an_app_file() {
    let dir = project();
    std::fs::write(dir.join("m.mjs"), "export const a = 1;").unwrap();
    let file = dir.join("m.mjs");
    let package = dir.join("node_modules/kit");
    let url = url_of(&file, "").unwrap();
    assert_eq!(script_id("../../m.mjs", &file, &package), None);
    let own = id_of_url(&url, None);
    assert_ne!(own, file);
    assert_eq!(&*file_of(&own), file);
    assert_eq!(node_url(&own), Some(url));
    assert!(is_node_instance(&own));
    assert_eq!(script_id("../../m.mjs", &file, &package), Some(own));
    assert_eq!(script_id("./m.mjs", &file, &dir), None);
}
