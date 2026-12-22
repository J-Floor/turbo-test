//! `crl`: revocation lists, chosen and checked as OpenSSL does with `X509_V_FLAG_CRL_CHECK_ALL`.
//! Every certificate of the path needs a list of its issuer. Of several, the best one counts: in
//! date before out of date, then the newest.
use super::certificate::{untimely, Certificate, Name};
use super::{names, signature};
use rustls::pki_types::UnixTime;
use x509_parser::extensions::{DistributionPointName, IssuingDistributionPoint};
use x509_parser::prelude::{
    AuthorityKeyIdentifier, CertificateRevocationList, FromDer, ParsedExtension, X509Extension,
};

const UNSPECIFIED: &str = "UNSPECIFIED";

pub(super) struct List<'a> {
    parsed: CertificateRevocationList<'a>,
    issuer: Name,
}
impl<'a> List<'a> {
    pub fn read(der: &'a [u8]) -> Option<Self> {
        let (_, parsed) = CertificateRevocationList::from_der(der).ok()?;
        let issuer = names::issuer(parsed.issuer());
        Some(Self { parsed, issuer })
    }
    fn authority(&self) -> Option<&AuthorityKeyIdentifier<'_>> {
        let mut extensions = self.parsed.extensions().iter();
        extensions.find_map(|one| match one.parsed_extension() {
            ParsedExtension::AuthorityKeyIdentifier(identifier) => Some(identifier),
            _ => None,
        })
    }
    fn scope(&self) -> Option<&IssuingDistributionPoint<'_>> {
        let mut extensions = self.parsed.extensions().iter();
        extensions.find_map(|one| match one.parsed_extension() {
            ParsedExtension::IssuingDistributionPoint(scope) => Some(scope),
            _ => None,
        })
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
            && self.scope().is_none_or(|scope| covers(scope, certificate))
    }
    /// Critical extensions that change what the list means, or what one entry of it does.
    fn has_unknown_demand(&self) -> bool {
        let unknown = |one: &X509Extension<'_>| {
            one.critical && !KNOWN.contains(&one.oid.to_id_string().as_str())
        };
        let mut entries = self.parsed.iter_revoked_certificates();
        self.parsed.extensions().iter().any(unknown)
            || entries.any(|entry| entry.extensions().iter().any(unknown))
    }
    fn revokes(&self, certificate: &Certificate<'_>) -> bool {
        let serial = certificate.parsed.raw_serial();
        let mut entries = self.parsed.iter_revoked_certificates();
        // "removed from the list"
        const RESTORED: u8 = 8;
        entries.any(|entry| {
            let reason = entry.reason_code().map(|(_, reason)| reason.0);
            entry.raw_serial() == serial && reason != Some(RESTORED)
        })
    }
    fn is_signed_by(&self, issuer: &Certificate<'_>) -> bool {
        signature::is_signed(
            &issuer.key(),
            &self.parsed.signature_algorithm,
            self.parsed.tbs_cert_list.as_ref(),
            &self.parsed.signature_value.data,
        )
    }
}
/// The issuing distribution point, the authority key identifier and the reason of an entry.
const KNOWN: [&str; 3] = ["2.5.29.28", "2.5.29.35", "2.5.29.21"];

/// Whether a list with this scope speaks of the certificate. One for some reasons only, or of
/// other issuers too, counts for none.
fn covers(scope: &IssuingDistributionPoint<'_>, certificate: &Certificate<'_>) -> bool {
    let is_ca = certificate.limits().is_some_and(|limits| limits.ca);
    let other_kind = match is_ca {
        true => scope.only_contains_user_certs,
        false => scope.only_contains_ca_certs,
    };
    let partial = scope.only_some_reasons.is_some()
        || scope.indirect_crl
        || scope.only_contains_attribute_certs;
    !other_kind && !partial && is_found(scope, certificate)
}
fn is_found(scope: &IssuingDistributionPoint<'_>, certificate: &Certificate<'_>) -> bool {
    let Some(place) = &scope.distribution_point else {
        return true;
    };
    let DistributionPointName::FullName(place) = place else {
        return false;
    };
    certificate.list_points().iter().any(|point| {
        matches!(&point.distribution_point, Some(DistributionPointName::FullName(names)) if names::meet(names, place))
    })
}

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
