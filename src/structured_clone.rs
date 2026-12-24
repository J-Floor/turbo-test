//! `structuredClone` for the test runtime (runtime.js calls `__ttStructuredClone(value,
//! transfer)`): V8's ValueSerializer / ValueDeserializer, the HTML structured clone algorithm
//! Node's structuredClone runs too (Maps, Sets, Dates, RegExps, errors, typed arrays, cycles,
//! ...). ArrayBuffers in the transfer list move to the clone (the originals are detached);
//! SharedArrayBuffers are shared, not copied. What cannot be cloned or transferred throws a
//! DOMException named DataCloneError with Node's message.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use v8::{ValueDeserializerHelper, ValueSerializerHelper};

/// Set once an object is marked (`worker_threads.markAsUncloneable`), or a URL, a key or a DOMException
/// is made. Only then does the serializer ask about every object it meets, so clones of unmarked data
/// cost nothing extra.
static MARKED: AtomicBool = AtomicBool::new(false);

fn private<'s>(scope: &mut v8::PinScope<'s, '_>, name: &str) -> v8::Local<'s, v8::Private> {
    let name = v8::String::new(scope, name).unwrap();
    v8::Private::for_api(scope, Some(name))
}

/// The mark on an object, and the one on a prototype that counts for every instance.
const OBJECT_MARK: &str = "turbo-test#uncloneable";
const CLASS_MARK: &str = "turbo-test#uncloneable-class";

fn has_mark(scope: &mut v8::PinScope, object: v8::Local<v8::Object>, mark: &str) -> bool {
    let key = private(scope, mark);
    object.has_private(scope, key).unwrap_or(false)
}

/// Throws for a marked object, with the message it was marked with.
fn throw_uncloneable<'s>(scope: &mut v8::PinScope<'s, '_>, object: v8::Local<'s, v8::Object>) {
    let key = private(scope, OBJECT_MARK);
    let message = object
        .get_private(scope, key)
        .and_then(|message| v8::Local::<v8::String>::try_from(message).ok());
    match message {
        Some(message) => throw_data_clone_error(scope, message),
        None => throw_message(scope, "Cannot clone object of unsupported type."),
    }
}

fn is_uncloneable<'s>(scope: &mut v8::PinScope<'s, '_>, object: v8::Local<'s, v8::Object>) -> bool {
    has_mark(scope, object, OBJECT_MARK)
        || class_mark(scope, object).is_some_and(|how| how.is_true())
}

/// How the class of `object` is cloned: `true` for not at all, or the function that copies it.
fn class_mark<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    object: v8::Local<'s, v8::Object>,
) -> Option<v8::Local<'s, v8::Value>> {
    let mut object = object;
    let key = private(scope, CLASS_MARK);
    // V8 refuses a proxy by itself; reading its prototype here would run a trap
    while !object.is_proxy() {
        object = object.get_prototype(scope)?.try_into().ok()?;
        if object.has_private(scope, key).unwrap_or(false) {
            return object.get_private(scope, key);
        }
    }
    None
}

/// The copy that its class makes of `object`, a DOMException or a key.
fn copy_of<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    object: v8::Local<'s, v8::Object>,
) -> Option<v8::Local<'s, v8::Object>> {
    let copy = v8::Local::<v8::Function>::try_from(class_mark(scope, object)?).ok()?;
    let this = v8::undefined(scope).into();
    copy.call(scope, this, &[object.into()])?.try_into().ok()
}

/// native __ttMarkUncloneable(object, how?): the structured clone of `object` (or of anything
/// holding it) throws a DataCloneError from now on, as Node's `markAsUncloneable` makes it. A
/// string in `how` is the message in place of the usual one; `true` says that `object` is a
/// prototype and the mark is for its instances. A function in `how` makes the clone of an instance
/// of that prototype.
pub fn native_mark_uncloneable(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    _rv: v8::ReturnValue,
) {
    let Ok(object) = v8::Local::<v8::Object>::try_from(args.get(0)) else {
        return;
    };
    let mark = if args.get(1).is_true() || args.get(1).is_function() {
        CLASS_MARK
    } else {
        OBJECT_MARK
    };
    let key = private(scope, mark);
    object.set_private(scope, key, args.get(1));
    MARKED.store(true, Ordering::Relaxed);
}

