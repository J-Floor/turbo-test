//! Owned Node compatibility callbacks: IP classification and V8 serialization.
use std::net::{Ipv4Addr, Ipv6Addr};
use v8::{ValueDeserializerHelper, ValueSerializerHelper};

fn valid_zone(zone: &str) -> bool {
    !zone.is_empty()
        && zone
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-.:".contains(&b))
}

pub fn ip_version(input: &str) -> i32 {
    if input.parse::<Ipv4Addr>().is_ok() {
        return 4;
    }
    let address = match input.split_once('%') {
        Some((address, zone)) if valid_zone(zone) => address,
        Some(_) => return 0,
        None => input,
    };
    if address.parse::<Ipv6Addr>().is_ok() {
        6
    } else {
        0
    }
}

/// `util.types.isProxy` and `isExternal`: kinds JavaScript cannot tell apart itself.
pub(crate) fn native_is_proxy(
    _scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    rv.set_bool(args.get(0).is_proxy());
}

pub(crate) fn native_is_external(
    _scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    rv.set_bool(args.get(0).is_external());
}

pub fn native_is_ip(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let Some(input) = args.get(0).to_string(scope) else {
        return;
    };
    rv.set_int32(ip_version(&input.to_rust_string_lossy(scope)));
}

pub(crate) fn bytes(value: v8::Local<v8::Value>) -> Option<Vec<u8>> {
    let view = v8::Local::<v8::ArrayBufferView>::try_from(value).ok()?;
    let mut data = vec![0; view.byte_length()];
    view.copy_contents(&mut data);
    Some(data)
}

pub(crate) fn throw_error(scope: &mut v8::PinScope, message: &str) {
    let text = v8::String::new(scope, message).unwrap();
    let error = v8::Exception::error(scope, text);
    scope.throw_exception(error);
}

pub(crate) fn return_bytes(scope: &mut v8::PinScope, rv: &mut v8::ReturnValue, data: Vec<u8>) {
    let len = data.len();
    let store = v8::ArrayBuffer::new_backing_store_from_vec(data).make_shared();
    let buffer = v8::ArrayBuffer::with_backing_store(scope, &store);
    rv.set(v8::Uint8Array::new(scope, buffer, 0, len).unwrap().into());
}

struct Serializer;
impl v8::ValueSerializerImpl for Serializer {
    fn throw_data_clone_error<'s>(
        &self,
        scope: &mut v8::PinScope<'s, '_>,
        message: v8::Local<'s, v8::String>,
    ) {
        let error = v8::Exception::error(scope, message);
        scope.throw_exception(error);
    }
}
struct Deserializer;
impl v8::ValueDeserializerImpl for Deserializer {}

pub fn native_serialize(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let context = scope.get_current_context();
    let serializer = v8::ValueSerializer::new(scope, Box::new(Serializer));
    serializer.write_header();
    if serializer.write_value(context, args.get(0)) == Some(true) {
        return_bytes(scope, &mut rv, serializer.release());
    }
}

pub fn native_deserialize(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let Some(data) = bytes(args.get(0)) else {
        return throw_error(scope, "Expected a byte view");
    };
    let tc = std::pin::pin!(v8::TryCatch::new(scope));
    let tc = &mut tc.init();
    let context = tc.get_current_context();
    let deserializer = v8::ValueDeserializer::new(tc, Box::new(Deserializer), &data);
    let value = match deserializer.read_header(context) {
        Some(true) => deserializer.read_value(context),
        _ => None,
    };
    if let Some(value) = value {
        return rv.set(value);
    }
    if tc.has_caught() {
        tc.rethrow();
    } else {
        throw_error(tc, "Unable to deserialize cloned data");
        tc.rethrow();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ip_literals_match_node_edge_cases() {
        for ip in ["127.0.0.1", "0.0.0.0", "255.255.255.255"] {
            assert_eq!(ip_version(ip), 4, "{ip}");
        }
        for ip in [
            "::",
            "::1",
            "::ffff:192.168.1.1",
            "fe80::1%lo0",
            "::1%a-.:0",
        ] {
            assert_eq!(ip_version(ip), 6, "{ip}");
        }
        for ip in [
            "",
            "localhost",
            "127.1",
            "01.2.3.4",
            "256.0.0.1",
            "::1%",
            "::1%a b",
            "::1%a%b",
            "127.0.0.1%a",
            "[::1]",
            "::ffff:192.168.01.1",
        ] {
            assert_eq!(ip_version(ip), 0, "{ip}");
        }
    }
}
