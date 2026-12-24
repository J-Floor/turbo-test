//! `v8.Serializer` and `v8.Deserializer` (node_v8_more.js has the classes): V8's own, which stay
//! open between the calls of a script and ask its methods about host objects.
use crate::node_compat::{bytes, return_bytes, throw_error};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use v8::{ValueDeserializerHelper, ValueSerializerHelper};

type Object<'s> = v8::Local<'s, v8::Object>;
type Value<'s> = v8::Local<'s, v8::Value>;
/// The wire version of Node 24, which refuses a later one. Nothing that is written here changed in
/// V8's later versions.
const HEADER: [u8; 2] = [0xff, 15];
/// The JavaScript object whose call is running. Held no longer than that, so that it can be freed.
type Owner = Rc<RefCell<Vec<v8::Global<v8::Object>>>>;

struct Writer {
    v8: v8::ValueSerializer<'static>,
    owner: Owner,
}
/// The bytes are read where they lie, so they live as long as the reader, which goes first.
struct Reader {
    v8: v8::ValueDeserializer<'static>,
    owner: Owner,
    data: Vec<u8>,
}

#[derive(Default)]
struct Registry {
    next: u32,
    writers: HashMap<u32, Rc<Writer>>,
    readers: HashMap<u32, Rc<Reader>>,
    /// The ones that a `whole` call opened, the last one innermost: what a script means by id 0.
    whole: Vec<u32>,
}
thread_local! {
    static REGISTRY: RefCell<Registry> = RefCell::default();
}

/// Frees what a test file left open, while its isolate is alive.
pub(crate) fn reset() {
    let _open = REGISTRY.with(RefCell::take);
}

fn id_of(scope: &mut v8::PinScope, args: &v8::FunctionCallbackArguments) -> u32 {
    let id = args.get(1).uint32_value(scope).unwrap_or(0);
    let innermost = || REGISTRY.with(|registry| registry.borrow().whole.last().copied());
    if id == 0 {
        innermost().unwrap_or(0)
    } else {
        id
    }
}
/// Runs `work` while `id` is the innermost one, and closes it.
fn within<T>(id: u32, work: impl FnOnce() -> T) -> T {
    REGISTRY.with(|registry| registry.borrow_mut().whole.push(id));
    let result = work();
    let _closed = REGISTRY.with(|registry| {
        let mut registry = registry.borrow_mut();
        registry.whole.pop();
        (registry.writers.remove(&id), registry.readers.remove(&id))
    });
    result
}

struct Delegate(Owner);
impl Delegate {
    /// What the method `name` of the script's object returns; the outer `None` when it has none.
    fn ask<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        name: &str,
        args: &[Value<'s>],
    ) -> Option<Option<Value<'s>>> {
        let owner = self.0.borrow().last().cloned()?;
        let owner = v8::Local::new(scope, owner);
        let name = v8::String::new(scope, name)?;
        let method = self.method(scope, owner, name.into())?;
        // V8 lets no JavaScript run while it reads a value; Node's V8 does.
        let allowed = std::pin::pin!(v8::AllowJavascriptExecutionScope::new(scope));
        let allowed = &mut allowed.init();
        Some(method.call(allowed, owner.into(), args))
    }
    fn method<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        owner: Object<'s>,
        name: Value<'s>,
    ) -> Option<v8::Local<'s, v8::Function>> {
        let allowed = std::pin::pin!(v8::AllowJavascriptExecutionScope::new(scope));
        let allowed = &mut allowed.init();
        owner.get(allowed, name)?.try_into().ok()
    }
    fn refuse<'s>(&self, scope: &mut v8::PinScope<'s, '_>, text: &str) {
        if let Some(text) = v8::String::new(scope, text) {
            v8::ValueSerializerImpl::throw_data_clone_error(self, scope, text);
        }
    }
}

impl v8::ValueSerializerImpl for Delegate {
    fn throw_data_clone_error<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        message: v8::Local<'s, v8::String>,
    ) {
        if let Some(Some(error)) = self.ask(scope, "_getDataCloneError", &[message.into()]) {
            scope.throw_exception(error);
        }
    }
    fn write_host_object<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        object: Object<'s>,
        _: &dyn ValueSerializerHelper,
    ) -> Option<bool> {
        match self.ask(scope, "_writeHostObject", &[object.into()]) {
            Some(written) => written.map(|_| true),
            None => {
                let name = object.get_constructor_name().to_rust_string_lossy(scope);
                self.refuse(scope, &format!("#<{name}> could not be cloned."));
                None
            }
        }
    }
    fn get_shared_array_buffer_id<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        buffer: v8::Local<'s, v8::SharedArrayBuffer>,
    ) -> Option<u32> {
        match self.ask(scope, "_getSharedArrayBufferId", &[buffer.into()]) {
            Some(id) => id?.uint32_value(scope),
            None => {
                self.refuse(scope, "#<SharedArrayBuffer> could not be cloned.");
                None
            }
        }
    }
}

