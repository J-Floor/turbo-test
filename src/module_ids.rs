//! The registry ids of modules that are imported with a query (`./m.js?b`).
//!
//! In Vitest and in Node such a module is one of its own: its body runs again, and there is one for
//! each full id. Everything else here names modules by their file, so an id is a path too, with the
//! query at its end, and [`file_of`] gives the file back.

use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use super::{detect_kind, in_node_modules, inlined_dep, resolve_spec, Kind};

/// The source that `module.registerHooks` gave a module, and its format.
#[derive(Clone)]
pub(super) struct NodeSource {
    pub(super) format: String,
    pub(super) text: String,
}

struct Queried {
    file: PathBuf,
    /// Its URL, for a module that Node loads: Vite gives a module the URL of its file.
    url: Option<String>,
    source: Option<NodeSource>,
}

thread_local! {
    static QUERIED: RefCell<HashMap<PathBuf, Queried>> = RefCell::default();
    /// Whether there is one: most runs have none, and then an id is its file.
    static ANY: Cell<bool> = const { Cell::new(false) };
}

fn queried<T>(id: &Path, read: impl FnOnce(&Queried) -> T) -> Option<T> {
    if !ANY.get() {
        return None;
    }
    QUERIED.with(|known| known.borrow().get(id).map(read))
}

/// The file of the module `id`.
pub(crate) fn file_of(id: &Path) -> Cow<'_, Path> {
    queried(id, |module| module.file.clone()).map_or(Cow::Borrowed(id), Cow::Owned)
}

/// The URL of a module that Node loads with a query; `None` for any other.
pub(crate) fn node_url(id: &Path) -> Option<String> {
    queried(id, |module| module.url.clone()).flatten()
}

/// The URL of a module that hooks made without a file.
pub(super) fn virtual_url(id: &Path) -> Option<String> {
    node_url(id).filter(|url| !url.starts_with("file:"))
}

/// What the hooks gave as the source of `id`.
pub(super) fn node_source(id: &Path) -> Option<NodeSource> {
    queried(id, |module| module.source.clone()).flatten()
}

/// The kind of the module that the hooks made of `id`.
pub(super) fn node_kind(id: &Path) -> Option<Kind> {
    let common = |source: &NodeSource| !source.format.starts_with("module");
    let common = queried(id, |module| module.source.as_ref().map(common)).flatten()?;
    Some(if common { Kind::Cjs } else { Kind::Esm })
}

/// The URL that Node has for `id`.
pub(super) fn url(id: &Path) -> Option<String> {
    node_url(id).or_else(|| url::Url::from_file_path(file_of(id)).ok().map(Into::into))
}

/// The mark of the instance that Node has of an app's ES module, beside the one of Vitest's runner.
const BY_NODE: &str = "#(node)";

/// The id of the module at `url`, which Node loads. A CommonJS file has one, whatever the query.
pub(super) fn id_of_url(url: &str, format: Option<&str>) -> PathBuf {
    let file = url::Url::parse(url)
        .ok()
        .filter(|url| url.scheme() == "file")
        .and_then(|url| url.to_file_path().ok());
    let Some(file) = file else {
        return format!("<{}>", url.replace('/', "%2F")).into();
    };
    let common = match format {
        Some(format) => !format.starts_with("module") && format != "json",
        None => detect_kind(&file) == Kind::Cjs,
    };
    let suffix = url.find(['?', '#']).map_or("", |at| &url[at..]);
    if common || (suffix.is_empty() && external(&file)) {
        return file;
    }
    register(&file, suffix, true)
}

pub(super) fn set_source(id: &Path, url: &str, source: NodeSource) {
    let file = file_of(id).into_owned();
    let module = Queried {
        file,
        url: Some(url.to_string()),
        source: Some(source),
    };
    ANY.set(true);
    QUERIED.with(|known| known.borrow_mut().insert(id.to_path_buf(), module));
}

pub(super) fn clear() {
    ANY.set(false);
    QUERIED.with(|known| known.borrow_mut().clear());
}

/// Whether Node loads `id` from a source of its own, not as a part of a package: a hook gave the
/// source, or it is an app's file.
pub(super) fn is_node_module(id: &Path) -> bool {
    queried(id, |module| {
        module.source.is_some() || (module.url.is_some() && !in_node_modules(&module.file))
    })
    .unwrap_or(false)
}

/// Whether `id` is Node's own instance of a file, which Vitest never runs again.
pub(super) fn is_node_instance(id: &Path) -> bool {
    is_node_module(id) && *file_of(id) != *id
}

/// Forgets what a hook gave for the file `id`: it is to run again as Vitest's own module.
pub(super) fn forget_source(id: &Path) {
    if ANY.get() {
        QUERIED.with(|known| {
            known
                .borrow_mut()
                .retain(|key, module| key != id || module.file != id)
        });
    }
}

/// `id` with the real path of its file.
pub(crate) fn canonical(id: &Path) -> Option<PathBuf> {
    let file = file_of(id);
    let real = crate::canon::canonicalize(&*file).ok()?;
    if real == *file {
        return Some(id.to_path_buf());
    }
    let id = id.to_string_lossy();
    let suffix = id.strip_prefix(&*file.to_string_lossy())?;
    if suffix.is_empty() {
        return Some(real);
    }
    Some(register(&real, suffix, external(&real)))
}

/// Names the module `id` of a package's bundle.
pub(super) fn keep_bundled(id: &Path, file: PathBuf, url: Option<String>) {
    let module = Queried {
        file,
        url,
        source: None,
    };
    keep(id, module);
}

