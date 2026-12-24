//! Parts of the runtime that few files use. A context compiles one when it first asks for it, so
//! the others pay neither its time nor its memory.
use std::collections::HashMap;
use std::sync::Mutex;

/// Each part is one expression, the object of what it gives. It sees what the runtime declares.
fn source_of(part: &str) -> Option<&'static str> {
    Some(match part {
        "assert" => include_str!("node_assert_more.js"),
        "channel" => include_str!("node_broadcast_channel.js"),
        "crypto" => include_str!("node_crypto_more.js"),
        "events" => include_str!("node_events_more.js"),
        "http2" => include_str!("node_http2_facts.js"),
        "locks" => include_str!("node_locks.js"),
        "mime" => include_str!("node_mime.js"),
        "module" => include_str!("node_module_more.js"),
        "process" => include_str!("node_process_more.js"),
        "readline" => include_str!("node_readline_more.js"),
        "streams" => include_str!("node_stream_compose.js"),
        "urlpattern" => include_str!("node_url_pattern.js"),
        "v8" => include_str!("node_v8_more.js"),
        "util" => include_str!("node_util_more.js"),
        "util_pace" => include_str!("node_util_pace.js"),
        _ => return None,
    })
}

/// `__ttRuntimePart(name)`: runs the part in the current context and returns its value. The
/// JavaScript side (node_lazy.js) keeps it.
pub fn native_part(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    // compiled once in a process, as the backend is
    static CACHES: Mutex<Option<HashMap<String, Vec<u8>>>> = Mutex::new(None);
    let name = args.get(0).to_rust_string_lossy(scope);
    let Some(source) = source_of(&name) else {
        return;
    };
    let cached = CACHES
        .lock()
        .unwrap()
        .get_or_insert_default()
        .get(&name)
        .cloned();
    let code = v8::String::new(scope, source).unwrap();
    let script =
        crate::runtime_profile::compile_cached(scope, code, cached.as_deref().unwrap_or_default());
    // a part that throws leaves its error to the caller
    if let Some(value) = script.run(scope) {
        rv.set(value);
    }
    if cached.is_none() {
        if let Some(data) = script.get_unbound_script(scope).create_code_cache() {
            CACHES
                .lock()
                .unwrap()
                .get_or_insert_default()
                .insert(name, data.to_vec());
        }
    }
}
