//! What `module.registerHooks` (src/node_module_hooks.js) needs of the loaders.
//!
//! Under Vitest the hooks see what Node's own loader loads: the requests of packages, `require()`,
//! and an app module's import of a package or a built-in module. While a hook is registered each such
//! request asks `__ttHookRequest` for its module, and that module is loaded from its own source, as
//! Node loads it, rather than as a part of a package's bundle.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use super::module_ids::{self, NodeSource};
use super::*;

thread_local! {
    static ON: Cell<bool> = const { Cell::new(false) };
    /// The modules that the static imports of a module got: `(importer, specifier)`.
    static LINKS: RefCell<HashMap<(PathBuf, String), PathBuf>> = RefCell::default();
    /// The attributes of the `import()` that is starting.
    static ATTRIBUTES: RefCell<Option<v8::Global<v8::Object>>> = const { RefCell::new(None) };
}

pub(super) fn bind(scope: &mut v8::PinScope, global: v8::Local<v8::Object>) {
    bind_fn(scope, global, "__ttHooksOn", native_hooks_on);
    bind_fn(scope, global, "__ttNodePackageType", native_package_type);
    bind_fn(scope, global, "__ttNodeFile", native_file);
    bind_fn(scope, global, "__ttNodePackage", native_package);
    bind_fn(scope, global, "__ttNodeHasModuleSyntax", native_syntax);
    bind_fn(scope, global, "__ttNodeLoaded", native_loaded);
    bind_fn(scope, global, "__ttNodeModule", native_module);
}

pub(super) fn clear() {
    ON.set(false);
    LINKS.with(|links| links.borrow_mut().clear());
    ATTRIBUTES.with(|attributes| attributes.borrow_mut().take());
    module_ids::clear();
}

pub(super) fn on() -> bool {
    ON.get()
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Request {
    Import,
    Require,
}

/// What a request found: `Err` when a hook, or Node's own step after it, has thrown.
type Found = Result<PathBuf, ()>;

/// The module that the hooks give for `spec` in the module `importer`. `None` when Vitest would not
/// ask Node for it. A built-in module is its `node:` name.
pub(super) fn request(
    scope: &mut v8::PinScope,
    importer: &Path,
    spec: &str,
    kind: Request,
    attributes: Option<v8::Local<v8::Object>>,
) -> Option<Found> {
    if !on() {
        return None;
    }
    let (spec, parent) = node_request(importer, spec, kind)?;
    Some(ask(scope, &spec, &parent, kind, attributes).ok_or(()))
}

/// The specifier and the importer's URL as Node gets them.
fn node_request(importer: &Path, spec: &str, kind: Request) -> Option<(String, String)> {
    let spec = legacy_bare_specifier(spec);
    if is_test_api_module(spec) {
        return None;
    }
    let by_node = node_url(importer).is_some() || module_ids::external(&file_of(importer));
    if kind == Request::Require || by_node {
        return Some((spec.to_string(), module_ids::url(importer)?));
    }
    from_vitest(importer, spec)
}

/// Vite resolves the imports of app modules; what it leaves to Node, Vitest's evaluator imports.
fn from_vitest(importer: &Path, spec: &str) -> Option<(String, String)> {
    let file = file_of(importer);
    let dir = file.parent()?;
    if requested_key(spec, dir).is_some_and(|key| is_mocked(&key)) {
        return None;
    }
    from_evaluator(dir, spec)
}

/// The import of `spec` that Vitest's evaluator leaves to Node.
fn from_evaluator(dir: &Path, spec: &str) -> Option<(String, String)> {
    let root = std::env::current_dir().ok()?;
    let evaluator = module_ids::url(&root.join("node_modules/vitest/dist/module-evaluator.js"))?;
    if is_node_builtin(spec) {
        let url = format!("node:{}", spec.strip_prefix("node:").unwrap_or(spec));
        return (!is_loaded_builtin(&url)).then_some((url, evaluator));
    }
    let id = resolve_id(spec, dir)?;
    let external = module_ids::external(&file_of(&id)) && !is_loaded(&id);
    external
        .then(|| module_ids::url(&id))
        .flatten()
        .map(|url| (url, evaluator))
}

/// Where a mock of what an app module in `dir` imports would be.
fn requested_key(spec: &str, dir: &Path) -> Option<PathBuf> {
    if is_node_builtin(spec) {
        return Some(builtin_mock_key(spec));
    }
    Some(query_mock_variant(spec, resolve_spec(spec, dir)?, dir))
}

fn ask(
    scope: &mut v8::PinScope,
    spec: &str,
    parent: &str,
    kind: Request,
    attributes: Option<v8::Local<v8::Object>>,
) -> Option<PathBuf> {
    let undefined: v8::Local<v8::Value> = v8::undefined(scope).into();
    let (kind, attributes) = match kind {
        Request::Import => (
            "import",
            attributes.unwrap_or_else(|| v8::Object::new(scope)).into(),
        ),
        Request::Require => ("require", undefined),
    };
    let global = scope.get_current_context().global(scope);
    let name = v8::String::new(scope, "__ttHookRequest")?;
    let run = v8::Local::<v8::Function>::try_from(global.get(scope, name.into())?).ok()?;
    let args = [
        v8::String::new(scope, spec)?.into(),
        v8::String::new(scope, parent)?.into(),
        v8::String::new(scope, kind)?.into(),
        attributes,
    ];
    let id = run.call(scope, undefined, &args)?;
    Some(id.to_rust_string_lossy(scope).into())
}

/// The real module that `vi.importActual(spec)` in the folder `dir` gets through the hooks: `None`
/// when they do not see it, `Some(None)` when it has failed.
pub(super) fn import_actual<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    dir: &Path,
    spec: &str,
) -> Option<Option<v8::Local<'s, v8::Value>>> {
    if !on() || module_ids::external(dir) {
        return None;
    }
    let (spec, parent) = from_evaluator(dir, spec)?;
    let id = ask(scope, &spec, &parent, Request::Import, None);
    Some(id.and_then(|id| actual(scope, &id)))
}

