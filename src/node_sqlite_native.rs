//! V8 binding for `node_sqlite`: `globalThis.__ttSqlite(requestJson, owner?, ...callbacks)`
//! returns the response JSON, or throws what a function that SQLite called has thrown.

use crate::node_sqlite_callbacks::{enter, throw_too_long, Values};

fn values(scope: &mut v8::PinScope, args: &v8::FunctionCallbackArguments) -> Values {
    if args.length() < 2 {
        return Values::default();
    }
    let owner = args.get(1);
    let callbacks = (2..args.length())
        .map(|index| v8::Global::new(scope, args.get(index)))
        .collect();
    Values {
        owner: owner.is_object().then(|| v8::Weak::new(scope, owner)),
        callbacks,
    }
}

/// How many bytes of statements the isolate has been told of.
struct Told(i64);

/// Tell V8 how much memory the statements use, so that it collects dropped ones in time.
fn tell_memory(isolate: &mut v8::Isolate) {
    let live = crate::node_sqlite_statement::live_bytes();
    let told = isolate.get_slot::<Told>().map_or(0, |told| told.0);
    if live != told {
        isolate.set_slot(Told(live));
        isolate.adjust_amount_of_external_allocated_memory(live - told);
    }
}

pub fn native_sqlite(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let request = args.get(0).to_rust_string_lossy(scope);
    let values = values(scope, &args);
    let has_owner = values.owner.is_some();
    let reply = enter(scope, || crate::node_sqlite::call(&request, values));
    if has_owner {
        tell_memory(scope);
    }
    let Some(reply) = reply else {
        return;
    };
    match v8::String::new(scope, &reply) {
        Some(value) => rv.set(value.into()),
        None => {
            throw_too_long::<()>(scope);
        }
    }
}
