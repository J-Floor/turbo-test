//! node:dns's Resolver (Node 8.3, promises.Resolver 10.6), dns.resolve* and tls's CA
//! certificates (Node 22.15): all in Node 22 (turbo-test#453's baseline). The cases also pass
//! under Node 22 with Vitest, against a server that answers the same records.
#![cfg(unix)]
mod common;
use common::{json_report, turbo_test, Project};
use std::io::{Read, Write};
use std::net::{TcpListener, UdpSocket};

fn name(text: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    for label in text.split('.') {
        bytes.push(label.len() as u8);
        bytes.extend_from_slice(label.as_bytes());
    }
    bytes.push(0);
    bytes
}

fn address_data(kind: u16) -> Option<Vec<u8>> {
    match kind {
        1 => Some(vec![192, 0, 2, 1]),
        28 => Some(
            "2001:db8::1"
                .parse::<std::net::Ipv6Addr>()
                .unwrap()
                .octets()
                .to_vec(),
        ),
        16 => Some(b"\x02ab\x02cd".to_vec()),
        52 => Some(b"\x03\x01\x01\xab\xcd".to_vec()),
        257 => Some(b"\x00\x05issueca.test".to_vec()),
        _ => None,
    }
}

fn numbers(values: &[u16]) -> Vec<u8> {
    values.iter().flat_map(|v| v.to_be_bytes()).collect()
}

fn soa() -> Vec<u8> {
    let counters = [1u32, 2, 3, 4, 5].iter().flat_map(|v| v.to_be_bytes());
    [
        name("ns.host.test"),
        name("admin.host.test"),
        counters.collect(),
    ]
    .concat()
}

/// The record data that holds domain names, by record type.
fn name_data(kind: u16) -> Option<Vec<u8>> {
    let service = name("svc.host.test");
    let naptr = b"\x01s\x03sip\x00".to_vec();
    let records = [
        (2, name("ns.host.test")),
        (5, name("alias.host.test")),
        (6, soa()),
        (12, name("ptr.host.test")),
        (15, [numbers(&[10]), name("mx.host.test")].concat()),
        (33, [numbers(&[1, 2, 80]), service.clone()].concat()),
        (35, [numbers(&[1, 2]), naptr, service].concat()),
    ];
    records
        .into_iter()
        .find_map(|(record, data)| (record == kind).then_some(data))
}

/// The question's name, its type and the length of the whole question section.
fn question(query: &[u8]) -> (String, u16, usize) {
    let mut at = 12;
    let mut labels = Vec::new();
    while query[at] != 0 {
        let end = at + 1 + usize::from(query[at]);
        labels.push(String::from_utf8_lossy(&query[at + 1..end]).into_owned());
        at = end;
    }
    let kind = u16::from_be_bytes([query[at + 1], query[at + 2]]);
    (labels.join("."), kind, at + 5 - 12)
}

/// The reply's flags, and whether it carries the record, by the name asked.
fn verdict(host: &str, tcp: bool) -> (u16, bool) {
    match host {
        "missing.test" => (0x8183, false),
        "refused.test" => (0x8185, false),
        "empty.test" => (0x8180, false),
        "big.test" if !tcp => (0x8380, false),
        _ => (0x8180, true),
    }
}

fn answer(kind: u16, data: Vec<u8>) -> Vec<u8> {
    let mut out = [
        numbers(&[0xc00c, kind, 1, 0, 300]),
        numbers(&[data.len() as u16]),
    ]
    .concat();
    out.extend(data);
    out
}

/// An address two bytes short, for `short.test`.
fn short_data(host: &str) -> Option<Vec<u8>> {
    (host == "short.test").then(|| vec![10, 1])
}

/// The reply to `query`; `None` leaves it unanswered.
fn reply(query: &[u8], tcp: bool) -> Option<Vec<u8>> {
    let (host, kind, length) = question(query);
    if host == "slow.test" {
        return None;
    }
    let (flags, carries) = verdict(&host, tcp);
    let data = short_data(&host)
        .or_else(|| address_data(kind))
        .or_else(|| name_data(kind))
        .filter(|_| carries);
    let header = numbers(&[flags, 1, u16::from(data.is_some()), 0, 0]);
    let mut out = [&query[..2], &header, &query[12..12 + length]].concat();
    out.extend(data.map(|data| answer(kind, data)).unwrap_or_default());
    Some(out)
}

fn serve_tcp(listener: TcpListener) {
    for stream in listener.incoming() {
        let mut stream = stream.unwrap();
        let mut size = [0; 2];
        stream.read_exact(&mut size).unwrap();
        let mut query = vec![0; usize::from(u16::from_be_bytes(size))];
        stream.read_exact(&mut query).unwrap();
        let answer = reply(&query, true).unwrap();
        let length = (answer.len() as u16).to_be_bytes();
        stream.write_all(&[&length[..], &answer].concat()).unwrap();
    }
}

fn serve_udp(socket: UdpSocket) {
    let mut buffer = [0; 512];
    loop {
        let (length, peer) = socket.recv_from(&mut buffer).unwrap();
        if let Some(answer) = reply(&buffer[..length], false) {
            socket.send_to(&answer, peer).unwrap();
        }
    }
}

/// A DNS server on a loopback port (UDP and TCP) for the rest of the test process.
fn dns_server() -> u16 {
    // (a connection of another test can have the TCP port)
    let (socket, listener) = std::iter::repeat_with(|| {
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        let listener = TcpListener::bind(socket.local_addr().unwrap()).ok()?;
        Some((socket, listener))
    })
    .take(50)
    .flatten()
    .next()
    .unwrap();
    let port = socket.local_addr().unwrap().port();
    std::thread::spawn(move || serve_tcp(listener));
    std::thread::spawn(move || serve_udp(socket));
    port
}

fn run_cases(project: &str, source: &str, passed: u64) {
    let p = Project::new(project);
    p.file("package.json", r#"{"type":"module"}"#);
    p.file("case.test.js", source);
    let port = dns_server().to_string();
    let run = turbo_test(
        &p.dir,
        &["--reporter", "json"],
        &[("DNS_PORT", &port), ("NODE_EXTRA_CA_CERTS", "")],
    );
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], passed, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}

#[test]
fn resolver_reads_records_fails_with_codes_and_cancels() {
    run_cases("dns-resolver", include_str!("data/node-dns/resolver.js"), 8);
}

#[test]
fn ca_certificates_by_type() {
    run_cases("tls-ca", include_str!("data/node-dns/certificates.js"), 3);
}

/// With `--no-isolate` two files share a runtime: what the first set on the modules must not
/// reach the second.
#[test]
fn module_settings_end_with_their_file() {
    let p = Project::new("dns-reset");
    p.file("package.json", r#"{"type":"module"}"#);
    let source = r#"
import { it, expect } from 'vitest';
import dns from 'node:dns';

it('starts from the defaults', () => {
  expect(dns.getServers()).not.toEqual(['192.0.2.53']);
  expect(dns.getDefaultResultOrder()).toBe('verbatim');
  dns.setServers(['192.0.2.53']);
  dns.setDefaultResultOrder('ipv4first');
});
"#;
    p.file("a.test.js", source);
    p.file("b.test.js", source);
    let run = turbo_test(
        &p.dir,
        &["--reporter", "json", "--jobs", "1", "--no-isolate"],
        &[],
    );
    let report = json_report(&run);
    assert_eq!(report["numPassedTests"], 2, "{}", run.all());
    assert_eq!(report["numFailedTests"], 0, "{}", run.all());
}