/// The SharedArrayBuffers met while serializing, by id, for the deserializer to share.
type Shared = Rc<RefCell<Vec<v8::Global<v8::SharedArrayBuffer>>>>;

/// The copies that classes made of their instances, by id: they are in the clone as they are.
type Copies = Rc<RefCell<Vec<v8::Global<v8::Object>>>>;

/// Before a host object's data: `process.env`, as an ordinary object, or the id of a copy. Any other
/// number is a port's.
const ENVIRONMENT: u32 = u32::MAX;
const COPY: u32 = u32::MAX - 1;

struct Serializer(Shared, crate::message_port::SharedPorts, Copies);

impl v8::ValueSerializerImpl for Serializer {
    fn throw_data_clone_error<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        message: v8::Local<'s, v8::String>,
    ) {
        throw_data_clone_error(scope, message);
    }

    fn has_custom_host_object(&self, _isolate: &v8::Isolate) -> bool {
        MARKED.load(Ordering::Relaxed)
    }

    /// V8's own rule (an object with embedder fields, a MessagePort) plus the marked objects.
    fn is_host_object<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        object: v8::Local<'s, v8::Object>,
    ) -> Option<bool> {
        let marked = object.internal_field_count() > 0
            || has_mark(scope, object, OBJECT_MARK)
            || class_mark(scope, object).is_some();
        Some(marked)
    }

    fn write_host_object<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        object: v8::Local<'s, v8::Object>,
        serializer: &dyn ValueSerializerHelper,
    ) -> Option<bool> {
        if is_uncloneable(scope, object) {
            throw_uncloneable(scope, object);
            return None;
        }
        if let Some(environment) = crate::process_env::ordinary(scope, object) {
            serializer.write_uint32(ENVIRONMENT);
            let context = scope.get_current_context();
            return serializer.write_value(context, environment.into());
        }
        if let Some(copy) = copy_of(scope, object) {
            let mut copies = self.2.borrow_mut();
            copies.push(v8::Global::new(scope, copy));
            serializer.write_uint32(COPY);
            serializer.write_uint32(copies.len() as u32 - 1);
            return Some(true);
        }
        self.1.write(scope, object, serializer)
    }

    fn get_shared_array_buffer_id<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        sab: v8::Local<'s, v8::SharedArrayBuffer>,
    ) -> Option<u32> {
        let mut sabs = self.0.borrow_mut();
        sabs.push(v8::Global::new(scope, sab));
        Some(sabs.len() as u32 - 1)
    }
}

struct Deserializer(Shared, crate::message_port::SharedPorts, Copies);

impl v8::ValueDeserializerImpl for Deserializer {
    fn read_host_object<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        deserializer: &dyn ValueDeserializerHelper,
    ) -> Option<v8::Local<'s, v8::Object>> {
        let mut kind = 0;
        if !deserializer.read_uint32(&mut kind) {
            return None;
        }
        if kind == ENVIRONMENT {
            let context = scope.get_current_context();
            return deserializer.read_value(context)?.try_into().ok();
        }
        if kind == COPY {
            let mut id = 0;
            let copies = self.2.borrow();
            let read = deserializer.read_uint32(&mut id);
            return read.then(|| v8::Local::new(scope, &copies[id as usize]));
        }
        self.1.read(scope, kind)
    }

    fn get_shared_array_buffer_from_id<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        transfer_id: u32,
    ) -> Option<v8::Local<'s, v8::SharedArrayBuffer>> {
        let sabs = self.0.borrow();
        Some(v8::Local::new(scope, &sabs[transfer_id as usize]))
    }
}

/// Throw `new DOMException(message, 'DataCloneError')`, what Node throws.
fn throw_data_clone_error<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    message: v8::Local<'s, v8::String>,
) {
    let global = scope.get_current_context().global(scope);
    let key = v8::String::new(scope, "DOMException").unwrap();
    let name = v8::String::new(scope, "DataCloneError").unwrap();
    let ctor = global
        .get(scope, key.into())
        .and_then(|c| v8::Local::<v8::Function>::try_from(c).ok());
    let exc = ctor
        .and_then(|c| c.new_instance(scope, &[message.into(), name.into()]))
        .map_or_else(|| v8::Exception::error(scope, message), Into::into);
    scope.throw_exception(exc);
}

