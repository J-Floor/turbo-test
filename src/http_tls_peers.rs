//! What the options say of a peer, and what a finished handshake tells of it. Both ends let the
//! handshake finish with any certificate the peer proves to own, and judge it before any data goes
//! out, as Node does. So the error has Node's code and the peer that is refused sees the
//! connection close.
use super::revocation::List;
use super::verifier::{with_issuers, Clients, ServerCertificates, Trust};
use super::{fail, pem_certificates, strings, Certificates, Result, Socket};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::UnixTime;
use rustls::CommonState;
use serde_json::Value;
use std::sync::Arc;

/// `tls.connect`'s check of the server.
pub(crate) struct Judge(ServerCertificates);
impl Judge {
    pub(super) fn new(args: &Value, provider: Arc<CryptoProvider>) -> Result<Self> {
        server_certificates(args, provider).map(Self)
    }
    /// Add to `terms` why the server's certificate does not count, as `authorizationError` names
    /// it, and the issuers that the server did not send.
    pub fn complete(&self, socket: &Socket, terms: &mut Value) {
        let Socket::Secure(tls) = socket else {
            return;
        };
        let sent = tls.conn.peer_certificates().unwrap_or_default();
        let Some((leaf, rest)) = sent.split_first() else {
            return;
        };
        terms["authorizationError"] = self.0.refusal(leaf, rest, UnixTime::now()).into();
        let last = rest.last().unwrap_or(leaf).clone().into_owned();
        let above = with_issuers(last, &self.0.trust.store);
        terms["issuers"] = encoded(&above[1..]);
    }
}

/// The certificates of `ca`, or else the public roots and the ones of `NODE_EXTRA_CA_CERTS`.
pub(super) fn store(args: &Value) -> Result<Certificates> {
    if args.get("ca").is_some() {
        return Ok(strings(&args["ca"]).flat_map(pem_certificates).collect());
    }
    let mut roots = webpki_root_certs::TLS_SERVER_ROOT_CERTS.to_vec();
    if let Some(file) = args["extraCa"].as_str() {
        // as in Node, connections go on without a file that cannot be read
        let pem = std::fs::read(file).unwrap_or_default();
        roots.extend(pem_certificates(&String::from_utf8_lossy(&pem)));
    }
    Ok(roots)
}
fn trust(args: &Value) -> Result<Trust> {
    Ok(Trust {
        store: store(args)?,
        partial: args["allowPartialTrustChain"] == true,
        lists: revocation_lists(args)?,
    })
}
/// `crl`: the revocation lists, as DER.
pub(super) fn revocation_lists(args: &Value) -> Result<Vec<Vec<u8>>> {
    strings(&args["crl"]).map(revocation_list).collect()
}
/// As in Node, the first list of a text counts.
fn revocation_list(pem: &str) -> Result<Vec<u8>> {
    rustls_pemfile::crls(&mut pem.as_bytes())
        .next()
        .and_then(std::result::Result::ok)
        .map(|list| list.to_vec())
        .filter(|list| List::read(list).is_some())
        .ok_or_else(|| fail("ERR_CRYPTO_OPERATION_FAILED", "Failed to parse CRL"))
}
pub(super) fn server_certificates(
    args: &Value,
    provider: Arc<CryptoProvider>,
) -> Result<ServerCertificates> {
    Ok(ServerCertificates {
        trust: trust(args)?,
        provider,
    })
}
/// `requestCert`: what the server asks of its clients.
pub(super) fn clients(
    args: &Value,
    provider: &Arc<CryptoProvider>,
) -> Result<Option<Arc<Clients>>> {
    if args["requestCert"] != true {
        return Ok(None);
    }
    let required = args["rejectUnauthorized"] != false;
    let clients = Clients::new(trust(args)?, Arc::clone(provider), required);
    Ok(Some(Arc::new(clients)))
}
/// What it asks of the ones that name the host of `context`, one of `server.addContext`: that
/// context has a store and lists of its own. The rest is the server's.
pub(super) fn named_clients(
    args: &Value,
    context: &Value,
    provider: &Arc<CryptoProvider>,
) -> Result<Option<Arc<Clients>>> {
    let mut own = context.clone();
    own["allowPartialTrustChain"] = false.into();
    for name in ["requestCert", "rejectUnauthorized", "extraCa"] {
        own[name] = args[name].clone();
    }
    clients(&own, provider)
}

