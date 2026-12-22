//! Names: what an authority's name constraints allow below it, and whether a certificate names the
//! host, by Node's rules.
use super::certificate::{comparable, Certificate, Name};
use rustls::pki_types::ServerName;
use x509_parser::prelude::GeneralName;

/// The kinds of name that constraints can be about; the others only count when a constraint
/// names them too, and are then refused.
fn kind(name: &GeneralName<'_>) -> u8 {
    match name {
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
fn mail_is_under(name: &str, base: &str) -> bool {
    let Some((mailbox, host)) = name.rsplit_once('@') else {
        return false;
    };
    match base.rsplit_once('@') {
        Some((wanted, at)) if !wanted.is_empty() => {
            mailbox == wanted && host.eq_ignore_ascii_case(at)
        }
        Some((_, at)) => host.eq_ignore_ascii_case(at),
        None if base.starts_with('.') => ends_with(host, base),
        None => base.is_empty() || host.eq_ignore_ascii_case(base),
    }
}
/// The base is an address and a mask of the same length.
fn address_is_under(address: &[u8], base: &[u8]) -> bool {
    if base.len() != 2 * address.len() {
        return false;
    }
    let (network, mask) = base.split_at(address.len());
    let pairs = address.iter().zip(network).zip(mask);
    pairs
        .into_iter()
        .all(|((one, other), mask)| one & mask == other & mask)
}
/// The host of `scheme://user@host:port/path`; an address or no host at all is under nothing.
fn uri_host(uri: &str) -> Option<&str> {
    let (_, rest) = uri.split_once("://")?;
    let place = rest.split(['/', '?', '#']).next()?;
    let host = place.rsplit('@').next()?.split(':').next()?;
    (!host.is_empty() && !host.starts_with('[')).then_some(host)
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
        (GeneralName::RFC822Name(name), GeneralName::RFC822Name(base)) => {
            Some(mail_is_under(name, base))
        }
        (GeneralName::DirectoryName(name), GeneralName::DirectoryName(base)) => {
            Some(comparable(name).starts_with(&comparable(base)))
        }
        (GeneralName::IPAddress(name), GeneralName::IPAddress(base)) => {
            Some(address_is_under(name, base))
        }
        (GeneralName::URI(name), GeneralName::URI(base)) => uri_is_under(name, base),
        // constraints on other kinds are not read
        _ => None,
    }
}
fn same_kind<'n, 'a>(
    trees: &'n Option<Vec<x509_parser::extensions::GeneralSubtree<'a>>>,
    name: &GeneralName<'_>,
) -> Vec<&'n GeneralName<'a>> {
    let trees = trees.iter().flatten().map(|tree| &tree.base);
    let wanted = kind(name);
    trees.filter(|base| kind(base) == wanted).collect()
}
/// A name must be under one of the permitted trees of its kind, if there are any, and under no
/// excluded one.
fn allows(authority: &Certificate<'_>, name: &GeneralName<'_>) -> bool {
    let Some(limits) = authority.name_limits() else {
        return true;
    };
    let permitted = same_kind(&limits.permitted_subtrees, name);
    let excluded = same_kind(&limits.excluded_subtrees, name);
    let within = |base: &&GeneralName<'_>| is_under(name, base) == Some(true);
    (permitted.is_empty() || permitted.iter().any(within))
        && excluded
            .iter()
            .all(|base| is_under(name, base) == Some(false))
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
fn has_dns_name(certificate: &Certificate<'_>) -> bool {
    let mut names = certificate.alternatives().iter();
    names.any(|name| matches!(name, GeneralName::DNSName(_)))
}
fn common_names<'c>(certificate: &'c Certificate<'_>) -> impl Iterator<Item = &'c str> {
    let names = certificate.parsed.subject().iter_common_name();
    names.filter_map(|name| name.as_str().ok())
}
/// Every name of the certificate that constraints look at. The common name of the connection's
/// own certificate stands in for a missing DNS name.
fn constrained<'c, 'a>(certificate: &'c Certificate<'a>, leaf: bool) -> Vec<GeneralName<'c>> {
    let subject = certificate.parsed.subject();
    let mut names: Vec<GeneralName<'c>> = certificate.alternatives().to_vec();
    if subject.iter().next().is_some() {
        names.push(GeneralName::DirectoryName(subject.clone()));
    }
    let mails = subject.iter_email().filter_map(|mail| mail.as_str().ok());
    names.extend(mails.map(GeneralName::RFC822Name));
    if leaf && !has_dns_name(certificate) {
        let hosts = common_names(certificate).filter(|name| is_host(name));
        names.extend(hosts.map(GeneralName::DNSName));
    }
    names
}
/// Whether each certificate of `chain`, the connection's own first, has only names that every
/// authority above it allows.
pub(super) fn are_allowed(chain: &[&Certificate<'_>]) -> bool {
    chain.iter().enumerate().all(|(at, certificate)| {
        let above = &chain[at + 1..];
        let skipped = at > 0 && certificate.self_issued();
        skipped
            || above.iter().all(|one| one.name_limits().is_none())
            || constrained(certificate, at == 0)
                .iter()
                .all(|name| above.iter().all(|authority| allows(authority, name)))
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
    common_names(certificate).any(|name| matches_host(&host, name))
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
/// The issuer of a list, in the form that compares equal.
pub(super) fn issuer(name: &x509_parser::prelude::X509Name<'_>) -> Name {
    comparable(name)
}
