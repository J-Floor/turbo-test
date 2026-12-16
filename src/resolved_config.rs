//! A Vitest configuration resolved by the project's own Vite/Vitest host
//! (`scripts/vite-config-host.mjs`), read from the JSON file named by `TURBO_RESOLVED_CONFIG`.
//!
//! When it is present it is the only configuration source: the project of every test file,
//! its environment, isolation, setup files, timeouts, env and aliases come from it, and the
//! static config readers and the content-based DOM heuristic are not consulted. A file outside
//! every project, or an environment the runner does not implement, is an error.
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const SCHEMA: &str = "jos-vitest-config/1";
/// The environments the runner implements. Anything else fails the file explicitly.
pub const ENVIRONMENTS: &[&str] = &["node", "jsdom", "happy-dom", "edge-runtime"];

#[derive(Debug, Clone)]
pub struct Project {
    pub name: String,
    pub root: PathBuf,
    pub environment: String,
    pub isolate: bool,
    pub globals: bool,
    pub setup_files: Vec<PathBuf>,
    pub test_timeout: Option<u64>,
    pub hook_timeout: Option<u64>,
    pub env: Vec<(String, String)>,
    pub files: Vec<PathBuf>,
    pub raw: Value,
}

#[derive(Debug)]
pub struct Resolved {
    pub root: PathBuf,
    pub projects: Vec<Project>,
    by_file: HashMap<PathBuf, usize>,
}

static RESOLVED: OnceLock<Option<Resolved>> = OnceLock::new();

fn canonical(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

fn project(value: &Value) -> Result<Project, String> {
    let text = |key: &str| value.get(key).and_then(Value::as_str).map(String::from);
    let environment = text("environment").unwrap_or_else(|| "node".into());
    let env = value
        .get("env")
        .and_then(Value::as_object)
        .map(|o| {
            o.iter()
                .map(|(k, v)| {
                    (
                        k.clone(),
                        v.as_str().map_or_else(|| v.to_string(), String::from),
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(Project {
        name: text("name").unwrap_or_default(),
        root: PathBuf::from(text("root").ok_or("resolved project has no root")?),
        environment,
        isolate: value
            .get("isolate")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        globals: value
            .get("globals")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        setup_files: strings(&value["setupFiles"])
            .into_iter()
            .map(PathBuf::from)
            .collect(),
        test_timeout: value.get("testTimeout").and_then(Value::as_u64),
        hook_timeout: value.get("hookTimeout").and_then(Value::as_u64),
        env,
        files: strings(&value["files"])
            .into_iter()
            .map(PathBuf::from)
            .collect(),
        raw: value.clone(),
    })
}

pub fn parse(text: &str) -> Result<Resolved, String> {
    let json: Value =
        serde_json::from_str(text).map_err(|e| format!("invalid resolved config: {e}"))?;
    if json.get("schema").and_then(Value::as_str) != Some(SCHEMA) {
        return Err(format!("resolved config schema is not {SCHEMA}"));
    }
    let projects = json["projects"]
        .as_array()
        .ok_or("resolved config has no projects")?
        .iter()
        .map(project)
        .collect::<Result<Vec<_>, _>>()?;
    let mut by_file = HashMap::new();
    for (index, p) in projects.iter().enumerate() {
        for file in &p.files {
            if by_file.insert(canonical(file), index).is_some() {
                return Err(format!("{} belongs to two projects", file.display()));
            }
        }
    }
    Ok(Resolved {
        root: PathBuf::from(json["root"].as_str().ok_or("resolved config has no root")?),
        projects,
        by_file,
    })
}

fn load() -> Option<Resolved> {
    let path = std::env::var_os("TURBO_RESOLVED_CONFIG")?;
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("turbo-test: cannot read TURBO_RESOLVED_CONFIG {path:?}: {e}"));
    Some(parse(&text).unwrap_or_else(|e| panic!("turbo-test: {e}")))
}

/// The resolved configuration of this run, if the run has one.
pub fn active() -> Option<&'static Resolved> {
    RESOLVED.get_or_init(load).as_ref()
}

impl Resolved {
    pub fn project_of(&self, file: &Path) -> Option<&Project> {
        self.by_file
            .get(&canonical(file))
            .map(|&i| &self.projects[i])
    }

    /// Every selected test file, in project order.
    pub fn files(&self) -> Vec<PathBuf> {
        self.projects
            .iter()
            .flat_map(|p| p.files.iter().cloned())
            .collect()
    }
}

/// The project of `file` under the active resolved config. `None` when the run has no resolved
/// config; a file outside every project of a resolved run is a hard error.
pub fn project_for(file: &Path) -> Option<&'static Project> {
    let resolved = active()?;
    Some(resolved.project_of(file).unwrap_or_else(|| {
        panic!(
            "turbo-test: {} is not a test file of any resolved project",
            file.display()
        )
    }))
}

/// Vitest's environment rule: the first `@vitest-environment <name>` (or jest-) match anywhere
/// in the file, else the project's. Unknown names are returned as is; [`check_environment`]
/// rejects them.
pub fn file_environment(project: &Project, source: &str) -> String {
    pragma(source).unwrap_or_else(|| project.environment.clone())
}

fn pragma(source: &str) -> Option<String> {
    for marker in ["@vitest-environment", "@jest-environment"] {
        let mut from = 0;
        while let Some(i) = source[from..].find(marker) {
            let at = from + i + marker.len();
            from = at;
            let rest = &source[at..];
            if rest.starts_with('-') {
                continue; // `-options`
            }
            let trimmed = rest.trim_start();
            if trimmed.len() == rest.len() {
                continue;
            }
            let name: String = trimmed
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .collect();
            if !name.is_empty() {
                return Some(name);
            }
        }
    }
    None
}

pub fn check_environment(name: &str) -> Result<(), String> {
    if ENVIRONMENTS.contains(&name) {
        Ok(())
    } else {
        Err(format!(
            "unsupported test environment \"{name}\" (supported: {})",
            ENVIRONMENTS.join(", ")
        ))
    }
}

pub fn is_dom(name: &str) -> bool {
    matches!(name, "jsdom" | "happy-dom")
}

/// Whether a resolved project's `server.deps.inline` regular expressions match `path`.
pub fn inline_regex_matches(path: &str) -> bool {
    static PATTERNS: OnceLock<Vec<fancy_regex::Regex>> = OnceLock::new();
    let patterns =
        PATTERNS.get_or_init(|| {
            active()
                .into_iter()
                .flat_map(|r| r.projects.iter())
                .flat_map(|p| {
                    p.raw["deps"]["inline"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default()
                })
                .filter_map(|entry| {
                    let source = entry.get("regex")?.as_str()?;
                    let flags = entry
                        .get("flags")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let prefix = if flags.contains('i') { "(?i)" } else { "" };
                    Some(fancy_regex::Regex::new(&format!("{prefix}{source}")).unwrap_or_else(|e| {
                    panic!("turbo-test: unsupported deps.inline pattern /{source}/{flags}: {e}")
                }))
                })
                .collect()
        });
    patterns.iter().any(|p| p.is_match(path).unwrap_or(false))
}
