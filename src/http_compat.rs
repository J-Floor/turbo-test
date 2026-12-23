//! What node:http, node:https and node:net share below JavaScript: the failures they report, TLS and
//! the listen backlog. HTTP itself is read and written in JavaScript, over `tcp_compat`'s sockets.
#[path = "http_tls.rs"]
pub(crate) mod tls;
use std::net::TcpListener;

#[derive(Debug)]
pub(crate) struct Failure {
    pub(crate) code: String,
    pub(crate) message: String,
}
type Result<T> = std::result::Result<T, Failure>;
fn fail(code: &str, message: &str) -> Failure {
    Failure {
        code: code.into(),
        message: message.into(),
    }
}
fn io_error(error: std::io::Error) -> Failure {
    use std::io::ErrorKind::*;
    let code = match error.kind() {
        AddrInUse => "EADDRINUSE",
        ConnectionRefused => "ECONNREFUSED",
        ConnectionReset => "ECONNRESET",
        BrokenPipe => "EPIPE",
        TimedOut => "ETIMEDOUT",
        InvalidInput => "EINVAL",
        _ => crate::runner::errno_name(&error).map_or("ERR_HTTP_IO", |(code, _)| code),
    };
    fail(code, &error.to_string())
}

/// Connections wait in the kernel until the guest accepts them, and a client connects before the
/// server's callbacks can run: the default backlog of 128 refused the 129th parallel request.
#[cfg(unix)]
pub(crate) fn raise_backlog(listener: &TcpListener) {
    use std::os::fd::AsRawFd;
    // The descriptor belongs to `listener`, which outlives the call; listen() on a socket that
    // already listens only changes its backlog.
    unsafe {
        libc::listen(listener.as_raw_fd(), 4096);
    }
}
#[cfg(not(unix))]
pub(crate) fn raise_backlog(_listener: &TcpListener) {}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn io_failures_keep_actionable_codes() {
        for (kind, code) in [
            (std::io::ErrorKind::ConnectionReset, "ECONNRESET"),
            (std::io::ErrorKind::BrokenPipe, "EPIPE"),
            (std::io::ErrorKind::TimedOut, "ETIMEDOUT"),
            (std::io::ErrorKind::Other, "ERR_HTTP_IO"),
        ] {
            assert_eq!(io_error(std::io::Error::from(kind)).code, code);
        }
    }
    // Linux only: macOS caps every backlog at kern.ipc.somaxconn, 128 by default.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_listener_queues_far_more_connections_than_the_default_backlog() {
        use std::net::TcpStream;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        raise_backlog(&listener);
        let address = listener.local_addr().unwrap();
        let limit = std::time::Duration::from_millis(250);
        let clients: Vec<_> = (0..400)
            .map(|_| TcpStream::connect_timeout(&address, limit).unwrap())
            .collect();
        assert_eq!(clients.len(), 400);
    }
}
