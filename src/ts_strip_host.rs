//! The V8 side of `module.stripTypeScriptTypes` (strip logic: ts_strip.rs).

use crate::ts_strip::{strip_types, transform_types, StripError};

fn strings<'s>(scope: &mut v8::PinScope<'s, '_>, items: &[&str]) -> Vec<v8::Local<'s, v8::Value>> {
    items
        .iter()
        .map(|item| v8::String::new(scope, item).unwrap().into())
        .collect()
}

/// native __ttStripTypes(code, mode, sourceMap): `['ok', code, map]`, or `['invalid', message]`
/// for a source that does not parse and `['unsupported', message]` for syntax strip mode refuses.
pub fn native_strip_types(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let source = args.get(0).to_rust_string_lossy(scope);
    let mode = args.get(1).to_rust_string_lossy(scope);
    let outcome = if mode == "transform" {
        transform_types(&source, args.get(2).boolean_value(scope))
    } else {
        strip_types(&source).map(|code| (code, None))
    };
    let items = match &outcome {
        Ok((code, map)) => strings(scope, &["ok", code, map.as_deref().unwrap_or("")]),
        Err(StripError::Invalid(message)) => strings(scope, &["invalid", message]),
        Err(StripError::Unsupported(message)) => strings(scope, &["unsupported", message]),
    };
    rv.set(v8::Array::new_with_elements(scope, &items).into());
}
