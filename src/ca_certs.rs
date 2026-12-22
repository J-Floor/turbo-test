//! Mozilla's root certificates as PEM, for node:tls's `rootCertificates`.
use base64::Engine;

/// One certificate as Node lists it: 72 columns of base64 (as Node prints it), no newline after the END line.
fn pem(der: &[u8]) -> String {
    let text = base64::engine::general_purpose::STANDARD.encode(der);
    let lines: Vec<&str> = text
        .as_bytes()
        .chunks(72)
        .filter_map(|line| std::str::from_utf8(line).ok())
        .collect();
    format!(
        "-----BEGIN CERTIFICATE-----\n{}\n-----END CERTIFICATE-----",
        lines.join("\n")
    )
}

/// `__ttRootCertificates()`: every root, as an array of PEM strings.
pub(crate) fn native_root_certificates(
    scope: &mut v8::PinScope,
    _args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let certificates: Vec<v8::Local<v8::Value>> = webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .filter_map(|der| v8::String::new(scope, &pem(der.as_ref())))
        .map(Into::into)
        .collect();
    rv.set(v8::Array::new_with_elements(scope, &certificates).into());
}
