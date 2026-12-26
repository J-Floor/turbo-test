//! The `@module-tag` comments of a test file: the tags of all its tests (Vitest's test tags).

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
#[path = "module_tags_tests.rs"]
mod tests;
