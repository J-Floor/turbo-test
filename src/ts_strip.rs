//! `module.stripTypeScriptTypes` (Node 22.13): the source with its type syntax blanked out, every
//! other character where it was, so line and column positions survive (`mode: 'strip'`); or the
//! oxc transform's JavaScript, enums and namespaces lowered (`mode: 'transform'`). Strip mode
//! refuses what needs a transform, as Node's does: enums, namespaces with values, parameter
//! properties, `import x = require()`, `export =` and `<T>x` assertions.

use oxc_allocator::Allocator;
use oxc_ast::ast::*;
use oxc_ast_visit::{walk, Visit};
use oxc_parser::Parser;
use oxc_span::{GetSpan, SourceType, Span};

/// Why a source could not be stripped; the message is the reason.
#[derive(Debug, PartialEq, Eq)]
pub enum StripError {
    Invalid(String),
    Unsupported(String),
}

const ENUM: &str = "TypeScript enum is not supported in strip-only mode";
const NAMESPACE: &str = "TypeScript namespace declaration is not supported in strip-only mode";
const MODULE: &str = "`module` keyword is not supported. Use `namespace` instead.";
const IMPORT_EQUALS: &str =
    "TypeScript import equals declaration is not supported in strip-only mode";
const EXPORT_EQUALS: &str = "TypeScript export assignment is not supported in strip-only mode";
const PARAMETER_PROPERTY: &str =
    "TypeScript parameter property is not supported in strip-only mode";
const ANGLE_ASSERTION: &str = "The angle-bracket syntax for type assertions, `<T>expr`, is not supported in type strip mode. Instead, use the 'as' syntax: `expr as T`.";

/// What strip mode does with a declaration.
enum Fate {
    Keep,
    Blank,
    Refuse(&'static str),
}

fn function_fate(function: &Function) -> Fate {
    if function.declare || function.body.is_none() {
        Fate::Blank
    } else {
        Fate::Keep
    }
}

fn module_fate(module: &TSModuleDeclaration) -> Fate {
    let namespace = module.kind == TSModuleDeclarationKind::Namespace;
    if module.declare || (namespace && module_holds_only_types(module)) {
        Fate::Blank
    } else if namespace {
        Fate::Refuse(NAMESPACE)
    } else {
        Fate::Refuse(MODULE)
    }
}

fn module_holds_only_types(module: &TSModuleDeclaration) -> bool {
    module.body.iter().all(|body| match body {
        TSModuleDeclarationBody::TSModuleDeclaration(inner) => {
            matches!(module_fate(inner), Fate::Blank)
        }
        TSModuleDeclarationBody::TSModuleBlock(block) => {
            block.body.iter().all(statement_is_type_only)
        }
    })
}

fn statement_is_type_only(statement: &Statement) -> bool {
    if let Some(declaration) = statement.as_declaration() {
        return matches!(declaration_fate(declaration), Fate::Blank);
    }
    match statement {
        Statement::ExportNamedDeclaration(export) => export_is_type_only(export),
        _ => false,
    }
}

fn export_is_type_only(export: &ExportNamedDeclaration) -> bool {
    let declared = export
        .declaration
        .as_ref()
        .is_some_and(|declaration| matches!(declaration_fate(declaration), Fate::Blank));
    declared || export.export_kind == ImportOrExportKind::Type
}

fn declaration_fate(declaration: &Declaration) -> Fate {
    match declaration {
        Declaration::VariableDeclaration(variable) if variable.declare => Fate::Blank,
        Declaration::ClassDeclaration(class) if class.declare => Fate::Blank,
        Declaration::FunctionDeclaration(function) => function_fate(function),
        Declaration::TSTypeAliasDeclaration(_)
        | Declaration::TSInterfaceDeclaration(_)
        | Declaration::TSGlobalDeclaration(_) => Fate::Blank,
        Declaration::TSEnumDeclaration(item) if item.declare => Fate::Blank,
        Declaration::TSEnumDeclaration(_) => Fate::Refuse(ENUM),
        Declaration::TSModuleDeclaration(module) => module_fate(module),
        Declaration::TSImportEqualsDeclaration(_) => Fate::Refuse(IMPORT_EQUALS),
        _ => Fate::Keep,
    }
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$'
}

struct Stripper<'s> {
    source: &'s str,
    ranges: Vec<(usize, usize)>,
    error: Option<StripError>,
}

