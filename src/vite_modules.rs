//! Natives for the Vite module runner (`src/vite_runner.js`, `TURBO_VITE_MODULES=1`): a
//! synchronous request to the project's Vite transform service, and the compile of one module
//! wrapped exactly as Vitest's evaluator wraps it.
use std::path::Path;

pub fn enabled() -> bool {
    std::env::var("TURBO_VITE_MODULES").as_deref() == Ok("1")
}

fn throw(scope: &mut v8::PinScope, message: &str) {
    let text = v8::String::new(scope, message).unwrap();
    let error = v8::Exception::error(scope, text);
    scope.throw_exception(error);
}

/// `__ttViteRequest(json) -> json`: one request/reply with the Vite host.
fn vite_request(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let message = args.get(0).to_rust_string_lossy(scope);
    match crate::vite_host::request(&message) {
        Ok(reply) => {
            let Some(value) = v8::String::new(scope, &reply) else {
                return throw(scope, "turbo-test: Vite host reply too large");
            };
            rv.set(value.into());
        }
        Err(error) => throw(scope, &format!("turbo-test: Vite host: {error}")),
    }
}

/// `__ttViteCompile(wrapped, filename, file, prefixLength, coverageMap) -> function`: compile
/// Vitest's wrapper around the module code under the module's name (stack frames, V8 coverage
/// URL) and evaluate it to the wrapper's async function. The run unit records the code with
/// its wrapper offset and the source map coverage reads for it.
fn vite_compile(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let wrapped = args.get(0).to_rust_string_lossy(scope);
    let filename = args.get(1).to_rust_string_lossy(scope);
    let file = args.get(2).to_rust_string_lossy(scope);
    let prefix = args.get(3).integer_value(scope).unwrap_or(0) as usize;
    let map = args.get(4).to_rust_string_lossy(scope);
    let Some(code) = v8::String::new(scope, &wrapped) else {
        return throw(scope, "turbo-test: module too large");
    };
    let name = v8::String::new(scope, &filename).unwrap();
    let origin = v8::ScriptOrigin::new(
        scope,
        name.into(),
        0,
        -(prefix as i32),
        false,
        123,
        None,
        false,
        false,
        false,
        None,
    );
    let Some(script) = v8::Script::compile(scope, code, Some(&origin)) else {
        return;
    };
    if crate::jos_run::enabled()
        && !file.contains("/node_modules/")
        && !filename.contains('?')
        && !filename.starts_with('\0')
    {
        let close = "\n}}";
        crate::jos_run::record_script_mapped(
            Path::new(&file),
            script.script_id(),
            &wrapped,
            &wrapped[..prefix],
            close,
            (!map.is_empty()).then_some(map.as_bytes()),
        );
    }
    if let Some(function) = script.run(scope) {
        rv.set(function);
    }
}

fn bind(
    scope: &mut v8::PinScope,
    global: v8::Local<v8::Object>,
    name: &str,
    function: impl v8::MapFnTo<v8::FunctionCallback>,
) {
    let template = v8::FunctionTemplate::new(scope, function);
    let value = template.get_function(scope).unwrap();
    let key = v8::String::new(scope, name).unwrap();
    global.set(scope, key.into(), value.into());
}

pub(crate) fn install(scope: &mut v8::PinScope, global: v8::Local<v8::Object>) {
    bind(scope, global, "__ttViteRequest", vite_request);
    bind(scope, global, "__ttViteCompile", vite_compile);
}
