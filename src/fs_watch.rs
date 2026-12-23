//! Context-owned OS filesystem watchers used by the Node fs.watch shim.
use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use notify::{Event, EventKind, RecursiveMode, Watcher};
use serde_json::{json, Value};

/// What one watcher looks at.
struct Target {
    path: PathBuf,
    directory: bool,
    recursive: bool,
}

/// A watcher as the thread that receives the events sees it.
struct WatchSub {
    target: Arc<Target>,
    /// Takes no memory before the first event: a file watcher opens thousands of these at once.
    queue: VecDeque<notify::Result<Event>>,
}

#[derive(Default)]
struct Router {
    subs: HashMap<u64, WatchSub>,
    /// The watchers with something in their queue, in the order they were opened.
    ready: BTreeSet<u64>,
}

#[derive(Default)]
struct Table {
    next: u64,
    watcher: Option<notify::RecommendedWatcher>,
    router: Arc<Mutex<Router>>,
    /// Per-path refcounts: `(non_recursive_count, recursive_count)`.
    watched: HashMap<PathBuf, (usize, usize)>,
    handles: HashMap<u64, Arc<Target>>,
}

thread_local! { static TABLE: RefCell<Table> = RefCell::new(Table::default()); }

pub fn has_pending_io() -> bool {
    TABLE.with(|table| !table.borrow().handles.is_empty())
}

/// Whether an event waits for the guest.
pub fn has_events() -> bool {
    TABLE.with(|table| !locked(&table.borrow().router).ready.is_empty())
}

pub fn reset() {
    TABLE.with(|table| {
        let mut table = table.borrow_mut();
        table.handles.clear();
        table.watched.clear();
        *locked(&table.router) = Router::default();
        table.watcher = None;
    });
}

fn locked(router: &Mutex<Router>) -> MutexGuard<'_, Router> {
    router.lock().unwrap_or_else(PoisonError::into_inner)
}

fn target_matches(target: &Target, path: &Path) -> bool {
    if !target.directory {
        return path == target.path;
    }
    if target.recursive {
        path.starts_with(&target.path)
    } else {
        path == target.path || path.parent() == Some(target.path.as_path())
    }
}

/// The part of `event` that `target` hears of: an event without a path is for every watcher.
fn part_for(target: &Target, event: &notify::Result<Event>) -> Option<notify::Result<Event>> {
    let event = match event {
        Ok(event) => event,
        Err(error) => return Some(Err(notify::Error::generic(&error.to_string()))),
    };
    if event.paths.is_empty() {
        return Some(Ok(event.clone()));
    }
    let matches = |path: &&PathBuf| target_matches(target, path);
    let paths: Vec<PathBuf> = event.paths.iter().filter(matches).cloned().collect();
    (!paths.is_empty()).then(|| {
        let mut part = event.clone();
        part.paths = paths;
        Ok(part)
    })
}

/// Queues an event for the watchers it is for. True when there was one: only then does the loop have
/// something to look at.
fn route_event(router: &Mutex<Router>, event: notify::Result<Event>) -> bool {
    // Node watches no reads: they take no place in the queue
    if matches!(&event, Ok(event) if matches!(event.kind, EventKind::Access(_))) {
        return false;
    }
    let mut guard = locked(router);
    let Router { subs, ready } = &mut *guard;
    let mut queued = false;
    for (id, sub) in subs {
        if let Some(part) = part_for(&sub.target, &event) {
            publish(&mut sub.queue, part);
            ready.insert(*id);
            queued = true;
        }
    }
    queued
}

fn open(args: &Value) -> Result<Value, String> {
    let requested = PathBuf::from(args["path"].as_str().ok_or("Missing watch path")?);
    let path = crate::canon::canonicalize(&requested).map_err(|error| error.to_string())?;
    let directory = path.is_dir();
    let recursive = args["recursive"].as_bool().unwrap_or(false);
    TABLE.with(|table| {
        let mut table = table.borrow_mut();
        if table.watcher.is_none() {
            let router = Arc::clone(&table.router);
            let waker = crate::io_wait::waker();
            let watcher = notify::recommended_watcher(move |event| {
                if route_event(&router, event) {
                    waker.wake();
                }
            })
            .map_err(|error| error.to_string())?;
            table.watcher = Some(watcher);
        }
        let counts = table.watched.get(&path).copied().unwrap_or((0, 0));
        let needs_watch = if recursive {
            counts.1 == 0
        } else {
            counts.0 == 0 && counts.1 == 0
        };
        if needs_watch {
            let mode = if recursive {
                RecursiveMode::Recursive
            } else {
                RecursiveMode::NonRecursive
            };
            if let Some(watcher) = table.watcher.as_mut() {
                watcher
                    .watch(&path, mode)
                    .map_err(|error| error.to_string())?;
            }
        }
        let entry = table.watched.entry(path.clone()).or_insert((0, 0));
        if recursive {
            entry.1 += 1;
        } else {
            entry.0 += 1;
        }
        table.next += 1;
        let id = table.next;
        let target = Arc::new(Target {
            path,
            directory,
            recursive,
        });
        let sub = WatchSub {
            target: Arc::clone(&target),
            queue: VecDeque::new(),
        };
        locked(&table.router).subs.insert(id, sub);
        table.handles.insert(id, target);
        Ok(json!(id))
    })
}