impl v8::ValueDeserializerImpl for Delegate {
    fn read_host_object<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        _: &dyn ValueDeserializerHelper,
    ) -> Option<Object<'s>> {
        let Some(read) = self.ask(scope, "_readHostObject", &[]) else {
            throw_error(scope, "Unable to deserialize cloned data.");
            return None;
        };
        let read = Object::try_from(read?).ok();
        if read.is_none() {
            let text = v8::String::new(scope, "readHostObject must return an object")?;
            let error = v8::Exception::type_error(scope, text);
            scope.throw_exception(error);
        }
        read
    }
    fn get_shared_array_buffer_from_id<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        _: u32,
    ) -> Option<v8::Local<'s, v8::SharedArrayBuffer>> {
        throw_error(scope, "Unable to deserialize cloned data.");
        None
    }
}

/// The arguments of a call: up to two values, and the script's object, whose methods V8 asks.
struct Call<'s> {
    values: [Value<'s>; 2],
    owner: Value<'s>,
}
impl<'s> Call<'s> {
    fn number(&self, scope: &mut v8::PinScope<'s, '_>, index: usize) -> u32 {
        self.values[index].uint32_value(scope).unwrap_or(0)
    }
    /// Runs `work` with the script's object as the owner of the delegate.
    fn owned<T>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        owner: &Owner,
        work: impl FnOnce(&mut v8::PinScope<'s, '_>, v8::Local<'s, v8::Context>) -> T,
    ) -> Option<T> {
        let object = Object::try_from(self.owner).ok()?;
        owner.borrow_mut().push(v8::Global::new(scope, object));
        let context = scope.get_current_context();
        let result = work(scope, context);
        owner.borrow_mut().pop();
        Some(result)
    }
}

fn open(entry: impl FnOnce(&mut Registry, u32)) -> u32 {
    REGISTRY.with(|registry| {
        let mut registry = registry.borrow_mut();
        registry.next += 1;
        let id = registry.next;
        entry(&mut registry, id);
        id
    })
}
fn open_writer(scope: &mut v8::PinScope) -> u32 {
    let owner = Owner::default();
    let v8 = v8::ValueSerializer::new(scope, Box::new(Delegate(owner.clone())));
    open(|registry, id| {
        registry.writers.insert(id, Rc::new(Writer { v8, owner }));
    })
}
fn open_reader(scope: &mut v8::PinScope, data: Vec<u8>) -> u32 {
    let owner = Owner::default();
    let v8 = v8::ValueDeserializer::new(scope, Box::new(Delegate(owner.clone())), &data);
    open(|registry, id| {
        let reader = Reader { v8, owner, data };
        registry.readers.insert(id, Rc::new(reader));
    })
}

/// `v8.serialize` in one call, which is all that most callers want.
fn write_whole<'s>(scope: &mut v8::PinScope<'s, '_>, call: &Call<'s>, rv: &mut v8::ReturnValue) {
    let id = open_writer(scope);
    let writer = REGISTRY.with(|registry| registry.borrow().writers[&id].clone());
    within(id, || {
        writer.v8.write_raw_bytes(&HEADER);
        writer.v8.set_treat_array_buffer_views_as_host_objects(true);
        let written = call.owned(scope, &writer.owner, |_, context| {
            writer.v8.write_value(context, call.values[0])
        });
        if let Some(Some(_)) = written {
            return_bytes(scope, rv, writer.v8.release());
        }
    });
}
/// `v8.deserialize` in one call.
fn read_whole<'s>(scope: &mut v8::PinScope<'s, '_>, call: &Call<'s>) -> Option<Value<'s>> {
    let id = open_reader(scope, bytes(call.values[0]).unwrap_or_default());
    let reader = REGISTRY.with(|registry| registry.borrow().readers[&id].clone());
    within(id, || {
        read_value(scope, &reader, "header", call)?;
        read_value(scope, &reader, "value", call)
    })
}

