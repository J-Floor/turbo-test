//! Vitest's test tags, read from the config: `test.tags` (the tag definitions),
//! `test.tagsFilter` and `test.strictTags`. The config is parsed (oxc), not evaluated: the
//! values must be written as literals, and a `tags` or `tagsFilter` that is not is an error,
//! never silently ignored.

use oxc_allocator::Allocator;
use oxc_ast::ast::{Expression, ObjectProperty, ObjectPropertyKind};
use oxc_ast_visit::{walk, Visit};
use oxc_parser::Parser;
use oxc_span::SourceType;
use std::path::Path;

/// Numeric tag options the runtime applies to the tests that carry the tag.
const NUMERIC_KEYS: [&str; 4] = ["priority", "timeout", "retry", "repeats"];

const FILTER_NOT_ARRAY: &str =
    "test.tagsFilter must be an array of expression strings (a plain string is an error in Vitest)";

/// What the config says about tags.
#[derive(Debug, Default, PartialEq)]
pub struct TagsConfig {
    /// `test.tags` as a JSON array, when the config has it.
    pub definitions: Option<String>,
    /// `test.tagsFilter`: the expressions.
    pub filter: Vec<String>,
    /// `test.strictTags: false`.
    pub strict_off: bool,
}

/// The first `tags`, `tagsFilter` and `strictTags` properties of the config, as they are met.
#[derive(Default)]
struct Finder {
    config: TagsConfig,
    error: Option<String>,
    seen: [bool; 3],
}

impl Finder {
    /// Keep the first error; `set` stores a value that was read.
    fn take<T>(&mut self, read: Result<T, String>, set: impl FnOnce(&mut TagsConfig, T)) {
        match read {
            Ok(value) => set(&mut self.config, value),
            Err(error) => {
                self.error.get_or_insert(error);
            }
        }
    }

    /// Mark property `index` (0 tags, 1 tagsFilter, 2 strictTags) as met; false when it was.
    fn first(&mut self, index: usize) -> bool {
        !std::mem::replace(&mut self.seen[index], true)
    }
}

impl<'a> Visit<'a> for Finder {
    fn visit_object_property(&mut self, it: &ObjectProperty<'a>) {
        let name = it.key.static_name();
        match name.as_deref() {
            Some("tags") if self.first(0) => {
                self.take(definitions(it), |c, defs| c.definitions = Some(defs));
            }
            Some("tagsFilter") if self.first(1) => {
                self.take(filter(&it.value), |c, filter| c.filter = filter);
            }
            Some("strictTags") if self.first(2) => {
                self.config.strict_off = is_false(&it.value);
            }
            _ => walk::walk_object_property(self, it),
        }
    }
}

/// Read the tag settings of the config `text` (the file at `path`).
pub fn read(text: &str, path: &Path) -> Result<TagsConfig, String> {
    let allocator = Allocator::default();
    let source_type = SourceType::from_path(path).unwrap_or_default();
    let parsed = Parser::new(&allocator, text, source_type).parse();
    if let Some(error) = parsed.errors.first() {
        let mentions_tags = ["tags", "tagsFilter", "strictTags"]
            .iter()
            .any(|key| text.contains(key));
        let message = format!("could not parse the config to read its tags: {error}");
        return if mentions_tags {
            Err(message)
        } else {
            Ok(TagsConfig::default())
        };
    }
    let mut finder = Finder::default();
    finder.visit_program(&parsed.program);
    match finder.error {
        Some(error) => Err(error),
        None => Ok(finder.config),
    }
}

/// Whether `expr` is the literal `false`.
fn is_false(expr: &Expression) -> bool {
    matches!(expr.get_inner_expression(), Expression::BooleanLiteral(b) if !b.value)
}

/// The value of a string literal, or of a template literal without substitutions.
fn string_value(expr: &Expression) -> Option<String> {
    match expr.get_inner_expression() {
        Expression::StringLiteral(s) => Some(s.value.to_string()),
        Expression::TemplateLiteral(t) if t.expressions.is_empty() => t
            .quasis
            .first()?
            .value
            .cooked
            .as_ref()
            .map(|c| c.to_string()),
        _ => None,
    }
}

/// A numeric literal (`30000`, `1.5`) or `Infinity`, as JSON (`Infinity` has none: a string).
fn number_value(expr: &Expression) -> Option<serde_json::Value> {
    match expr.get_inner_expression() {
        Expression::NumericLiteral(n) => serde_json::Number::from_f64(n.value).map(Into::into),
        Expression::Identifier(id) if id.name == "Infinity" => Some("Infinity".into()),
        _ => None,
    }
}

