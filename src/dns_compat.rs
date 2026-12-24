//! The transport of node:dns's Resolver: one query packet out, one reply back, on a thread of
//! its own. The packets are built and read in node_dns.js.
use base64::Engine;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6, TcpStream, UdpSocket};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::time::{Duration, Instant};

struct Query {
    server: SocketAddr,
    local: IpAddr,
    packet: Vec<u8>,
    timeout: Duration,
}
type Reply = (u64, io::Result<Vec<u8>>);

thread_local! {
    static REPLIES: RefCell<(Sender<Reply>, Receiver<Reply>)> = RefCell::new(channel());
    static NEXT_ID: Cell<u64> = const { Cell::new(0) };
}

/// Forget the queries of the last test file: their replies go to a channel nobody reads.
pub fn reset() {
    REPLIES.with(|replies| *replies.borrow_mut() = channel());
}

fn unspecified(server: SocketAddr) -> IpAddr {
    if server.is_ipv4() {
        Ipv4Addr::UNSPECIFIED.into()
    } else {
        Ipv6Addr::UNSPECIFIED.into()
    }
}

#[cfg(unix)]
fn interface_index(name: &str) -> Option<u32> {
    let name = std::ffi::CString::new(name).ok()?;
    // SAFETY: `name` is a NUL-terminated string that outlives the call.
    let index = unsafe { libc::if_nametoindex(name.as_ptr()) };
    (index != 0).then_some(index)
}

#[cfg(not(unix))]
fn interface_index(_name: &str) -> Option<u32> {
    None
}

/// A link-local server's zone (`fe80::1%eth0`): an interface's number or name.
fn zoned(ip: &str, zone: &str, port: u16) -> Option<SocketAddr> {
    let ip: Ipv6Addr = ip.parse().ok()?;
    let scope = zone.parse().ok().or_else(|| interface_index(zone))?;
    Some(SocketAddrV6::new(ip, port, 0, scope).into())
}

fn parse_server(args: &Value) -> Option<SocketAddr> {
    let text = args["ip"].as_str()?;
    let port = u16::try_from(args["port"].as_u64()?).ok()?;
    match text.split_once('%') {
        Some((ip, zone)) => zoned(ip, zone, port),
        None => Some(SocketAddr::new(text.parse::<IpAddr>().ok()?, port)),
    }
}

fn parse_query(args: &Value) -> Option<Query> {
    let server = parse_server(args)?;
    let local = args["local"].as_str().and_then(|local| local.parse().ok());
    let packet = base64::engine::general_purpose::STANDARD
        .decode(args["packet"].as_str()?)
        .ok()?;
    Some(Query {
        server,
        local: local.unwrap_or_else(|| unspecified(server)),
        packet,
        timeout: Duration::from_millis(args["timeout"].as_u64()?.max(1)),
    })
}

/// Whether `reply` answers the query `packet`: the same id, the response bit, and the question
/// that was asked (a server may leave it out of an error reply).
fn answers(packet: &[u8], reply: &[u8]) -> bool {
    if reply.len() < 12 || reply.get(..2) != packet.get(..2) || reply[2] & 0x80 == 0 {
        return false;
    }
    let question = packet.get(12..).unwrap_or_default();
    let echoed = reply.get(12..12 + question.len());
    let bare_error = reply[3] & 0x0f != 0 && reply[4..6] == [0, 0];
    bare_error || echoed.is_some_and(|echoed| echoed.eq_ignore_ascii_case(question))
}

/// The time left before `deadline`: a timeout error once it has passed.
fn left(deadline: Instant) -> io::Result<Duration> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err(io::ErrorKind::TimedOut.into());
    }
    Ok(left)
}

/// Datagrams that do not answer the query are dropped.
fn receive(socket: &UdpSocket, query: &Query, deadline: Instant) -> io::Result<Vec<u8>> {
    let mut buffer = vec![0; 65_535];
    loop {
        socket.set_read_timeout(Some(left(deadline)?))?;
        let length = socket.recv(&mut buffer)?;
        if answers(&query.packet, &buffer[..length]) {
            buffer.truncate(length);
            return Ok(buffer);
        }
    }
}

/// `read_exact` bounded by `deadline`, however slowly the bytes come.
fn read_by(stream: &mut TcpStream, buffer: &mut [u8], deadline: Instant) -> io::Result<()> {
    let mut filled = 0;
    while filled < buffer.len() {
        stream.set_read_timeout(Some(left(deadline)?))?;
        match stream.read(&mut buffer[filled..])? {
            0 => return Err(io::ErrorKind::UnexpectedEof.into()),
            length => filled += length,
        }
    }
    Ok(())
}

