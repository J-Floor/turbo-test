//! TS/JSX transform via oxc (spec §3/§M4). Reused as-is, not reimplemented.
//!
//! Strips TypeScript types and lowers TS-only constructs to plain JS the V8 module
//! loader can compile. This is the `transform()` hook the loaders call before handing
//! source to V8.

use std::path::Path;

use oxc_allocator::Allocator;
use oxc_codegen::Codegen;
use oxc_parser::Parser;
use oxc_semantic::SemanticBuilder;
use oxc_span::SourceType;
use oxc_transformer::{HelperLoaderMode, Module, TransformOptions, Transformer};

/// Extensions that require transformation before V8 can compile them.
pub fn needs_transform(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()),
        Some("ts" | "tsx" | "jsx" | "mts" | "cts")
    )
}

/// The `Scoping` oxc's `Transformer` must be given: a semantic pass WITH TS enum member
/// evaluation. oxc's enum lowering reads the pre-computed member values from `Scoping`; without
/// `with_enum_eval(true)` it debug-asserts (debug builds) or, in release, treats every member
/// initializer as non-constant — so `enum E { A = 'a', B = A }` got a bogus reverse mapping
/// (`E[E["B"] = E.A] = "B"`) instead of tsc's `E["B"] = "a"`.
pub(crate) fn semantic_scoping(program: &oxc_ast::ast::Program) -> oxc_semantic::Scoping {
    SemanticBuilder::new()
        .with_enum_eval(true)
        .build(program)
        .semantic
        .into_scoping()
}

/// Transform a TS/JSX source file to plain JS. Returns generated code.
pub fn transform(path: &Path, src: &str) -> Result<String, String> {
    transform_with(path, src, false)
}

/// Like `transform`, but `legacy_decorators = true` lowers TypeScript **legacy** decorators +
/// `emitDecoratorMetadata` (NestJS / Sequelize-typescript / Mongoose). Without it, oxc's DEFAULT
/// options leave a decorator on an exported class as `export @Decorator class X {…}` — invalid JS
/// in any module/script context ("Unexpected token 'export'") — or, where they DO lower, with
/// 2022-standard semantics that re-read the class binding before initialization ("Cannot access
/// 'X' before initialization"). Legacy lowering matches tsc/ts-jest and emits the helpers as global
/// `babelHelpers.decorate/decorateParam/decorateMetadata` (External mode), which `runtime.js`
/// provides — so app `.ts` files loaded through the ESM graph (`load_graph` →`maybe_transform`) get
/// valid, runnable output with no esbuild/tsc dependency. The caller decides `legacy_decorators`
/// (project has `experimentalDecorators` AND the file uses a decorator).
pub fn transform_with(path: &Path, src: &str, legacy_decorators: bool) -> Result<String, String> {
    emit(path, src, legacy_decorators, None).map(|(code, _)| code)
}

/// `transform` with a source map: the code and the map's `mappings` (test locations,
/// location.rs).
pub fn transform_mapped(path: &Path, src: &str) -> Result<(String, String), String> {
    emit(path, src, false, Some(mappings_of)).map(|(code, map)| (code, map.unwrap_or_default()))
}

fn mappings_of(map: &oxc_sourcemap::SourceMap) -> String {
    map.to_json().mappings
}

fn json_of(map: &oxc_sourcemap::SourceMap) -> String {
    map.to_json_string()
}

/// `transform` with its whole source map as JSON (`module.stripTypeScriptTypes` in transform
/// mode).
pub fn transform_map_json(path: &Path, src: &str) -> Result<(String, String), String> {
    emit(path, src, false, Some(json_of)).map(|(code, map)| (code, map.unwrap_or_default()))
}

/// The `transform_with` pipeline; `render_map` also returns the codegen source map, as it renders it.
fn emit(
    path: &Path,
    src: &str,
    legacy_decorators: bool,
    render_map: Option<fn(&oxc_sourcemap::SourceMap) -> String>,
) -> Result<(String, Option<String>), String> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path).map_err(|e| format!("source type: {e:?}"))?;

    let parsed = Parser::new(&allocator, src, source_type).parse();
    if !parsed.errors.is_empty() {
        return Err(format!("parse errors: {:?}", parsed.errors));
    }
    let mut program = parsed.program;

    // semantic pass produces the scoping the transformer needs for correct renaming
    let scoping = semantic_scoping(&program);

    let mut options = TransformOptions::default();
    if legacy_decorators {
        // Match `transform_decorators_with_metadata` (and `esm_cjs::emit_with`): legacy decorators,
        // metadata, no strict-null elision, helpers as global `babelHelpers.*`.
        options.decorator.legacy = true;
        options.decorator.emit_decorator_metadata = true;
        options.decorator.strict_null_checks = false;
        options.helper_loader.mode = HelperLoaderMode::External;
    }
    let ret =
        Transformer::new(&allocator, path, &options).build_with_scoping(scoping, &mut program);
    if !ret.errors.is_empty() {
        return Err(format!("transform errors: {:?}", ret.errors));
    }

    let options = oxc_codegen::CodegenOptions {
        source_map_path: render_map.map(|_| path.to_path_buf()),
        ..Default::default()
    };
    let out = Codegen::new().with_options(options).build(&program);
    Ok((
        out.code,
        out.map
            .as_ref()
            .zip(render_map)
            .map(|(map, render)| render(map)),
    ))
}

