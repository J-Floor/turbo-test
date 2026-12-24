//! `process.env.TZ`, set while the tests run. Files run side by side in one process, where Node has
//! a process for each: the zone is that of the file's isolate, for its dates and for `Intl`.
use std::cell::RefCell;
use std::ffi::CString;

thread_local! {
    /// The zone of this thread's isolate, when it is not the process's.
    static OWN: RefCell<Option<String>> = const { RefCell::new(None) };
}

const UTC: &str = "UTC";

/// `process.env.TZ` is now `value`, or gone. The environment of a worker is a copy, whose TZ does
/// nothing.
pub(crate) fn changed(scope: &mut v8::PinScope, value: Option<&str>) {
    if crate::runner::worker_thread::inside() {
        return;
    }
    let zone = value.map_or_else(system_zone, zone_of);
    let has_own = OWN.with(|own| own.borrow().is_some());
    if has_own || zone != v8::icu::get_default_time_zone() {
        enter(scope, Some(zone));
    }
}

/// The zone of this thread's file, for a worker that it starts.
pub(crate) fn own() -> Option<String> {
    OWN.with(|own| own.borrow().clone())
}

pub(crate) fn enter(scope: &mut v8::PinScope, zone: Option<String>) {
    let Some(zone) = zone else {
        return;
    };
    // what names no zone gives dates in UTC
    let known = set(scope, &zone);
    let zone = if known { zone } else { UTC.into() };
    if !known {
        set(scope, &zone);
    }
    OWN.with(|own| own.replace(Some(zone)));
}

/// A new context: an isolate that goes on to another file leaves the zone of the last one.
pub(crate) fn reset(scope: &mut v8::PinScope) {
    if !crate::runner::worker_thread::inside() && OWN.with(|own| own.take()).is_some() {
        scope.set_time_zone_override(None);
    }
}

fn set(scope: &mut v8::PinScope, zone: &str) -> bool {
    CString::new(zone).is_ok_and(|zone| scope.set_time_zone_override(Some(&zone)))
}

/// The zone of the machine, without a TZ.
fn system_zone() -> String {
    let link = std::fs::read_link("/etc/localtime").unwrap_or_default();
    match link.to_string_lossy().split_once(DATABASE) {
        Some((_, name)) => name.into(),
        None if std::env::var_os("TZ").is_none() => v8::icu::get_default_time_zone(),
        None => UTC.into(),
    }
}

const DATABASE: &str = "/zoneinfo/";

/// The name in the time zone database of what a TZ says.
fn zone_of(value: &str) -> String {
    let name = value.strip_prefix(':').unwrap_or(value);
    let name = name.split_once(DATABASE).map_or(name, |(_, name)| name);
    posix_offset(name).unwrap_or_else(|| name.into())
}

/// `UTC+3` is three hours behind UTC: POSIX counts to the west, and so do the `Etc` zones.
fn posix_offset(name: &str) -> Option<String> {
    let digits = name.find(|c: char| !c.is_ascii_alphabetic())?;
    let (letters, offset) = name.split_at(digits);
    let hours = offset.parse::<i8>().ok()?;
    match hours {
        _ if letters.len() < 3 => None,
        0 => Some(UTC.into()),
        -14..=12 => Some(format!("Etc/GMT{hours:+}")),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tz_names_a_zone_of_the_database() {
        for (value, zone) in [
            ("Asia/Tokyo", "Asia/Tokyo"),
            (":Asia/Tokyo", "Asia/Tokyo"),
            ("/usr/share/zoneinfo/Asia/Tokyo", "Asia/Tokyo"),
            ("UTC+3", "Etc/GMT+3"),
            ("UTC3", "Etc/GMT+3"),
            ("JST-9", "Etc/GMT-9"),
            ("GMT0", "UTC"),
            ("EST5EDT", "EST5EDT"),
            ("Etc/GMT-3", "Etc/GMT-3"),
            ("UTC-5:30", "UTC-5:30"),
        ] {
            assert_eq!(zone_of(value), zone, "{value}");
        }
    }
}
