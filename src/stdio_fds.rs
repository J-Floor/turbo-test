//! The runner's own stdin, stdout and stderr when a test closes them or hands them to a socket.
//! The runner writes its report to them after the test, so they stay open and keep their flags:
//! the test file works on a duplicate, and sees a descriptor it has closed as closed.
use std::cell::Cell;
use std::io::{Error, ErrorKind, Read, Result, Write};
use std::net::TcpStream;
use std::ops::Deref;
use std::os::fd::{AsRawFd, FromRawFd};

thread_local! {
    /// The descriptors this test file has closed, one bit each.
    static CLOSED: Cell<u8> = const { Cell::new(0) };
}

fn bit(fd: i64) -> u8 {
    match fd {
        0..=2 => 1 << fd,
        _ => 0,
    }
}

pub fn is_stdio(fd: i64) -> bool {
    bit(fd) != 0
}

pub fn is_closed(fd: i64) -> bool {
    CLOSED.get() & bit(fd) != 0
}

/// Closes `fd` for the test file; false when it had done so before.
pub fn close(fd: i64) -> bool {
    let open = !is_closed(fd);
    CLOSED.set(CLOSED.get() | bit(fd));
    open
}

/// The next test file finds all three open.
pub fn reset() {
    CLOSED.set(0);
}

/// One of the three as a `net.Socket` has it; as in libuv, the original stays open when the socket
/// closes. A duplicate shares O_NONBLOCK with the original, on
/// which the runner must be able to block, so a read asks first whether something is there. A
/// write waits, as Node's writes to these three do.
pub(crate) struct Stdio {
    duplicate: TcpStream,
    original: i32,
}

impl Stdio {
    pub fn open(fd: i32) -> Result<Self> {
        // SAFETY: fcntl takes any number; the duplicate is new and owned here.
        let duplicate = unsafe {
            let duplicate = libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 3);
            if duplicate < 0 {
                return Err(Error::last_os_error());
            }
            TcpStream::from_raw_fd(duplicate)
        };
        Ok(Self {
            duplicate,
            original: fd,
        })
    }

    fn has_input(&self) -> Result<bool> {
        let mut asked = libc::pollfd {
            fd: self.duplicate.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: one live pollfd.
        match unsafe { libc::poll(&mut asked, 1, 0) } {
            -1 => Err(Error::last_os_error()),
            ready => Ok(ready > 0),
        }
    }
}

impl Deref for Stdio {
    type Target = TcpStream;
    fn deref(&self) -> &TcpStream {
        &self.duplicate
    }
}

fn moved(count: isize) -> Result<usize> {
    usize::try_from(count).map_err(|_| Error::last_os_error())
}

impl Read for Stdio {
    fn read(&mut self, bytes: &mut [u8]) -> Result<usize> {
        if !self.has_input()? {
            return Err(ErrorKind::WouldBlock.into());
        }
        // SAFETY: the buffer is live and as long as told.
        moved(unsafe { libc::read(self.as_raw_fd(), bytes.as_mut_ptr().cast(), bytes.len()) })
    }
}

impl Write for Stdio {
    fn write(&mut self, bytes: &[u8]) -> Result<usize> {
        // SAFETY: as in `read`.
        let write =
            || moved(unsafe { libc::write(self.as_raw_fd(), bytes.as_ptr().cast(), bytes.len()) });
        crate::live_report::write_raw(self.original.into(), bytes, write)
    }
    fn flush(&mut self) -> Result<()> {
        Ok(())
    }
}