fn close_id(id: u64) {
    TABLE.with(|table| {
        let mut table = table.borrow_mut();
        let Some(handle) = table.handles.remove(&id) else {
            return;
        };
        {
            let mut router = locked(&table.router);
            router.subs.remove(&id);
            router.ready.remove(&id);
        }
        if let Some(counts) = table.watched.get_mut(&handle.path) {
            if handle.recursive {
                counts.1 = counts.1.saturating_sub(1);
            } else {
                counts.0 = counts.0.saturating_sub(1);
            }
            let (non_rec, rec) = *counts;
            if non_rec == 0 && rec == 0 {
                table.watched.remove(&handle.path);
                if let Some(watcher) = table.watcher.as_mut() {
                    let _ = watcher.unwatch(&handle.path);
                }
            } else if handle.recursive && rec == 0 && non_rec > 0 {
                if let Some(watcher) = table.watcher.as_mut() {
                    let _ = watcher.unwatch(&handle.path);
                    let _ = watcher.watch(&handle.path, RecursiveMode::NonRecursive);
                }
            }
        }
        if table.handles.is_empty() {
            table.watched.clear();
            table.watcher = None;
        }
    });
}

/// The events that wait for the guest: as many as inotify queues.
const QUEUE: usize = 16384;

/// An event beyond the queue is dropped, as the kernel and libuv drop it, without a word.
fn publish(queue: &mut VecDeque<notify::Result<Event>>, event: notify::Result<Event>) {
    if queue.len() < QUEUE {
        queue.push_back(event);
    }
}

fn filename(handle: &Target, path: &Path) -> Option<String> {
    if handle.directory {
        return path
            .strip_prefix(&handle.path)
            .ok()
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| p.to_string_lossy().into_owned());
    }
    handle
        .path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
}

fn event_kind(kind: &EventKind) -> &'static str {
    match kind {
        EventKind::Create(_)
        | EventKind::Remove(_)
        | EventKind::Modify(notify::event::ModifyKind::Name(_)) => "rename",
        _ => "change",
    }
}

fn poll(args: &Value) -> Result<Value, String> {
    let id = args["id"].as_u64().ok_or("Missing watch id")?;
    TABLE.with(|table| {
        let table = table.borrow();
        let handle = table.handles.get(&id).ok_or("Watcher is closed")?;
        let values = take_queue(&table.router, id);
        let mut out = Vec::new();
        for event in values {
            append_event(handle, event.map_err(|error| error.to_string())?, &mut out);
        }
        Ok(json!(out))
    })
}

/// What is queued goes to the guest in one turn, as libuv reads all that inotify holds.
fn take_queue(router: &Mutex<Router>, id: u64) -> VecDeque<notify::Result<Event>> {
    let mut router = locked(router);
    router.ready.remove(&id);
    let sub = router.subs.get_mut(&id);
    sub.map(|sub| std::mem::take(&mut sub.queue))
        .unwrap_or_default()
}

/// The watchers that have something for the guest.
fn ready() -> Value {
    TABLE.with(|table| json!(locked(&table.borrow().router).ready))
}

fn append_event(handle: &Target, event: Event, out: &mut Vec<Value>) {
    if event.paths.is_empty() {
        out.push(json!({"event": event_kind(&event.kind), "filename": null}));
    }
    for path in &event.paths {
        out.push(json!({"event": event_kind(&event.kind), "filename": filename(handle, path)}));
    }
}

fn operation(name: &str, args: &Value) -> Result<Value, String> {
    match name {
        "open" => open(args),
        "poll" => poll(args),
        "ready" => Ok(ready()),
        "close" => {
            let id = args["id"].as_u64().ok_or("Missing watch id")?;
            close_id(id);
            Ok(Value::Null)
        }
        _ => Err("Unknown fs.watch operation".into()),
    }
}