fn throw_message(scope: &mut v8::PinScope, message: &str) {
    let message = v8::String::new(scope, message).unwrap();
    throw_data_clone_error(scope, message);
}

/// The transfer list's ArrayBuffers, checked as Node checks them: anything else (a
/// SharedArrayBuffer included) is "Found invalid value in transferList.", a repeat "Transfer
/// list contains duplicate ArrayBuffer", a detached or non-detachable buffer "Cannot transfer
/// object of unsupported type." None (thrown) on the first bad one.
type Transfers<'s> = (
    Vec<v8::Local<'s, v8::ArrayBuffer>>,
    crate::message_port::SharedPorts,
);

fn add_array_transfer<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    item: v8::Local<'s, v8::Value>,
    out: &mut Vec<v8::Local<'s, v8::ArrayBuffer>>,
) -> Option<()> {
    let Ok(ab) = v8::Local::<v8::ArrayBuffer>::try_from(item) else {
        throw_message(scope, "Found invalid value in transferList.");
        return None;
    };
    if out.iter().any(|seen| seen.strict_equals(ab.into())) {
        throw_message(scope, "Transfer list contains duplicate ArrayBuffer");
        return None;
    }
    if !ab.is_detachable() || ab.was_detached() {
        throw_message(scope, "Cannot transfer object of unsupported type.");
        return None;
    }
    out.push(ab);
    Some(())
}

fn transfer_list<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    list: v8::Local<'s, v8::Array>,
) -> Option<Transfers<'s>> {
    let mut out = Vec::new();
    let ports = crate::message_port::SharedPorts::default();
    for i in 0..list.length() {
        let item = list.get_index(scope, i)?;
        if crate::message_port::is_port(scope, item) {
            ports.add(scope, item)?;
        } else {
            add_array_transfer(scope, item, &mut out)?;
        }
    }
    Some((out, ports))
}

/// `__ttStructuredClone(value, transfer)`: the structured clone of `value`, the ArrayBuffers of
/// the `transfer` array moved into it.
pub fn native_structured_clone<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    args: v8::FunctionCallbackArguments<'s>,
    mut rv: v8::ReturnValue,
) {
    let value = args.get(0);
    let list =
        v8::Local::<v8::Array>::try_from(args.get(1)).unwrap_or_else(|_| v8::Array::new(scope, 0));
    let Some((transfer, ports)) = transfer_list(scope, list) else {
        return;
    };
    let context = scope.get_current_context();
    let shared = Shared::default();
    let copies = Copies::default();
    let delegate = Serializer(shared.clone(), ports.clone(), copies.clone());
    let serializer = v8::ValueSerializer::new(scope, Box::new(delegate));
    serializer.write_header();
    for (id, ab) in transfer.iter().enumerate() {
        serializer.transfer_array_buffer(id as u32, *ab);
    }
    if serializer.write_value(context, value) != Some(true) {
        return; // the DataCloneError is thrown
    }
    let data = serializer.release();
    // the transferred memory moves to new ArrayBuffers; the originals are detached
    let moved: Vec<v8::Local<v8::ArrayBuffer>> = transfer
        .iter()
        .map(|ab| {
            let store = ab.get_backing_store();
            v8::ArrayBuffer::with_backing_store(scope, &store)
        })
        .collect();
    let delegate = Deserializer(shared, ports.clone(), copies);
    let deserializer = v8::ValueDeserializer::new(scope, Box::new(delegate), &data);
    deserializer.read_header(context);
    for (id, ab) in moved.into_iter().enumerate() {
        deserializer.transfer_array_buffer(id as u32, ab);
    }
    if let Some(clone) = deserializer.read_value(context) {
        if ports.commit(scope, args.get(2)).is_none() {
            return;
        }
        for ab in transfer {
            ab.detach(None);
        }
        rv.set(clone);
    }
}
