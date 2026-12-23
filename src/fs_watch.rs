//! The native half of the Node fs.watch shim: the watches of a test thread, and what they report.
//!
//! A watch has a key. `read` gives all that has happened since the last call, in the order of the
//! system: `[key, "rename" | "change" | "error", name]`. The name is one character for each byte,
//! because a file name need not be text; it is null when the system gave none.
use serde_json::{json, Value};
use std::io;
use std::path::Path;

#[cfg(target_os = "linux")]
#[path = "fs_watch_inotify.rs"]
mod backend;
#[cfg(not(target_os = "linux"))]
#[path = "fs_watch_notify.rs"]
mod backend;
/// Its tests run on every system.
#[cfg(all(test, target_os = "linux"))]
#[allow(dead_code)]
#[path = "fs_watch_notify.rs"]
mod other_systems;

#[cfg(unix)]
pub use backend::descriptor;
pub use backend::{has_events, has_pending_io, reset};

/// The events that wait for the guest: as many as inotify queues. What is beyond that is dropped, as
/// the kernel and libuv drop it, without a word.
const QUEUE: usize = 16384;

/// One character for each byte, Node's `latin1`.
fn byte_text(bytes: &[u8]) -> String {
    bytes.iter().map(|&byte| byte as char).collect()
}

fn key_of(args: &Value) -> io::Result<i64> {
    args["key"].as_i64().ok_or_else(|| missing("key"))
}

fn missing(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, format!("Missing watch {what}"))
}

fn operation(name: &str, args: &Value) -> io::Result<Value> {
    match name {
        "open" => {
            let path = args["path"].as_str().ok_or_else(|| missing("path"))?;
            // the path as the guest wrote it, before a change of folder was applied
            let given = args["given"].as_str().unwrap_or(path);
            let recursive = args["recursive"].as_bool().unwrap_or(false);
            backend::open(&crate::fs_path::of_byte_text(path), given, recursive)
                .map(|key| json!(key))
        }
        // whether one watch can cover the folders below its own
        "recursive" => Ok(json!(backend::RECURSIVE)),
        "read" => Ok(Value::Array(backend::read())),
        "close" => {
            backend::close(key_of(args)?);
            Ok(Value::Null)
        }
        _ => Err(missing("operation")),
    }
}

/// The parts of Node's error for `error`.
fn error_parts(error: &io::Error) -> Value {
    let (code, message) = match crate::runner::errno_name(error) {
        Some((code, message)) => (code, message.to_string()),
        None => ("EIO", error.to_string()),
    };
    json!({"code": code, "errno": error.raw_os_error().map(|number| -number), "message": message})
}

pub fn native_watch(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let name = args.get(0).to_rust_string_lossy(scope);
    let encoded = args.get(1).to_rust_string_lossy(scope);
    let result = serde_json::from_str(&encoded)
        .map_err(io::Error::from)
        .and_then(|args| operation(&name, &args));
    let value = match result {
        Ok(value) => json!({ "value": value }),
        Err(error) => json!({ "error": error_parts(&error) }),
    };
    if let Some(text) = v8::String::new(scope, &value.to_string()) {
        rv.set(text.into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_operations_are_refused() {
        assert!(operation("invalid", &json!({})).is_err());
        assert!(operation("open", &json!({})).is_err());
        assert!(operation("close", &json!({})).is_err());
        assert!(operation("close", &json!({ "key": 1 << 20 })).is_ok());
    }

    #[test]
    fn a_name_keeps_its_bytes() {
        assert_eq!(byte_text(b"a\xc3\xff"), "a\u{c3}\u{ff}");
    }

    #[test]
    fn an_error_has_the_code_number_and_text_of_node() {
        let error = operation("open", &json!({ "path": "/none/such" })).unwrap_err();
        let parts = error_parts(&error);
        assert_eq!(parts["code"], "ENOENT");
        assert_eq!(parts["errno"], -2);
        assert_eq!(parts["message"], "no such file or directory");
    }

    #[test]
    fn native_watch_returns_structured_errors_for_bad_input() {
        crate::runner::init_v8();
        let isolate = &mut v8::Isolate::new(crate::runner::framework_snapshot().create_params());
        v8::scope!(let scope, isolate);
        let context = v8::Context::new(scope, Default::default());
        let scope = &mut v8::ContextScope::new(scope, context);
        let callback = v8::Function::new(scope, native_watch).unwrap();
        let receiver = v8::undefined(scope);
        let operation = v8::String::new(scope, "close").unwrap();
        let input = v8::String::new(scope, "{}").unwrap();
        let result = callback
            .call(scope, receiver.into(), &[operation.into(), input.into()])
            .unwrap();
        let value: Value = serde_json::from_str(&result.to_rust_string_lossy(scope)).unwrap();
        assert_eq!(value["error"]["code"], "EIO");
        assert_eq!(value["error"]["message"], "Missing watch key");
        assert!(value.get("value").is_none());
    }
}