impl<'s> Stripper<'s> {
    fn new(source: &'s str) -> Self {
        Stripper {
            source,
            ranges: Vec::new(),
            error: None,
        }
    }

    fn blank(&mut self, span: Span) {
        self.ranges.push((span.start as usize, span.end as usize));
    }

    fn refuse(&mut self, message: &str) {
        if self.error.is_none() {
            self.error = Some(StripError::Unsupported(message.to_owned()));
        }
    }

    fn next_token(&self, from: usize) -> usize {
        let bytes = self.source.as_bytes();
        let skipped = bytes[from.min(bytes.len())..]
            .iter()
            .take_while(|byte| byte.is_ascii_whitespace())
            .count();
        from + skipped
    }

    /// `span`, and the comma after it when one follows (a specifier in a list).
    fn blank_listed(&mut self, span: Span) {
        let mut end = span.end as usize;
        let after = self.next_token(end);
        if self.source.as_bytes().get(after) == Some(&b',') {
            end = after + 1;
        }
        self.ranges.push((span.start as usize, end));
    }

    /// The `?` or `!` marker after a name (past the `]` of a computed key).
    fn blank_marker(&mut self, name_end: u32, computed: bool, marker: u8) {
        let mut at = self.next_token(name_end as usize);
        if computed && self.source.as_bytes().get(at) == Some(&b']') {
            at = self.next_token(at + 1);
        }
        if self.source.as_bytes().get(at) == Some(&marker) {
            self.ranges.push((at, at + 1));
        }
    }

    /// The modifier keywords in `from..to` that are in `words`.
    fn blank_words(&mut self, from: u32, to: u32, words: &[&str]) {
        let (from, to) = (from as usize, to as usize);
        let bytes = self.source.as_bytes();
        let mut at = from;
        while at < to {
            let length = bytes[at..to]
                .iter()
                .take_while(|b| is_word_byte(**b))
                .count();
            if length == 0 {
                at += 1;
                continue;
            }
            if words.contains(&&self.source[at..at + length]) {
                self.ranges.push((at, at + length));
            }
            at += length;
        }
    }

    /// Blank a declaration (or refuse it); true when strip mode handled it.
    fn settle(&mut self, fate: Fate, span: Span) -> bool {
        match fate {
            Fate::Keep => false,
            Fate::Blank => {
                self.blank(span);
                true
            }
            Fate::Refuse(message) => {
                self.refuse(message);
                true
            }
        }
    }

    fn modifiers_before_key(&mut self, from: u32, key: &PropertyKey, words: &[&str]) {
        self.blank_words(from, key.span().start, words);
    }
}

fn member_words(
    accessibility: Option<TSAccessibility>,
    readonly: bool,
    over: bool,
) -> Vec<&'static str> {
    let mut words = Vec::new();
    match accessibility {
        Some(TSAccessibility::Private) => words.push("private"),
        Some(TSAccessibility::Protected) => words.push("protected"),
        Some(TSAccessibility::Public) => words.push("public"),
        None => {}
    }
    if readonly {
        words.push("readonly");
    }
    if over {
        words.push("override");
    }
    words
}

fn members_start(decorators: &[Decorator], span: Span) -> u32 {
    decorators
        .last()
        .map_or(span.start, |decorator| decorator.span.end)
}