/// The JSON of tag option `key` written as `value`: `name` and `description` must be string
/// literals, the numeric options number literals; other keys are not read.
fn option_value(key: &str, value: &Expression) -> Result<Option<serde_json::Value>, String> {
    let invalid = || format!("the tag definition option `{key}` must be a literal");
    if matches!(key, "name" | "description") {
        return string_value(value)
            .map(|v| Some(v.into()))
            .ok_or_else(invalid);
    }
    if NUMERIC_KEYS.contains(&key) {
        return number_value(value).map(Some).ok_or_else(invalid);
    }
    Ok(None)
}

/// One `key: value` property of a tag definition into `def`.
fn definition_property(
    def: &mut serde_json::Map<String, serde_json::Value>,
    property: &ObjectPropertyKind,
) -> Result<(), String> {
    let ObjectPropertyKind::ObjectProperty(p) = property else {
        return Err("a tag definition property must be `key: value`".to_string());
    };
    if p.shorthand || p.method {
        return Err("a tag definition property must be `key: value`".to_string());
    }
    let Some(key) = p.key.static_name() else {
        return Ok(());
    };
    if let Some(value) = option_value(&key, &p.value)? {
        def.insert(key.to_string(), value);
    }
    Ok(())
}

/// One tag definition (`{ name: 'slow', timeout: 30000 }`) as JSON.
fn definition(expr: &Expression) -> Result<serde_json::Value, String> {
    let Expression::ObjectExpression(object) = expr.get_inner_expression() else {
        return Err("a tag definition must be an object literal".to_string());
    };
    let mut def = serde_json::Map::new();
    for property in &object.properties {
        definition_property(&mut def, property)?;
    }
    if def.contains_key("name") {
        return Ok(def.into());
    }
    Err("a tag definition needs a `name` string literal".to_string())
}

/// `test.tags` as a JSON array: `[{ name, description?, priority?, timeout?, retry?, repeats? }]`.
fn definitions(property: &ObjectProperty) -> Result<String, String> {
    let unsupported = unsupported_definitions;
    let Expression::ArrayExpression(list) = property.value.get_inner_expression() else {
        let why = if property.shorthand {
            "a shorthand property"
        } else {
            "not an array literal"
        };
        return Err(unsupported(why));
    };
    let mut defs = Vec::new();
    for element in &list.elements {
        let Some(expr) = element.as_expression() else {
            return Err(unsupported("a tag definition must be an object literal"));
        };
        defs.push(definition(expr).map_err(|why| unsupported(&why))?);
    }
    Ok(serde_json::Value::Array(defs).to_string())
}

fn unsupported_definitions(why: &str) -> String {
    format!("test.tags must be an array of object literals ({why}); this runner reads only literal tag definitions")
}

/// A tag option of the resolved config: a number, or `"Infinity"` (JSON has no infinity, the
/// config host writes it as that string).
fn resolved_number(value: &serde_json::Value) -> Option<serde_json::Value> {
    match value {
        serde_json::Value::Number(_) => Some(value.clone()),
        serde_json::Value::String(s) if s == "Infinity" => Some(value.clone()),
        _ => None,
    }
}

/// One tag definition of the resolved config, with the checks and messages of `definition`.
fn resolved_definition(value: &serde_json::Value) -> Result<serde_json::Value, String> {
    let Some(object) = value.as_object() else {
        return Err("a tag definition must be an object literal".to_string());
    };
    let mut def = serde_json::Map::new();
    for (key, option) in object {
        let invalid = || format!("the tag definition option `{key}` must be a literal");
        if matches!(key.as_str(), "name" | "description") {
            if !option.is_string() {
                return Err(invalid());
            }
            def.insert(key.clone(), option.clone());
        } else if NUMERIC_KEYS.contains(&key.as_str()) {
            def.insert(key.clone(), resolved_number(option).ok_or_else(invalid)?);
        }
    }
    if def.contains_key("name") {
        return Ok(def.into());
    }
    Err("a tag definition needs a `name` string literal".to_string())
}

