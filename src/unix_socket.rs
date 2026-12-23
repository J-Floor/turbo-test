//! Unix stream descriptors use the same byte I/O and poll loop as TCP.
use std::io;
use std::net::{TcpListener, TcpStream};

#[cfg(unix)]
mod platform {
    use super::*;
    use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd};
    use std::os::unix::net::UnixListener;

    pub fn is_unix(socket: &impl AsRawFd) -> bool {
        let mut address: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
        let mut len = std::mem::size_of_val(&address) as libc::socklen_t;
        let result = unsafe {
            libc::getsockname(
                socket.as_raw_fd(),
                (&mut address as *mut libc::sockaddr_storage).cast(),
                &mut len,
            )
        };
        result == 0 && address.ss_family as i32 == libc::AF_UNIX
    }
    pub fn connect(path: &str) -> io::Result<TcpStream> {
        let (address, len) = address(path)?;
        let fd = unsafe { libc::socket(libc::AF_UNIX, libc::SOCK_STREAM, 0) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // Transfer ownership at once; every error below closes the descriptor.
        let socket = unsafe { TcpStream::from_raw_fd(fd) };
        configure(&socket)?;
        let result =
            unsafe { libc::connect(fd, (&address as *const libc::sockaddr_un).cast(), len) };
        if result < 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::EINPROGRESS) {
                return Err(error);
            }
        }
        Ok(socket)
    }
    /// A name of Linux's abstract namespace starts with a zero byte, and has no file.
    fn is_abstract(path: &str) -> bool {
        cfg!(target_os = "linux") && path.starts_with('\0')
    }
    /// The bytes that `path` takes in an address: a file's name ends with a zero byte.
    fn occupied(path: &str) -> Option<usize> {
        if is_abstract(path) {
            return Some(path.len());
        }
        (!path.is_empty() && !path.contains('\0')).then_some(path.len() + 1)
    }
    fn address(path: &str) -> io::Result<(libc::sockaddr_un, libc::socklen_t)> {
        let mut address: libc::sockaddr_un = unsafe { std::mem::zeroed() };
        let occupied = occupied(path).filter(|size| *size <= address.sun_path.len());
        let Some(occupied) = occupied else {
            return Err(io::Error::from_raw_os_error(libc::EINVAL));
        };
        let len = std::mem::offset_of!(libc::sockaddr_un, sun_path) + occupied;
        address.sun_family = libc::AF_UNIX as _;
        for (target, byte) in address.sun_path.iter_mut().zip(path.bytes()) {
            *target = byte as _;
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        {
            address.sun_len = len as _;
        }
        Ok((address, len as libc::socklen_t))
    }
    pub fn peer_ready(socket: &TcpStream) -> io::Result<()> {
        let mut address: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
        let mut len = std::mem::size_of_val(&address) as libc::socklen_t;
        let result = unsafe {
            libc::getpeername(
                socket.as_raw_fd(),
                (&mut address as *mut libc::sockaddr_storage).cast(),
                &mut len,
            )
        };
        if result < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    fn configure(socket: &TcpStream) -> io::Result<()> {
        socket.set_nonblocking(true)?;
        if unsafe { libc::fcntl(socket.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
    pub fn bind(path: &str) -> io::Result<TcpListener> {
        // std refuses a path that is too long without the system's number
        address(path)?;
        let socket = listener(path)?;
        socket.set_nonblocking(true)?;
        // TcpListener is an owning stream-listener descriptor; accept uses raw I/O below.
        Ok(unsafe { TcpListener::from_raw_fd(socket.into_raw_fd()) })
    }
    #[cfg(target_os = "linux")]
    fn listener(path: &str) -> io::Result<UnixListener> {
        use std::os::linux::net::SocketAddrExt;
        match path.strip_prefix('\0') {
            Some(name) => {
                let address = std::os::unix::net::SocketAddr::from_abstract_name(name)?;
                UnixListener::bind_addr(&address)
            }
            None => UnixListener::bind(path),
        }
    }
    #[cfg(not(target_os = "linux"))]
    fn listener(path: &str) -> io::Result<UnixListener> {
        UnixListener::bind(path)
    }
    pub fn accept(listener: &TcpListener) -> io::Result<TcpStream> {
        if !is_unix(listener) {
            return listener.accept().map(|(socket, _)| socket);
        }
        let fd = unsafe {
            libc::accept(
                listener.as_raw_fd(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let socket = unsafe { TcpStream::from_raw_fd(fd) };
        configure(&socket)?;
        Ok(socket)
    }
}
#[cfg(unix)]
pub(crate) use platform::*;

#[cfg(not(unix))]
pub(crate) fn is_unix<T>(_: &T) -> bool {
    false
}
#[cfg(not(unix))]
pub(crate) fn connect(_: &str) -> io::Result<TcpStream> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "Unix sockets require Unix",
    ))
}
#[cfg(not(unix))]
pub(crate) fn bind(_: &str) -> io::Result<TcpListener> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "Unix sockets require Unix",
    ))
}
#[cfg(not(unix))]
pub(crate) fn peer_ready(socket: &TcpStream) -> io::Result<()> {
    socket.peer_addr().map(|_| ())
}
#[cfg(not(unix))]
pub(crate) fn accept(listener: &TcpListener) -> io::Result<TcpStream> {
    listener.accept().map(|(socket, _)| socket)
}

/// The file of a listening Unix socket, removed when its server closes.
pub(crate) struct BoundPath(String);
impl BoundPath {
    pub(crate) fn of(path: Option<&str>) -> Option<Self> {
        path.map(|path| Self(path.to_owned()))
    }
}
impl Drop for BoundPath {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub(crate) fn set_nodelay(socket: &TcpStream, enabled: bool) -> io::Result<()> {
    if is_unix(socket) {
        return Ok(());
    }
    socket.set_nodelay(enabled)
}
