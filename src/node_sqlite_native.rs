//! V8 binding for `node_sqlite`: `globalThis.__ttSqlite(requestJson, owner?, ...functions)`
//! returns the response JSON, or throws what a function that SQLite called has thrown.

use crate::node_sqlite_callbacks::{enter, Values};

fn values(scope: &mut v8::PinScope, args: &v8::FunctionCallbackArguments) -> Values {
    if args.length() < 2 {
        return Values::default();
    }
    let owner = args.get(1);
    let functions = (2..args.length())
        .filter_map(|index| v8::Local::<v8::Function>::try_from(args.get(index)).ok())
        .map(|function| v8::Global::new(scope, function))
        .collect();
    Values {
        owner: owner.is_object().then(|| v8::Weak::new(scope, owner)),
        functions,
    }
}

pub fn native_sqlite(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let request = args.get(0).to_rust_string_lossy(scope);
    let values = values(scope, &args);
    let reply = enter(scope, || crate::node_sqlite::call(&request, values));
    if let Some(value) = reply.and_then(|reply| v8::String::new(scope, &reply)) {
        rv.set(value.into());
    }
}
