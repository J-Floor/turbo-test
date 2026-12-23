//! The order in which the system found connections ready. As with libuv's poll, the connection
//! whose data came first is served first, whichever was opened first.
use std::net::TcpStream;

#[cfg(target_os = "linux")]
#[derive(Default)]
pub struct ReadyOrder(Option<std::os::fd::OwnedFd>);

#[cfg(target_os = "linux")]
impl ReadyOrder {
    /// The system forgets a socket by itself when it closes. One that cannot be watched is served
    /// after the ones that are.
    pub fn watch(&mut self, id: u64, socket: &TcpStream, connecting: bool) {
        use std::os::fd::AsRawFd;
        let Some(poll) = self.poll() else {
            return;
        };
        let writable = if connecting { libc::EPOLLOUT } else { 0 };
        let mut event = libc::epoll_event {
            events: (libc::EPOLLIN | libc::EPOLLRDHUP | libc::EPOLLET | writable) as u32,
            u64: id,
        };
        // SAFETY: both descriptors are open, and the event outlives the call.
        unsafe { libc::epoll_ctl(poll, libc::EPOLL_CTL_ADD, socket.as_raw_fd(), &mut event) };
    }
    fn poll(&mut self) -> Option<i32> {
        use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
        if self.0.is_none() {
            // SAFETY: a new descriptor, which nothing else owns.
            self.0 = unsafe {
                let poll = libc::epoll_create1(libc::EPOLL_CLOEXEC);
                (poll >= 0).then(|| OwnedFd::from_raw_fd(poll))
            };
        }
        self.0.as_ref().map(AsRawFd::as_raw_fd)
    }
    /// The connections that something came for since the last call, first come first.
    pub fn take(&mut self) -> Vec<u64> {
        use std::os::fd::AsRawFd;
        let mut ready = Vec::new();
        let Some(poll) = &self.0 else {
            return ready;
        };
        let mut events = [libc::epoll_event { events: 0, u64: 0 }; 256];
        loop {
            // SAFETY: the system fills at most the length given, and does not wait.
            let count = unsafe {
                libc::epoll_wait(
                    poll.as_raw_fd(),
                    events.as_mut_ptr(),
                    events.len() as i32,
                    0,
                )
            };
            let count = usize::try_from(count).unwrap_or(0);
            ready.extend(events[..count].iter().map(|event| event.u64));
            if count < events.len() {
                return ready;
            }
        }
    }
}

/// Elsewhere they are served in the order in which they were opened.
#[cfg(not(target_os = "linux"))]
#[derive(Default)]
pub struct ReadyOrder;

#[cfg(not(target_os = "linux"))]
impl ReadyOrder {
    pub fn watch(&mut self, _: u64, _: &TcpStream, _: bool) {}
    pub fn take(&mut self) -> Vec<u64> {
        Vec::new()
    }
}