pub fn native_watch(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let name = args.get(0).to_rust_string_lossy(scope);
    let encoded = args.get(1).to_rust_string_lossy(scope);
    let result = serde_json::from_str(&encoded)
        .map_err(|e| e.to_string())
        .and_then(|args| operation(&name, &args));
    let value = match result {
        Ok(value) => json!({"value": value}),
        Err(message) => json!({"error": {"code":"EIO", "message": message}}),
    };
    if let Some(text) = v8::String::new(scope, &value.to_string()) {
        rv.set(text.into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(path: &str) -> notify::Result<Event> {
        let kind = EventKind::Modify(notify::event::ModifyKind::Any);
        Ok(Event::new(kind).add_path(path.into()))
    }

    /// A router with a watcher for each of `paths`, numbered from 1.
    fn router_of(paths: &[&str]) -> Mutex<Router> {
        let mut router = Router::default();
        for (id, path) in (1..).zip(paths) {
            let target = Arc::new(Target {
                path: path.into(),
                directory: false,
                recursive: false,
            });
            let queue = VecDeque::new();
            router.subs.insert(id, WatchSub { target, queue });
        }
        Mutex::new(router)
    }

    #[test]
    fn a_full_queue_drops_the_newest_event() {
        let router = router_of(&["/a"]);
        for _ in 0..QUEUE {
            route_event(&router, change("/a"));
        }
        route_event(&router, Err(notify::Error::generic("dropped")));
        let queue = take_queue(&router, 1);
        assert_eq!(queue.len(), QUEUE);
        assert!(queue.iter().all(|event| event.is_ok()));
    }

    #[test]
    fn a_poll_takes_all_that_is_queued_and_an_error_after_it() {
        let router = router_of(&["/a"]);
        for _ in 0..300 {
            route_event(&router, change("/a"));
        }
        route_event(&router, Err(notify::Error::generic("watch failed")));
        let queue = take_queue(&router, 1);
        assert_eq!(queue.len(), 301);
        assert!(queue.back().unwrap().is_err());
        assert!(take_queue(&router, 1).is_empty());
        assert!(take_queue(&router, 2).is_empty());
    }

    #[test]
    fn only_a_watcher_with_an_event_is_ready() {
        let router = router_of(&["/a", "/b", "/c"]);
        assert!(route_event(&router, change("/c")));
        assert!(route_event(&router, change("/a")));
        assert_eq!(locked(&router).ready, BTreeSet::from([1, 3]));
        take_queue(&router, 1);
        assert_eq!(locked(&router).ready, BTreeSet::from([3]));
    }

    #[test]
    fn a_read_or_a_file_that_nobody_watches_does_not_wake_the_loop() {
        let router = router_of(&["/a"]);
        let read = EventKind::Access(notify::event::AccessKind::Read);
        let read = Event::new(read).add_path("/a".into());
        assert!(!route_event(&router, Ok(read)));
        assert!(!route_event(&router, change("/b")));
        assert!(locked(&router).ready.is_empty());
    }

    #[test]
    fn a_watcher_without_events_holds_no_queue_memory() {
        let router = router_of(&["/a", "/b"]);
        route_event(&router, change("/a"));
        assert_eq!(locked(&router).subs[&2].queue.capacity(), 0);
        take_queue(&router, 1);
        assert_eq!(locked(&router).subs[&1].queue.capacity(), 0);
    }

    #[test]
    fn maps_events_and_rejects_invalid_operations() {
        assert_eq!(
            event_kind(&EventKind::Create(notify::event::CreateKind::Any)),
            "rename"
        );
        assert_eq!(
            event_kind(&EventKind::Modify(notify::event::ModifyKind::Data(
                notify::event::DataChange::Any
            ))),
            "change"
        );
        assert!(operation("invalid", &json!({})).is_err());
        assert!(operation("poll", &json!({})).is_err());
        assert!(operation("poll", &json!({"id": u64::MAX})).is_err());
        assert!(operation("open", &json!({})).is_err());
        assert!(operation("close", &json!({})).is_err());
        assert!(operation("close", &json!({"id": u64::MAX})).is_ok());
        reset();
    }

    #[test]
    fn poll_takes_what_is_queued() {
        let id = u64::MAX - 1;
        let target = Arc::new(Target {
            path: PathBuf::from("/watched"),
            directory: true,
            recursive: false,
        });
        let sub = WatchSub {
            target: Arc::clone(&target),
            queue: VecDeque::new(),
        };
        TABLE.with(|table| {
            let mut table = table.borrow_mut();
            locked(&table.router).subs.insert(id, sub);
            table.handles.insert(id, target);
            assert!(route_event(&table.router, Ok(Event::new(EventKind::Any))));
        });
        assert!(has_pending_io() && has_events());
        let args = json!({ "id": id });
        assert_eq!(operation("ready", &json!({})).unwrap(), json!([id]));
        assert_eq!(
            poll(&args).unwrap(),
            json!([{"event":"change","filename":null}])
        );
        assert_eq!(operation("ready", &json!({})).unwrap(), json!([]));
        assert_eq!(poll(&args).unwrap(), json!([]));
        operation("close", &args).unwrap();
        assert!(!has_pending_io());
    }

    #[test]
    fn native_watch_returns_structured_errors_for_bad_input() {
        crate::runner::init_v8();
        let isolate = &mut v8::Isolate::new(crate::runner::framework_snapshot().create_params());
        v8::scope!(let scope, isolate);
        let context = v8::Context::new(scope, Default::default());
        let scope = &mut v8::ContextScope::new(scope, context);
        let callback = v8::Function::new(scope, native_watch).unwrap();
        let receiver = v8::undefined(scope);
        let operation = v8::String::new(scope, "poll").unwrap();
        let input = v8::String::new(scope, "{}").unwrap();
        let result = callback
            .call(scope, receiver.into(), &[operation.into(), input.into()])
            .unwrap();
        let value: Value = serde_json::from_str(&result.to_rust_string_lossy(scope)).unwrap();
        assert_eq!(value["error"]["code"], "EIO");
        assert_eq!(value["error"]["message"], "Missing watch id");
        assert!(value.get("value").is_none());
    }
}
