//! The datagram sockets of node:dgram. They live in the handle table of `tcp_compat`, whose event
//! loop polls, waits for and references them with the TCP handles. An operation that the system
//! refuses gives `{"failed": {errno, code}}`, from which `src/node_dgram.js` makes Node's error.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Error, ErrorKind, Result};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6, UdpSocket};
use std::time::Duration;

/// The largest datagram, and how many one poll reads from a socket before the TCP handles and the
/// timers get their turn again.
const DATAGRAM: usize = 65536;
const DATAGRAMS_PER_POLL: usize = 8;

pub(crate) struct Datagram {
    socket: UdpSocket,
    referenced: bool,
}

#[derive(Default)]
pub(crate) struct Datagrams {
    sockets: HashMap<u64, Datagram>,
    lookups: crate::host_lookup::Lookups,
    /// The bytes of the messages of the last poll, by their number in its events.
    payloads: Vec<Vec<u8>>,
    buffer: Vec<u8>,
}

fn invalid() -> Error {
    crate::udp_options::invalid()
}
fn text<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args[key].as_str().ok_or_else(invalid)
}
fn flag(args: &Value, key: &str) -> bool {
    args[key].as_bool().unwrap_or(false)
}

/// An IP address with an optional zone (`fe80::1%eth0`), as libuv reads one.
pub(crate) fn zoned(address: &str) -> Result<(IpAddr, u32)> {
    let (ip, zone) = address.split_once('%').unwrap_or((address, ""));
    let ip = ip.parse().map_err(|_| invalid())?;
    Ok((ip, crate::udp_options::zone_index(zone)))
}
fn address(args: &Value) -> Result<SocketAddr> {
    let (ip, scope) = zoned(text(args, "address")?)?;
    if args["family"] != json!(if ip.is_ipv4() { 4 } else { 6 }) {
        return Err(invalid());
    }
    let port = args["port"].as_u64().unwrap_or(0) as u16;
    Ok(match ip {
        IpAddr::V4(ip) => SocketAddr::from((ip, port)),
        IpAddr::V6(ip) => SocketAddrV6::new(ip, port, 0, scope).into(),
    })
}
/// The zone that Node shows on a link-local address.
fn zone(address: SocketAddr) -> String {
    match address {
        SocketAddr::V6(v6) if v6.ip().is_unicast_link_local() && v6.scope_id() > 0 => {
            format!("%{}", crate::udp_options::zone_name(v6.scope_id()))
        }
        _ => String::new(),
    }
}
pub(crate) fn address_value(address: SocketAddr) -> Value {
    let family = if address.is_ipv4() { "IPv4" } else { "IPv6" };
    json!({"address":format!("{}{}", address.ip(), zone(address)),"family":family,"port":address.port()})
}
fn failure(error: &Error) -> Value {
    let (errno, code) = crate::udp_options::errno(error);
    json!({"errno":errno,"code":code})
}
/// The result of a `bind` past the limit of open handles.
pub(crate) fn too_many() -> Value {
    json!({ "failed": failure(&crate::udp_options::too_many()) })
}
fn retryable(error: &Error) -> bool {
    matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted)
}

