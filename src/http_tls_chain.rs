//! From a peer's certificate to a root, by OpenSSL's rules (`X509_verify_cert`), because a test
//! expects the verdict of Node. The path is built one issuer at a time: from `ca` first, then from
//! what the peer sent. Then every certificate of it is checked, the root included: extensions,
//! purpose, path length, strength, revocation, signature, dates and name constraints.
//!
//! Node lets OpenSSL go on after a failure and reports the last one, so the checks run in
//! OpenSSL's order and each failure takes the place of the one before.
use super::certificate::{Authority, Certificate, Uses};
use super::names;
use super::revocation::{self, List};
use super::signature::{is_signed, Document};
use rustls::pki_types::UnixTime;

/// Node has no name of its own for this failure.
const UNSPECIFIED: &str = "UNSPECIFIED";
/// OpenSSL's limit, which also ends a circle of authorities that sign each other.
const LONGEST: usize = 100;

pub(super) struct Terms<'t> {
    /// What `ca` names, or the public roots.
    pub store: &'t [Certificate<'t>],
    /// `allowPartialTrustChain`: any certificate of the store ends a path, not only a root.
    pub partial: bool,
    pub lists: &'t [List<'t>],
    pub uses: &'t Uses,
    pub now: UnixTime,
}

/// The peer's certificate first. The first `sent` ones come from the peer, the others from the store.
pub(super) struct Path<'c> {
    pub chain: Vec<&'c Certificate<'c>>,
    sent: usize,
}
enum Step {
    Trusted,
    Deeper,
    Nowhere,
}

/// The issuer that is in date, or else the one that was last.
fn best_issuer<'c>(
    candidates: impl Iterator<Item = &'c Certificate<'c>>,
    certificate: &Certificate<'_>,
    now: UnixTime,
) -> Option<&'c Certificate<'c>> {
    let mut latest: Option<&Certificate<'_>> = None;
    let end = |one: &Certificate<'_>| one.parsed.validity().not_after.timestamp();
    for candidate in candidates.filter(|one| certificate.may_come_from(one)) {
        if candidate.untimely(now).is_none() {
            return Some(candidate);
        }
        if latest.is_none_or(|latest| end(candidate) > end(latest)) {
            latest = Some(candidate);
        }
    }
    latest
}

impl<'c> Path<'c> {
    fn last(&self) -> &'c Certificate<'c> {
        self.chain[self.chain.len() - 1]
    }
    /// Look for the issuer of the last certificate in the store.
    fn climb(&mut self, store: &'c [Certificate<'c>], partial: bool, now: UnixTime) -> Step {
        let last = self.last();
        let Some(issuer) = best_issuer(store.iter(), last, now) else {
            return Step::Nowhere;
        };
        if last.self_signed {
            // the same name, or even the same key, does not make it the certificate of the store
            if last.der != issuer.der {
                return Step::Nowhere;
            }
            self.chain.pop();
            self.sent -= 1;
        }
        self.chain.push(issuer);
        match issuer.self_signed || partial {
            true => Step::Trusted,
            false => Step::Deeper,
        }
    }
    /// Add the issuer of the last certificate from what the peer sent, and take it out of that.
    fn extend(&mut self, spare: &mut Vec<&'c Certificate<'c>>, now: UnixTime) -> bool {
        let last = self.last();
        if last.self_signed {
            return false;
        }
        let Some(issuer) = best_issuer(spare.iter().copied(), last, now) else {
            return false;
        };
        spare.retain(|one| !std::ptr::eq(*one, issuer));
        self.chain.push(issuer);
        self.sent += 1;
        true
    }
    /// With `partial`, the store can also hold the peer's own certificate.
    fn is_trusted_itself(&self, store: &[Certificate<'_>]) -> bool {
        self.sent == self.chain.len() && store.iter().any(|one| one.der == self.chain[0].der)
    }
    fn broken_off(&self) -> &'static str {
        match (self.last().self_signed, self.chain.len()) {
            (true, 1) => "DEPTH_ZERO_SELF_SIGNED_CERT",
            (true, _) => "SELF_SIGNED_CERT_IN_CHAIN",
            (false, length) if self.sent < length => "UNABLE_TO_GET_ISSUER_CERT",
            (false, _) => "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
        }
    }
}