/// The registry id of the module that `spec`, imported from the folder `dir`, names.
pub(super) fn resolve_id(spec: &str, dir: &Path) -> Option<PathBuf> {
    let Some(file) = resolve_spec(spec, dir) else {
        return super::missing_mock(spec, dir);
    };
    Some(script_id(spec, &file, dir).unwrap_or(file))
}

/// The id of the script `file` that `spec` names from the folder `dir`. `None` when `spec` has no
/// query, or names something else, as an asset (`./a.svg?url`).
pub(crate) fn script_id(spec: &str, file: &Path, dir: &Path) -> Option<PathBuf> {
    script_id_by(spec, file, &|| external(dir))
}

/// Whether Node loaded the module `importer` of the folder `dir`, so that it resolves the module's
/// imports too.
pub(super) fn loaded_by_node(importer: &Path, dir: &Path) -> bool {
    node_url(importer).is_some() || external(dir)
}

/// `script_id` for an importer that Node loaded (asked only when it matters), or Vitest.
pub(super) fn script_id_by(
    spec: &str,
    file: &Path,
    importer_by_node: &dyn Fn() -> bool,
) -> Option<PathBuf> {
    let Some(suffix) = suffix_of(spec, file) else {
        return node_instance(file, importer_by_node);
    };
    let importer_by_node = importer_by_node();
    let by_node = importer_by_node || external(file);
    // Node has one instance of a CommonJS file, whatever the query
    if by_node && detect_kind(file) == Kind::Cjs {
        return Some(file.to_path_buf());
    }
    let suffix = if importer_by_node {
        suffix.to_string()
    } else {
        without_vite_parts(suffix)
    };
    if suffix.trim_matches(['?', '#']).is_empty() {
        return Some(file.to_path_buf());
    }
    Some(register(file, &suffix, by_node))
}

/// The instance that Node has of the app's `file`, for a request that Node resolves.
fn node_instance(file: &Path, importer_by_node: &dyn Fn() -> bool) -> Option<PathBuf> {
    if !ANY.get() || !importer_by_node() || external(file) {
        return None;
    }
    let mut id = file.as_os_str().to_owned();
    id.push(BY_NODE);
    let id = PathBuf::from(id);
    queried(&id, |_| ()).map(|()| id)
}

/// The id that `vi.mock(spec)` gives the script `file`: Vitest keeps the query as it stands.
pub(super) fn mock_id(spec: &str, file: &Path) -> Option<PathBuf> {
    Some(register(file, suffix_of(spec, file)?, external(file)))
}

/// The id that Vitest looks for first among the mocks when an app module imports `spec`: as
/// `mock_id`, where the module that is loaded may be the one of another id.
pub(super) fn requested_id(spec: &str, file: &Path) -> Option<PathBuf> {
    Some(id_path(file, suffix_of(spec, file)?))
}

/// A package that Vitest leaves to Node.
pub(super) fn external(path: &Path) -> bool {
    in_node_modules(path) && !inlined_dep(path)
}

/// The query and fragment of `spec`, when it names the script `file` with one.
fn suffix_of<'a>(spec: &'a str, file: &Path) -> Option<&'a str> {
    let spec = super::legacy_bare_specifier(spec);
    // (`#name` is an entry of the package's `imports`)
    let mut rest = spec.char_indices().skip(1);
    let (at, _) = rest.find(|(_, c)| matches!(c, '?' | '#'))?;
    let suffix = &spec[at..];
    let in_name = file.to_string_lossy().ends_with(suffix);
    let asset = crate::vite_asset::is_asset_id(Path::new(spec));
    (is_script(file) && !in_name && !asset).then_some(suffix)
}

fn is_script(file: &Path) -> bool {
    matches!(
        file.extension().and_then(|extension| extension.to_str()),
        Some("js" | "mjs" | "cjs" | "ts" | "mts" | "cts" | "jsx" | "tsx")
    )
}

/// `suffix` without what Vite removes from an id: the `import` flag and a timestamp.
fn without_vite_parts(suffix: &str) -> String {
    let (query, fragment) = suffix.split_at(suffix.find('#').unwrap_or(suffix.len()));
    let kept: Vec<&str> = query
        .trim_start_matches('?')
        .split('&')
        .filter(|part| !part.is_empty() && *part != "import" && !is_timestamp(part))
        .collect();
    if kept.is_empty() {
        return fragment.to_string();
    }
    format!("?{}{fragment}", kept.join("&"))
}

fn is_timestamp(part: &str) -> bool {
    part.strip_prefix("t=")
        .is_some_and(|time| time.len() == 13 && time.bytes().all(|byte| byte.is_ascii_digit()))
}

fn register(file: &Path, suffix: &str, by_node: bool) -> PathBuf {
    let url = by_node.then(|| url_of(file, suffix)).flatten();
    let mut id = id_path(file, suffix).into_os_string();
    if by_node && !external(file) {
        id.push(BY_NODE);
    }
    let id = PathBuf::from(id);
    keep_bundled(&id, file.to_path_buf(), url);
    id
}

fn keep(id: &Path, module: Queried) {
    ANY.set(true);
    QUERIED.with(|known| {
        known.borrow_mut().entry(id.to_path_buf()).or_insert(module);
    });
}

/// A slash in the query would make folders of it.
fn id_path(file: &Path, suffix: &str) -> PathBuf {
    let mut id = file.as_os_str().to_owned();
    id.push(suffix.replace('/', "%2F").replace('\\', "%5C"));
    id.into()
}

fn url_of(file: &Path, suffix: &str) -> Option<String> {
    let base = url::Url::from_file_path(file).ok()?;
    url::Url::parse(&format!("{base}{suffix}"))
        .ok()
        .map(Into::into)
}

#[cfg(test)]
#[path = "module_ids_tests.rs"]
mod tests;
