//! Node's codes for what goes wrong with a TLS connection: OpenSSL's reasons and its names for the
//! verdicts on a certificate.
use rustls::{AlertDescription, CertificateError, Error, InvalidMessage, PeerIncompatible};
use std::io::ErrorKind;

const UNNAMED: &str = "ERR_TLS_HANDSHAKE_FAILED";

pub(super) fn certificate_code(error: &CertificateError) -> &'static str {
    use CertificateError::*;
    match error {
        UnknownIssuer => "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
        NotValidForName | NotValidForNameContext { .. } => "ERR_TLS_CERT_ALTNAME_INVALID",
        _ => certificate_use_code(error),
    }
}
fn certificate_use_code(error: &CertificateError) -> &'static str {
    use CertificateError::*;
    match error {
        Expired | ExpiredContext { .. } => "CERT_HAS_EXPIRED",
        NotValidYet | NotValidYetContext { .. } => "CERT_NOT_YET_VALID",
        InvalidPurpose | InvalidPurposeContext { .. } => "INVALID_PURPOSE",
        _ => revocation_code(error),
    }
}
fn revocation_code(error: &CertificateError) -> &'static str {
    use CertificateError::*;
    match error {
        Revoked => "CERT_REVOKED",
        UnknownRevocationStatus => "UNABLE_TO_GET_CRL",
        ExpiredRevocationList | ExpiredRevocationListContext { .. } => "CRL_HAS_EXPIRED",
        BadSignature => "CERT_SIGNATURE_FAILURE",
        _ => UNNAMED,
    }
}

/// The family OpenSSL files an alert under: the oldest version of the protocol that has it.
fn alert_family(alert: u8) -> &'static str {
    match alert {
        10 | 20 | 30 | 40..=47 => "SSL/TLS_ALERT_",
        109 | 116 => "TLSV13_ALERT_",
        _ => "TLSV1_ALERT_",
    }
}
/// `HandshakeFailure` as `HANDSHAKE_FAILURE`, and `UnknownCA` as `UNKNOWN_CA`.
fn shouted(name: &str) -> String {
    let mut words = String::new();
    let mut small = false;
    for letter in name.chars() {
        if small && letter.is_uppercase() {
            words.push('_');
        }
        small = letter.is_lowercase();
        words.push(letter.to_ascii_uppercase());
    }
    words
}
fn alert_code(alert: AlertDescription) -> String {
    let name = shouted(&format!("{alert:?}"));
    format!("ERR_SSL_{}{name}", alert_family(u8::from(alert)))
}
fn incompatible_code(error: &PeerIncompatible) -> &'static str {
    use PeerIncompatible::*;
    match error {
        NoCipherSuitesInCommon => "ERR_SSL_NO_SHARED_CIPHER",
        NoSignatureSchemesInCommon => "ERR_SSL_NO_SUITABLE_SIGNATURE_ALGORITHM",
        ServerDoesNotSupportTls12Or13
        | ServerTlsVersionIsDisabledByOurConfig
        | SupportedVersionsExtensionRequired
        | Tls12NotOffered
        | Tls12NotOfferedOrEnabled => "ERR_SSL_UNSUPPORTED_PROTOCOL",
        _ => UNNAMED,
    }
}
fn own_code(error: &Error) -> &'static str {
    match error {
        Error::NoCertificatesPresented => "ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE",
        Error::NoApplicationProtocol => "ERR_SSL_NO_APPLICATION_PROTOCOL",
        Error::InvalidMessage(
            InvalidMessage::InvalidContentType | InvalidMessage::UnknownProtocolVersion,
        ) => "ERR_SSL_WRONG_VERSION_NUMBER",
        Error::PeerIncompatible(error) => incompatible_code(error),
        // rustls has no other name for a server without a certificate
        Error::General(text) if text.contains("no server certificate") => {
            "ERR_SSL_NO_SUITABLE_SIGNATURE_ALGORITHM"
        }
        _ => UNNAMED,
    }
}
fn tls_code(error: &Error) -> String {
    match error {
        Error::InvalidCertificate(error) => certificate_code(error).into(),
        Error::AlertReceived(alert) => alert_code(*alert),
        error => own_code(error).into(),
    }
}
/// The code of an error that rustls caused, or None for one of the socket's own.
pub(crate) fn caused_code(error: &std::io::Error) -> Option<String> {
    let cause = error.get_ref()?.downcast_ref::<Error>()?;
    Some(tls_code(cause))
}
/// A peer that leaves during the handshake, in any way, has reset the connection.
pub(super) fn handshake_code(error: &std::io::Error) -> String {
    use ErrorKind::*;
    match error.kind() {
        UnexpectedEof | ConnectionReset | ConnectionAborted | BrokenPipe => "ECONNRESET".into(),
        _ => caused_code(error).unwrap_or_else(|| UNNAMED.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn alerts_have_openssls_names() {
        for (alert, code) in [
            (
                AlertDescription::HandshakeFailure,
                "ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE",
            ),
            (
                AlertDescription::UnknownCA,
                "ERR_SSL_TLSV1_ALERT_UNKNOWN_CA",
            ),
            (
                AlertDescription::CertificateRequired,
                "ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED",
            ),
            (
                AlertDescription::NoApplicationProtocol,
                "ERR_SSL_TLSV1_ALERT_NO_APPLICATION_PROTOCOL",
            ),
        ] {
            assert_eq!(tls_code(&Error::AlertReceived(alert)), code);
        }
    }
    #[test]
    fn verdicts_and_reasons_have_nodes_names() {
        use CertificateError::*;
        for (error, code) in [
            (Revoked, "CERT_REVOKED"),
            (UnknownRevocationStatus, "UNABLE_TO_GET_CRL"),
            (ExpiredRevocationList, "CRL_HAS_EXPIRED"),
            (BadSignature, "CERT_SIGNATURE_FAILURE"),
        ] {
            assert_eq!(tls_code(&Error::InvalidCertificate(error)), code);
        }
        for (error, code) in [
            (
                PeerIncompatible::NoCipherSuitesInCommon,
                "ERR_SSL_NO_SHARED_CIPHER",
            ),
            (
                PeerIncompatible::NoSignatureSchemesInCommon,
                "ERR_SSL_NO_SUITABLE_SIGNATURE_ALGORITHM",
            ),
            (
                PeerIncompatible::Tls12NotOffered,
                "ERR_SSL_UNSUPPORTED_PROTOCOL",
            ),
            (PeerIncompatible::KeyShareExtensionRequired, UNNAMED),
        ] {
            assert_eq!(tls_code(&Error::PeerIncompatible(error)), code);
        }
        assert_eq!(tls_code(&Error::DecryptError), UNNAMED);
        assert_eq!(caused_code(&ErrorKind::BrokenPipe.into()), None);
        assert_eq!(
            handshake_code(&ErrorKind::UnexpectedEof.into()),
            "ECONNRESET"
        );
    }
}
