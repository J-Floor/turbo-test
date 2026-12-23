//! The messages of `fork({ serialization: 'advanced' })`, as Node writes them on the channel: V8's
//! own format, with every byte view as a host object of Node's (a tag, the index of its class, its
//! length and its bytes). The guest names and builds the classes, Buffer among them.
use crate::node_compat::{bytes, return_bytes, throw_error};
use v8::{ValueDeserializerHelper, ValueSerializerHelper};

type Callback = v8::Global<v8::Function>;
/// Node's kArrayBufferViewTag.
const VIEW: u32 = 0;
/// The wire version of the oldest Node a child may be. No later one changed what is written here.
const WIRE_VERSION: u8 = 15;

struct Writer(Callback);
impl v8::ValueSerializerImpl for Writer {
    fn throw_data_clone_error<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        message: v8::Local<'s, v8::String>,
    ) {
        let error = v8::Exception::error(scope, message);
        scope.throw_exception(error);
    }
    fn write_host_object<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        object: v8::Local<'s, v8::Object>,
        serializer: &dyn ValueSerializerHelper,
    ) -> Option<bool> {
        let Some(data) = bytes(object.into()) else {
            throw_error(scope, "Object could not be cloned.");
            return None;
        };
        let class = v8::Local::new(scope, &self.0);
        let this = v8::undefined(scope).into();
        let class = class.call(scope, this, &[object.into()])?;
        serializer.write_uint32(VIEW);
        serializer.write_uint32(class.uint32_value(scope)?);
        serializer.write_uint32(u32::try_from(data.len()).ok()?);
        serializer.write_raw_bytes(&data);
        Some(true)
    }
}

struct Reader(Callback);
impl v8::ValueDeserializerImpl for Reader {
    fn read_host_object<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        deserializer: &dyn ValueDeserializerHelper,
    ) -> Option<v8::Local<'s, v8::Object>> {
        let mut head = [0; 3];
        if !head.iter_mut().all(|part| deserializer.read_uint32(part)) || head[0] != VIEW {
            return None;
        }
        let data = deserializer.read_raw_bytes(head[2] as usize)?.to_vec();
        let store = v8::ArrayBuffer::new_backing_store_from_vec(data).make_shared();
        let buffer = v8::ArrayBuffer::with_backing_store(scope, &store);
        let class = v8::Integer::new_from_unsigned(scope, head[1]);
        let build = v8::Local::new(scope, &self.0);
        let this = v8::undefined(scope).into();
        let view = build.call(scope, this, &[class.into(), buffer.into()])?;
        view.try_into().ok()
    }
}

fn callback(scope: &mut v8::PinScope, args: &v8::FunctionCallbackArguments) -> Option<Callback> {
    let callback = v8::Local::<v8::Function>::try_from(args.get(1)).ok()?;
    Some(v8::Global::new(scope, callback))
}

/// native __ttIpcSerialize(value, classOf): the bytes; classOf(view) is the index of its class.
fn native_serialize(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let Some(class_of) = callback(scope, &args) else {
        return;
    };
    let context = scope.get_current_context();
    let serializer = v8::ValueSerializer::new(scope, Box::new(Writer(class_of)));
    serializer.set_treat_array_buffer_views_as_host_objects(true);
    serializer.write_header();
    if serializer.write_value(context, args.get(0)) != Some(true) {
        return;
    }
    let mut data = serializer.release();
    data[1] = data[1].min(WIRE_VERSION);
    return_bytes(scope, &mut rv, data);
}

/// native __ttIpcDeserialize(bytes, build): the value; build(index, buffer) makes each view.
fn native_deserialize(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let (Some(data), Some(build)) = (bytes(args.get(0)), callback(scope, &args)) else {
        return throw_error(scope, "Expected a byte view");
    };
    let tc = std::pin::pin!(v8::TryCatch::new(scope));
    let tc = &mut tc.init();
    let context = tc.get_current_context();
    let deserializer = v8::ValueDeserializer::new(tc, Box::new(Reader(build)), &data);
    let value = match deserializer.read_header(context) {
        Some(true) => deserializer.read_value(context),
        _ => None,
    };
    match value {
        Some(value) => return rv.set(value),
        None if tc.has_caught() => {}
        None => throw_error(tc, "Unable to deserialize the IPC message"),
    }
    tc.rethrow();
}

pub fn install(scope: &mut v8::PinScope, global: v8::Local<v8::Object>) {
    crate::runner::bind_fn(scope, global, "__ttIpcSerialize", native_serialize);
    crate::runner::bind_fn(scope, global, "__ttIpcDeserialize", native_deserialize);
}
