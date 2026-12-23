//! Names: what an authority's name constraints allow below it, and whether a certificate names the
//! host, by Node's rules.
use super::certificate::{comparable, text, Certificate};
use super::der::{NameLimits, Tree};
use rustls::pki_types::ServerName;
use x509_parser::prelude::GeneralName;

/// A mailbox outside of ASCII, which constraints on email are about too.
const MAILBOX: &str = "1.3.6.1.5.5.7.8.9";
/// The kinds of name that constraints can be about; the others only count when a constraint
/// names them too, and are then refused.
fn kind(name: &GeneralName<'_>) -> u8 {
    match name {
        GeneralName::OtherName(oid, _) if oid.to_id_string() == MAILBOX => 1,
        GeneralName::X400Address(_) => 3,
        GeneralName::EDIPartyName(_) => 5,
        GeneralName::RegisteredID(_) => 8,
        GeneralName::RFC822Name(_) => 1,
        GeneralName::DNSName(_) => 2,
        GeneralName::DirectoryName(_) => 4,
        GeneralName::URI(_) => 6,
        GeneralName::IPAddress(_) => 7,
        GeneralName::Invalid(tag, _) => u8::try_from(tag.0).unwrap_or(u8::MAX),
        _ => 0,
    }
}
fn ends_with(name: &str, end: &str) -> bool {
    name.len() >= end.len()
        && name.as_bytes()[name.len() - end.len()..].eq_ignore_ascii_case(end.as_bytes())
}
fn dns_is_under(name: &str, base: &str) -> bool {
    if base.is_empty() {
        return true;
    }
    let whole_label = name.len() == base.len()
        || base.starts_with('.')
        || (name.len() > base.len() && name.as_bytes()[name.len() - base.len() - 1] == b'.');
    ends_with(name, base) && whole_label
}
/// Without a host it is no address, and under nothing.
fn mail_is_under(name: &str, base: &str) -> Option<bool> {
    let (mailbox, host) = name.rsplit_once('@')?;
    Some(match base.rsplit_once('@') {
        Some((wanted, at)) if !wanted.is_empty() => {
            mailbox == wanted && host.eq_ignore_ascii_case(at)
        }
        Some((_, at)) => host.eq_ignore_ascii_case(at),
        None if base.starts_with('.') => ends_with(host, base),
        None => host.eq_ignore_ascii_case(base),
    })
}
/// The base is an address and a mask of the same length.
fn address_is_under(address: &[u8], base: &[u8]) -> Option<bool> {
    if !matches!(address.len(), 4 | 16) || !matches!(base.len(), 8 | 32) {
        return None;
    }
    if base.len() != 2 * address.len() {
        return Some(false);
    }
    let (network, mask) = base.split_at(address.len());
    let pairs = address.iter().zip(network).zip(mask);
    let same = |((one, other), mask): ((&u8, &u8), &u8)| one & mask == other & mask;
    Some(pairs.into_iter().all(same))
}
/// `scheme` as in RFC 3986: a letter, then letters, digits, `+`, `-` and `.`.
fn is_scheme(text: &str) -> bool {
    let inner = |one: u8| one.is_ascii_alphanumeric() || matches!(one, b'+' | b'-' | b'.');
    text.starts_with(|first: char| first.is_ascii_alphabetic()) && text.bytes().all(inner)
}
fn is_port(text: &str) -> bool {
    text.bytes().all(|one| one.is_ascii_digit()) && text.parse::<u16>().is_ok()
}
/// The host of `scheme://user@host:port/path`, in its brackets if it has them; None for another
/// form. As in OpenSSL, the user ends at the first `@`.
fn uri_host(uri: &str) -> Option<&str> {
    let (scheme, rest) = uri.split_once("://")?;
    let place = rest.split(['/', '?', '#']).next()?;
    let place = place.split_once('@').map_or(place, |(_, place)| place);
    let end = match place.starts_with('[') {
        true => place.find(']')? + 1,
        false => place.find(':').unwrap_or(place.len()),
    };
    let (host, port) = place.split_at(end);
    let good_port = port.is_empty() || port.strip_prefix(':').is_some_and(is_port);
    (is_scheme(scheme) && good_port).then_some(host)
}
fn uri_is_under(uri: &str, base: &str) -> Option<bool> {
    let host = uri_host(uri)?;
    Some(match base.starts_with('.') {
        true => host.len() > base.len() && ends_with(host, base),
        false => host.eq_ignore_ascii_case(base),
    })
}
fn is_under(name: &GeneralName<'_>, base: &GeneralName<'_>) -> Option<bool> {
    match (name, base) {
        (GeneralName::DNSName(name), GeneralName::DNSName(base)) => Some(dns_is_under(name, base)),
        (GeneralName::RFC822Name(name), GeneralName::RFC822Name(base)) => mail_is_under(name, base),
        (GeneralName::DirectoryName(name), GeneralName::DirectoryName(base)) => {
            Some(comparable(name).starts_with(&comparable(base)))
        }
        (GeneralName::IPAddress(name), GeneralName::IPAddress(base)) => {
            address_is_under(name, base)
        }
        (GeneralName::URI(name), GeneralName::URI(base)) => uri_is_under(name, base),
        // constraints on other kinds are not read
        _ => None,
    }
}
/// Whether `name` is under one of the trees of its kind; None when there is no such tree. The
/// error is for a name or a tree that cannot be compared: nothing is allowed then.
fn is_within(name: &GeneralName<'_>, trees: &[Tree<'_>]) -> Result<Option<bool>, Incomparable> {
    let mut found = None;
    for tree in trees.iter().filter(|tree| kind(&tree.base) == kind(name)) {
        let under = is_under(name, &tree.base).filter(|_| tree.whole);
        found = Some(under.ok_or(Incomparable)? || found == Some(true));
    }
    Ok(found)
}
struct Incomparable;
/// A name must be under one of the permitted trees of its kind, if there are any, and under no
/// excluded one.
fn allows(limits: &NameLimits<'_>, name: &GeneralName<'_>) -> bool {
    let permitted = is_within(name, &limits.permitted);
    let excluded = is_within(name, &limits.excluded);
    matches!(permitted, Ok(None | Some(true))) && matches!(excluded, Ok(None | Some(false)))
}
/// A common name that reads as a host: labels with a dot between two of them.
fn is_host(text: &str) -> bool {
    let labels: Vec<_> = text.split('.').collect();
    let good = |label: &&str| {
        let mut letters = label.bytes();
        !label.is_empty()
            && !label.starts_with('-')
            && !label.ends_with('-')
            && letters.all(|one| one.is_ascii_alphanumeric() || one == b'-' || one == b'_')
    };
    labels.len() > 1 && labels.iter().all(good)
}
/// One that cannot be read is one too.
fn has_dns_name(certificate: &Certificate<'_>) -> bool {
    let dns = kind(&GeneralName::DNSName(""));
    certificate
        .alternatives()
        .iter()
        .any(|one| kind(one) == dns)
}
/// The common names, None for one that is no text.
fn common_names<'c>(certificate: &'c Certificate<'_>) -> impl Iterator<Item = Option<String>> + 'c {
    certificate.parsed.subject().iter_common_name().map(text)
}
/// The common names that read as hosts. None when one has no text, or a NUL that is not at its end.
fn common_hosts(certificate: &Certificate<'_>) -> Option<Vec<String>> {
    let mut hosts = Vec::new();
    for name in common_names(certificate) {
        let name = name?;
        let name = name.trim_end_matches('\0');
        if name.contains('\0') {
            return None;
        }
        if is_host(name) {
            hosts.push(name.to_owned());
        }
    }
    Some(hosts)
}
/// The mailboxes of the subject, which must be of the one type that they have.
fn subject_mails<'c>(certificate: &'c Certificate<'_>) -> Option<Vec<GeneralName<'c>>> {
    const IA5: u32 = 22;
    let mails = certificate.parsed.subject().iter_email();
    mails
        .map(|mail| {
            let own_type = mail.attr_value().tag().0 == IA5;
            let text = mail.as_str().ok().filter(|_| own_type);
            text.map(GeneralName::RFC822Name)
        })
        .collect()
}
/// Whether `limits` allow every name of the certificate. The common name of the connection's own
/// certificate stands in for a missing DNS name. A name that cannot be read is not allowed.
fn allow_all(limits: &[NameLimits<'_>], certificate: &Certificate<'_>, leaf: bool) -> bool {
    let subject = certificate.parsed.subject();
    let by_host = leaf && !has_dns_name(certificate);
    let hosts = match by_host {
        true => common_hosts(certificate),
        false => Some(Vec::new()),
    };
    let (Some(hosts), Some(mut names)) = (hosts, subject_mails(certificate)) else {
        return false;
    };
    names.extend(certificate.alternatives().iter().cloned());
    if subject.iter().next().is_some() {
        names.push(GeneralName::DirectoryName(subject.clone()));
    }
    names.extend(hosts.iter().map(|host| GeneralName::DNSName(host)));
    !is_too_much(limits, names.len())
        && names
            .iter()
            .all(|name| limits.iter().all(|one| allows(one, name)))
}
/// OpenSSL's limit on the comparisons, against certificates that are made to take long.
fn is_too_much(limits: &[NameLimits<'_>], names: usize) -> bool {
    let trees = |one: &NameLimits<'_>| one.permitted.len() + one.excluded.len();
    let most = limits.iter().map(trees).max().unwrap_or(0);
    most.saturating_mul(names) > 1 << 20
}
/// Whether each certificate of `chain`, the connection's own first, has only names that every
/// authority above it allows.
pub(super) fn are_allowed(chain: &[&Certificate<'_>]) -> bool {
    chain.iter().enumerate().all(|(at, certificate)| {
        let above = chain[at + 1..].iter();
        let limits: Vec<_> = above.filter_map(|one| one.name_limits()).collect();
        let skipped = at > 0 && certificate.self_issued();
        skipped || limits.is_empty() || allow_all(&limits, certificate, at == 0)
    })
}

fn labels(host: &str) -> Vec<String> {
    let host = host.strip_suffix('.').unwrap_or(host);
    host.to_ascii_lowercase()
        .split('.')
        .map(str::to_owned)
        .collect()
}
/// A wildcard stands in the first label only, once, and never directly below a top-level domain.
fn is_wild(host: &str, pattern: &str, labels: usize) -> bool {
    let parts: Vec<_> = pattern.split('*').collect();
    let [start, end] = parts[..] else {
        return false;
    };
    labels > 2
        && start.len() + end.len() <= host.len()
        && host.starts_with(start)
        && host.ends_with(end)
}
fn matches_host(host: &[String], pattern: &str) -> bool {
    let pattern = labels(pattern);
    let plain =
        |label: &String| !label.is_empty() && label.bytes().all(|one| one.is_ascii_graphic());
    if pattern.len() != host.len() || !pattern.iter().all(plain) || pattern[1..] != host[1..] {
        return false;
    }
    match pattern[0].contains('*') && !pattern[0].contains("xn--") {
        true => is_wild(&host[0], &pattern[0], pattern.len()),
        false => pattern[0] == host[0],
    }
}
/// Node's `checkServerIdentity`: the DNS names, or the common name without any.
fn names_dns(certificate: &Certificate<'_>, host: &str) -> bool {
    let host = labels(host);
    let mut names = certificate.alternatives().iter();
    if has_dns_name(certificate) {
        return names.any(|name| match name {
            GeneralName::DNSName(name) => matches_host(&host, name),
            _ => false,
        });
    }
    common_names(certificate)
        .flatten()
        .any(|name| matches_host(&host, &name))
}
fn address_bytes(address: std::net::IpAddr) -> Vec<u8> {
    match address {
        std::net::IpAddr::V4(address) => address.octets().to_vec(),
        std::net::IpAddr::V6(address) => address.octets().to_vec(),
    }
}
pub(super) fn names(certificate: &Certificate<'_>, host: &ServerName<'_>) -> bool {
    match host {
        ServerName::DnsName(host) => names_dns(certificate, host.as_ref()),
        ServerName::IpAddress(address) => {
            let address = address_bytes((*address).into());
            let mut names = certificate.alternatives().iter();
            names.any(|name| matches!(name, GeneralName::IPAddress(one) if *one == address))
        }
        _ => false,
    }
}

/// Whether two sets of names have one in common: where a revocation list is, and where it should be.
pub(super) fn meet(some: &[GeneralName<'_>], others: &[GeneralName<'_>]) -> bool {
    some.iter().any(|one| others.contains(one))
}

#[cfg(test)]
mod tests {
    use super::uri_host;
    /// The forms that Node 24 takes, with the host it compares, and the ones it refuses.
    #[test]
    fn the_host_of_a_uri_is_openssls() {
        for (uri, host) in [
            ("https://good.test/a:b", "good.test"),
            ("https://a:b@good.test:80?x", "good.test"),
            ("a+b-c.d1://good.test#a@b", "good.test"),
            ("https://evil.test/@good.test", "evil.test"),
            ("https://a@b@good.test/", "b@good.test"),
            ("https://[::1]:8/", "[::1]"),
            ("https:///good.test", ""),
        ] {
            assert_eq!(uri_host(uri), Some(host), "{uri}");
        }
        for uri in [
            "a:b://good.test/",
            "ht tp://good.test",
            "://good.test",
            "1a://good.test",
            "https:good.test",
            "https://good.test:/",
            "https://good.test:-1/",
            "https://good.test:99999/",
            "https://a@b:c@good.test/",
            "https://[good.test",
            "https://[good.test]x",
        ] {
            assert_eq!(uri_host(uri), None, "{uri}");
        }
    }
}
