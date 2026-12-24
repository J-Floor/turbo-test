//! The public names of Node's built-in modules, of their classes and of the globals, against the
//! Node that runs the test. `data/node-names/missing.txt` holds the names that are not there, with
//! the reason: a name that goes missing fails the test, and one that came has to leave the list.
#![cfg(unix)]
mod common;
mod modes;
use common::{turbo_test, Project};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::process::Command;

type Names = BTreeSet<String>;
/// Object, e.g. `node:util` or `node:net.Socket.prototype` -> names it has or lacks.
type Objects = BTreeMap<String, Names>;

/// The names of an object that is listed; a string stands for the object it names.
fn names_of(objects: &Value, name: &str) -> Option<Names> {
    let mut entry = objects.get(name)?;
    while let Value::String(first) = entry {
        entry = &objects[first];
    }
    let names = entry.as_array().unwrap().iter();
    Some(names.map(|n| n.as_str().unwrap().to_string()).collect())
}

/// What `ours` lacks. An object that is not there at all lacks `*`, unless the name that leads to
/// it is missing too.
fn missing(node: &Value, ours: &Value) -> Objects {
    let mut found = Objects::new();
    for (object, names) in node.as_object().unwrap() {
        if names.is_string() {
            continue; // compared under its first name
        }
        let wanted = names_of(node, object).unwrap();
        let lacking = match names_of(ours, object) {
            Some(have) => wanted.difference(&have).cloned().collect(),
            None if leads_nowhere(ours, object) => Names::new(),
            None => Names::from(["*".to_string()]),
        };
        if !lacking.is_empty() {
            found.insert(object.clone(), lacking);
        }
    }
    found
}

fn leads_nowhere(ours: &Value, object: &str) -> bool {
    let path = object.trim_end_matches(".prototype");
    let (parent, name) = path.rsplit_once('.').unwrap_or(("globalThis", path));
    !names_of(ours, parent).is_some_and(|names| names.contains(name))
}

/// `object: name name`, with a line for each reason: `# ...`.
fn listed() -> Objects {
    let mut list = Objects::new();
    let text = include_str!("data/node-names/missing.txt");
    for line in text
        .lines()
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
    {
        let (object, names) = line.split_once(": ").expect(line);
        let entry = list.entry(object.to_string()).or_default();
        entry.extend(names.split(' ').map(str::to_string));
    }
    list
}

fn without(all: &Objects, known: &Objects) -> Vec<String> {
    let none = Names::new();
    let left = all.iter().map(|(object, names)| {
        let known = known.get(object).unwrap_or(&none);
        (object, names.difference(known).cloned().collect::<Vec<_>>())
    });
    left.filter(|(_, names)| !names.is_empty())
        .map(|(object, names)| format!("{object}: {}", names.join(" ")))
        .collect()
}

fn read(p: &Project) -> Value {
    serde_json::from_str(&std::fs::read_to_string(p.path("names.json")).unwrap()).unwrap()
}

fn node(p: &Project, args: &[&str]) -> String {
    let output = Command::new("node").args(args).current_dir(&p.dir).output();
    let output = output.expect("Node is required as the control");
    assert!(output.status.success(), "Node: {output:?}");
    String::from_utf8(output.stdout).unwrap()
}

#[test]
fn the_names_node_24_has_are_there_or_in_the_list() {
    let p = Project::new("node-names");
    if !node(&p, &["--version"]).starts_with("v24.") {
        return; // the names of another version are others
    }
    p.file("package.json", r#"{"name":"node-names"}"#);
    p.file("names.test.cjs", include_str!("data/node-names/names.cjs"));
    node(&p, &["names.test.cjs"]);
    let control = read(&p);
    std::fs::remove_file(p.path("names.json")).unwrap();
    let args = ["--jobs", "1", "--globals", "--node-features", "24"];
    let run = turbo_test(&p.dir, &args, &[]);
    assert_eq!(run.code, Some(0), "{}", run.all());

    let (missing, listed) = (missing(&control, &read(&p)), listed());
    let new = without(&missing, &listed);
    assert!(new.is_empty(), "missing names:\n{}", new.join("\n"));
    let closed = without(&listed, &missing);
    assert!(
        closed.is_empty(),
        "take off the list:\n{}",
        closed.join("\n")
    );
}

macro_rules! matches_node {
    ($($test:ident: $source:expr, $tests:literal;)*) => {$(
        #[test]
        fn $test() {
            modes::matches_node("node-names", &[("names.test.cjs", $source)], $tests);
        }
    )*};
}

matches_node! {
    the_names_of_util: include_str!("data/node-names/util.test.cjs"), 7;
    the_names_of_assert_events_and_async_hooks: include_str!("data/node-names/assert.test.cjs"), 5;
    the_names_of_process_readline_module_and_url: include_str!("data/node-names/process.test.cjs"), 8;
    the_state_of_streams_and_compose: include_str!("data/node-names/streams.test.cjs"), 9;
    the_entries_and_histograms_of_performance: include_str!("data/node-names/performance.test.cjs"), 4;
    the_parts_of_crypto: include_str!("data/node-names/crypto.test.cjs"), 12;
    the_web_classes_and_the_addresses_of_net: include_str!("data/node-names/web.test.cjs"), 6;
    the_options_of_inspect: include_str!("data/node-names/inspect.test.cjs"), 10;
    url_patterns: include_str!("data/node-names/url-pattern.test.cjs"), 5;
    broadcast_channels_http2_and_web_assembly: include_str!("data/node-names/channels.test.cjs"), 6;
    the_serializers_and_the_heap_of_v8: include_str!("data/node-names/v8.test.cjs"), 5;
    locks_datagrams_and_names_of_addresses: include_str!("data/node-names/locks.test.cjs"), 4;
}

/// The window has a URL of its own.
#[test]
fn a_blob_url_of_a_dom_environment_is_found() {
    let p = Project::new("node-names-blob-url");
    p.file("package.json", r#"{"type":"module"}"#);
    let source = "// @vitest-environment jsdom\n\
        import { expect, test } from 'vitest';\n\
        import { resolveObjectURL } from 'node:buffer';\n\
        test('a blob', async () => {\n\
          const url = URL.createObjectURL(new Blob(['made up'], { type: 'text/plain' }));\n\
          expect(url).toMatch(/^blob:/);\n\
          expect(await resolveObjectURL(url).text()).toBe('made up');\n\
          URL.revokeObjectURL(url);\n\
          expect(resolveObjectURL(url)).toBe(undefined);\n\
        });\n";
    p.file("blob.test.js", source);
    let run = turbo_test(&p.dir, &[], &[]);
    assert_eq!(run.code, Some(0), "{}", run.all());
}

#[test]
fn sockets_servers_and_what_listeners_reject() {
    let files = [
        ("net.test.cjs", include_str!("data/node-names/net.test.cjs")),
        (
            "certificate.json",
            include_str!("data/node-small-names/certificate.json"),
        ),
    ];
    modes::matches_node("node-names", &files, 7);
}
