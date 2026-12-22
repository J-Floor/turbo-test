//! `os.networkInterfaces()`: the addresses of the interfaces that are up, read as libuv reads them.
use serde_json::{json, Value};

/// `[interface, address]` pairs in the system's order, for `src/runtime.js` to group.
pub(crate) fn native_network_interfaces(
    scope: &mut v8::PinScope,
    _args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let text = Value::Array(interfaces()).to_string();
    rv.set(v8::String::new(scope, &text).unwrap().into());
}

#[cfg(not(unix))]
fn interfaces() -> Vec<Value> {
    Vec::new()
}
#[cfg(unix)]
use unix::interfaces;

#[cfg(unix)]
mod unix {
    use super::*;
    use std::collections::HashMap;
    use std::ffi::CStr;
    use std::net::IpAddr;

    /// The system's list, freed when dropped.
    struct List(*mut libc::ifaddrs);
    impl List {
        fn read() -> List {
            let mut first = std::ptr::null_mut();
            // SAFETY: the call stores the list's head, or leaves the null pointer on failure.
            unsafe { libc::getifaddrs(&mut first) };
            List(first)
        }
        /// The entries that are up and have an address.
        fn entries(&self) -> Vec<&libc::ifaddrs> {
            let up = (libc::IFF_UP | libc::IFF_RUNNING) as libc::c_uint;
            let mut entries = Vec::new();
            let mut next = self.0;
            // SAFETY: each entry is part of the list, which lives as long as `self`.
            while let Some(entry) = unsafe { next.as_ref() } {
                if entry.ifa_flags & up == up && !entry.ifa_addr.is_null() {
                    entries.push(entry);
                }
                next = entry.ifa_next;
            }
            entries
        }
    }
    impl Drop for List {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: the list came from getifaddrs, and nothing refers to it any more.
                unsafe { libc::freeifaddrs(self.0) };
            }
        }
    }

    fn name(entry: &libc::ifaddrs) -> String {
        // SAFETY: the system gives every entry a NUL-terminated name.
        let name = unsafe { CStr::from_ptr(entry.ifa_name) };
        name.to_string_lossy().into_owned()
    }
    /// The IP address and scope of a socket address; `None` for another family.
    fn ip(address: *const libc::sockaddr) -> Option<(IpAddr, u32)> {
        // SAFETY: a socket address that is not null has the type its family names.
        unsafe {
            match i32::from(address.as_ref()?.sa_family) {
                libc::AF_INET => {
                    let v4 = address.cast::<libc::sockaddr_in>().read_unaligned();
                    Some((IpAddr::from(v4.sin_addr.s_addr.to_ne_bytes()), 0))
                }
                libc::AF_INET6 => {
                    let v6 = address.cast::<libc::sockaddr_in6>().read_unaligned();
                    Some((IpAddr::from(v6.sin6_addr.s6_addr), v6.sin6_scope_id))
                }
                _ => None,
            }
        }
    }
    #[cfg(target_os = "linux")]
    fn hardware(entry: &libc::ifaddrs) -> Option<[u8; 6]> {
        // SAFETY: as in `ip`.
        unsafe {
            if i32::from((*entry.ifa_addr).sa_family) != libc::AF_PACKET {
                return None;
            }
            let link = entry.ifa_addr.cast::<libc::sockaddr_ll>().read_unaligned();
            link.sll_addr[..6].try_into().ok()
        }
    }
    #[cfg(not(target_os = "linux"))]
    fn hardware(entry: &libc::ifaddrs) -> Option<[u8; 6]> {
        // SAFETY: as in `ip`; the hardware address follows the interface's name in the data, whose
        // length the system gives.
        unsafe {
            if i32::from((*entry.ifa_addr).sa_family) != libc::AF_LINK {
                return None;
            }
            let link = entry.ifa_addr.cast::<libc::sockaddr_dl>();
            if (*link).sdl_alen < 6 {
                return Some([0; 6]);
            }
            let data = (&raw const (*link).sdl_data).cast::<u8>();
            Some(
                data.add(usize::from((*link).sdl_nlen))
                    .cast::<[u8; 6]>()
                    .read_unaligned(),
            )
        }
    }
    fn mac_text(mac: [u8; 6]) -> String {
        mac.map(|byte| format!("{byte:02x}")).join(":")
    }
    fn prefix(mask: IpAddr) -> u32 {
        match mask {
            IpAddr::V4(mask) => mask.to_bits().leading_ones(),
            IpAddr::V6(mask) => mask.to_bits().leading_ones(),
        }
    }
    fn described(entry: &libc::ifaddrs, macs: &HashMap<String, [u8; 6]>) -> Option<Value> {
        let (address, scope) = ip(entry.ifa_addr)?;
        let (netmask, _) = ip(entry.ifa_netmask)?;
        let name = name(entry);
        // An alias (eth0:1) has the hardware address of its interface.
        let device = name.split(':').next().unwrap_or(&name);
        let mut info = json!({
            "address": address.to_string(),
            "netmask": netmask.to_string(),
            "family": if address.is_ipv4() { "IPv4" } else { "IPv6" },
            "mac": mac_text(macs.get(device).copied().unwrap_or_default()),
            "internal": entry.ifa_flags & libc::IFF_LOOPBACK as libc::c_uint != 0,
            "cidr": format!("{address}/{}", prefix(netmask)),
        });
        if address.is_ipv6() {
            info["scopeid"] = json!(scope);
        }
        Some(json!([name, info]))
    }
    pub(super) fn interfaces() -> Vec<Value> {
        let list = List::read();
        let entries = list.entries();
        let macs = entries
            .iter()
            .filter_map(|entry| Some((name(entry), hardware(entry)?)))
            .collect();
        entries
            .iter()
            .filter_map(|entry| described(entry, &macs))
            .collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_loopback_interface_is_internal_and_has_its_prefix() {
            let all = interfaces();
            let loopback = all.iter().find(|pair| pair[1]["address"] == "127.0.0.1");
            let info = &loopback.expect("a loopback interface")[1];
            assert_eq!(info["cidr"], "127.0.0.1/8");
            assert_eq!(info["netmask"], "255.0.0.0");
            assert_eq!(info["internal"], true);
            assert_eq!(info["mac"], "00:00:00:00:00:00");
        }

        #[test]
        fn hardware_addresses_and_prefixes_are_written_as_node_writes_them() {
            assert_eq!(mac_text([0, 1, 0xab, 0xff, 16, 9]), "00:01:ab:ff:10:09");
            assert_eq!(prefix("255.255.240.0".parse().unwrap()), 20);
            assert_eq!(prefix("ffff:ffff:ffff:ffff::".parse().unwrap()), 64);
            assert_eq!(ip(std::ptr::null()), None);
        }
    }
}
