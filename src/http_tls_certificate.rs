//! One certificate, as OpenSSL reads it: its names in comparable form, the extensions that count,
//! its key's strength and who can have signed it.
use super::der::{self, NameLimits, Point};
use rustls::pki_types::{SubjectPublicKeyInfoDer, UnixTime};
use x509_parser::asn1_rs::{Any, Tag};
use x509_parser::prelude::{
    ASN1Time, AlgorithmIdentifier, AttributeTypeAndValue, AuthorityKeyIdentifier, BasicConstraints,
    ExtendedKeyUsage, FromDer, GeneralName, KeyUsage, NSCertType, ParsedExtension, X509Certificate,
    X509Extension, X509Name,
};
use x509_parser::public_key::PublicKey;

/// The attributes of each part of a name: OID and value, in the form that compares equal.
pub(super) type Name = Vec<Vec<(Vec<u8>, Vec<u8>)>>;
/// The text of a string of any type, as OpenSSL makes UTF-8 of it; None when it is none.
pub(super) fn text(value: &AttributeTypeAndValue<'_>) -> Option<String> {
    let (tag, bytes) = (value.attr_value().tag().0, value.as_slice());
    let wide = |size: usize| -> Option<String> {
        let letters = bytes.chunks(size).map(|one| {
            let number = one.iter().fold(0, |sum, byte| sum << 8 | u32::from(*byte));
            (one.len() == size)
                .then(|| char::from_u32(number))
                .flatten()
        });
        letters.collect()
    };
    match tag {
        12 => std::str::from_utf8(bytes).ok().map(str::to_owned),
        18..=20 | 22..=24 | 26 => Some(bytes.iter().copied().map(char::from).collect()),
        28 => wide(4),
        30 => wide(2),
        _ => None,
    }
}
/// The types that compare by their text; the others compare as they are.
const TEXTS: [u32; 7] = [12, 19, 20, 22, 26, 28, 30];
fn is_blank(letter: char) -> bool {
    letter.is_ascii_whitespace() || letter == '\u{b}'
}
/// Case and the amount of white space do not tell names apart, nor does the type of the string.
fn comparable_value(value: &AttributeTypeAndValue<'_>) -> Vec<u8> {
    let tag = value.attr_value().tag().0;
    let as_text = TEXTS.contains(&tag).then(|| text(value)).flatten();
    let Some(text) = as_text else {
        return [&tag.to_be_bytes(), value.as_slice()].concat();
    };
    let words: Vec<_> = text
        .split(is_blank)
        .filter(|word| !word.is_empty())
        .collect();
    words.join(" ").to_ascii_lowercase().into_bytes()
}
/// The types that OpenSSL reads in a name: the strings of `TEXTS` but the visible one, numbers, and
/// two that are no text.
const IN_NAMES: [u32; 9] = [3, 12, 16, 18, 19, 20, 22, 28, 30];
/// A tag number means its type only in the universal class. A sequence has parts, and nothing else
/// has; the first byte of a bit string counts the unused bits of the last one.
fn is_sound_value(value: &Any<'_>) -> bool {
    let has_parts = value.header.is_constructed();
    let bits = || value.data.first().is_some_and(|unused| *unused <= 7);
    value.header.is_universal()
        && has_parts == (value.tag() == Tag::Sequence)
        && (value.tag() != Tag::BitString || bits())
}
/// Whether each value of the name has a type that belongs there, and is what the type says.
pub(super) fn has_texts(name: &X509Name<'_>) -> bool {
    let mut values = name.iter().flat_map(|part| part.iter());
    values.all(|one| {
        let tag = one.attr_value().tag().0;
        IN_NAMES.contains(&tag)
            && is_sound_value(one.attr_value())
            && (!TEXTS.contains(&tag) || text(one).is_some())
    })
}
fn attribute_type(value: &AttributeTypeAndValue<'_>) -> Vec<u8> {
    value.attr_type().as_bytes().to_vec()
}
pub(super) fn comparable(name: &X509Name<'_>) -> Name {
    name.iter()
        .map(|part| {
            let attribute = |one: &_| (attribute_type(one), comparable_value(one));
            // the attributes of one part are a set: their order tells no names apart
            let mut set: Vec<_> = part.iter().map(attribute).collect();
            set.sort_unstable();
            set
        })
        .collect()
}

