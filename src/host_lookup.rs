//! Host names that the system's resolver looks up for `dns.lookup`, away from the event loop.
use std::collections::VecDeque;
use std::io::Result;
use std::net::IpAddr;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// The size of libuv's thread pool. The names wait in one line, so a name that takes seconds
/// holds one thread and the others go on; libuv gives name lookups half of its pool.
const WORKERS: usize = 4;

/// libuv's number and Node's name of what went wrong.
pub(crate) type Failure = (i32, &'static str);
/// The addresses in the system's order, or why there are none.
type Found = std::result::Result<Vec<IpAddr>, Failure>;
type Resolve = fn(&str, u64, i32) -> Found;
/// The caller's id of a lookup, and what was found for the family it asked for (0 for any).
pub(crate) type Answer = (String, Found);

const NOT_FOUND: Failure = (-3008, "ENOTFOUND");

struct Job {
    id: String,
    host: String,
    family: u64,
    /// getaddrinfo's `ai_flags`.
    hints: i32,
}
#[derive(Default)]
struct Jobs {
    line: VecDeque<Job>,
    workers: usize,
}

pub(crate) struct Lookups {
    jobs: Arc<Mutex<Jobs>>,
    sender: Sender<Answer>,
    answers: Receiver<Answer>,
    pending: usize,
    resolve: Resolve,
}

impl Default for Lookups {
    fn default() -> Self {
        Lookups::with(resolve)
    }
}
/// The threads end with the lookup they are at; its answer goes nowhere.
impl Drop for Lookups {
    fn drop(&mut self) {
        lock(&self.jobs).line.clear();
    }
}

#[cfg(unix)]
pub(crate) use system::names_of;
#[cfg(unix)]
use system::resolve;
#[cfg(unix)]
mod system {
    use super::{Failure, Found, NOT_FOUND};
    use std::ffi::CString;
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

    /// The addresses that getaddrinfo gave, which are freed with it.
    struct List(*mut libc::addrinfo);
    impl Drop for List {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: the list came from getaddrinfo, and is freed once.
                unsafe { libc::freeaddrinfo(self.0) }
            }
        }
    }
    impl List {
        fn addresses(&self) -> Vec<IpAddr> {
            let mut found = Vec::new();
            let mut next = self.0;
            // SAFETY: the entries are valid until the list is freed, and the last one has no next.
            while let Some(entry) = unsafe { next.as_ref() } {
                found.extend(address(entry));
                next = entry.ai_next;
            }
            found
        }
    }
    fn address(entry: &libc::addrinfo) -> Option<IpAddr> {
        // SAFETY: the family says which structure is there. It can lie at any address.
        unsafe {
            match entry.ai_family {
                libc::AF_INET => {
                    let raw = entry.ai_addr.cast::<libc::sockaddr_in>().read_unaligned();
                    let octets = raw.sin_addr.s_addr.to_ne_bytes();
                    Some(Ipv4Addr::from(octets).into())
                }
                libc::AF_INET6 => {
                    let raw = entry.ai_addr.cast::<libc::sockaddr_in6>().read_unaligned();
                    Some(Ipv6Addr::from(raw.sin6_addr.s6_addr).into())
                }
                _ => None,
            }
        }
    }

    // glibc's own numbers, which the libc crate leaves out.
    #[cfg(target_os = "linux")]
    const NO_DATA: i32 = -5;
    #[cfg(target_os = "linux")]
    const NO_SUCH_FAMILY: i32 = -9;
    #[cfg(not(target_os = "linux"))]
    const NO_DATA: i32 = 7;
    #[cfg(not(target_os = "linux"))]
    const NO_SUCH_FAMILY: i32 = 1;

    /// (the system's number, libuv's number, Node's name)
    const FAILURES: &[(i32, i32, &str)] = &[
        (NO_SUCH_FAMILY, -3000, "EAI_ADDRFAMILY"),
        (libc::EAI_AGAIN, -3001, "EAI_AGAIN"),
        (libc::EAI_BADFLAGS, -3002, "EAI_BADFLAGS"),
        (libc::EAI_FAIL, -3004, "EAI_FAIL"),
        (libc::EAI_FAMILY, -3005, "EAI_FAMILY"),
        (libc::EAI_MEMORY, -3006, "EAI_MEMORY"),
        (NO_DATA, -3007, "ENOTFOUND"),
        (libc::EAI_SERVICE, -3010, "EAI_SERVICE"),
        (libc::EAI_SOCKTYPE, -3011, "EAI_SOCKTYPE"),
    ];
    fn failure(number: i32) -> Failure {
        if number == libc::EAI_SYSTEM {
            return crate::udp_options::errno(&std::io::Error::last_os_error());
        }
        let known = FAILURES.iter().find(|(system, ..)| *system == number);
        known.map_or(NOT_FOUND, |(_, errno, name)| (*errno, name))
    }

    /// The name of an address, and of the service that has the port. Fails for an address without
    /// a name.
    pub(crate) fn names_of(address: SocketAddr) -> Result<(String, String), Failure> {
        const HOST: usize = 1025; // NI_MAXHOST
        const SERVICE: usize = 32; // NI_MAXSERV
        let (mut host, mut service) = ([0 as libc::c_char; HOST], [0 as libc::c_char; SERVICE]);
        let number = crate::tcp_compat::with_raw_address(address, |raw, length| {
            // SAFETY: the address and both places live through the call, which gets their sizes.
            unsafe {
                libc::getnameinfo(
                    raw,
                    length,
                    host.as_mut_ptr(),
                    HOST as libc::socklen_t,
                    service.as_mut_ptr(),
                    SERVICE as libc::socklen_t,
                    libc::NI_NAMEREQD,
                )
            }
        });
        match number {
            0 => Ok((text(&host), text(&service))),
            number => Err(failure(number)),
        }
    }
    fn text(place: &[libc::c_char]) -> String {
        let text = place.iter().take_while(|&&letter| letter != 0);
        let text: Vec<u8> = text.map(|&letter| letter as u8).collect();
        String::from_utf8_lossy(&text).into_owned()
    }

    pub(super) fn resolve(host: &str, family: u64, hints: i32) -> Found {
        let host = CString::new(host).map_err(|_| NOT_FOUND)?;
        // SAFETY: zero is a valid value of every field.
        let mut wanted: libc::addrinfo = unsafe { std::mem::zeroed() };
        wanted.ai_socktype = libc::SOCK_STREAM;
        wanted.ai_flags = hints;
        wanted.ai_family = match family {
            4 => libc::AF_INET,
            6 => libc::AF_INET6,
            _ => libc::AF_UNSPEC,
        };
        let mut list = List(std::ptr::null_mut());
        // SAFETY: the name, the hints and the place for the list live through the call.
        let result =
            unsafe { libc::getaddrinfo(host.as_ptr(), std::ptr::null(), &wanted, &raw mut list.0) };
        match result {
            0 => Ok(list.addresses()),
            number => Err(failure(number)),
        }
    }
}
#[cfg(not(unix))]
pub(crate) fn names_of(_: std::net::SocketAddr) -> std::result::Result<(String, String), Failure> {
    Err(NOT_FOUND)
}
#[cfg(not(unix))]
fn resolve(host: &str, family: u64, _hints: i32) -> Found {
    use std::net::ToSocketAddrs;
    let found = (host, 0).to_socket_addrs().map_err(|_| NOT_FOUND)?;
    let wanted = |ip: &IpAddr| family == 0 || ip.is_ipv4() == (family == 4);
    let found: Vec<IpAddr> = found.map(|address| address.ip()).filter(wanted).collect();
    match found.is_empty() {
        true => Err(NOT_FOUND),
        false => Ok(found),
    }
}
fn lock(jobs: &Mutex<Jobs>) -> MutexGuard<'_, Jobs> {
    jobs.lock().unwrap_or_else(PoisonError::into_inner)
}
/// The next job; without one, the thread that asks ends and is no longer counted.
fn next(jobs: &Mutex<Jobs>) -> Option<Job> {
    let mut jobs = lock(jobs);
    let job = jobs.line.pop_front();
    if job.is_none() {
        jobs.workers -= 1;
    }
    job
}