impl<'a> Visit<'a> for Stripper<'_> {
    fn visit_declaration(&mut self, it: &Declaration<'a>) {
        if !self.settle(declaration_fate(it), it.span()) {
            walk::walk_declaration(self, it);
        }
    }

    fn visit_export_named_declaration(&mut self, it: &ExportNamedDeclaration<'a>) {
        let fate = match &it.declaration {
            _ if it.export_kind == ImportOrExportKind::Type => Fate::Blank,
            Some(declaration) => declaration_fate(declaration),
            None => Fate::Keep,
        };
        if !self.settle(fate, it.span) {
            walk::walk_export_named_declaration(self, it);
        }
    }

    fn visit_export_all_declaration(&mut self, it: &ExportAllDeclaration<'a>) {
        if it.export_kind == ImportOrExportKind::Type {
            self.blank(it.span);
        }
    }

    fn visit_export_default_declaration(&mut self, it: &ExportDefaultDeclaration<'a>) {
        let fate = match &it.declaration {
            ExportDefaultDeclarationKind::TSInterfaceDeclaration(_) => Fate::Blank,
            ExportDefaultDeclarationKind::FunctionDeclaration(function) => function_fate(function),
            _ => Fate::Keep,
        };
        if !self.settle(fate, it.span) {
            walk::walk_export_default_declaration(self, it);
        }
    }

    fn visit_import_declaration(&mut self, it: &ImportDeclaration<'a>) {
        if it.import_kind == ImportOrExportKind::Type {
            self.blank(it.span);
        } else {
            walk::walk_import_declaration(self, it);
        }
    }

    fn visit_import_specifier(&mut self, it: &ImportSpecifier<'a>) {
        if it.import_kind == ImportOrExportKind::Type {
            self.blank_listed(it.span);
        }
    }

    fn visit_export_specifier(&mut self, it: &ExportSpecifier<'a>) {
        if it.export_kind == ImportOrExportKind::Type {
            self.blank_listed(it.span);
        }
    }

    fn visit_statement(&mut self, it: &Statement<'a>) {
        match it {
            Statement::TSExportAssignment(_) => self.refuse(EXPORT_EQUALS),
            _ => walk::walk_statement(self, it),
        }
    }

    fn visit_ts_type_annotation(&mut self, it: &TSTypeAnnotation<'a>) {
        self.blank(it.span);
    }

    fn visit_ts_type_parameter_declaration(&mut self, it: &TSTypeParameterDeclaration<'a>) {
        self.blank(it.span);
    }

    fn visit_ts_type_parameter_instantiation(&mut self, it: &TSTypeParameterInstantiation<'a>) {
        self.blank(it.span);
    }

    fn visit_ts_as_expression(&mut self, it: &TSAsExpression<'a>) {
        self.visit_expression(&it.expression);
        self.blank(Span::new(it.expression.span().end, it.span.end));
    }

    fn visit_ts_satisfies_expression(&mut self, it: &TSSatisfiesExpression<'a>) {
        self.visit_expression(&it.expression);
        self.blank(Span::new(it.expression.span().end, it.span.end));
    }

    fn visit_ts_non_null_expression(&mut self, it: &TSNonNullExpression<'a>) {
        self.visit_expression(&it.expression);
        self.blank(Span::new(it.span.end - 1, it.span.end));
    }

    fn visit_ts_type_assertion(&mut self, _it: &TSTypeAssertion<'a>) {
        self.refuse(ANGLE_ASSERTION);
    }

    fn visit_ts_this_parameter(&mut self, it: &TSThisParameter<'a>) {
        self.blank_listed(it.span);
    }

    fn visit_ts_index_signature(&mut self, it: &TSIndexSignature<'a>) {
        self.blank(it.span);
    }

    fn visit_variable_declarator(&mut self, it: &VariableDeclarator<'a>) {
        if it.definite {
            self.blank_marker(it.id.span().end, false, b'!');
        }
        walk::walk_variable_declarator(self, it);
    }

    fn visit_formal_parameter(&mut self, it: &FormalParameter<'a>) {
        if it.accessibility.is_some() || it.readonly || it.r#override {
            self.refuse(PARAMETER_PROPERTY);
        }
        if it.optional {
            self.blank_marker(it.pattern.span().end, false, b'?');
        }
        walk::walk_formal_parameter(self, it);
    }

    fn visit_class(&mut self, it: &Class<'a>) {
        if it.r#abstract {
            let end = it
                .id
                .as_ref()
                .map_or(it.body.span.start, |id| id.span.start);
            self.blank_words(it.span.start, end, &["abstract"]);
        }
        if let (Some(first), Some(last)) = (it.implements.first(), it.implements.last()) {
            let before = &self.source[..first.span.start as usize];
            let keyword = before.rfind("implements").unwrap_or(0);
            self.ranges.push((keyword, last.span.end as usize));
        }
        walk::walk_class(self, it);
    }

    fn visit_method_definition(&mut self, it: &MethodDefinition<'a>) {
        let bodiless = it.value.body.is_none();
        if bodiless || it.r#type == MethodDefinitionType::TSAbstractMethodDefinition {
            self.blank(it.span);
            return;
        }
        let words = member_words(it.accessibility, false, it.r#override);
        self.modifiers_before_key(members_start(&it.decorators, it.span), &it.key, &words);
        if it.optional {
            self.blank_marker(it.key.span().end, it.computed, b'?');
        }
        walk::walk_method_definition(self, it);
    }

    fn visit_property_definition(&mut self, it: &PropertyDefinition<'a>) {
        if it.declare || it.r#type == PropertyDefinitionType::TSAbstractPropertyDefinition {
            self.blank(it.span);
            return;
        }
        let words = member_words(it.accessibility, it.readonly, it.r#override);
        self.modifiers_before_key(members_start(&it.decorators, it.span), &it.key, &words);
        if it.optional {
            self.blank_marker(it.key.span().end, it.computed, b'?');
        }
        if it.definite {
            self.blank_marker(it.key.span().end, it.computed, b'!');
        }
        walk::walk_property_definition(self, it);
    }
}