/// The extensions that OpenSSL reads into a certificate: one that it cannot read, or that is there
/// twice, spoils the certificate.
const READ: [&str; 9] = [
    "2.5.29.14",
    "2.5.29.15",
    "2.5.29.17",
    "2.5.29.19",
    "2.5.29.30",
    "2.5.29.31",
    "2.5.29.35",
    "2.5.29.37",
    "2.16.840.1.113730.1.1",
];
/// Of these, OpenSSL does not support the key identifiers as critical extensions.
const NEVER_CRITICAL: [&str; 2] = ["2.5.29.14", "2.5.29.35"];
/// The others that may be critical: policies are not asked for, so nothing depends on them.
const POLICIES: [&str; 4] = ["2.5.29.32", "2.5.29.33", "2.5.29.36", "2.5.29.54"];
/// A proxy certificate, which TLS does not take.
const PROXY: &str = "1.3.6.1.5.5.7.1.14";

fn is_refused(extension: &X509Extension<'_>) -> bool {
    let oid = extension.oid.to_id_string();
    let read = READ.contains(&oid.as_str()) && !NEVER_CRITICAL.contains(&oid.as_str());
    let handled = read || POLICIES.contains(&oid.as_str());
    oid == PROXY || (extension.critical && !handled)
}
/// Whether the structures that decide who is trusted hold what they must, and nothing else.
fn is_well_formed(extension: &X509Extension<'_>) -> bool {
    let value = extension.value;
    match extension.oid.to_id_string().as_str() {
        "2.5.29.17" => der::names(value).is_some(),
        "2.5.29.30" => der::name_limits(value).is_some(),
        "2.5.29.31" => der::points(value).is_some(),
        "2.5.29.35" => der::is_authority_identifier(value),
        _ => true,
    }
}
fn is_readable(extensions: &[X509Extension<'_>]) -> bool {
    let known: Vec<_> = extensions
        .iter()
        .filter(|one| READ.contains(&one.oid.to_id_string().as_str()))
        .collect();
    known.iter().enumerate().all(|(at, one)| {
        !matches!(one.parsed_extension(), ParsedExtension::ParseError { .. })
            && is_well_formed(one)
            && known[..at].iter().all(|other| other.oid != one.oid)
    })
}

/// How a certificate or a revocation list is signed: the kind of key, and the digest.
pub(super) fn signing(algorithm: &AlgorithmIdentifier<'_>) -> Option<(&'static str, &'static str)> {
    let oid = algorithm.algorithm.to_id_string();
    SIGNINGS
        .iter()
        .find(|(known, _, _)| *known == oid)
        .map(|(_, key, digest)| (*key, *digest))
}
const SIGNINGS: [(&str, &str, &str); 14] = [
    ("1.2.840.113549.1.1.4", "rsa", "md5"),
    ("1.2.840.113549.1.1.5", "rsa", "sha1"),
    ("1.2.840.113549.1.1.14", "rsa", "sha224"),
    ("1.2.840.113549.1.1.11", "rsa", "sha256"),
    ("1.2.840.113549.1.1.12", "rsa", "sha384"),
    ("1.2.840.113549.1.1.13", "rsa", "sha512"),
    ("1.2.840.113549.1.1.10", "rsa", "pss"),
    ("1.2.840.10045.4.1", "ec", "sha1"),
    ("1.2.840.10045.4.3.1", "ec", "sha224"),
    ("1.2.840.10045.4.3.2", "ec", "sha256"),
    ("1.2.840.10045.4.3.3", "ec", "sha384"),
    ("1.2.840.10045.4.3.4", "ec", "sha512"),
    ("1.3.101.112", "ed25519", ""),
    ("1.3.101.113", "ed448", ""),
];
/// OpenSSL's default security level asks for 112 bits.
fn is_weak_digest(digest: &str) -> bool {
    matches!(digest, "md5" | "sha1")
}

/// What OpenSSL's `X509_check_ca` tells.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Authority {
    No,
    Yes,
    /// Without basicConstraints, only by an older sign: good for the root alone.
    ByOldSign,
}