/// What either end learns from a finished handshake.
pub(super) fn terms(session: &CommonState) -> Value {
    let protocol = match session.protocol_version() {
        Some(rustls::ProtocolVersion::TLSv1_2) => "TLSv1.2",
        _ => "TLSv1.3",
    };
    let suite = session.negotiated_cipher_suite();
    let group = session.negotiated_key_exchange_group();
    serde_json::json!({
        "alpnProtocol": session.alpn_protocol().map(latin1),
        "protocol": protocol,
        "group": group.map(|group| format!("{:?}", group.name())),
        "cipher": suite.map(|suite| format!("{:?}", suite.suite())),
        "peerCertificates": encoded(session.peer_certificates().unwrap_or_default()),
    })
}
fn encoded(certificates: &[rustls::pki_types::CertificateDer<'_>]) -> Value {
    use base64::Engine;
    let engine = base64::engine::general_purpose::STANDARD;
    let encoded = certificates.iter().map(|der| engine.encode(der));
    encoded.collect::<Vec<_>>().into()
}
fn latin1(name: &[u8]) -> String {
    name.iter().map(|byte| char::from(*byte)).collect()
}
/// `ALPNProtocols`: the bytes of each name, one to a character.
pub(super) fn protocols(names: &Value) -> Vec<Vec<u8>> {
    strings(names)
        .map(|name| name.chars().map(|letter| letter as u8).collect())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const VERSION_1: &str = "-----BEGIN X509 CRL-----\n\
MIGrMFQwCgYIKoZIzj0EAwIwETEPMA0GA1UEAwwGVGVzdENBFw0yNjEyMjIyMTA1\n\
MjJaFw0yNjEyMjcyMTA1MjJaMBUwEwICEAIXDTI2MTIyMjIxMDUyMlowCgYIKoZI\n\
zj0EAwIDRwAwRAIgaiPyU6ycqnRACjESt3BrgrHugkdQysA/t+9G8b+yTOUCIG1z\n\
BBytPWXrDhQfJbJSWyW3jmN2UAsMaronEj39jmBV\n\
-----END X509 CRL-----\n";
    #[test]
    fn revocation_lists_of_both_versions_are_read_and_other_text_is_refused() {
        let read = revocation_lists(&json!({ "crl": [VERSION_1] })).unwrap();
        assert_eq!(read.len(), 1);
        for text in ["junk", ""] {
            let error = revocation_lists(&json!({ "crl": [text] })).unwrap_err();
            assert_eq!(error.code, "ERR_CRYPTO_OPERATION_FAILED");
        }
        assert!(revocation_lists(&json!({})).unwrap().is_empty());
    }
    const BROKEN: &str = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";
    #[test]
    fn a_file_of_more_roots_that_is_missing_or_broken_adds_none() {
        let own = include_str!("../tests/data/https-089/ca.pem");
        let folder = std::env::temp_dir().join(format!("tt-extra-ca-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let count = |file: &str, text: Option<String>| {
            let path = folder.join(file);
            if let Some(text) = text {
                std::fs::write(&path, text).unwrap();
            }
            store(&json!({ "extraCa": path })).unwrap().len()
        };
        let public = count("missing", None);
        assert_eq!(public, store(&json!({})).unwrap().len());
        assert_eq!(count("broken", Some([BROKEN, own].concat())), public);
        assert_eq!(count("good", Some([own, BROKEN].concat())), public + 1);
        std::fs::remove_dir_all(folder).unwrap();
    }
    #[test]
    fn ca_replaces_the_public_roots_and_what_it_cannot_read_is_skipped() {
        let own = include_str!("../tests/data/https-089/ca.pem");
        assert!(store(&json!({})).unwrap().len() > 100);
        let broken_first = [BROKEN, own].concat();
        let broken_second = [own, BROKEN, own].concat();
        for (ca, count) in [
            (json!([]), 0),
            (json!([own]), 1),
            (json!(["not-a-cert", own]), 1),
            // nothing counts from the first certificate on that cannot be read
            (json!([broken_first]), 0),
            (json!([broken_second]), 1),
            (json!([own.replace("CERTIFICATE", "X509 CERTIFICATE")]), 1),
            (
                json!(["-----BEGIN CERTIFICATE-----\n!!\n-----END CERTIFICATE-----\n"]),
                0,
            ),
        ] {
            assert_eq!(store(&json!({ "ca": ca })).unwrap().len(), count);
        }
    }
}