/// `source` with its TypeScript type syntax replaced by spaces (line breaks kept).
pub fn strip_types(source: &str) -> Result<String, StripError> {
    let allocator = Allocator::default();
    let parsed = Parser::new(&allocator, source, SourceType::ts()).parse();
    if let Some(error) = parsed.errors.first() {
        return Err(StripError::Invalid(error.message.to_string()));
    }
    let mut stripper = Stripper::new(source);
    stripper.visit_program(&parsed.program);
    match stripper.error {
        Some(error) => Err(error),
        None => Ok(blanked(source, &stripper.ranges)),
    }
}

fn blanked(source: &str, ranges: &[(usize, usize)]) -> String {
    let mut hidden = vec![false; source.len()];
    for (start, end) in ranges {
        hidden[*start..(*end).min(source.len())].fill(true);
    }
    let mut out = String::with_capacity(source.len());
    for (at, character) in source.char_indices() {
        let keep = !hidden[at] || character == '\n' || character == '\r';
        if keep {
            out.push(character);
        } else {
            out.extend(std::iter::repeat_n(' ', character.len_utf16()));
        }
    }
    out
}

/// `source` as JavaScript through the oxc transform (enums, namespaces and the other TypeScript
/// features lowered), with its source map as JSON when `with_map`.
pub fn transform_types(
    source: &str,
    with_map: bool,
) -> Result<(String, Option<String>), StripError> {
    let path = std::path::Path::new("input.ts");
    let result = if with_map {
        crate::transform::transform_map_json(path, source).map(|(code, map)| (code, Some(map)))
    } else {
        crate::transform::transform(path, source).map(|code| (code, None))
    };
    result.map_err(StripError::Invalid)
}

#[cfg(test)]
#[path = "ts_strip_tests.rs"]
mod tests;
