//! `process.env.TZ`, set while the tests run. Files run side by side in one process, where Node has
//! a process for each: the zone is that of the file's isolate, for its dates and for `Intl`.
use std::cell::Cell;
use std::ffi::CString;

thread_local! {
    /// This thread's isolate has a zone that is not the process's.
    static OWN: Cell<bool> = const { Cell::new(false) };
}

const UTC: &str = "UTC";

/// `process.env.TZ` is now `value`, or gone.
pub(crate) fn changed(scope: &mut v8::PinScope, value: Option<&str>) {
    let zone = value.map_or_else(system_zone, zone_of);
    if !OWN.get() && zone == v8::icu::get_default_time_zone() {
        return;
    }
    OWN.set(true);
    if !set(scope, &zone) {
        // what names no zone gives dates in UTC
        set(scope, UTC);
    }
}

/// A new context: an isolate that goes on to another file leaves the zone of the last one.
pub(crate) fn reset(scope: &mut v8::PinScope) {
    if OWN.replace(false) {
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
