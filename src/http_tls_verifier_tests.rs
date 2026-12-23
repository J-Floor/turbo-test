use super::super::errors::certificate_code;
use super::super::peers;
use super::*;
use serde_json::{json, Value};

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}
fn table(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}
fn certificates(texts: &[&str]) -> Vec<CertificateDer<'static>> {
    texts
        .iter()
        .flat_map(|text| super::super::pem_certificates(text))
        .collect()
}
fn texts<'t>(all: &'t Value, names: &Value, kind: &str) -> Vec<&'t str> {
    let names = names.as_array().unwrap().iter();
    names
        .map(|name| {
            let file = format!("{}.{kind}", name.as_str().unwrap());
            all[file].as_str().unwrap()
        })
        .collect()
}

/// Every row of the table that Node 24 filled in, the ones that no live test can serve too.
#[test]
fn chains_have_nodes_verdict() {
    let all = table(include_str!("../tests/data/tls-chains/certificates.json"));
    let cases = table(include_str!("../tests/data/tls-chains/cases.json"));
    let mut wrong = Vec::new();
    for case in cases.as_array().unwrap() {
        let mut args = json!({
            "ca": texts(&all, &case["ca"], "pem"),
            "crl": texts(&all, &case["crl"], "crl"),
            "allowPartialTrustChain": case["partial"],
            "requestCert": true,
        });
        let sent = certificates(&texts(&all, &case["chain"], "pem"));
        let server = match peers::server_certificates(&args, provider()) {
            Ok(server) => server,
            Err(error) => {
                assert_eq!(json!(error.code), case["server"], "{}", case["name"]);
                continue;
            }
        };
        let found = server.refusal(&sent[0], &sent[1..], UnixTime::now());
        if json!(found) != case["server"] {
            wrong.push(format!("{} server: {found:?}", case["name"]));
        }
        // Node leaves the partial chains to clients
        args["allowPartialTrustChain"] = false.into();
        let clients = peers::clients(&args, &provider()).unwrap().unwrap();
        let found = clients.refusal(&sent);
        if json!(found) != case["client"] {
            wrong.push(format!("{} client: {found:?}", case["name"]));
        }
    }
    assert!(cases.as_array().unwrap().len() > 230);
    assert_eq!(wrong, Vec::<String>::new());
}

/// The verdict on `server`'s certificate for `host`, where the client's `ca` is `trusted`.
fn judged(server: &str, trusted: &str, host: &str) -> Option<&'static str> {
    let all = table(include_str!(
        "../tests/data/tls-ca-server/certificates.json"
    ));
    let args = json!({ "ca": [all[trusted]] });
    let checks = peers::server_certificates(&args, provider()).unwrap();
    let sent = certificates(&[all[server].as_str().unwrap()]);
    let name = ServerName::try_from(host.to_owned()).unwrap();
    match checks.verify_server_cert(&sent[0], &[], &name, &[], UnixTime::now()) {
        Ok(_) => None,
        Err(Error::InvalidCertificate(error)) => Some(certificate_code(&error)),
        Err(error) => panic!("{server}: {error}"),
    }
}
#[test]
fn the_host_counts_after_the_chain() {
    for (server, host) in [
        ("ca", "localhost"),
        ("ca", "127.0.0.1"),
        ("plain", "LOCALHOST"),
        ("otherHost", "other.example.com"),
    ] {
        assert_eq!(judged(server, server, host), None, "{server}");
    }
    let mismatch = Some("ERR_TLS_CERT_ALTNAME_INVALID");
    assert_eq!(judged("otherHost", "otherHost", "localhost"), mismatch);
    assert_eq!(judged("ca", "ca", "127.0.0.2"), mismatch);
    let unknown = Some("DEPTH_ZERO_SELF_SIGNED_CERT");
    assert_eq!(judged("otherHost", "ca", "localhost"), unknown);
}
#[test]
fn a_certificate_that_cannot_be_read_is_nobodys() {
    let broken = CertificateDer::from(vec![0x30, 0x03, 1, 1, 1]);
    let checks = peers::server_certificates(&json!({ "ca": [] }), provider()).unwrap();
    let refused = checks.refusal(&broken, &[], UnixTime::now());
    assert_eq!(refused, Some("ERR_TLS_HANDSHAKE_FAILED"));
    assert_eq!(with_issuers(broken.clone(), &[]), [broken]);
}