/// Transform a TS file lowering legacy decorators + `emitDecoratorMetadata` in-process via oxc
/// — esbuild cannot emit decorator metadata, which NestJS / Mongoose (`@Injectable`, `@Prop`,
/// `@Controller`) need at runtime: without `design:type` / `design:paramtypes` the class
/// decorators throw at load (e.g. "Cannot determine a type for the X field"). Returns ESM JS
/// (module syntax preserved) with helpers inlined; the runner runs a second esbuild
/// `--format=cjs` pass to convert it for the module loader. Requires `reflect-metadata` loaded
/// so `Reflect.metadata` exists.
pub fn transform_decorators_with_metadata(path: &Path, src: &str) -> Result<String, String> {
    emit_decorator_metadata(path, src, false)
}

/// The metadata fallback with an inline original-source map for esbuild to compose.
pub fn transform_decorators_with_metadata_mapped(path: &Path, src: &str) -> Result<String, String> {
    emit_decorator_metadata(path, src, true)
}

fn emit_decorator_metadata(path: &Path, src: &str, with_map: bool) -> Result<String, String> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path).map_err(|e| format!("source type: {e:?}"))?;

    let parsed = Parser::new(&allocator, src, source_type).parse();
    if !parsed.errors.is_empty() {
        return Err(format!("parse errors: {:?}", parsed.errors));
    }
    let mut program = parsed.program;
    let scoping = semantic_scoping(&program);

    let mut options = TransformOptions::default();
    // oxc 0.134's CommonJS module transform is a no-op, so we leave imports as ESM and let a
    // second esbuild `--format=cjs` pass (in the runner) convert module syntax. oxc's job here is
    // purely TS + legacy decorators + metadata lowering.
    let _ = Module::CommonJS;
    options.decorator.legacy = true;
    options.decorator.emit_decorator_metadata = true;
    // Match TypeScript's metadata serialization: `T | null` / `T | undefined` (incl. optional
    // `x?: T`) emit the constructor of `T`, not `Object`. With oxc's `strict_null_checks = true`
    // those become `Object`, which breaks runtime type inference (Mongoose @Prop: "Cannot
    // determine a type for the X field"). `false` elides null/undefined to mirror tsc/ts-jest.
    options.decorator.strict_null_checks = false;
    // oxc 0.134 panics on Inline helper mode (`unreachable!`). Use External mode: the decorator
    // helpers are emitted as `babelHelpers.decorate / decorateParam / decorateMetadata(...)`,
    // which the runtime provides as a global `babelHelpers` object (standard tslib semantics).
    options.helper_loader.mode = HelperLoaderMode::External;

    let ret =
        Transformer::new(&allocator, path, &options).build_with_scoping(scoping, &mut program);
    if !ret.errors.is_empty() {
        return Err(format!("transform errors: {:?}", ret.errors));
    }
    let out = Codegen::new()
        .with_options(oxc_codegen::CodegenOptions {
            source_map_path: with_map.then(|| path.to_path_buf()),
            ..Default::default()
        })
        .build(&program);
    let mut code = out.code;
    if let Some(map) = out.map {
        code.push_str("\n//# sourceMappingURL=");
        code.push_str(&map.to_data_url());
        code.push('\n');
    }
    Ok(code)
}

/// `code` (the transformed mock prepass, a classic script) with each `import.meta` replaced by
/// `import_meta_expr` (the entry's). Code that does not parse is returned unchanged.
pub fn replace_import_meta(code: &str, import_meta_expr: &str) -> String {
    use oxc_ast_visit::Visit;
    struct Metas(Vec<(u32, u32)>);
    impl<'a> Visit<'a> for Metas {
        fn visit_meta_property(&mut self, it: &oxc_ast::ast::MetaProperty<'a>) {
            if it.meta.name == "import" {
                self.0.push((it.span.start, it.span.end));
            }
        }
    }
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, code, SourceType::mjs()).parse();
    if !parsed.errors.is_empty() {
        return code.to_string();
    }
    let mut metas = Metas(Vec::new());
    metas.visit_program(&parsed.program);
    let mut out = code.to_string();
    for (start, end) in metas.0.into_iter().rev() {
        out.replace_range(start as usize..end as usize, import_meta_expr);
    }
    out
}

/// The free `__filename` / `__dirname` of an esbuild package bundle, by position; `true` marks a
/// shorthand property, which keeps its name as the key.
struct FreePaths {
    references: std::collections::HashSet<oxc_semantic::ReferenceId>,
    found: Vec<(u32, u32, bool)>,
}

impl FreePaths {
    fn push(&mut self, id: &oxc_ast::ast::IdentifierReference, shorthand: bool) {
        let free = id
            .reference_id
            .get()
            .is_some_and(|reference| self.references.remove(&reference));
        if free {
            self.found.push((id.span.start, id.span.end, shorthand));
        }
    }
}