/// A TCP connection to the server with the query sent, each message behind its length.
fn ask_over_tcp(query: &Query, deadline: Instant) -> io::Result<TcpStream> {
    let mut stream = TcpStream::connect_timeout(&query.server, left(deadline)?)?;
    stream.set_write_timeout(Some(left(deadline)?))?;
    let length = u16::try_from(query.packet.len()).map_err(io::Error::other)?;
    stream.write_all(&[&length.to_be_bytes()[..], &query.packet].concat())?;
    Ok(stream)
}

/// A truncated UDP reply is asked for again over TCP, as a resolver does.
fn over_tcp(query: &Query, deadline: Instant) -> io::Result<Vec<u8>> {
    let mut stream = ask_over_tcp(query, deadline)?;
    let mut size = [0; 2];
    read_by(&mut stream, &mut size, deadline)?;
    let mut reply = vec![0; usize::from(u16::from_be_bytes(size))];
    read_by(&mut stream, &mut reply, deadline)?;
    if answers(&query.packet, &reply) {
        Ok(reply)
    } else {
        Err(io::ErrorKind::InvalidData.into())
    }
}

/// The UDP exchange and its TCP retry each get the query's timeout.
fn exchange(query: &Query) -> io::Result<Vec<u8>> {
    let socket = UdpSocket::bind((query.local, 0))?;
    socket.connect(query.server)?;
    socket.send(&query.packet)?;
    let reply = receive(&socket, query, Instant::now() + query.timeout)?;
    if reply[2] & 0x02 == 0 {
        Ok(reply)
    } else {
        over_tcp(query, Instant::now() + query.timeout)
    }
}

fn error_code(error: &io::Error) -> &'static str {
    match error.kind() {
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut => "ETIMEOUT",
        _ => "ECONNREFUSED",
    }
}

fn send(args: &Value) -> Value {
    let Some(mut query) = parse_query(args) else {
        return Value::Null;
    };
    // the id an off-path reply has to guess
    if let Some(id) = query.packet.get_mut(..2) {
        if getrandom::getrandom(id).is_err() {
            return Value::Null;
        }
    }
    json!(answer_later(move || exchange(&query)))
}

/// Runs `work` on a thread of its own; `poll` has its reply under the id that is returned.
fn answer_later(work: impl FnOnce() -> io::Result<Vec<u8>> + Send + 'static) -> u64 {
    let id = NEXT_ID.with(|next| {
        next.set(next.get() + 1);
        next.get()
    });
    let sender = REPLIES.with(|replies| replies.borrow().0.clone());
    std::thread::spawn(move || sender.send((id, work())));
    id
}

/// The names of an address and a port for `dns.lookupService`, as JSON in the reply.
fn service(args: &Value) -> Value {
    let Some(address) = parse_server(args) else {
        return Value::Null;
    };
    json!(answer_later(move || {
        let names = match crate::host_lookup::names_of(address) {
            Ok((hostname, service)) => json!({"hostname":hostname,"service":service}),
            Err((errno, code)) => json!({"errno":errno,"code":code}),
        };
        Ok(names.to_string().into_bytes())
    }))
}

fn reply_value((id, reply): Reply) -> Value {
    match reply {
        Ok(data) => {
            json!({"id":id,"data":base64::engine::general_purpose::STANDARD.encode(data)})
        }
        Err(error) => json!({"id":id,"code":error_code(&error)}),
    }
}

/// The replies that have arrived, waiting up to `wait` ms for the first: the wait paces the
/// event loop's clock while a query is out.
fn poll(args: &Value) -> Value {
    let wait = Duration::from_millis(args["wait"].as_u64().unwrap_or(0));
    REPLIES.with(|replies| {
        let receiver = &replies.borrow().1;
        let first = receiver.recv_timeout(wait).ok();
        let all = first.into_iter().chain(receiver.try_iter());
        Value::Array(all.map(reply_value).collect())
    })
}

fn operation(name: &str, args: &Value) -> Value {
    match name {
        "send" => send(args),
        "service" => service(args),
        "poll" => poll(args),
        _ => {
            reset();
            Value::Null
        }
    }
}

/// `__ttDns(operation, json)`: `send` returns the query's id, `poll` the replies, `reset` null.
pub(crate) fn native_dns(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let name = args.get(0).to_rust_string_lossy(scope);
    let input = args.get(1).to_rust_string_lossy(scope);
    let input = serde_json::from_str(&input).unwrap_or(Value::Null);
    let output = operation(&name, &input).to_string();
    if let Some(output) = v8::String::new(scope, &output) {
        rv.set(output.into());
    }
}

#[cfg(test)]
#[path = "dns_compat_tests.rs"]
mod tests;
