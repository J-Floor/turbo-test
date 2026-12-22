use super::super::peers::server_certificates;
use super::*;
use serde_json::{json, Value};
use std::time::Duration;

fn fixture(name: &str) -> Value {
    let file = include_str!("../tests/data/tls-ca-server/certificates.json");
    serde_json::from_str::<Value>(file).unwrap()[name].clone()
}

/// The verdict on `server`'s certificate for `host`, where the client's `ca` is `trusted`.
fn judged(server: &str, trusted: &str, host: &str, now: UnixTime) -> Checked<()> {
    let args = json!({ "ca": [fixture(trusted)] });
    let roots = Arc::new(super::super::trust(&args).unwrap());
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let checks = server_certificates(&args, roots, provider).unwrap();
    let pem = fixture(server);
    let leaf = rustls_pemfile::certs(&mut pem.as_str().unwrap().as_bytes())
        .next()
        .unwrap()
        .unwrap();
    let name = ServerName::try_from(host.to_owned()).unwrap();
    checks
        .verify_server_cert(&leaf, &[], &name, &[], now)
        .map(drop)
}

fn refused(server: &str, trusted: &str, host: &str) -> CertificateError {
    match judged(server, trusted, host, UnixTime::now()) {
        Err(Error::InvalidCertificate(error)) => error,
        verdict => panic!("{server}: {verdict:?}"),
    }
}

#[test]
fn a_self_signed_ca_certificate_that_the_client_names_is_the_servers() {
    for (server, host) in [
        ("ca", "localhost"),
        ("ca", "127.0.0.1"),
        ("usable", "localhost"),
        ("plain", "localhost"),
        ("netscapeServer", "localhost"),
        ("ownKeyId", "localhost"),
        ("otherHost", "other.example.com"),
    ] {
        assert_eq!(judged(server, server, host, UnixTime::now()), Ok(()));
    }
    // and one that a root in `ca` issued
    assert_eq!(judged("issued", "ca", "localhost", UnixTime::now()), Ok(()));
}

#[test]
fn every_other_check_still_applies_to_it() {
    use CertificateError::*;
    assert_eq!(refused("otherKey", "ca", "localhost"), UnknownIssuer);
    // the same name and key, but not the certificate that the client named
    assert_eq!(refused("renewed", "ca", "localhost"), UnknownIssuer);
    assert_eq!(
        refused("unreadable", "unreadable", "localhost"),
        UnknownIssuer
    );
    assert_eq!(refused("signOnly", "signOnly", "localhost"), InvalidPurpose);
    assert_eq!(
        refused("clientOnly", "clientOnly", "localhost"),
        InvalidPurpose
    );
    assert_eq!(refused("anyUse", "anyUse", "localhost"), InvalidPurpose);
    for name in ["netscapeClient", "netscapeCa"] {
        assert_eq!(refused(name, name, "localhost"), InvalidPurpose, "{name}");
    }
    // its own name, but the key of another authority
    assert_eq!(refused("sameName", "sameName", "localhost"), UnknownIssuer);
    let other = refused("otherHost", "otherHost", "localhost");
    assert!(matches!(
        other,
        NotValidForName | NotValidForNameContext { .. }
    ));
    let expired = refused("expired", "expired", "localhost");
    assert!(matches!(expired, Expired | ExpiredContext { .. }));
    assert_eq!(refused("issued", "otherKey", "localhost"), UnknownIssuer);
    // a root that is out of date vouches for nobody
    assert_eq!(refused("issued", "expired", "localhost"), Expired);
}

#[test]
fn its_own_dates_are_read_again() {
    let pem = fixture("ca");
    let der = rustls_pemfile::certs(&mut pem.as_str().unwrap().as_bytes())
        .next()
        .unwrap()
        .unwrap();
    let (_, certificate) = X509Certificate::from_der(&der).unwrap();
    let at = |seconds: u64| {
        in_time(
            &certificate,
            UnixTime::since_unix_epoch(Duration::from_secs(seconds)),
        )
    };
    assert_eq!(at(0), Err(CertificateError::NotValidYet.into()));
    assert_eq!(at(10_000_000_000), Err(CertificateError::Expired.into()));
    assert_eq!(at(UnixTime::now().as_secs()), Ok(()));
}
