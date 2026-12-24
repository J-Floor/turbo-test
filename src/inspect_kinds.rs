//! What V8 knows of an object that JavaScript cannot see, for `util.inspect`
//! (node_inspect_kinds.js).

type Kind = fn(&v8::Value) -> bool;
/// The place of a kind, counted from 1, is its number in the list of node_inspect_kinds.js. The
/// first one that fits counts: every generator of promises is a generator too.
const KINDS: [Kind; 26] = [
    v8::Value::is_proxy,
    v8::Value::is_array,
    v8::Value::is_set,
    v8::Value::is_map,
    v8::Value::is_typed_array,
    v8::Value::is_map_iterator,
    v8::Value::is_set_iterator,
    v8::Value::is_arguments_object,
    v8::Value::is_reg_exp,
    v8::Value::is_date,
    v8::Value::is_native_error,
    v8::Value::is_array_buffer,
    v8::Value::is_shared_array_buffer,
    v8::Value::is_data_view,
    v8::Value::is_promise,
    v8::Value::is_weak_set,
    v8::Value::is_weak_map,
    v8::Value::is_module_namespace_object,
    v8::Value::is_number_object,
    v8::Value::is_string_object,
    v8::Value::is_boolean_object,
    v8::Value::is_big_int_object,
    v8::Value::is_symbol_object,
    |value| value.is_async_function() && value.is_generator_function(),
    v8::Value::is_async_function,
    v8::Value::is_generator_function,
];

/// `__ttInspectKind(value)`: the number of its kind, 0 for one that has none.
pub(crate) fn native_kind(
    _scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let value = args.get(0);
    let kind = KINDS.iter().position(|fits| fits(&value));
    rv.set_int32(kind.map_or(0, |at| at as i32 + 1));
}

/// `__ttInspectParts(value)`: `[target, handler]` of a proxy (undefined once it is revoked),
/// `[state, result]` of a promise (0 pending, 1 fulfilled, 2 rejected), `[entries, pairs]` of an
/// iterator or a weak collection. `__ttInspectParts(value, true)`: V8's name for its class.
pub(crate) fn native_parts<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    args: v8::FunctionCallbackArguments<'s>,
    mut rv: v8::ReturnValue,
) {
    let Ok(object) = v8::Local::<v8::Object>::try_from(args.get(0)) else {
        return;
    };
    if args.get(1).is_true() {
        return rv.set(object.get_constructor_name().into());
    }
    if let Some(parts) = parts(scope, object) {
        rv.set(v8::Array::new_with_elements(scope, &parts).into());
    }
}

fn parts<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    object: v8::Local<'s, v8::Object>,
) -> Option<[v8::Local<'s, v8::Value>; 2]> {
    if let Ok(proxy) = v8::Local::<v8::Proxy>::try_from(object) {
        let open = !proxy.is_revoked();
        return open.then(|| [proxy.get_target(scope), proxy.get_handler(scope)]);
    }
    if let Ok(promise) = v8::Local::<v8::Promise>::try_from(object) {
        return Some(outcome(scope, promise));
    }
    let (entries, pairs) = object.preview_entries(scope);
    let pairs = v8::Boolean::new(scope, pairs);
    Some([entries?.into(), pairs.into()])
}

fn outcome<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    promise: v8::Local<'s, v8::Promise>,
) -> [v8::Local<'s, v8::Value>; 2] {
    let (state, result) = match promise.state() {
        v8::PromiseState::Pending => (0, v8::undefined(scope).into()),
        v8::PromiseState::Fulfilled => (1, promise.result(scope)),
        v8::PromiseState::Rejected => (2, promise.result(scope)),
    };
    [v8::Integer::new(scope, state).into(), result]
}