fn actual<'s>(scope: &mut v8::PinScope<'s, '_>, id: &Path) -> Option<v8::Local<'s, v8::Value>> {
    if detect_kind(id) == Kind::Cjs {
        let exports = actual_exports(scope, id)?;
        return Some(v8::Local::new(scope, &exports));
    }
    let mocked = is_mocked(id).then(|| take_mock_entries(id));
    let module = load_graph(scope, id);
    let linked = module.filter(|module| link_required(scope, *module, &id.to_string_lossy()));
    let exports = linked.and_then(|module| required_node_module(scope, module, id));
    if let Some(mocked) = mocked {
        restore_mock_entries(id, mocked, exports.is_some());
    }
    exports
}

/// A static import of `importer`: loads its module and keeps it for the link.
pub(super) fn load_import(
    scope: &mut v8::PinScope,
    importer: &Path,
    request: v8::Local<v8::ModuleRequest>,
    spec: &str,
) -> Option<Option<()>> {
    if !on() {
        return None;
    }
    let attributes = import_attributes(scope, request.get_import_attributes(), 3);
    let found = self::request(scope, importer, spec, Request::Import, attributes)?;
    let Ok(id) = found else {
        return Some(None);
    };
    LINKS.with(|links| {
        let key = (importer.to_path_buf(), spec.to_string());
        links.borrow_mut().insert(key, id.clone());
    });
    add_import_edge(&id, importer);
    Some(load(scope, &id))
}

/// Loads the module `id` that a request got.
pub(super) fn load(scope: &mut v8::PinScope, id: &Path) -> Option<()> {
    match builtin(id) {
        Some(name) => ensure_node_builtin(scope, &name),
        None => import_load_target(scope, id),
    }
}

