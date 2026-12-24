//! The order in which the system found connections and pipes ready. As with libuv's poll, the one
//! whose data came first is served first, whichever was opened first.
use std::net::TcpStream;
#[cfg(unix)]
use std::os::fd::RawFd;

/// How many the system names in one call.
#[cfg(target_os = "linux")]
const BATCH: usize = 256;

#[cfg(target_os = "linux")]
#[derive(Default)]
pub struct ReadyOrder(Option<std::os::fd::OwnedFd>);

#[cfg(target_os = "linux")]
impl ReadyOrder {
    /// The system forgets a socket by itself when it closes. One that cannot be watched is served
    /// after the ones that are.
    pub fn watch(&mut self, id: u64, socket: &TcpStream, connecting: bool) {
        use std::os::fd::AsRawFd;
        let writable = if connecting { libc::EPOLLOUT } else { 0 };
        let events = libc::EPOLLIN | libc::EPOLLRDHUP | libc::EPOLLET | writable;
        self.add(id, socket.as_raw_fd(), events);
    }
    /// `readable` names this pipe for as long as there is something to read from it. False:
    /// the system cannot watch it.
    pub fn watch_readable(&mut self, id: u64, pipe: RawFd) -> bool {
        self.add(id, pipe, libc::EPOLLIN)
    }
    fn add(&mut self, id: u64, fd: RawFd, events: i32) -> bool {
        let Some(poll) = self.poll() else {
            return false;
        };
        let mut event = libc::epoll_event {
            events: events as u32,
            u64: id,
        };
        // SAFETY: both descriptors are open, and the event outlives the call.
        unsafe { libc::epoll_ctl(poll, libc::EPOLL_CTL_ADD, fd, &mut event) == 0 }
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
    /// What something came for since the last call, first come first.
    pub fn take(&mut self) -> Vec<u64> {
        let mut ready = Vec::new();
        while self.wait(&mut ready) == BATCH {}
        ready
    }
    /// The pipes that can be read now, first come first. The system names a pipe again until it is
    /// empty, so this asks once: what does not fit comes with the next call.
    pub fn readable(&mut self) -> Vec<u64> {
        let mut ready = Vec::new();
        self.wait(&mut ready);
        ready
    }
    fn wait(&mut self, ready: &mut Vec<u64>) -> usize {
        use std::os::fd::AsRawFd;
        let Some(poll) = &self.0 else {
            return 0;
        };
        let mut events = [libc::epoll_event { events: 0, u64: 0 }; BATCH];
        // SAFETY: the system fills at most the length given, and does not wait.
        let count =
            unsafe { libc::epoll_wait(poll.as_raw_fd(), events.as_mut_ptr(), BATCH as i32, 0) };
        let count = usize::try_from(count).unwrap_or(0);
        ready.extend(events[..count].iter().map(|event| event.u64));
        count
    }
}

/// Elsewhere they are served in the order in which they were opened.
#[cfg(not(target_os = "linux"))]
#[derive(Default)]
pub struct ReadyOrder;

#[cfg(not(target_os = "linux"))]
impl ReadyOrder {
    pub fn watch(&mut self, _: u64, _: &TcpStream, _: bool) {}
    #[cfg(unix)]
    pub fn watch_readable(&mut self, _: u64, _: RawFd) -> bool {
        false
    }
    pub fn take(&mut self) -> Vec<u64> {
        Vec::new()
    }
    #[cfg(unix)]
    pub fn readable(&mut self) -> Vec<u64> {
        Vec::new()
    }
}
