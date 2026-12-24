//! `process.env`: an object that keeps every value as a string, as the environment does in Node.
//! Only writes are intercepted, and a `delete` is watched for TZ. Reads, `in` and the list of names
//! are those of an ordinary object. A name that is a number is an ordinary element, as in Node 24.
use std::cell::Cell;
use v8::Intercepted;

const ZONE: &str = "TZ";

thread_local! {
    /// The write under way is this module's own, and goes to the object.
    static STORING: Cell<bool> = const { Cell::new(false) };
}

/// native __ttProcessEnv(): an empty environment
pub(crate) fn native_process_env(
    scope: &mut v8::PinScope,
    _: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    crate::time_zone::reset(scope);
    let template = v8::ObjectTemplate::new(scope);
    template.set_named_property_handler(
        v8::NamedPropertyHandlerConfiguration::new()
            .setter(set_named)
            .definer(define_named)
            .deleter(delete_named),
    );
    if let Some(environment) = template.new_instance(scope) {
        let (mark, yes) = (mark(scope), v8::Boolean::new(scope, true));
        environment.set_private(scope, mark, yes.into());
        rv.set(environment.into());
    }
}

fn mark<'s>(scope: &mut v8::PinScope<'s, '_>) -> v8::Local<'s, v8::Private> {
    let name = v8::String::new(scope, "turbo-test#environment");
    v8::Private::for_api(scope, name)
}

/// An environment as an ordinary object, which is what a clone of it is. V8 takes an object with
/// intercepted writes for one of the host's.
pub(crate) fn ordinary<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    object: v8::Local<'s, v8::Object>,
) -> Option<v8::Local<'s, v8::Object>> {
    let mark = mark(scope);
    if !object.has_private(scope, mark)? {
        return None;
    }
    let copy = v8::Object::new(scope);
    let names = object.get_own_property_names(scope, v8::GetPropertyNamesArgs::default())?;
    for index in 0..names.length() {
        let name = names.get_index(scope, index)?;
        let value = object.get(scope, name)?;
        copy.set(scope, name, value);
    }
    Some(copy)
}

fn set_named<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    name: v8::Local<'s, v8::Name>,
    value: v8::Local<'s, v8::Value>,
    args: v8::PropertyCallbackArguments<'s>,
    _: v8::ReturnValue<v8::Boolean>,
) -> Intercepted {
    if passes(scope) {
        return Intercepted::kNo;
    }
    store(scope, args.holder(), name, value);
    Intercepted::kYes
}

fn define_named<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    name: v8::Local<'s, v8::Name>,
    descriptor: &v8::PropertyDescriptor,
    args: v8::PropertyCallbackArguments<'s>,
    _: v8::ReturnValue<v8::Boolean>,
) -> Intercepted {
    if passes(scope) {
        return Intercepted::kNo;
    }
    define(scope, args.holder(), name, descriptor);
    Intercepted::kYes
}

fn delete_named<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    name: v8::Local<'s, v8::Name>,
    _: v8::PropertyCallbackArguments<'s>,
    _: v8::ReturnValue<v8::Boolean>,
) -> Intercepted {
    if name.is_string() && name.to_rust_string_lossy(scope) == ZONE && !in_jest_project(scope) {
        crate::time_zone::changed(scope, None);
    }
    Intercepted::kNo
}

/// Jest gives its tests a copy of the environment that is an ordinary object: it keeps a number.
fn passes(scope: &mut v8::PinScope) -> bool {
    STORING.get() || in_jest_project(scope)
}

fn in_jest_project(scope: &mut v8::PinScope) -> bool {
    let global = scope.get_current_context().global(scope);
    v8::String::new(scope, "__ttJestProject")
        .and_then(|name| global.get(scope, name.into()))
        .is_some_and(|value| value.is_true())
}

/// What cannot be turned into a string (a symbol, a `toString` that throws) leaves its exception.
fn store(
    scope: &mut v8::PinScope,
    environment: v8::Local<v8::Object>,
    name: v8::Local<v8::Name>,
    value: v8::Local<v8::Value>,
) {
    // Node converts the value before the name
    let Some(value) = value.to_string(scope) else {
        return;
    };
    let Some(name) = v8::Local::<v8::Value>::from(name).to_string(scope) else {
        return;
    };
    let text = name.to_rust_string_lossy(scope);
    if is_name(&text) {
        let Some(value) = until_nul(scope, value) else {
            return;
        };
        STORING.set(true);
        environment.create_data_property(scope, name.into(), value.into());
        STORING.set(false);
        if text == ZONE {
            let value = value.to_rust_string_lossy(scope);
            crate::time_zone::changed(scope, Some(&value));
        }
    }
}

/// The system refuses any other name, and Node says nothing of it.
fn is_name(name: &str) -> bool {
    !name.is_empty() && !name.contains(['=', '\0'])
}

/// The system's strings end at a NUL, and are UTF-8: half a surrogate pair becomes U+FFFD.
fn until_nul<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    value: v8::Local<'s, v8::String>,
) -> Option<v8::Local<'s, v8::String>> {
    let text = value.to_rust_string_lossy(scope);
    v8::String::new(scope, text.split('\0').next().unwrap_or_default())
}

const ACCESSOR: &str = "'process.env' does not accept an accessor(getter/setter) descriptor";
const NOT_PLAIN: &str =
    "'process.env' only accepts a configurable, writable, and enumerable data descriptor";

fn define(
    scope: &mut v8::PinScope,
    environment: v8::Local<v8::Object>,
    name: v8::Local<v8::Name>,
    descriptor: &v8::PropertyDescriptor,
) {
    if descriptor.has_value() {
        if is_plain(descriptor) {
            let value = v8::Local::new(scope, descriptor.value());
            return store(scope, environment, name, value);
        }
        return refuse(scope, NOT_PLAIN);
    }
    let accessor = descriptor.has_get() || descriptor.has_set();
    refuse(scope, if accessor { ACCESSOR } else { NOT_PLAIN });
}

fn is_plain(descriptor: &v8::PropertyDescriptor) -> bool {
    let configurable = descriptor.has_configurable() && descriptor.configurable();
    let writable = descriptor.has_writable() && descriptor.writable();
    let enumerable = descriptor.has_enumerable() && descriptor.enumerable();
    configurable && writable && enumerable
}

fn refuse(scope: &mut v8::PinScope, message: &str) {
    let texts = [message, "code", "ERR_INVALID_OBJECT_DEFINE_PROPERTY"];
    let [Some(message), Some(key), Some(code)] = texts.map(|text| v8::String::new(scope, text))
    else {
        return;
    };
    let error = v8::Exception::type_error(scope, message);
    if let Ok(error) = v8::Local::<v8::Object>::try_from(error) {
        error.set(scope, key.into(), code.into());
    }
    scope.throw_exception(error);
}