pub(super) struct Certificate<'a> {
    pub der: &'a [u8],
    pub parsed: X509Certificate<'a>,
    pub subject: Name,
    pub issuer: Name,
    pub readable: bool,
    /// Signed by its own key, as far as the names and identifiers tell.
    pub self_signed: bool,
}
/// The first extension of the kind `$kind`.
macro_rules! extension {
    ($certificate:expr, $kind:ident) => {
        $certificate
            .parsed
            .extensions()
            .iter()
            .find_map(|one| match one.parsed_extension() {
                ParsedExtension::$kind(value) => Some(value),
                _ => None,
            })
    };
}
impl<'a> Certificate<'a> {
    pub fn read(der: &'a [u8]) -> Option<Self> {
        let (_, parsed) = X509Certificate::from_der(der).ok()?;
        let mut read = Self {
            der,
            subject: comparable(parsed.subject()),
            issuer: comparable(parsed.issuer()),
            readable: is_readable(parsed.extensions())
                && has_texts(parsed.subject())
                && has_texts(parsed.issuer()),
            self_signed: false,
            parsed,
        };
        read.self_signed = read.self_issued() && read.names_authority(&read) && read.fits(&read);
        Some(read)
    }
    pub fn self_issued(&self) -> bool {
        self.issuer == self.subject
    }
    pub fn limits(&self) -> Option<&BasicConstraints> {
        extension!(self, BasicConstraints)
    }
    pub fn key_usage(&self) -> Option<&KeyUsage> {
        extension!(self, KeyUsage)
    }
    fn value(&self, oid: &str) -> Option<&'a [u8]> {
        let mut all = self.parsed.extensions().iter();
        all.find(|one| one.oid.to_id_string() == oid)
            .map(|one| one.value)
    }
    pub fn name_limits(&self) -> Option<NameLimits<'a>> {
        self.value("2.5.29.30").and_then(der::name_limits)
    }
    pub fn alternatives(&self) -> &[GeneralName<'a>] {
        extension!(self, SubjectAlternativeName).map_or(&[], |names| &names.general_names)
    }
    /// Where the certificate says its revocation lists are.
    pub fn list_points(&self) -> Vec<Point<'a>> {
        let points = self.value("2.5.29.31").and_then(der::points);
        points.unwrap_or_default()
    }
    fn netscape(&self) -> Option<&NSCertType> {
        extension!(self, NSCertType)
    }
    fn extended(&self) -> Option<&ExtendedKeyUsage<'a>> {
        extension!(self, ExtendedKeyUsage)
    }
    pub fn has_unknown_demand(&self) -> bool {
        self.parsed.extensions().iter().any(is_refused)
    }

    /// Whether `issuer` can be the authority that `identifier` names: by the key identifier, the
    /// serial number and the issuer's own issuer, where they have them.
    pub fn is_authority(&self, identifier: &AuthorityKeyIdentifier<'_>) -> bool {
        let key = extension!(self, SubjectKeyIdentifier);
        let same_key = match (&identifier.key_identifier, key) {
            (Some(named), Some(own)) => named == own,
            _ => true,
        };
        let serial = identifier.authority_cert_serial;
        let same_serial = serial.is_none_or(|serial| serial == self.parsed.raw_serial());
        same_key && same_serial && self.is_issued_as(identifier)
    }
    fn is_issued_as(&self, identifier: &AuthorityKeyIdentifier<'_>) -> bool {
        let mut names = identifier.authority_cert_issuer.iter().flatten();
        names
            .find_map(|name| match name {
                GeneralName::DirectoryName(name) => Some(comparable(name)),
                _ => None,
            })
            .is_none_or(|name| name == self.issuer)
    }
    fn names_authority(&self, issuer: &Certificate<'_>) -> bool {
        extension!(self, AuthorityKeyIdentifier)
            .is_none_or(|identifier| issuer.is_authority(identifier))
    }
    /// Whether the signature is of the kind that the issuer's key makes.
    fn fits(&self, issuer: &Certificate<'_>) -> bool {
        signing(&self.parsed.tbs_certificate.signature)
            .is_some_and(|(key, _)| Some(key) == issuer.key_kind())
    }
    /// OpenSSL's `X509_check_issued`, before any signature is looked at.
    pub fn may_come_from(&self, issuer: &Certificate<'_>) -> bool {
        self.issuer == issuer.subject
            && self.readable
            && issuer.readable
            && self.names_authority(issuer)
            && self.fits(issuer)
    }

    fn key_kind(&self) -> Option<&'static str> {
        match self.key_oid().as_str() {
            "1.2.840.113549.1.1.1" | "1.2.840.113549.1.1.10" => Some("rsa"),
            "1.2.840.10045.2.1" => Some("ec"),
            "1.3.101.112" => Some("ed25519"),
            "1.3.101.113" => Some("ed448"),
            _ => None,
        }
    }
    fn key_oid(&self) -> String {
        self.parsed.public_key().algorithm.algorithm.to_id_string()
    }
    pub fn key(&self) -> SubjectPublicKeyInfoDer<'_> {
        self.parsed.public_key().raw.into()
    }
    /// Whether the key reaches the 112 bits of OpenSSL's default security level.
    pub fn is_strong_key(&self) -> bool {
        match self.parsed.public_key().parsed() {
            Ok(PublicKey::RSA(key)) => key.key_size() >= 2048,
            Ok(PublicKey::EC(key)) => key.key_size() >= 224,
            _ => matches!(self.key_kind(), Some("ed25519" | "ed448")),
        }
    }
    pub fn is_strongly_signed(&self) -> bool {
        signing(&self.parsed.signature_algorithm).is_some_and(|(_, digest)| !is_weak_digest(digest))
    }

    /// Why the certificate does not count at `now`.
    pub fn untimely(&self, now: UnixTime) -> Option<&'static str> {
        match der::plain_dates(self.der) {
            Some([true, true]) => {}
            Some([false, true]) => return Some("ERROR_IN_CERT_NOT_BEFORE_FIELD"),
            _ => return Some("ERROR_IN_CERT_NOT_AFTER_FIELD"),
        }
        let validity = self.parsed.validity();
        untimely(validity.not_before, Some(validity.not_after), now).map(|early| match early {
            true => "CERT_NOT_YET_VALID",
            false => "CERT_HAS_EXPIRED",
        })
    }

    pub fn authority(&self) -> Authority {
        if self.key_usage().is_some_and(|usage| !usage.key_cert_sign()) {
            return Authority::No;
        }
        match self.limits() {
            Some(limits) if limits.ca => Authority::Yes,
            Some(_) => Authority::No,
            None => self.old_authority(),
        }
    }
    fn old_authority(&self) -> Authority {
        let version_1 = self.parsed.version().0 == 0 && self.self_signed;
        let netscape = self.netscape().is_some_and(NSCertType::ssl_ca);
        match version_1 || self.key_usage().is_some() || netscape {
            true => Authority::ByOldSign,
            false => Authority::No,
        }
    }
    /// Whether the certificate suits the end of a connection that `uses` describes, as that end's
    /// own or as an authority above it.
    pub fn suits(&self, uses: &Uses, above: bool) -> bool {
        if !self.extended().is_none_or(uses.extended) {
            return false;
        }
        if above {
            return self.authority() != Authority::No;
        }
        self.key_usage().is_none_or(uses.key) && self.netscape().is_none_or(uses.netscape)
    }
}

