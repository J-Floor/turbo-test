//! The `jos-test-run/1` run unit (J-OS E↔F interface): `TURBO_JOS_RUN=<dir>` makes the runner
//! write the run binding, test identities and outcomes, the exact code V8 compiled for every app
//! module (with its source map and wrapper), raw V8 precise coverage per test file, and a
//! completion marker. Coverage is collected without turbo-test's own coverage mode, so the
//! transforms and the isolation of a run are the same with and without it.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const SCHEMA: &str = "jos-test-run/2";

fn hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The run unit directory, when the run writes one.
pub fn dir() -> Option<&'static Path> {
    static DIR: OnceLock<Option<PathBuf>> = OnceLock::new();
    DIR.get_or_init(|| std::env::var_os("TURBO_JOS_RUN").map(PathBuf::from))
        .as_deref()
}

pub fn enabled() -> bool {
    dir().is_some()
}

fn repo_root() -> PathBuf {
    std::env::var_os("TURBO_JOS_REPO_ROOT")
        .map(PathBuf::from)
        .or_else(|| {
            // the checkout: the nearest ancestor of the project root holding `.git`
            let root = crate::resolved_config::active().map(|r| r.root.clone())?;
            root.ancestors()
                .find(|d| d.join(".git").exists())
                .map(Path::to_path_buf)
        })
        .unwrap_or_default()
}

