//! `crl`: revocation lists, chosen and checked as OpenSSL does with `X509_V_FLAG_CRL_CHECK_ALL`.
//! Every certificate of the path needs a list of its issuer. Of several, the best one counts: in
//! date before out of date, then the newest.
use super::certificate::{comparable, untimely, Certificate, Name};
use super::der::{self, Place, Point, Scope};
use super::names;
use super::signature::{is_signed, Document};
use rustls::pki_types::UnixTime;
use x509_parser::prelude::{
    AuthorityKeyIdentifier, CertificateRevocationList, FromDer, GeneralName, ParsedExtension,
    RevokedCertificate, X509Extension,
};

const UNSPECIFIED: &str = "UNSPECIFIED";

pub(super) struct List<'a> {
    der: &'a [u8],
    parsed: CertificateRevocationList<'a>,
    issuer: Name,
}
impl<'a> List<'a> {
    pub fn read(der: &'a [u8]) -> Option<Self> {
        let (_, parsed) = CertificateRevocationList::from_der(der).ok()?;
        let mut serials = parsed
            .iter_revoked_certificates()
            .map(|one| one.raw_serial());
        let readable = serials.all(der::is_integer);
        drop(serials);
        if !readable {
            return None;
        }
        let issuer = comparable(parsed.issuer());
        Some(Self {
            der,
            parsed,
            issuer,
        })
    }
    fn authority(&self) -> Option<&AuthorityKeyIdentifier<'_>> {
        let mut extensions = self.parsed.extensions().iter();
        extensions.find_map(|one| match one.parsed_extension() {
            ParsedExtension::AuthorityKeyIdentifier(identifier) => Some(identifier),
            _ => None,
        })
    }
    /// None for a list whose scope cannot be told.
    fn scope(&self) -> Option<Scope<'_>> {
        let extensions = self.parsed.extensions().iter();
        let scopes: Vec<_> = extensions
            .filter(|one| one.oid.to_id_string() == SCOPE)
            .collect();
        match scopes[..] {
            [] => Some(Scope::default()),
            [one] => der::scope(one.value),
            _ => None,
        }
    }
    /// A list that only adds to another one, or that cannot be read, is no list by itself.
    fn is_whole(&self) -> bool {
        let extensions = self.parsed.extensions();
        extensions.iter().all(|one| {
            !matches!(one.parsed_extension(), ParsedExtension::ParseError { .. })
                && one.oid.to_id_string() != "2.5.29.27"
        })
    }
    fn untimely(&self, now: UnixTime) -> Option<&'static str> {
        let list = &self.parsed;
        untimely(list.last_update(), list.next_update(), now).map(|early| match early {
            true => "CRL_NOT_YET_VALID",
            false => "CRL_HAS_EXPIRED",
        })
    }
    fn is_about(&self, certificate: &Certificate<'_>, issuer: &Certificate<'_>) -> bool {
        self.is_whole()
            && self.issuer == certificate.issuer
            && self.issuer == issuer.subject
            && self
                .authority()
                .is_none_or(|identifier| issuer.is_authority(identifier))
            && self
                .scope()
                .is_some_and(|scope| self.covers(&scope, certificate))
    }
    /// Critical extensions that change what the list means, or what one entry of it does.
    fn has_unknown_demand(&self) -> bool {
        let unknown = |one: &X509Extension<'_>| {
            one.critical && !KNOWN.contains(&one.oid.to_id_string().as_str())
        };
        let demands = |entry: &RevokedCertificate<'_>| {
            let mut extensions = entry.extensions().iter();
            extensions.any(|one| one.critical)
        };
        let mut entries = self.parsed.iter_revoked_certificates();
        self.parsed.extensions().iter().any(unknown) || entries.any(demands)
    }
    fn revokes(&self, certificate: &Certificate<'_>) -> bool {
        let serial = certificate.parsed.raw_serial();
        let mut entries = self.parsed.iter_revoked_certificates();
        entries.any(|entry| entry.raw_serial() == serial && !is_restored(entry))
    }
    fn is_signed_by(&self, issuer: &Certificate<'_>) -> bool {
        let document = Document {
            der: self.der,
            algorithm: &self.parsed.signature_algorithm,
            message: self.parsed.tbs_cert_list.as_ref(),
            signature: &self.parsed.signature_value,
        };
        is_signed(&issuer.key(), &document)
    }
    /// Whether a list with this scope speaks of the certificate. One for some reasons only, or of
    /// other issuers too, counts for none.
    fn covers(&self, scope: &Scope<'_>, certificate: &Certificate<'_>) -> bool {
        let is_ca = certificate.limits().is_some_and(|limits| limits.ca);
        let other_kind = match is_ca {
            true => scope.only_peers,
            false => scope.only_authorities,
        };
        !other_kind && !scope.partial && self.is_found(scope, certificate)
    }
    /// The first place of the certificate that is this list's decides, and must be about every
    /// reason. A list that names no place itself needs none.
    fn is_found(&self, scope: &Scope<'_>, certificate: &Certificate<'_>) -> bool {
        let points = certificate.list_points();
        let mut own = points.iter().filter(|point| self.is_at(scope, point));
        match own.next() {
            Some(point) => !point.some_reasons,
            None => scope.place.is_none(),
        }
    }
    fn is_at(&self, scope: &Scope<'_>, point: &Point<'_>) -> bool {
        let by_issuer = point.issuer.as_ref().is_none_or(|issuers| {
            issuers.iter().any(|one| match one {
                GeneralName::DirectoryName(name) => comparable(name) == self.issuer,
                _ => false,
            })
        });
        by_issuer
            && match (&scope.place, &point.place) {
                (None, _) => true,
                (Some(Place::Named(own)), Some(Place::Named(names))) => names::meet(names, own),
                _ => false,
            }
    }
}
/// Of an entry that takes back an earlier one: "removed from the list". A reason that is there
/// twice is none.
fn is_restored(entry: &RevokedCertificate<'_>) -> bool {
    let extensions = entry.extensions().iter();
    let reasons: Vec<_> = extensions
        .filter_map(|one| match one.parsed_extension() {
            ParsedExtension::ReasonCode(reason) => Some(reason.0),
            _ => (one.oid.to_id_string() == "2.5.29.21").then_some(0),
        })
        .collect();
    reasons == [8]
}
/// The issuing distribution point and the authority key identifier. An entry may demand nothing.
const KNOWN: [&str; 2] = [SCOPE, "2.5.29.35"];
const SCOPE: &str = "2.5.29.28";