/// True for too early, false for too late, None for in time.
pub(super) fn untimely(from: ASN1Time, to: Option<ASN1Time>, now: UnixTime) -> Option<bool> {
    let now = i64::try_from(now.as_secs()).unwrap_or(i64::MAX);
    if now < from.timestamp() {
        return Some(true);
    }
    to.is_some_and(|to| now > to.timestamp()).then_some(false)
}

/// What the certificate of one end must allow, where it has the extension.
pub(super) struct Uses {
    key: fn(&KeyUsage) -> bool,
    extended: fn(&ExtendedKeyUsage<'_>) -> bool,
    netscape: fn(&NSCertType) -> bool,
}
pub(super) const SERVER: Uses = Uses {
    key: |usage| usage.digital_signature() || usage.key_encipherment() || usage.key_agreement(),
    extended: |extended| extended.server_auth || extended.other.iter().any(is_step_up),
    netscape: NSCertType::ssl_server,
};
pub(super) const CLIENT: Uses = Uses {
    key: |usage| usage.digital_signature() || usage.key_agreement(),
    extended: |extended| extended.client_auth,
    netscape: NSCertType::ssl_client,
};
/// The old "server gated" uses of Netscape and Microsoft.
fn is_step_up(oid: &x509_parser::der_parser::Oid<'_>) -> bool {
    let oid = oid.to_id_string();
    oid == "2.16.840.1.113730.4.1" || oid == "1.3.6.1.4.1.311.10.3.3"
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_name_holds_only_well_formed_values() {
        let accepts = |value: &[u8]| {
            let wrap = |tag: u8, body: &[u8]| [&[tag, body.len() as u8][..], body].concat();
            let attribute = wrap(0x30, &[&[6, 3, 0x55, 4, 3][..], value].concat());
            let der = wrap(0x30, &wrap(0x31, &attribute));
            X509Name::from_der(&der).is_ok_and(|(_, name)| has_texts(&name))
        };
        for good in [
            &[0x0c, 1, b'a'][..],
            &[0x13, 1, b'a'],
            &[3, 2, 0, 1],
            &[0x30, 0],
        ] {
            assert!(accepts(good), "{good:x?}");
        }
        for bad in [
            &[0x8c, 1, b'a'][..],
            &[0x4c, 1, b'a'],
            &[0xd3, 1, b'a'],
            &[0x2c, 1, b'a'],
            &[3, 0],
            &[3, 2, 9, 1],
            &[0x10, 0],
        ] {
            assert!(!accepts(bad), "{bad:x?}");
        }
    }
    #[test]
    fn strings_of_every_type_have_a_text_or_are_none() {
        let read = |tag: u32, bytes: &[u8]| {
            let oid = x509_parser::oid_registry::OID_X509_COMMON_NAME;
            text(&AttributeTypeAndValue::new(
                oid,
                Any::from_tag_and_data(Tag(tag), bytes),
            ))
        };
        for (tag, bytes) in [
            (12, &b"a"[..]),
            (20, b"a"),
            (28, &[0, 0, 0, b'a']),
            (30, &[0, b'a']),
        ] {
            assert_eq!(read(tag, bytes).as_deref(), Some("a"), "{tag}");
        }
        assert_eq!(read(20, &[0xe9]).as_deref(), Some("\u{e9}"));
        for (tag, bytes) in [
            (12, &[0xe9][..]),
            (28, &[0, 0, b'a']),
            (30, &[0, b'a', 0]),
            (30, &[0xd8, 0]),
            (4, b"a"),
        ] {
            assert_eq!(read(tag, bytes), None, "{tag}");
        }
    }
}
