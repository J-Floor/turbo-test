//! UTS#46 IDN ToASCII for the hosts of node:url's legacy `url.parse` and `url.resolve`, which
//! keep a host the WHATWG `URL` (src/whatwg_url.rs) would refuse.
//!
//! The `idna` crate's default `domain_to_ascii` is UTS#46 non-transitional ToASCII. An input it
//! rejects comes back as `undefined`, so the runtime can keep the original value.

/// `__ttIdnaToAscii(host)`: the UTS#46 ToASCII serialization of `host`, or undefined on
/// failure (returned as `undefined` so runtime.js falls back to the original value).
pub fn native_idna_to_ascii(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let host = args.get(0).to_rust_string_lossy(scope);
    if let Ok(ascii) = idna::domain_to_ascii(&host) {
        if let Some(s) = v8::String::new(scope, &ascii) {
            rv.set(s.into());
        }
    }
}

/// `__ttIdnaToUnicode(host)`: the host with its `xn--` labels decoded, for `url.domainToUnicode`
/// and `url.format`. A label that does not decode stays as it is, as in Node.
pub fn native_idna_to_unicode(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let host = args.get(0).to_rust_string_lossy(scope);
    let labels: Vec<String> = host
        .split('.')
        .map(|label| match idna::domain_to_unicode(label) {
            (unicode, Ok(())) => unicode,
            _ => label.to_string(),
        })
        .collect();
    if let Some(text) = v8::String::new(scope, &labels.join(".")) {
        rv.set(text.into());
    }
}
