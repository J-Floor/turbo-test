//! Host names that the system's resolver looks up for node:dgram, away from the event loop.
use std::collections::VecDeque;
use std::io::Result;
use std::net::{IpAddr, ToSocketAddrs};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// The size of libuv's thread pool. The names wait in one line, so a name that takes seconds
/// holds one thread and the others go on; libuv gives name lookups half of its pool.
const WORKERS: usize = 4;

type Resolve = fn(&str, u64) -> Vec<IpAddr>;
/// The caller's id of a lookup, and the addresses of the family it asked for (0 for any).
pub(crate) type Answer = (String, Vec<IpAddr>);

struct Job {
    id: String,
    host: String,
    family: u64,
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

fn resolve(host: &str, family: u64) -> Vec<IpAddr> {
    let found = (host, 0).to_socket_addrs().into_iter().flatten();
    let wanted = |ip: &IpAddr| family == 0 || ip.is_ipv4() == (family == 4);
    found.map(|address| address.ip()).filter(wanted).collect()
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
    pub(crate) fn ask(&mut self, id: &str, host: &str, family: u64) -> Result<()> {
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
                let _ = sender.send((job.id, resolve(&job.host, job.family)));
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
    fn slow_or_not(host: &str, _: u64) -> Vec<IpAddr> {
        let open = OPEN.fetch_add(1, Ordering::SeqCst) + 1;
        MOST.fetch_max(open, Ordering::SeqCst);
        let millis = if host == "slow" { 400 } else { 1 };
        std::thread::sleep(Duration::from_millis(millis));
        OPEN.fetch_sub(1, Ordering::SeqCst);
        host.parse().into_iter().collect()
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
        lookups.ask("first", "slow", 4).unwrap();
        for index in 0..200 {
            lookups.ask(&index.to_string(), "10.0.0.1", 4).unwrap();
        }
        let answers = all(&mut lookups);
        assert_eq!(answers.len(), 201);
        assert_eq!(answers[200], ("first".into(), vec![]));
        assert_eq!(answers[0].1, ["10.0.0.1".parse::<IpAddr>().unwrap()]);
        assert!(MOST.load(Ordering::SeqCst) <= WORKERS);
        // The threads have ended; a later name gets one again.
        lookups.ask("later", "10.0.0.2", 4).unwrap();
        assert_eq!(all(&mut lookups).len(), 1);
    }

    #[test]
    fn an_address_answers_for_its_own_family_only() {
        let address: IpAddr = "127.0.0.1".parse().unwrap();
        assert_eq!(resolve("127.0.0.1", 4), [address]);
        assert_eq!(resolve("127.0.0.1", 0), [address]);
        assert!(resolve("127.0.0.1", 6).is_empty());
    }
}
