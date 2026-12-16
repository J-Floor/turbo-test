//! Context-owned OS filesystem watchers used by the Node fs.watch shim.
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};

use notify::{Event, EventKind, RecursiveMode, Watcher};
use serde_json::{json, Value};

struct WatchSub {
    sender: SyncSender<notify::Result<Event>>,
    path: PathBuf,
    directory: bool,
    recursive: bool,
    overflow: Arc<AtomicBool>,
}

struct Handle {
    events: Receiver<notify::Result<Event>>,
    path: PathBuf,
    directory: bool,
    recursive: bool,
    overflow: Arc<AtomicBool>,
}

struct Table {
    next: u64,
    watcher: Option<notify::RecommendedWatcher>,
    router: Arc<Mutex<HashMap<u64, WatchSub>>>,
    /// Per-path refcounts: `(non_recursive_count, recursive_count)`.
    watched: HashMap<PathBuf, (usize, usize)>,
    handles: HashMap<u64, Handle>,
}

impl Default for Table {
    fn default() -> Self {
        Self {
            next: 0,
            watcher: None,
            router: Arc::new(Mutex::new(HashMap::new())),
            watched: HashMap::new(),
            handles: HashMap::new(),
        }
    }
}

thread_local! { static TABLE: RefCell<Table> = RefCell::new(Table::default()); }

pub fn has_pending_io() -> bool {
    TABLE.with(|table| !table.borrow().handles.is_empty())
}

pub fn reset() {
    TABLE.with(|table| {
        let mut table = table.borrow_mut();
        table.handles.clear();
        table.watched.clear();
        if let Ok(mut router) = table.router.lock() {
            router.clear();
        }
        table.watcher = None;
    });
}

fn sub_matches(sub: &WatchSub, path: &Path) -> bool {
    if !sub.directory {
        return path == sub.path;
    }
    if sub.recursive {
        path.starts_with(&sub.path)
    } else {
        path == sub.path || path.parent() == Some(sub.path.as_path())
    }
}

fn route_event(router: &Mutex<HashMap<u64, WatchSub>>, event: notify::Result<Event>) {
    let Ok(guard) = router.lock() else { return };
    match event {
        Ok(ev) => {
            for sub in guard.values() {
                if ev.paths.is_empty() {
                    publish(&sub.sender, &sub.overflow, Ok(ev.clone()));
                } else {
                    let matching: Vec<PathBuf> = ev
                        .paths
                        .iter()
                        .filter(|p| sub_matches(sub, p))
                        .cloned()
                        .collect();
                    if !matching.is_empty() {
                        let mut filtered = ev.clone();
                        filtered.paths = matching;
                        publish(&sub.sender, &sub.overflow, Ok(filtered));
                    }
                }
            }
        }
        Err(err) => {
            let msg = err.to_string();
            for sub in guard.values() {
                publish(
                    &sub.sender,
                    &sub.overflow,
                    Err(notify::Error::generic(&msg)),
                );
            }
        }
    }
}

fn open(args: &Value) -> Result<Value, String> {
    let requested = PathBuf::from(args["path"].as_str().ok_or("Missing watch path")?);
    let path = crate::canon::canonicalize(&requested).map_err(|error| error.to_string())?;
    let directory = path.is_dir();
    let recursive = args["recursive"].as_bool().unwrap_or(false);
    let (sender, events) = mpsc::sync_channel(1024);
    let overflow = Arc::new(AtomicBool::new(false));
    TABLE.with(|table| {
        let mut table = table.borrow_mut();
        if table.watcher.is_none() {
            let router = Arc::clone(&table.router);
            let watcher = notify::recommended_watcher(move |event| route_event(&router, event))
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
        if let Ok(mut router) = table.router.lock() {
            router.insert(
                id,
                WatchSub {
                    sender,
                    path: path.clone(),
                    directory,
                    recursive,
                    overflow: Arc::clone(&overflow),
                },
            );
        }
        table.handles.insert(
            id,
            Handle {
                events,
                path,
                directory,
                recursive,
                overflow,
            },
        );
        Ok(json!(id))
    })
}

fn close_id(id: u64) {
    TABLE.with(|table| {
        let mut table = table.borrow_mut();
        let Some(handle) = table.handles.remove(&id) else {
            return;
        };
        if let Ok(mut router) = table.router.lock() {
            router.remove(&id);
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

fn publish(
    sender: &SyncSender<notify::Result<Event>>,
    overflow: &AtomicBool,
    event: notify::Result<Event>,
) {
    if matches!(sender.try_send(event), Err(TrySendError::Full(_))) {
        overflow.store(true, Ordering::Relaxed);
    }
}

fn filename(handle: &Handle, path: &Path) -> Option<String> {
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
        if handle.overflow.swap(false, Ordering::Relaxed) {
            return Err("Filesystem watch event queue overflowed".into());
        }
        let values = queued_events(&handle.events);
        let mut out = Vec::new();
        for event in values {
            append_event(handle, event.map_err(|error| error.to_string())?, &mut out);
        }
        Ok(json!(out))
    })
}

fn queued_events(
    events: &Receiver<notify::Result<Event>>,
) -> impl Iterator<Item = notify::Result<Event>> + '_ {
    events.try_iter().take(256)
}

fn append_event(handle: &Handle, event: Event, out: &mut Vec<Value>) {
    if matches!(event.kind, EventKind::Access(_)) {
        return;
    }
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

    #[test]
    fn bounded_queue_reports_overflow() {
        let (sender, receiver) = mpsc::sync_channel(1);
        let overflow = AtomicBool::new(false);
        publish(&sender, &overflow, Ok(Event::new(EventKind::Any)));
        assert!(!overflow.load(Ordering::Relaxed));
        publish(&sender, &overflow, Ok(Event::new(EventKind::Any)));
        assert!(overflow.load(Ordering::Relaxed));
        assert!(receiver.try_recv().is_ok());
    }

    #[test]
    fn polling_keeps_the_batch_bounded_and_does_not_consume_later_events() {
        let (sender, events) = mpsc::sync_channel(300);
        for _ in 0..300 {
            sender.send(Ok(Event::new(EventKind::Any))).unwrap();
        }
        assert_eq!(queued_events(&events).count(), 256);
        assert_eq!(queued_events(&events).count(), 44);
        assert!(queued_events(&events).next().is_none());
        sender
            .send(Err(notify::Error::generic("watch failed")))
            .unwrap();
        assert!(queued_events(&events).last().unwrap().is_err());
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
    fn poll_reports_overflow_once_then_preserves_queued_events() {
        let (sender, events) = mpsc::sync_channel(2);
        let overflow = Arc::new(AtomicBool::new(true));
        let handle = Handle {
            events,
            path: PathBuf::from("/watched"),
            directory: true,
            recursive: false,
            overflow,
        };
        sender.send(Ok(Event::new(EventKind::Any))).unwrap();
        TABLE.with(|table| {
            table.borrow_mut().handles.insert(u64::MAX - 1, handle);
        });
        assert!(has_pending_io());
        let args = json!({"id":u64::MAX - 1});
        assert_eq!(
            poll(&args).unwrap_err(),
            "Filesystem watch event queue overflowed"
        );
        assert_eq!(
            poll(&args).unwrap(),
            json!([{"event":"change","filename":null}])
        );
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
