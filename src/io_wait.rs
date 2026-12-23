//! The one wait of a test thread's event loop, for everything that can end it: its descriptors,
//! work that another thread finishes, and the next timer. Waiting for one source after the other
//! would hold each event back by the time of the waits before it.
use std::cell::{Cell, OnceCell};
use std::sync::Arc;
use std::time::Duration;

/// The longest wait. A few things have no descriptor and wake nobody (V8's own background tasks, the
/// time limit of a child process), so the loop looks after them this often.
pub const LIMIT: Duration = Duration::from_millis(10);

thread_local! {
    static WAKER: OnceCell<Waker> = const { OnceCell::new() };
    /// An operation since the last wait may have left something to report without a descriptor.
    static STIRRED: Cell<bool> = const { Cell::new(false) };
}

/// Ends the wait of the thread it was made on, from any thread. A wake before the wait counts for
/// it: queue what is new first, then wake.
#[derive(Clone)]
pub struct Waker(Arc<signal::Signal>);

impl Waker {
    pub fn wake(&self) {
        self.0.raise();
    }
}
impl Default for Waker {
    fn default() -> Self {
        waker()
    }
}
/// A waker of the calling thread.
pub fn waker() -> Waker {
    WAKER.with(|waker| {
        waker
            .get_or_init(|| Waker(Arc::new(signal::Signal::new())))
            .clone()
    })
}
/// The next wait of this thread takes no time.
pub fn stir() {
    STIRRED.set(true);
}
/// True after an operation other than a poll, or a poll that gave something: more may follow.
pub fn after(operation: &str, idle: bool) {
    if operation != "poll" || !idle {
        stir();
    }
}

/// How long to wait for: `delay` is the time to the next timer in ms, negative without one. Rounded
/// up to whole milliseconds, because a part of one would be spun through.
pub fn timeout(delay: f64) -> Duration {
    if delay < 0.0 || delay.is_nan() {
        return LIMIT;
    }
    Duration::from_millis(delay.ceil() as u64).min(LIMIT)
}

/// Waits until one of `descriptors` is ready, a waker is used, or `timeout` is over. True when a
/// waker was used.
pub fn wait(descriptors: signal::Descriptors, timeout: Duration) -> bool {
    let timeout = if STIRRED.take() {
        Duration::ZERO
    } else {
        timeout
    };
    waker().0.wait(descriptors, timeout)
}

#[cfg(unix)]
mod signal {
    use std::io::{Read, Write};
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixStream;
    use std::time::Duration;

    pub type Descriptors = Vec<libc::pollfd>;

    /// A byte in a socket stands for a wake, so the same poll waits for it. None when the process
    /// has no descriptors left: the wait then ends at its limit.
    pub struct Signal(Option<(UnixStream, UnixStream)>);

    impl Signal {
        pub fn new() -> Self {
            let pair = UnixStream::pair().and_then(|(reader, writer)| {
                reader.set_nonblocking(true)?;
                writer.set_nonblocking(true)?;
                Ok((reader, writer))
            });
            Signal(pair.ok())
        }
        /// A full socket holds a wake already.
        pub fn raise(&self) {
            if let Some((_, writer)) = &self.0 {
                let _ = (&*writer).write(&[1]);
            }
        }
        pub fn wait(&self, mut descriptors: Descriptors, timeout: Duration) -> bool {
            if let Some((reader, _)) = &self.0 {
                descriptors.push(libc::pollfd {
                    fd: reader.as_raw_fd(),
                    events: libc::POLLIN,
                    revents: 0,
                });
            }
            // SAFETY: the vector is valid for its length. Its descriptors belong to this thread,
            // which closes none of them during the call.
            unsafe {
                libc::poll(
                    descriptors.as_mut_ptr(),
                    descriptors.len() as libc::nfds_t,
                    timeout.as_millis() as i32,
                );
            }
            self.lower()
        }
        /// Takes the wakes that have come. What they are about is looked at after this.
        fn lower(&self) -> bool {
            let Some((reader, _)) = &self.0 else {
                return false;
            };
            let mut bytes = [0; 64];
            let mut raised = false;
            while matches!((&*reader).read(&mut bytes), Ok(count) if count > 0) {
                raised = true;
            }
            raised
        }
    }
}
#[cfg(not(unix))]
mod signal {
    use std::sync::{Condvar, Mutex, PoisonError};
    use std::time::Duration;

    /// Sockets are only looked at between the waits here.
    pub type Descriptors = ();

    pub struct Signal(Mutex<bool>, Condvar);

    impl Signal {
        pub fn new() -> Self {
            Signal(Mutex::new(false), Condvar::new())
        }
        pub fn raise(&self) {
            *self.0.lock().unwrap_or_else(PoisonError::into_inner) = true;
            self.1.notify_all();
        }
        pub fn wait(&self, (): Descriptors, timeout: Duration) -> bool {
            let raised = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            let mut raised = self
                .1
                .wait_timeout_while(raised, timeout, |raised| !*raised)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
            std::mem::take(&mut *raised)
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Write;
    use std::os::fd::AsRawFd;
    use std::os::unix::net::UnixStream;
    use std::time::Instant;

    const LONG: Duration = Duration::from_secs(20);

    fn readable(socket: &UnixStream) -> Vec<libc::pollfd> {
        vec![libc::pollfd {
            fd: socket.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        }]
    }

    #[test]
    fn a_wake_before_the_wait_is_not_lost_and_counts_once() {
        let start = Instant::now();
        waker().wake();
        waker().wake();
        assert!(wait(Vec::new(), LONG));
        assert!(start.elapsed() < LONG);
        assert!(!wait(Vec::new(), Duration::ZERO));
    }

    #[test]
    fn another_thread_ends_the_wait() {
        let start = Instant::now();
        let waker = waker();
        let thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(20));
            waker.wake();
        });
        assert!(wait(Vec::new(), LONG));
        assert!(start.elapsed() < LONG);
        thread.join().unwrap();
    }

    #[test]
    fn a_ready_descriptor_ends_the_wait_without_a_wake() {
        let (mut near, far) = UnixStream::pair().unwrap();
        near.write_all(b"x").unwrap();
        let start = Instant::now();
        assert!(!wait(readable(&far), LONG));
        assert!(start.elapsed() < LONG);
    }

    #[test]
    fn only_the_wait_after_an_operation_takes_no_time() {
        after("write", true);
        let start = Instant::now();
        wait(Vec::new(), LONG);
        assert!(start.elapsed() < LONG);
        after("poll", true);
        let start = Instant::now();
        wait(Vec::new(), Duration::from_millis(30));
        assert!(start.elapsed() >= Duration::from_millis(29));
    }

    #[test]
    fn a_flood_of_wakes_blocks_nobody() {
        for _ in 0..500_000 {
            waker().wake();
        }
        assert!(wait(Vec::new(), LONG));
        assert!(!wait(Vec::new(), Duration::ZERO));
    }

    #[test]
    fn a_wait_ends_at_the_next_timer_and_at_the_limit() {
        assert_eq!(timeout(-1.0), LIMIT);
        assert_eq!(timeout(0.0), Duration::ZERO);
        assert_eq!(timeout(0.2), Duration::from_millis(1));
        assert_eq!(timeout(1e9), LIMIT);
    }
}