impl Datagram {
    fn send_now(&self, bytes: &[u8], to: Option<SocketAddr>) -> Result<usize> {
        match to {
            Some(address) => self.socket.send_to(bytes, address),
            None => self.socket.send(bytes),
        }
    }
    /// A datagram goes out at once unless the send buffer is full, which the network empties in
    /// a moment: the socket then blocks for that moment.
    fn send(&self, args: &Value, bytes: &[u8]) -> Result<Value> {
        let to = match args["address"].is_null() {
            true => None,
            false => Some(address(args)?),
        };
        let sent = match self.send_now(bytes, to) {
            Err(error) if retryable(&error) => self.send_blocking(bytes, to),
            sent => sent,
        }?;
        Ok(json!({ "sent": sent }))
    }
    fn send_blocking(&self, bytes: &[u8], to: Option<SocketAddr>) -> Result<usize> {
        let socket = &self.socket;
        socket.set_write_timeout(Some(Duration::from_millis(250)))?;
        socket.set_nonblocking(false)?;
        let sent = self.send_now(bytes, to);
        socket.set_nonblocking(true)?;
        sent
    }
    fn connect(&self, args: &Value) -> Result<Value> {
        self.socket.connect(address(args)?)?;
        Ok(Value::Null)
    }
    fn disconnect(&self, _: &Value) -> Result<Value> {
        crate::udp_options::disconnect(&self.socket)?;
        Ok(Value::Null)
    }
    fn name(&self, _: &Value) -> Result<Value> {
        self.socket.local_addr().map(address_value)
    }
    fn peer(&self, _: &Value) -> Result<Value> {
        self.socket.peer_addr().map(address_value)
    }
    fn option(&self, args: &Value) -> Result<Value> {
        let value = args["value"].as_i64().ok_or_else(invalid)? as i32;
        let ipv4 = self.socket.local_addr()?.is_ipv4();
        crate::udp_options::set(&self.socket, text(args, "name")?, ipv4, value)?;
        Ok(Value::Null)
    }
    fn buffer_size(&self, args: &Value) -> Result<Value> {
        let size = args["size"].as_u64().ok_or_else(invalid)?;
        let size = i32::try_from(size).map_err(|_| invalid())?;
        crate::udp_options::buffer_size(&self.socket, flag(args, "receive"), size)
            .map(|size| json!({ "size": size }))
    }
    fn multicast_interface(&self, args: &Value) -> Result<Value> {
        let interface = zoned(text(args, "interface")?)?;
        crate::udp_options::multicast_interface(&self.socket, interface)?;
        Ok(Value::Null)
    }
    fn membership(&self, args: &Value) -> Result<Value> {
        let (group, _) = zoned(text(args, "group")?)?;
        let interface = args["interface"].as_str().unwrap_or("");
        match group {
            IpAddr::V4(group) => self.membership_v4(group, interface, args),
            IpAddr::V6(group) if args["source"].is_null() => {
                self.membership_v6(group, interface, flag(args, "join"))
            }
            IpAddr::V6(_) => Err(ErrorKind::Unsupported.into()),
        }?;
        Ok(Value::Null)
    }
    fn membership_v6(&self, group: Ipv6Addr, interface: &str, join: bool) -> Result<()> {
        let index = match interface {
            "" => 0,
            address => match zoned(address)? {
                (IpAddr::V6(_), index) => index,
                _ => return Err(invalid()),
            },
        };
        match join {
            true => self.socket.join_multicast_v6(&group, index),
            false => self.socket.leave_multicast_v6(&group, index),
        }
    }
    fn membership_v4(&self, group: Ipv4Addr, interface: &str, args: &Value) -> Result<()> {
        let interface = match interface {
            "" => Ipv4Addr::UNSPECIFIED,
            address => address.parse().map_err(|_| invalid())?,
        };
        let join = flag(args, "join");
        if !args["source"].is_null() {
            let source = text(args, "source")?.parse().map_err(|_| invalid())?;
            return crate::udp_options::source_membership(
                &self.socket,
                [group, interface, source],
                join,
            );
        }
        match join {
            true => self.socket.join_multicast_v4(&group, &interface),
            false => self.socket.leave_multicast_v4(&group, &interface),
        }
    }
    /// One datagram, or the error of an earlier one (a connected socket learns that nobody
    /// listens); `None` when there is nothing to read.
    fn read(&self, id: u64, buffer: &mut [u8], payloads: &mut Vec<Vec<u8>>) -> Option<Value> {
        match self.socket.recv_from(buffer) {
            Ok((size, from)) => {
                payloads.push(buffer[..size].to_vec());
                let data = payloads.len() - 1;
                Some(json!({"id":id,"kind":"message","data":data,"from":address_value(from)}))
            }
            Err(error) if retryable(&error) => None,
            Err(error) => Some(json!({"id":id,"kind":"failed","failed":failure(&error)})),
        }
    }
}

type Operation = fn(&Datagram, &Value) -> Result<Value>;
const OPERATIONS: &[(&str, Operation)] = &[
    ("connect", Datagram::connect),
    ("disconnect", Datagram::disconnect),
    ("name", Datagram::name),
    ("peer", Datagram::peer),
    ("option", Datagram::option),
    ("bufferSize", Datagram::buffer_size),
    ("multicastInterface", Datagram::multicast_interface),
    ("membership", Datagram::membership),
];