/// The name of the built-in module that `id` is.
pub(super) fn builtin(id: &Path) -> Option<String> {
    let name = id.to_str()?;
    (name.starts_with("node:") && is_node_builtin(name)).then(|| name.to_string())
}

/// The registry id of what the static import `spec` of `importer` got.
pub(super) fn link(scope: &mut v8::PinScope, importer: &Path, spec: &str) -> Option<PathBuf> {
    let id = LINKS.with(|links| {
        let links = links.borrow();
        if links.is_empty() {
            return None;
        }
        links
            .get(&(importer.to_path_buf(), spec.to_string()))
            .cloned()
    })?;
    Some(match builtin(&id) {
        Some(name) => builtin_key_from(scope, None, &name),
        None => id,
    })
}

/// The module `importer` is to be loaded again: its imports ask anew.
pub(super) fn forget_links(importer: &Path) {
    LINKS.with(|links| {
        let mut links = links.borrow_mut();
        if !links.is_empty() {
            links.retain(|(from, _), _| from != importer);
        }
    });
}

pub(super) fn keep_attributes<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    attributes: v8::Local<'s, v8::FixedArray>,
) {
    if on() {
        let object = import_attributes(scope, attributes, 2);
        let object = object.map(|object| v8::Global::new(scope, object));
        ATTRIBUTES.with(|kept| *kept.borrow_mut() = object);
    }
}

/// The module of an `import()` in the module `referrer`, as `dynamic_import_target` gives it.
pub(super) fn import_target(
    scope: &mut v8::PinScope,
    referrer: &str,
    spec: &str,
) -> Option<Result<(PathBuf, bool), ()>> {
    if !on() {
        return None;
    }
    let attributes = ATTRIBUTES.with(|kept| kept.borrow_mut().take());
    let attributes = attributes.map(|object| v8::Local::new(scope, &object));
    let found = request(
        scope,
        Path::new(referrer),
        spec,
        Request::Import,
        attributes,
    )?;
    Some(found.map(|id| match builtin(&id) {
        Some(name) => (builtin_key_from(scope, None, &name), true),
        None => (id, false),
    }))
}

/// V8's list of attributes, `step` items for each, as an object.
fn import_attributes<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    list: v8::Local<'s, v8::FixedArray>,
    step: usize,
) -> Option<v8::Local<'s, v8::Object>> {
    let object = v8::Object::new(scope);
    for index in (0..list.length()).step_by(step) {
        let key: v8::Local<v8::Value> = list.get(scope, index)?.try_into().ok()?;
        let value: v8::Local<v8::Value> = list.get(scope, index + 1)?.try_into().ok()?;
        object.set(scope, key, value);
    }
    Some(object)
}

fn is_loaded(id: &Path) -> bool {
    REGISTRY.with(|registry| {
        let registry = registry.borrow();
        if registry.mocks.contains_key(id) {
            return registry.real_exports.contains_key(id) || registry.real_esm.contains_key(id);
        }
        registry.cjs_exports.contains_key(id)
            || registry.cjs_synth_by_path.contains_key(id)
            || registry.cjs_lazy.contains_key(id)
            || registry.esm_by_path.contains_key(id)
            || registry.loading.contains_key(id)
    })
}

/// Whether something has imported the built-in module `url` before, by either name.
fn is_loaded_builtin(url: &str) -> bool {
    let name = url.strip_prefix("node:").unwrap_or(url);
    [format!("<node:{name}>"), format!("<node:{url}>")]
        .iter()
        .any(|key| is_loaded(Path::new(key)))
}

fn native_hooks_on(
    _scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    _rv: v8::ReturnValue,
) {
    ON.set(args.get(0).is_true());
}

fn return_text(scope: &mut v8::PinScope, rv: &mut v8::ReturnValue, text: &str) {
    if let Some(text) = v8::String::new(scope, text) {
        rv.set(text.into());
    }
}