/// `__ttSerializer(operation, id, a, b, this)`; `open` returns the id.
pub(crate) fn native_serializer<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    args: v8::FunctionCallbackArguments<'s>,
    mut rv: v8::ReturnValue,
) {
    let name = args.get(0).to_rust_string_lossy(scope);
    let values = [args.get(2), args.get(3)];
    let owner = args.get(4);
    let call = Call { values, owner };
    match name.as_str() {
        "open" => return rv.set_uint32(open_writer(scope)),
        "whole" => return write_whole(scope, &call, &mut rv),
        _ => {}
    }
    let id = id_of(scope, &args);
    if name == "close" {
        let _closed = REGISTRY.with(|registry| registry.borrow_mut().writers.remove(&id));
        return;
    }
    let writer = REGISTRY.with(|registry| registry.borrow().writers.get(&id).cloned());
    let Some(writer) = writer else { return };
    match name.as_str() {
        "value" => write_value(scope, &writer, &call, &mut rv),
        "release" => return_bytes(scope, &mut rv, writer.v8.release()),
        _ => write(scope, &writer.v8, &name, &call),
    }
}
fn write_value<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    writer: &Writer,
    call: &Call<'s>,
    rv: &mut v8::ReturnValue,
) {
    let written = call.owned(scope, &writer.owner, |_, context| {
        writer.v8.write_value(context, call.values[0])
    });
    if let Some(Some(written)) = written {
        rv.set_bool(written);
    }
}
fn write<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    writer: &v8::ValueSerializer<'static>,
    name: &str,
    call: &Call<'s>,
) {
    match name {
        "header" => writer.write_raw_bytes(&HEADER),
        "uint32" => writer.write_uint32(call.number(scope, 0)),
        "uint64" => {
            let (high, low) = (call.number(scope, 0), call.number(scope, 1));
            writer.write_uint64((u64::from(high) << 32) | u64::from(low));
        }
        "double" => writer.write_double(call.values[0].number_value(scope).unwrap_or(f64::NAN)),
        "raw" => writer.write_raw_bytes(&bytes(call.values[0]).unwrap_or_default()),
        "views" => {
            let mode = call.values[0].boolean_value(scope);
            writer.set_treat_array_buffer_views_as_host_objects(mode);
        }
        _ => {
            if let Ok(buffer) = v8::Local::<v8::ArrayBuffer>::try_from(call.values[1]) {
                writer.transfer_array_buffer(call.number(scope, 0), buffer);
            }
        }
    }
}

/// `__ttDeserializer(operation, id, a, b, this)`; `open` takes the bytes and returns the id. A
/// number that is not there gives undefined.
pub(crate) fn native_deserializer<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    args: v8::FunctionCallbackArguments<'s>,
    mut rv: v8::ReturnValue,
) {
    let name = args.get(0).to_rust_string_lossy(scope);
    if name == "open" {
        let data = bytes(args.get(2)).unwrap_or_default();
        return rv.set_uint32(open_reader(scope, data));
    }
    let id = id_of(scope, &args);
    if name == "close" {
        let _closed = REGISTRY.with(|registry| registry.borrow_mut().readers.remove(&id));
        return;
    }
    let values = [args.get(2), args.get(3)];
    let owner = args.get(4);
    let call = Call { values, owner };
    if name == "whole" {
        if let Some(value) = read_whole(scope, &call) {
            rv.set(value);
        }
        return;
    }
    let reader = REGISTRY.with(|registry| registry.borrow().readers.get(&id).cloned());
    let Some(reader) = reader else { return };
    let result = match name.as_str() {
        "value" | "header" => read_value(scope, &reader, &name, &call),
        "transfer" => transfer(scope, &reader.v8, &call),
        _ => read(scope, &reader, &name, &call),
    };
    if let Some(result) = result {
        rv.set(result);
    }
}
fn read_value<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    reader: &Reader,
    name: &str,
    call: &Call<'s>,
) -> Option<Value<'s>> {
    call.owned(scope, &reader.owner, |scope, context| {
        if name == "value" {
            return reader.v8.read_value(context);
        }
        let read = reader.v8.read_header(context)?;
        Some(v8::Boolean::new(scope, read).into())
    })?
}
fn transfer<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    reader: &v8::ValueDeserializer<'static>,
    call: &Call<'s>,
) -> Option<Value<'s>> {
    let id = call.number(scope, 0);
    match v8::Local::<v8::ArrayBuffer>::try_from(call.values[1]) {
        Ok(buffer) => reader.transfer_array_buffer(id, buffer),
        Err(_) => reader.transfer_shared_array_buffer(id, call.values[1].try_into().ok()?),
    }
    None
}
fn read<'s>(
    scope: &mut v8::PinScope<'s, '_>,
    reader: &Reader,
    name: &str,
    call: &Call<'s>,
) -> Option<Value<'s>> {
    let number = match name {
        "version" => f64::from(reader.v8.get_wire_format_version()),
        "uint32" => {
            let mut value = 0;
            f64::from(reader.v8.read_uint32(&mut value).then_some(value)?)
        }
        "double" => {
            let mut value = 0.0;
            reader.v8.read_double(&mut value).then_some(value)?
        }
        "uint64" => {
            let mut value = 0;
            let value = reader.v8.read_uint64(&mut value).then_some(value)?;
            return Some(v8::BigInt::new_from_u64(scope, value).into());
        }
        _ => raw_offset(reader, call.values[0].number_value(scope)? as usize)?,
    };
    Some(v8::Number::new(scope, number).into())
}
/// Where the next `length` bytes start.
fn raw_offset(reader: &Reader, length: usize) -> Option<f64> {
    let start = reader.v8.read_raw_bytes(length)?.as_ptr() as usize;
    Some((start - reader.data.as_ptr() as usize) as f64)
}