/// libuv's ranges, which it checks before it looks at the socket; Linux also takes -1, its default.
fn check_ttl(args: &Value) -> Result<()> {
    let name = text(args, "name")?;
    let lowest = i64::from(name == "setTTL");
    let value = args["value"].as_i64().ok_or_else(invalid)?;
    if name.ends_with("TTL") && !(lowest..=255).contains(&value) {
        return Err(invalid());
    }
    Ok(())
}

impl Datagrams {
    pub(crate) fn len(&self) -> usize {
        self.sockets.len()
    }
    pub(crate) fn is_empty(&self) -> bool {
        self.sockets.is_empty() && self.lookups.is_empty()
    }
    pub(crate) fn clear(&mut self) {
        self.sockets.clear();
        self.lookups = Default::default();
        self.payloads.clear();
    }
    pub(crate) fn close(&mut self, id: u64) {
        self.sockets.remove(&id);
    }
    pub(crate) fn referenced(&self) -> bool {
        !self.lookups.is_empty() || self.sockets.values().any(|socket| socket.referenced)
    }
    /// Whether `id` is a datagram socket, whose reference is then set.
    pub(crate) fn reference(&mut self, id: u64, enabled: bool) -> bool {
        let socket = self.sockets.get_mut(&id);
        socket.map(|socket| socket.referenced = enabled).is_some()
    }
    /// The bytes of a message of the last poll, once.
    pub(crate) fn payload(&mut self, number: usize) -> Vec<u8> {
        self.payloads
            .get_mut(number)
            .map(std::mem::take)
            .unwrap_or_default()
    }
    /// The result of an operation: its value, or what the system said. `id` is for the socket
    /// that `bind` makes, and `bytes` are those that `send` sends.
    pub(crate) fn call(&mut self, id: u64, args: &Value, bytes: &[u8]) -> Value {
        self.run(id, args, bytes)
            .unwrap_or_else(|error| json!({ "failed": failure(&error) }))
    }
    fn run(&mut self, id: u64, args: &Value, bytes: &[u8]) -> Result<Value> {
        let name = text(args, "op")?;
        match name {
            "bind" => self.bind(id, args),
            "lookup" => self.lookup(args),
            "send" => self.socket(args)?.send(args, bytes),
            _ => self.operate(name, args),
        }
    }
    fn operate(&self, name: &str, args: &Value) -> Result<Value> {
        if name == "option" {
            check_ttl(args)?;
        }
        let operation = OPERATIONS.iter().find(|(key, _)| *key == name);
        let (_, operation) = operation.ok_or_else(invalid)?;
        operation(self.socket(args)?, args)
    }
    fn socket(&self, args: &Value) -> Result<&Datagram> {
        let id = args["id"].as_u64().unwrap_or(0);
        self.sockets.get(&id).ok_or_else(crate::udp_options::closed)
    }
    /// The caller names the lookup, and `poll` has the answer under that id.
    fn lookup(&mut self, args: &Value) -> Result<Value> {
        let family = args["family"].as_u64().unwrap_or(0);
        let hints = args["hints"].as_i64().unwrap_or(0) as i32;
        self.lookups
            .ask(text(args, "id")?, text(args, "host")?, family, hints)?;
        Ok(Value::Null)
    }
    fn poll_lookups(&mut self, events: &mut Vec<Value>) {
        for (id, found) in self.lookups.answered() {
            events.push(match found {
                Ok(addresses) => {
                    let addresses: Vec<String> = addresses.iter().map(IpAddr::to_string).collect();
                    json!({"id":id,"kind":"lookup","addresses":addresses})
                }
                Err((errno, code)) => {
                    json!({"id":id,"kind":"lookup","failed":{"errno":errno,"code":code}})
                }
            });
        }
    }
    fn bind(&mut self, id: u64, args: &Value) -> Result<Value> {
        let sharing = crate::udp_options::Sharing {
            address: flag(args, "reuseAddr"),
            port: flag(args, "reusePort"),
            ipv6_only: flag(args, "ipv6Only"),
        };
        let socket = crate::udp_options::bind(address(args)?, sharing)?;
        socket.set_nonblocking(true)?;
        self.sockets.insert(
            id,
            Datagram {
                socket,
                referenced: true,
            },
        );
        Ok(json!({ "id": id }))
    }
    pub(crate) fn poll(&mut self, events: &mut Vec<Value>) {
        self.poll_lookups(events);
        self.payloads.clear();
        if self.sockets.is_empty() {
            return;
        }
        self.buffer.resize(DATAGRAM, 0);
        for (id, socket) in &self.sockets {
            let mut left = DATAGRAMS_PER_POLL;
            while let Some(event) = socket.read(*id, &mut self.buffer, &mut self.payloads) {
                events.push(event);
                left -= 1;
                if left == 0 {
                    break;
                }
            }
        }
    }
    #[cfg(unix)]
    pub(crate) fn descriptors(&self) -> impl Iterator<Item = libc::pollfd> + '_ {
        use std::os::fd::AsRawFd;
        self.sockets.values().map(|socket| libc::pollfd {
            fd: socket.socket.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        })
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn bound(table: &mut Datagrams, id: u64, host: &str, family: u32) -> Value {
        let args = json!({"op":"bind","address":host,"family":family,"port":0});
        assert_eq!(table.call(id, &args, b""), json!({ "id": id }));
        table.call(0, &json!({"op":"name","id":id}), b"")
    }
    fn polled(table: &mut Datagrams) -> Vec<Value> {
        let mut events = Vec::new();
        for _ in 0..400 {
            table.poll(&mut events);
            if !events.is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        events
    }
    fn code(result: Value) -> String {
        result["failed"]["code"].as_str().unwrap().to_owned()
    }

    #[test]
    fn a_datagram_arrives_with_its_senders_address() {
        for (host, family) in [("127.0.0.1", 4), ("::1", 6)] {
            let mut table = Datagrams::default();
            let from = bound(&mut table, 1, host, family);
            let to = bound(&mut table, 2, host, family);
            let args = json!({"op":"send","id":1,"address":host,"family":family,"port":to["port"]});
            assert_eq!(table.call(0, &args, b"hi"), json!({"sent":2}));
            let events = polled(&mut table);
            let event = json!({"id":2,"kind":"message","data":0,"from":from});
            assert_eq!(events, [event]);
            assert_eq!(table.payload(0), b"hi");
            assert!(table.payload(0).is_empty() && table.payload(1).is_empty());
        }
    }

    #[test]
    fn refused_operations_name_the_systems_error() {
        let mut table = Datagrams::default();
        let port = bound(&mut table, 1, "127.0.0.1", 4)["port"].clone();
        let mut bind = json!({"op":"bind","address":"127.0.0.1","family":4,"port":port});
        assert_eq!(code(table.call(2, &bind, b"")), "EADDRINUSE");
        bind["family"] = json!(6);
        assert_eq!(code(table.call(2, &bind, b"")), "EINVAL");
        assert_eq!(
            code(table.call(0, &json!({"op":"name","id":9}), b"")),
            "EBADF"
        );
        assert_eq!(
            code(table.call(0, &json!({"op":"peer","id":1}), b"")),
            "ENOTCONN"
        );
        assert_eq!(
            code(table.call(0, &json!({"op":"other","id":1}), b"")),
            "EINVAL"
        );
        assert!(table.reference(1, false) && !table.referenced());
        assert!(!table.reference(9, true));
        table.close(1);
        assert!(table.is_empty());
    }

    #[test]
    fn a_lookup_answers_through_the_poll() {
        let mut table = Datagrams::default();
        let args = json!({"op":"lookup","id":"name","host":"127.0.0.1","family":4});
        assert_eq!(table.call(0, &args, b""), Value::Null);
        assert!(table.referenced() && !table.is_empty() && table.sockets.is_empty());
        let answer = json!({"id":"name","kind":"lookup","addresses":["127.0.0.1"]});
        assert_eq!(polled(&mut table), [answer]);
        assert!(table.is_empty());
    }

    #[test]
    fn a_zone_is_an_index_and_a_name() {
        assert_eq!(zoned("127.0.0.1").unwrap().1, 0);
        assert_eq!(zoned("fe80::1%3").unwrap().1, 3);
        assert!(zoned("host").is_err());
        let shown = |scope| {
            address_value(SocketAddrV6::new("fe80::1".parse().unwrap(), 1, 0, scope).into())
        };
        assert_eq!(shown(0)["address"], "fe80::1");
        let index = crate::udp_options::zone_index("lo");
        if index > 0 {
            assert_eq!(shown(index)["address"], "fe80::1%lo");
        }
    }
}
