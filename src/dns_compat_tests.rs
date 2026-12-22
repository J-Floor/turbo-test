use super::*;

fn query(server: SocketAddr, timeout: u64) -> Value {
    let packet = base64::engine::general_purpose::STANDARD.encode([7, 9, 1, 0]);
    json!({"ip":server.ip().to_string(),"port":server.port(),"packet":packet,"timeout":timeout})
}

fn first_reply() -> Value {
    for _ in 0..500 {
        let replies = operation("poll", &json!({"wait":10}));
        if let Some(reply) = replies.as_array().and_then(|list| list.first()) {
            return reply.clone();
        }
    }
    Value::Null
}

/// The header of a response to `query`, which carries no question.
fn response(query: &[u8]) -> Vec<u8> {
    vec![query[0], query[1], 0x80, 3, 0, 0, 0, 0, 0, 0, 0, 0]
}

#[test]
fn a_datagram_that_is_no_answer_is_dropped() {
    let server = UdpSocket::bind("127.0.0.1:0").unwrap();
    let id = operation("send", &query(server.local_addr().unwrap(), 5000));
    let mut buffer = [0; 64];
    let (length, peer) = server.recv_from(&mut buffer).unwrap();
    // another id, then the query itself (no response bit)
    server.send_to(&[0; 12], peer).unwrap();
    server.send_to(&buffer[..length], peer).unwrap();
    let answer = response(&buffer[..length]);
    server.send_to(&answer, peer).unwrap();
    let reply = first_reply();
    assert_eq!(reply["id"], id);
    let encoded = base64::engine::general_purpose::STANDARD.encode(answer);
    assert_eq!(reply["data"], encoded);
}

#[test]
fn an_answer_echoes_the_question() {
    let packet = [1, 2, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, b'a', 0, 0, 1, 0, 1];
    let mut reply = packet;
    reply[2] = 0x81;
    reply[13] = b'A';
    assert!(answers(&packet, &reply));
    reply[13] = b'b';
    assert!(!answers(&packet, &reply));
    assert!(!answers(&packet, &reply[..4]));
}

#[test]
fn a_zoned_server_is_read_by_interface_number() {
    let args = json!({"ip":"fe80::1%7","port":53});
    let server = parse_server(&args).unwrap();
    assert_eq!(server.to_string(), "[fe80::1%7]:53");
    let unknown = json!({"ip":"fe80::1%no-such-interface","port":53});
    assert_eq!(parse_server(&unknown), None);
}

#[cfg(target_os = "linux")]
#[test]
fn a_zoned_server_is_read_by_interface_name() {
    let args = json!({"ip":"fe80::1%lo","port":53});
    assert!(parse_server(&args).is_some());
}

#[test]
fn a_passed_deadline_is_a_timeout() {
    let error = left(Instant::now()).unwrap_err();
    assert_eq!(error_code(&error), "ETIMEOUT");
}

#[test]
fn a_silent_server_times_out() {
    let server = UdpSocket::bind("127.0.0.1:0").unwrap();
    operation("send", &query(server.local_addr().unwrap(), 20));
    assert_eq!(first_reply()["code"], "ETIMEOUT");
}

#[test]
fn a_query_without_a_server_is_refused_and_a_reset_drops_replies() {
    assert_eq!(operation("send", &json!({"ip":"nope"})), Value::Null);
    let server = UdpSocket::bind("127.0.0.1:0").unwrap();
    operation("send", &query(server.local_addr().unwrap(), 20));
    assert_eq!(operation("reset", &json!({})), Value::Null);
    std::thread::sleep(Duration::from_millis(60));
    assert_eq!(operation("poll", &json!({})), json!([]));
}

#[test]
fn errors_and_addresses_keep_the_family() {
    let refused = io::Error::from(io::ErrorKind::ConnectionRefused);
    assert_eq!(error_code(&refused), "ECONNREFUSED");
    let server: SocketAddr = "[::1]:53".parse().unwrap();
    assert_eq!(unspecified(server), IpAddr::from(Ipv6Addr::UNSPECIFIED));
}