impl Lookups {
    fn with(resolve: Resolve) -> Self {
        let (sender, answers) = channel();
        Lookups {
            jobs: Arc::default(),
            sender,
            answers,
            pending: 0,
            resolve,
        }
    }
    pub(crate) fn is_empty(&self) -> bool {
        self.pending == 0
    }
    /// Puts a name in the line. Fails when the system refuses the only thread there would be.
    pub(crate) fn ask(&mut self, id: &str, host: &str, family: u64, hints: i32) -> Result<()> {
        let mut jobs = lock(&self.jobs);
        if jobs.workers < WORKERS {
            match self.spawn() {
                Ok(()) => jobs.workers += 1,
                Err(error) if jobs.workers == 0 => return Err(error),
                Err(_) => {}
            }
        }
        jobs.line.push_back(Job {
            id: id.into(),
            host: host.into(),
            family,
            hints,
        });
        self.pending += 1;
        Ok(())
    }
    fn spawn(&self) -> Result<()> {
        let (jobs, sender, resolve) = (self.jobs.clone(), self.sender.clone(), self.resolve);
        let waker = crate::io_wait::waker();
        std::thread::Builder::new().spawn(move || {
            while let Some(job) = next(&jobs) {
                // Nobody listens once the table is reset.
                let found = resolve(&job.host, job.family, job.hints);
                let _ = sender.send((job.id, found));
                waker.wake();
            }
        })?;
        Ok(())
    }
    /// The answers that have come in, in the order in which they came.
    pub(crate) fn answered(&mut self) -> Vec<Answer> {
        let answers: Vec<Answer> = self.answers.try_iter().collect();
        self.pending -= answers.len();
        answers
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    static OPEN: AtomicUsize = AtomicUsize::new(0);
    static MOST: AtomicUsize = AtomicUsize::new(0);
    fn slow_or_not(host: &str, _: u64, _: i32) -> Found {
        let open = OPEN.fetch_add(1, Ordering::SeqCst) + 1;
        MOST.fetch_max(open, Ordering::SeqCst);
        let millis = if host == "slow" { 400 } else { 1 };
        std::thread::sleep(Duration::from_millis(millis));
        OPEN.fetch_sub(1, Ordering::SeqCst);
        Ok(host.parse().into_iter().collect())
    }
    fn all(lookups: &mut Lookups) -> Vec<Answer> {
        let mut answers = Vec::new();
        while !lookups.is_empty() {
            answers.extend(lookups.answered());
            std::thread::sleep(Duration::from_millis(1));
        }
        answers
    }

    #[test]
    fn a_slow_name_holds_one_of_a_few_threads() {
        let mut lookups = Lookups::with(slow_or_not);
        lookups.ask("first", "slow", 4, 0).unwrap();
        for index in 0..200 {
            lookups.ask(&index.to_string(), "10.0.0.1", 4, 0).unwrap();
        }
        let answers = all(&mut lookups);
        assert_eq!(answers.len(), 201);
        assert_eq!(answers[200], ("first".into(), Ok(vec![])));
        let address = "10.0.0.1".parse::<IpAddr>().unwrap();
        assert_eq!(answers[0].1, Ok(vec![address]));
        assert!(MOST.load(Ordering::SeqCst) <= WORKERS);
        // The threads have ended; a later name gets one again.
        lookups.ask("later", "10.0.0.2", 4, 0).unwrap();
        assert_eq!(all(&mut lookups).len(), 1);
    }

    #[test]
    #[cfg(unix)]
    fn the_loopback_address_has_a_name() {
        let (host, service) = names_of(([127, 0, 0, 1], 22).into()).unwrap();
        assert!(!host.is_empty() && !service.is_empty());
        // reserved for documentation
        assert!(names_of(([192, 0, 2, 1], 22).into()).is_err());
    }

    #[test]
    fn an_address_answers_for_its_own_family_only() {
        let address: IpAddr = "127.0.0.1".parse().unwrap();
        assert_eq!(resolve("127.0.0.1", 4, 0), Ok(vec![address]));
        assert_eq!(resolve("127.0.0.1", 0, 0), Ok(vec![address]));
        assert!(resolve("127.0.0.1", 6, 0).is_err());
        assert_eq!(resolve("not a name", 0, 0).unwrap_err().1, "ENOTFOUND");
    }
}