fn best<'l>(
    lists: &'l [List<'l>],
    certificate: &Certificate<'_>,
    issuer: &Certificate<'_>,
    now: UnixTime,
) -> Option<&'l List<'l>> {
    let mut best: Option<(&List<'_>, (bool, bool, i64))> = None;
    for list in lists.iter().filter(|one| one.is_about(certificate, issuer)) {
        let rank = (
            !list.has_unknown_demand(),
            list.untimely(now).is_none(),
            list.parsed.last_update().timestamp(),
        );
        if best.is_none_or(|(_, other)| rank > other) {
            best = Some((list, rank));
        }
    }
    best.map(|(list, _)| list)
}

/// The last failure among the certificates of `chain`; none without any list.
pub(super) fn refusal(
    chain: &[&Certificate<'_>],
    lists: &[List<'_>],
    now: UnixTime,
) -> Option<&'static str> {
    if lists.is_empty() {
        return None;
    }
    let root = chain.len() - 1;
    chain
        .iter()
        .enumerate()
        .filter_map(|(at, certificate)| judged(certificate, chain[root.min(at + 1)], lists, now))
        .last()
}
fn judged(
    certificate: &Certificate<'_>,
    issuer: &Certificate<'_>,
    lists: &[List<'_>],
    now: UnixTime,
) -> Option<&'static str> {
    let Some(list) = best(lists, certificate, issuer, now) else {
        return Some("UNABLE_TO_GET_CRL");
    };
    let may_sign = issuer.key_usage().is_none_or(|usage| usage.crl_sign());
    let failures = [
        (!may_sign).then_some(UNSPECIFIED),
        list.untimely(now),
        (!list.is_signed_by(issuer)).then_some("CRL_SIGNATURE_FAILURE"),
        list.has_unknown_demand().then_some(UNSPECIFIED),
        list.revokes(certificate).then_some("CERT_REVOKED"),
    ];
    failures.into_iter().flatten().last()
}