/// The path from `leaf`, and whether it ends at a certificate that the store trusts.
pub(super) fn path<'c>(
    leaf: &'c Certificate<'c>,
    sent: &'c [Certificate<'c>],
    store: &'c [Certificate<'c>],
    partial: bool,
    now: UnixTime,
) -> (Path<'c>, bool) {
    let mut spare: Vec<_> = sent.iter().collect();
    let mut path = Path {
        chain: vec![leaf],
        sent: 1,
    };
    while path.chain.len() <= LONGEST {
        match path.climb(store, partial, now) {
            Step::Trusted => return (path, true),
            // past the first certificate of the store, only the store counts
            Step::Deeper => spare.clear(),
            Step::Nowhere if path.extend(&mut spare, now) => {}
            Step::Nowhere => break,
        }
    }
    let trusted = partial && path.is_trusted_itself(store);
    (path, trusted)
}

/// Why the peer does not count, by Node's code; None when it does.
pub(super) fn refusal(
    leaf: &Certificate<'_>,
    sent: &[Certificate<'_>],
    terms: &Terms<'_>,
) -> Option<&'static str> {
    let mut last = (!leaf.is_strong_key()).then_some(UNSPECIFIED);
    let (path, trusted) = path(leaf, sent, terms.store, terms.partial, terms.now);
    if !trusted {
        last = Some(path.broken_off());
    }
    let chain = &path.chain[..];
    for failure in [
        extensions(chain, terms.uses),
        strength(chain),
        revocation::refusal(chain, terms.lists, terms.now),
        signatures(chain, terms),
        (!names::are_allowed(chain)).then_some(UNSPECIFIED),
    ] {
        last = failure.or(last);
    }
    last
}

fn extensions(chain: &[&Certificate<'_>], uses: &Uses) -> Option<&'static str> {
    let mut last = None;
    // the authorities below, without those that only renew themselves
    let mut below = 0;
    for (at, certificate) in chain.iter().enumerate() {
        let root = at + 1 == chain.len();
        last = path_failure(certificate, at, below)
            .or(extension_failure(certificate, uses, at, root))
            .or(last);
        if at > 0 && !certificate.self_issued() {
            below += 1;
        }
    }
    last
}
fn path_failure(certificate: &Certificate<'_>, at: usize, below: u32) -> Option<&'static str> {
    let limit = certificate.limits()?.path_len_constraint?;
    (at > 1 && below > limit).then_some("PATH_LENGTH_EXCEEDED")
}
fn extension_failure(
    certificate: &Certificate<'_>,
    uses: &Uses,
    at: usize,
    root: bool,
) -> Option<&'static str> {
    if !certificate.suits(uses, at > 0) {
        return Some("INVALID_PURPOSE");
    }
    if at > 0 && !root && certificate.authority() != Authority::Yes {
        return Some("INVALID_CA");
    }
    certificate.has_unknown_demand().then_some(UNSPECIFIED)
}

/// The keys above the peer's own, and every signature but the root's on itself.
fn strength(chain: &[&Certificate<'_>]) -> Option<&'static str> {
    let keys = chain[1..].iter().all(|one| one.is_strong_key());
    let signed = &chain[..chain.len() - 1];
    let signatures = signed.iter().all(|one| one.is_strongly_signed());
    (!keys || !signatures).then_some(UNSPECIFIED)
}

/// From the root down: the signature of each certificate and its dates.
fn signatures(chain: &[&Certificate<'_>], terms: &Terms<'_>) -> Option<&'static str> {
    let top = chain[chain.len() - 1];
    let ends = top.self_signed || terms.partial;
    let mut last = (chain.len() == 1 && !ends).then_some("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    if ends || chain.len() == 1 {
        last = top.untimely(terms.now).or(last);
    }
    for pair in chain.windows(2).rev() {
        last = signature_failure(pair[0], pair[1])
            .into_iter()
            .chain(pair[0].untimely(terms.now))
            .last()
            .or(last);
    }
    last
}
fn signature_failure(
    certificate: &Certificate<'_>,
    issuer: &Certificate<'_>,
) -> Option<&'static str> {
    // a weak digest has failed already, and is not computed here
    if !certificate.is_strongly_signed() {
        return None;
    }
    let parsed = &certificate.parsed;
    let document = Document {
        der: certificate.der,
        algorithm: &parsed.signature_algorithm,
        message: parsed.tbs_certificate.as_ref(),
        signature: &parsed.signature_value,
    };
    if !is_signed(&issuer.key(), &document) {
        return Some("CERT_SIGNATURE_FAILURE");
    }
    issuer
        .key_usage()
        .is_some_and(|usage| !usage.key_cert_sign())
        .then_some(UNSPECIFIED)
}
