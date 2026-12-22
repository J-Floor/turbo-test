//! The imports a hoisted `vi.mock` factory reads as soon as it runs.
//!
//! vitest turns a test file's static imports into dynamic ones that run in source order below
//! the hoisted mocks, so a factory, which runs when its module is first imported, can read the
//! imports above that one. The mock prepass runs factories before the file, so it loads those
//! imports itself. A name the factory only reads later (inside a function it returns) is left to
//! the file's own binding, and an import of a mocked module, or one below it, is not loaded: the
//! factory fails on it as in vitest.

use std::path::Path;

use oxc_allocator::Allocator;
use oxc_ast::ast::{
    Argument, ArrowFunctionExpression, CallExpression, Expression, Function, IdentifierReference,
    ImportDeclaration, ImportDeclarationSpecifier, Statement,
};
use oxc_ast_visit::{walk, Visit};
use oxc_parser::Parser;
use oxc_semantic::ScopeFlags;
use oxc_span::SourceType;

#[derive(Debug, PartialEq)]
pub struct EagerImport {
    pub local: String,
    pub spec: String,
    /// The imported name; None for a namespace import.
    pub name: Option<String>,
}

/// The names read at the top of a factory's own body (not inside a function nested in it).
#[derive(Default)]
struct Reads {
    depth: u32,
    names: Vec<String>,
}
impl<'a> Visit<'a> for Reads {
    fn visit_function(&mut self, function: &Function<'a>, flags: ScopeFlags) {
        self.depth += 1;
        walk::walk_function(self, function, flags);
        self.depth -= 1;
    }
    fn visit_arrow_function_expression(&mut self, arrow: &ArrowFunctionExpression<'a>) {
        self.depth += 1;
        walk::walk_arrow_function_expression(self, arrow);
        self.depth -= 1;
    }
    fn visit_identifier_reference(&mut self, id: &IdentifierReference<'a>) {
        if self.depth == 1 {
            self.names.push(id.name.to_string());
        }
    }
}

/// The mocked specifiers of the file's `vi.mock` calls and what their factories read.
#[derive(Default)]
struct Mocks {
    specs: Vec<String>,
    reads: Reads,
}
fn is_vi_mock(call: &CallExpression<'_>) -> bool {
    let Expression::StaticMemberExpression(member) = call.callee.without_parentheses() else {
        return false;
    };
    matches!(member.property.name.as_str(), "mock" | "doMock")
        && matches!(&member.object, Expression::Identifier(object) if matches!(object.name.as_str(), "vi" | "vitest"))
}
impl<'a> Visit<'a> for Mocks {
    fn visit_call_expression(&mut self, call: &CallExpression<'a>) {
        if is_vi_mock(call) {
            self.mock(call);
        }
        walk::walk_call_expression(self, call);
    }
}
impl Mocks {
    fn mock<'a>(&mut self, call: &CallExpression<'a>) {
        if let Some(Argument::StringLiteral(spec)) = call.arguments.first() {
            self.specs.push(spec.value.to_string());
        }
        if let Some(factory) = call.arguments.get(1).and_then(Argument::as_expression) {
            self.reads.visit_expression(factory);
        }
    }
}

fn imported(specifier: &ImportDeclarationSpecifier<'_>) -> (String, Option<String>) {
    match specifier {
        ImportDeclarationSpecifier::ImportSpecifier(s) => (
            s.local.name.to_string(),
            Some(s.imported.name().to_string()),
        ),
        ImportDeclarationSpecifier::ImportDefaultSpecifier(s) => {
            (s.local.name.to_string(), Some("default".to_string()))
        }
        ImportDeclarationSpecifier::ImportNamespaceSpecifier(s) => (s.local.name.to_string(), None),
    }
}

fn add_eager(import: &ImportDeclaration<'_>, reads: &[String], out: &mut Vec<EagerImport>) {
    for specifier in import.specifiers.iter().flatten() {
        let (local, name) = imported(specifier);
        if reads.contains(&local) {
            let spec = import.source.value.to_string();
            out.push(EagerImport { local, spec, name });
        }
    }
}

/// An import the prepass may load: one with values, not of the test API.
fn loadable(import: &ImportDeclaration<'_>) -> bool {
    !import.import_kind.is_type()
        && !matches!(import.source.value.as_str(), "vitest" | "@jest/globals")
}

/// The imports of `src` (the file `path`) to load before its factories run, in source order.
pub fn eager_imports(path: &Path, src: &str) -> Vec<EagerImport> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path).unwrap_or_default();
    let parsed = Parser::new(&allocator, src, source_type).parse();
    let mut mocks = Mocks::default();
    mocks.visit_program(&parsed.program);
    let mut out = Vec::new();
    let imports = parsed.program.body.iter().filter_map(|s| match s {
        Statement::ImportDeclaration(import) if loadable(import) => Some(import),
        _ => None,
    });
    // up to the first import of a mocked module: that one runs the factory
    for import in imports.take_while(|i| !mocks.specs.contains(&i.source.value.to_string())) {
        add_eager(import, &mocks.reads.names, &mut out);
    }
    out
}

fn quoted(text: &str) -> String {
    crate::runner::js_string_literal(text)
}

/// The async global that loads the imports one after the other into `__ttFactoryImports`.
pub fn preload_script(imports: &[EagerImport]) -> String {
    let loads: String = imports
        .iter()
        .map(|i| format!("out.push(await import({}));", quoted(&i.spec)))
        .collect();
    format!(
        "globalThis.__ttPreloadImports = async () => {{ const out = globalThis.__ttFactoryImports = []; try {{ {loads} }} catch (error) {{}} }};"
    )
}

/// The factories' names, bound to what `preload_script` loaded.
pub fn declarations(imports: &[EagerImport]) -> String {
    imports
        .iter()
        .enumerate()
        .map(|(at, i)| {
            let member = i
                .name
                .as_ref()
                .map_or(String::new(), |name| format!("?.[{}]", quoted(name)));
            format!(
                "const {} = globalThis.__ttFactoryImports[{at}]{member};\n",
                i.local
            )
        })
        .collect()
}

/// The same imports as statements, for a prepass module that already imports `vi` and `React`.
pub fn import_lines(imports: &[EagerImport]) -> String {
    imports
        .iter()
        .filter(|i| !matches!(i.local.as_str(), "vi" | "React"))
        .map(|i| {
            let binding = match &i.name {
                Some(name) => format!("{{ {} as {} }}", quoted(name), i.local),
                None => format!("* as {}", i.local),
            };
            format!("import {binding} from {};\n", quoted(&i.spec))
        })
        .collect()
}

#[cfg(test)]
#[path = "mock_imports_tests.rs"]
mod tests;