/// The tag settings of a resolved config's projects (`tags`, `tagsFilter`, `strictTags`), checked
/// as `read` checks a config file. The settings are run-wide, so the projects that set one must
/// agree on it.
pub fn read_resolved<'a>(
    projects: impl Iterator<Item = &'a serde_json::Value> + Clone,
) -> Result<TagsConfig, String> {
    let shared = |key: &str| -> Result<Option<&'a serde_json::Value>, String> {
        let mut values: Vec<&serde_json::Value> = Vec::new();
        for value in projects.clone().filter_map(|p| p.get(key)) {
            if !values.contains(&value) {
                values.push(value);
            }
        }
        if values.len() > 1 {
            return Err(format!("resolved projects differ in {key}; unsupported"));
        }
        Ok(values.first().copied())
    };
    let mut config = TagsConfig::default();
    if let Some(tags) = shared("tags")? {
        let list = tags
            .as_array()
            .ok_or_else(|| unsupported_definitions("not an array literal"))?;
        let defs = list
            .iter()
            .map(|d| resolved_definition(d).map_err(|why| unsupported_definitions(&why)))
            .collect::<Result<Vec<_>, _>>()?;
        if !defs.is_empty() {
            config.definitions = Some(serde_json::Value::Array(defs).to_string());
        }
    }
    if let Some(filter) = shared("tagsFilter")? {
        let list = filter
            .as_array()
            .ok_or_else(|| FILTER_NOT_ARRAY.to_string())?;
        config.filter = list
            .iter()
            .map(|item| {
                item.as_str()
                    .map(String::from)
                    .ok_or_else(|| "test.tagsFilter must hold string literals".to_string())
            })
            .collect::<Result<_, _>>()?;
    }
    config.strict_off = shared("strictTags")?.is_some_and(|v| v == &serde_json::Value::Bool(false));
    Ok(config)
}

/// `test.tagsFilter`: an array of expression strings, as Vitest requires (a string is an
/// error there).
fn filter(value: &Expression) -> Result<Vec<String>, String> {
    let Expression::ArrayExpression(list) = value.get_inner_expression() else {
        return Err(FILTER_NOT_ARRAY.to_string());
    };
    list.elements
        .iter()
        .map(|element| {
            element
                .as_expression()
                .and_then(string_value)
                .ok_or_else(|| "test.tagsFilter must hold string literals".to_string())
        })
        .collect()
}

/// `\w` of a JavaScript regular expression.
fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// Whether there is a `\b` between `before` and `after` (either may be missing).
fn word_boundary(before: Option<char>, after: Option<char>) -> bool {
    before.is_some_and(is_word) != after.is_some_and(is_word)
}

/// Vitest's `([\w\-/]+)\b` after `@module-tag\s+`: the longest run of `[\w\-/]` that ends on a
/// word boundary (the regex gives characters back until one does).
fn tag_run(name: &str) -> Option<&str> {
    let run = name
        .find(|c: char| !(is_word(c) || c == '-' || c == '/'))
        .map_or(name, |end| &name[..end]);
    let mut end = run.len();
    while end > 0 {
        let after = name[end..].chars().next();
        if word_boundary(run[..end].chars().next_back(), after) {
            return Some(&run[..end]);
        }
        end -= run[..end].chars().next_back().map_or(1, char::len_utf8);
    }
    None
}

/// The tag after the `@module-tag` at `at` of `src`, with the offset where the match ends.
fn module_tag_at(src: &str, at: usize) -> Option<(String, usize)> {
    let rest = &src[at + "@module-tag".len()..];
    let name = rest.trim_start();
    if name.len() == rest.len() {
        return None;
    }
    let tag = tag_run(name)?;
    Some((tag.to_string(), src.len() - name.len() + tag.len()))
}

/// The tags a test file declares in its comments, as Vitest finds them: each
/// `(//|*)\s*@module-tag\s+([\w\-/]+)\b` match, searching on after the previous one.
pub fn module_tags(src: &str) -> Vec<String> {
    let mut tags = Vec::new();
    let mut from = 0;
    while let Some(rel) = src[from..].find("@module-tag") {
        let at = from + rel;
        let head = src[from..at].trim_end();
        let found = (head.ends_with("//") || head.ends_with('*'))
            .then(|| module_tag_at(src, at))
            .flatten();
        match found {
            Some((tag, end)) => {
                tags.push(tag);
                from = end;
            }
            None => from = at + 1,
        }
    }
    tags
}

#[cfg(test)]
#[path = "tags_config_tests.rs"]
mod tests;