impl<'a> oxc_ast_visit::Visit<'a> for FreePaths {
    fn visit_object_property(&mut self, it: &oxc_ast::ast::ObjectProperty<'a>) {
        if let (true, oxc_ast::ast::Expression::Identifier(id)) = (it.shorthand, &it.value) {
            self.push(id, true);
        }
        oxc_ast_visit::walk::walk_object_property(self, it);
    }
    fn visit_assignment_target_property_identifier(
        &mut self,
        it: &oxc_ast::ast::AssignmentTargetPropertyIdentifier<'a>,
    ) {
        self.push(&it.binding, true);
        oxc_ast_visit::walk::walk_assignment_target_property_identifier(self, it);
    }
    fn visit_identifier_reference(&mut self, it: &oxc_ast::ast::IdentifierReference<'a>) {
        self.push(it, false);
    }
}

/// Where each file of an esbuild bundle starts: esbuild names it in a `// <path from the root>`
/// comment.
fn bundled_files(code: &str, root: &Path) -> Vec<(usize, std::path::PathBuf)> {
    let mut at = 0;
    let mut files = Vec::new();
    for line in code.split_inclusive('\n') {
        if let Some(rel) = line.trim_end().strip_prefix("// ") {
            let file = root.join(rel);
            if file.is_file() {
                files.push((at, file));
            }
        }
        at += line.len();
    }
    files
}

/// The free `__filename` / `__dirname` of `code`, in order, and where its first statement after
/// the directives starts; none when it does not parse.
fn free_paths(code: &str) -> (Vec<(u32, u32, bool)>, usize) {
    use oxc_ast_visit::Visit;
    use oxc_span::GetSpan;
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, code, SourceType::cjs()).parse();
    if !parsed.errors.is_empty() {
        return (Vec::new(), 0);
    }
    let scoping = SemanticBuilder::new()
        .build(&parsed.program)
        .semantic
        .into_scoping();
    let references = scoping
        .root_unresolved_references()
        .iter()
        .filter(|(name, _)| matches!(name.as_str(), "__dirname" | "__filename"))
        .flat_map(|(_, ids)| ids.iter().copied())
        .collect();
    let mut paths = FreePaths {
        references,
        found: Vec::new(),
    };
    paths.visit_program(&parsed.program);
    paths.found.sort_unstable();
    let body = parsed.program.body.first();
    (
        paths.found,
        body.map_or(0, |first| first.span().start as usize),
    )
}

/// `name` in `file`, which a package may also assign: a variable of its own.
fn module_path_variable(name: &str, index: usize, shorthand: bool) -> String {
    let variable = format!("__tt{name}{index}");
    if shorthand {
        format!("{name}: {variable}")
    } else {
        variable
    }
}

/// What gives that variable its value.
fn module_path_value(name: &str, index: usize, file: &Path) -> String {
    let path = match name {
        "__dirname" => file.parent().unwrap_or(file),
        _ => file,
    };
    let literal = serde_json::Value::from(path.to_string_lossy());
    format!(
        "var {} = {literal}; ",
        module_path_variable(name, index, false)
    )
}

/// An esbuild package bundle runs in its entry's CommonJS wrapper: give each bundled file its own
/// `__filename` and `__dirname`, as Node does.
pub fn fill_module_paths(code: String, root: &Path) -> String {
    if !code.contains("__dirname") && !code.contains("__filename") {
        return code;
    }
    let files = bundled_files(&code, root);
    let (paths, body) = free_paths(&code);
    let mut out = code.clone();
    let mut values = std::collections::BTreeSet::new();
    for (start, end, shorthand) in paths.into_iter().rev() {
        let (start, end) = (start as usize, end as usize);
        if let Some(index) = files.iter().rposition(|(at, _)| *at <= start) {
            let name = &code[start..end];
            out.replace_range(start..end, &module_path_variable(name, index, shorthand));
            values.insert(module_path_value(name, index, &files[index].1));
        }
    }
    // on the first statement's line, so that every line keeps its number
    out.insert_str(body, &values.into_iter().collect::<String>());
    out
}

/// Whether Node loads `src` (a `.js` file with no package.json `"type"`) as an ES module — its
/// syntax detection: an `import` / `export` declaration or `import.meta`, or code that only
/// parses as a module (top-level `await`). Anything else is CommonJS; words in comments and
/// strings do not count.
pub fn has_module_syntax(src: &str) -> bool {
    let parses = |source_type: SourceType| {
        let allocator = Allocator::default();
        let parsed = Parser::new(&allocator, src, source_type.with_jsx(true)).parse();
        (
            parsed.module_record.has_module_syntax,
            parsed.errors.is_empty(),
        )
    };
    let (module_syntax, _) = parses(SourceType::unambiguous());
    module_syntax || (!parses(SourceType::cjs()).1 && parses(SourceType::mjs()).1)
}

/// Transform only when needed; otherwise return source unchanged.
pub fn maybe_transform(path: &Path, src: String) -> Result<String, String> {
    if needs_transform(path) {
        transform(path, &src)
    } else {
        Ok(src)
    }
}

#[cfg(test)]
#[path = "transform_tests.rs"]
mod tests;