/// `__ttNodePackageType(path)`: the `type` of the file's package, when it has one.
fn native_package_type(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let file = args.get(0).to_rust_string_lossy(scope);
    if let Some(kind) = nearest_pkg_type(Path::new(&file)) {
        return_text(scope, &mut rv, kind);
    }
}

/// `__ttNodeFile(path)`: the real path of a file; null for a folder, undefined for neither.
fn native_file(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let path = args.get(0).to_rust_string_lossy(scope);
    match crate::canon::canonicalize(&path) {
        Ok(real) if real.is_dir() => rv.set_null(),
        Ok(real) => return_text(scope, &mut rv, &real.to_string_lossy()),
        Err(_) => {}
    }
}

/// `__ttNodePackage(specifier, parent, esm, conditions)`: the file that `specifier` names from the
/// file `parent`; `conditions` when they are not the usual ones.
fn native_package(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let spec = args.get(0).to_rust_string_lossy(scope);
    let parent = args.get(1).to_rust_string_lossy(scope);
    let esm = args.get(2).is_true();
    let Some(dir) = Path::new(&parent).parent() else {
        return;
    };
    let found = match v8::Local::<v8::Array>::try_from(args.get(3)) {
        Ok(conditions) => resolve_with(&spec, dir, strings(scope, conditions)),
        Err(_) => resolve_spec_as(&spec, dir, esm),
    };
    if let Some(file) = found {
        return_text(scope, &mut rv, &file.to_string_lossy());
    }
}

fn strings(scope: &mut v8::PinScope, list: v8::Local<v8::Array>) -> Vec<String> {
    let items = 0..list.length();
    items
        .filter_map(|index| list.get_index(scope, index))
        .map(|item| item.to_rust_string_lossy(scope))
        .collect()
}

/// Node's resolution with the conditions a hook gave.
fn resolve_with(spec: &str, dir: &Path, conditions: Vec<String>) -> Option<PathBuf> {
    let names = |list: &[&str]| list.iter().map(|name| name.to_string()).collect();
    let options = oxc_resolver::ResolveOptions {
        extensions: names(&[".js", ".json", ".node"]),
        main_fields: names(&["main"]),
        condition_names: conditions,
        ..Default::default()
    };
    let found = oxc_resolver::Resolver::new(options)
        .resolve(dir, spec)
        .ok()?;
    crate::canon::canonicalize(found.path()).ok()
}

fn native_syntax(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let source = args.get(0).to_rust_string_lossy(scope);
    rv.set_bool(crate::transform::has_module_syntax(&source));
}

fn optional_text(scope: &mut v8::PinScope, value: v8::Local<v8::Value>) -> Option<String> {
    value.is_string().then(|| value.to_rust_string_lossy(scope))
}

/// `__ttNodeLoaded(url, format)`: the id of the module `url`, when it is there.
fn native_loaded(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let url = args.get(0).to_rust_string_lossy(scope);
    if builtin(Path::new(&url)).is_some() {
        if is_loaded_builtin(&url) {
            return_text(scope, &mut rv, &url);
        }
        return;
    }
    let format = optional_text(scope, args.get(1));
    let id = module_ids::id_of_url(&url, format.as_deref());
    if is_loaded(&id) {
        return_text(scope, &mut rv, &id.to_string_lossy());
    }
}

/// `__ttNodeModule(url, format, source)`: the id of a module that is to be loaded so; `source` for
/// what is a script or JSON.
fn native_module(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let url = args.get(0).to_rust_string_lossy(scope);
    let format = args.get(1).to_rust_string_lossy(scope);
    let id = module_ids::id_of_url(&url, Some(&format));
    let text = optional_text(scope, args.get(2)).or_else(|| {
        let common = format == "commonjs"; // import() leaves the source to require()
        common.then(|| std::fs::read_to_string(file_of(&id)).ok())?
    });
    if let Some(text) = text {
        module_ids::set_source(&id, &url, NodeSource { format, text });
    }
    return_text(scope, &mut rv, &id.to_string_lossy());
}