fn rel(path: &Path) -> String {
    let root = repo_root();
    path.strip_prefix(&root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

pub(crate) struct Source {
    path: String,
    transformed_sha256: String,
}

pub(crate) struct SavedScripts(HashMap<i32, Source>);

static SOURCES: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();
static EVENTS: OnceLock<Mutex<Vec<Value>>> = OnceLock::new();
thread_local! {
    /// script id → source, for this worker's current isolate.
    static SCRIPTS: std::cell::RefCell<HashMap<i32, Source>> = std::cell::RefCell::new(HashMap::new());
}

fn sources() -> &'static Mutex<HashMap<String, Value>> {
    SOURCES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn events() -> &'static Mutex<Vec<Value>> {
    EVENTS.get_or_init(|| Mutex::new(Vec::new()))
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn inline_map(code: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    let marker = "//# sourceMappingURL=data:application/json";
    let pos = code.rfind(marker)?;
    let data = code[pos + marker.len()..].lines().next()?;
    let (_, encoded) = data.split_once(";base64,")?;
    base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .ok()
}

fn write_file(path: &Path, bytes: &[u8]) {
    if path.exists() {
        return;
    }
    let tmp = path.with_extension(format!("tmp{}", std::process::id()));
    std::fs::write(&tmp, bytes)
        .and_then(|()| std::fs::rename(&tmp, path))
        .unwrap_or_else(|e| panic!("turbo-test: cannot write {}: {e}", path.display()));
}

/// A module V8 compiled: `compiled` is the exact script text, `open`/`close` the wrapper around
/// the transformed code (empty for unwrapped scripts).
pub fn record_script(abs: &Path, script_id: i32, compiled: &str, open: &str, close: &str) {
    record_script_mapped(abs, script_id, compiled, open, close, None);
}

/// [`record_script`] with the source map coverage reads for the module (`None`: the code's own
/// inline map, if any).
pub fn record_script_mapped(
    abs: &Path,
    script_id: i32,
    compiled: &str,
    open: &str,
    close: &str,
    map: Option<&[u8]>,
) {
    let Some(dir) = dir() else { return };
    let root = repo_root();
    if !root.as_os_str().is_empty() && !abs.starts_with(&root) {
        return;
    }
    if abs.to_string_lossy().contains('?') || !abs.is_file() {
        return;
    }
    let code = &compiled[open.len()..compiled.len() - close.len()];
    let transformed_sha256 = hex(code.as_bytes());
    let path = rel(abs);
    SCRIPTS.with(|s| {
        s.borrow_mut().insert(
            script_id,
            Source {
                path: path.clone(),
                transformed_sha256: transformed_sha256.clone(),
            },
        )
    });
    let key = format!("{path}\0{transformed_sha256}");
    let mut sources = sources().lock().unwrap();
    if sources.contains_key(&key) {
        return;
    }
    let original = std::fs::read(abs).unwrap_or_default();
    write_file(
        &dir.join(format!("sources/{transformed_sha256}.js")),
        code.as_bytes(),
    );
    let map_sha256 = map
        .map(<[u8]>::to_vec)
        .or_else(|| inline_map(code))
        .map(|map| {
            let sha = hex(&map);
            write_file(&dir.join(format!("sources/{sha}.map")), &map);
            sha
        });
    sources.insert(
        key,
        json!({
            "t": "source",
            "path": path,
            "sha256": hex(&original),
            "transformed_sha256": transformed_sha256,
            "map_sha256": map_sha256,
            "wrapper": {
                "prefix_utf16": utf16_len(open),
                "prefix_lines": open.matches('\n').count(),
                "suffix_utf16": utf16_len(close),
            },
            "kind": "module",
        }),
    );
}

/// Forget this worker's script ids (its isolate is gone).
pub fn reset_scripts() {
    SCRIPTS.with(|s| s.borrow_mut().clear());
}

/// Swap out this worker's script map while a fresh retry runs in another isolate.
pub(crate) fn take_scripts() -> SavedScripts {
    SavedScripts(SCRIPTS.with(|s| std::mem::take(&mut *s.borrow_mut())))
}

pub(crate) fn restore_scripts(saved: SavedScripts) {
    SCRIPTS.with(|s| *s.borrow_mut() = saved.0);
}

static COVERAGE_SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Raw `Profiler.takePreciseCoverage` result for one test file: keep the app scripts this
/// worker compiled, with their path and transformed hash.
pub fn record_coverage(file: &Path, json_text: &str) {
    let Some(dir) = dir() else { return };
    let parsed: Value = serde_json::from_str(json_text).unwrap_or(Value::Null);
    let result = parsed["result"]["result"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let scripts: Vec<Value> = SCRIPTS.with(|s| {
        let s = s.borrow();
        result
            .into_iter()
            .filter_map(|mut script| {
                let id: i32 = script["scriptId"].as_str()?.parse().ok()?;
                let source = s.get(&id)?;
                let functions = script["functions"].take();
                Some(json!({
                    "script_id": id.to_string(),
                    "url": script["url"],
                    "path": source.path,
                    "transformed_sha256": source.transformed_sha256,
                    "functions": functions,
                }))
            })
            .collect()
    });
    let seq = COVERAGE_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let (project, environment) = file_identity(file);
    let body = json!({
        "seq": seq,
        "file": rel(file),
        "project": project,
        "environment": environment,
        "scripts": scripts,
    });
    let bytes = serde_json::to_vec(&body).unwrap();
    let name = format!("coverage/{seq}.json");
    write_file(&dir.join(&name), &bytes);
    events().lock().unwrap().push(json!({
        "t": "coverage", "seq": seq, "path": name, "sha256": hex(&bytes),
    }));
}

fn file_identity(file: &Path) -> (String, String) {
    match crate::resolved_config::project_for(file) {
        Some(project) => {
            let source = std::fs::read_to_string(file).unwrap_or_default();
            (
                project.name.clone(),
                crate::resolved_config::file_environment(project, &source),
            )
        }
        None => (String::new(), String::new()),
    }
}

/// Create the unit and write `run.json`. Called once, before any file runs.
pub fn begin(files: &[PathBuf], shard: Option<(usize, usize)>) {
    let Some(dir) = dir() else { return };
    for sub in ["sources", "coverage"] {
        std::fs::create_dir_all(dir.join(sub))
            .unwrap_or_else(|e| panic!("turbo-test: cannot create {}: {e}", dir.display()));
    }
    let binary = std::env::current_exe()
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .map(|b| hex(&b))
        .unwrap_or_default();
    let resolved = std::env::var_os("TURBO_RESOLVED_CONFIG")
        .and_then(|p| std::fs::read(p).ok())
        .unwrap_or_default();
    let mut inputs: Vec<(String, String)> = files
        .iter()
        .map(|f| (rel(f), hex(&std::fs::read(f).unwrap_or_default())))
        .collect();
    inputs.sort();
    let mut digest = Sha256::new();
    digest.update(&resolved);
    for (path, sha) in &inputs {
        digest.update(format!("{path}\0{sha}\n"));
    }
    let inputs_digest: String = digest
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let config: Value = serde_json::from_slice(&resolved).unwrap_or(Value::Null);
    let (index, total) = shard.unwrap_or((1, 1));
    let run = json!({
        "schema": SCHEMA,
        "package": package_name(),
        "package_dir": rel(&std::env::current_dir().unwrap_or_default()),
        "runner": {
            "name": "turbo-test",
            "version": env!("CARGO_PKG_VERSION"),
            "build_id": env!("TT_BUILD_ID"),
            "binary_sha256": binary,
        },
        "runtime_digest": hex(format!("{}\0{binary}", env!("TT_BUILD_ID")).as_bytes()),
        "inputs_digest": inputs_digest,
        "config": config,
        "shard": { "index": index, "total": total },
        "attempt": std::env::var("TURBO_JOS_ATTEMPT").ok().and_then(|a| a.parse::<u64>().ok()).unwrap_or(1),
        "turbo_hash": std::env::var("TURBO_HASH").ok(),
        "git_sha": std::env::var("TURBO_JOS_GIT_SHA").ok(),
        "coverage": { "enabled": true, "provider": "v8-raw" },
    });
    write_file(
        &dir.join("run.json"),
        &serde_json::to_vec_pretty(&run).unwrap(),
    );
}

/// The package under test: `TURBO_JOS_PACKAGE`, else the `name` of the package.json in the
/// working directory (where turbo runs a package's test task).
fn package_name() -> String {
    if let Ok(name) = std::env::var("TURBO_JOS_PACKAGE") {
        return name;
    }
    std::fs::read_to_string("package.json")
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|json| json["name"].as_str().map(String::from))
        .unwrap_or_default()
}

/// `source` records with `kind: "uncovered"`: every coverage.include file not already loaded by
/// tests, as the Vite host transforms it for Vitest's uncovered-file pass.
fn uncovered_records(dir: &Path, loaded_paths: &[String]) -> Vec<Value> {
    if !crate::vite_modules::enabled() {
        return Vec::new();
    }
    let req = json!({ "op": "uncovered", "loaded": loaded_paths }).to_string();
    let reply = crate::vite_host::request(&req)
        .unwrap_or_else(|e| panic!("turbo-test: uncovered files: {e}"));
    let reply: Value = serde_json::from_str(&reply).expect("uncovered reply");
    if let Some(error) = reply.get("error") {
        panic!("turbo-test: uncovered files: {error}");
    }
    let mut records = Vec::new();
    for file in reply["files"].as_array().into_iter().flatten() {
        let abs = PathBuf::from(file["file"].as_str().unwrap_or_default());
        if let Some(error) = file.get("error") {
            panic!(
                "turbo-test: cannot transform uncovered file {}: {error}",
                abs.display()
            );
        }
        let code = file["code"].as_str().unwrap_or_default();
        let transformed_sha256 = hex(code.as_bytes());
        write_file(
            &dir.join(format!("sources/{transformed_sha256}.js")),
            code.as_bytes(),
        );
        let map_sha256 = file["map"].as_object().map(|_| {
            let bytes = serde_json::to_vec(&file["map"]).unwrap();
            let sha = hex(&bytes);
            write_file(&dir.join(format!("sources/{sha}.map")), &bytes);
            sha
        });
        records.push(json!({
            "t": "source",
            "path": rel(&abs),
            "sha256": hex(&std::fs::read(&abs).unwrap_or_default()),
            "transformed_sha256": transformed_sha256,
            "map_sha256": map_sha256,
            "wrapper": { "prefix_utf16": 0, "prefix_lines": 0, "suffix_utf16": 0 },
            "kind": "uncovered",
            "project": file["project"],
            "environment": file["environment"],
        }));
    }
    records
}

fn outcome(status: &str, fails: bool) -> &'static str {
    match status {
        "passed" if fails => "expected_fail",
        "passed" => "passed",
        "failed" => "failed",
        "todo" => "todo",
        _ => "skipped",
    }
}

/// Write `events.jsonl` from the run's JSON report and the recorded sources/coverage, then `DONE`.
pub fn finish(json_report: &str, exit_code: i32, wall_ns: u128) {
    let Some(dir) = dir() else { return };
    let report: Value = serde_json::from_str(json_report).unwrap_or(Value::Null);
    let package = package_name();
    let root = repo_root();
    let mut lines: Vec<Value> = sources().lock().unwrap().values().cloned().collect();
    lines.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    let loaded_paths: Vec<String> = lines
        .iter()
        .filter(|v| {
            // Keep type-only / whitespace-only modules out of `loaded` so the uncovered pass
            // emits a zero-wrapper record for `jos-coverage` completeness.
            v["transformed_sha256"]
                .as_str()
                .and_then(|sha| std::fs::read_to_string(dir.join(format!("sources/{sha}.js"))).ok())
                .is_some_and(|code| !code.trim().is_empty())
        })
        .filter_map(|v| v["path"].as_str())
        .map(|p| root.join(p).to_string_lossy().replace('\\', "/"))
        .collect();
    lines.extend(uncovered_records(dir, &loaded_paths));
    let mut counts: HashMap<&str, u64> = HashMap::new();
    let files = report["testResults"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    for file in &files {
        let abs = PathBuf::from(file["name"].as_str().unwrap_or_default());
        let (project, environment) = file_identity(&abs);
        let path = rel(&abs);
        lines.push(json!({ "t": "file_start", "file": path, "project": project, "environment": environment }));
        let mut seen: HashMap<String, u64> = HashMap::new();
        for test in file["assertionResults"].as_array().into_iter().flatten() {
            let mut name_path: Vec<Value> = test["ancestorTitles"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            name_path.push(test["title"].clone());
            let key = serde_json::to_string(&name_path).unwrap();
            let occurrence = *seen.get(&key).unwrap_or(&0);
            seen.insert(key, occurrence + 1);
            let fails = test["meta"]["fails"].as_bool() == Some(true);
            let outcome = outcome(test["status"].as_str().unwrap_or_default(), fails);
            *counts.entry(outcome).or_default() += 1;
            let id = hex(format!(
                "{package}\0{project}\0{path}\0{}\0{occurrence}",
                name_path
                    .iter()
                    .map(|v| v.as_str().unwrap_or_default())
                    .collect::<Vec<_>>()
                    .join("\0")
            )
            .as_bytes());
            let failures: Vec<Value> = test["failureMessages"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|m| json!({ "kind": "error", "message": m, "stack_raw": m }))
                .collect();
            lines.push(json!({
                "t": "test", "id": id, "package": package, "file": path, "project": project,
                "name_path": name_path, "occurrence": occurrence, "outcome": outcome,
                "duration_ns": (test["duration"].as_f64().unwrap_or(0.0) * 1e6) as u64,
                "failures": failures, "location": test.get("location").cloned().unwrap_or(Value::Null),
            }));
        }
        let message = file["message"].as_str().unwrap_or_default();
        let file_failures: Vec<Value> = if message.is_empty() {
            Vec::new()
        } else {
            vec![json!({ "kind": "import", "message": message, "stack_raw": message })]
        };
        lines.push(json!({
            "t": "file_end", "file": path, "project": project,
            "outcome": file["status"], "failures": file_failures,
            "duration_ns": ((file["endTime"].as_f64().unwrap_or(0.0) - file["startTime"].as_f64().unwrap_or(0.0)) * 1e6) as u64,
        }));
    }
    lines.extend(events().lock().unwrap().iter().cloned());
    let mut text = String::new();
    for line in &lines {
        text.push_str(&serde_json::to_string(line).unwrap());
        text.push('\n');
    }
    std::fs::write(dir.join("events.jsonl"), &text)
        .unwrap_or_else(|e| panic!("turbo-test: cannot write events.jsonl: {e}"));
    let mut artefacts: Vec<String> = Vec::new();
    for sub in ["coverage", "sources"] {
        for entry in std::fs::read_dir(dir.join(sub))
            .into_iter()
            .flatten()
            .flatten()
        {
            let name = format!("{sub}/{}", entry.file_name().to_string_lossy());
            artefacts.push(format!(
                "{name}\0{}",
                hex(&std::fs::read(entry.path()).unwrap_or_default())
            ));
        }
    }
    artefacts.sort();
    let done = json!({
        "schema": SCHEMA,
        "events_sha256": hex(text.as_bytes()),
        "events": lines.len(),
        "files": files.len(),
        "tests": {
            "passed": counts.get("passed").copied().unwrap_or(0),
            "failed": counts.get("failed").copied().unwrap_or(0),
            "skipped": counts.get("skipped").copied().unwrap_or(0),
            "todo": counts.get("todo").copied().unwrap_or(0),
            "expected_fail": counts.get("expected_fail").copied().unwrap_or(0),
        },
        "coverage_sha256": hex(artefacts.join("\n").as_bytes()),
        "exit_code": exit_code,
        "wall_ns": wall_ns as u64,
    });
    let tmp = dir.join("DONE.tmp");
    let mut f = std::fs::File::create(&tmp).expect("DONE.tmp");
    f.write_all(&serde_json::to_vec_pretty(&done).unwrap())
        .expect("DONE");
    drop(f);
    std::fs::rename(tmp, dir.join("DONE")).expect("DONE rename");
}
