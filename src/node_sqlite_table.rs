//! What `node:sqlite` holds open on this thread, by the id that JavaScript knows it by.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

/// The first size of a table at which `sweep` looks for what JavaScript has dropped.
const SWEEP_AT: usize = 256;

/// No borrow of the entries is held while SQLite runs: it can call JavaScript, which uses the
/// table again. So entries leave the table before they are dropped.
pub struct Table<T> {
    entries: RefCell<HashMap<u32, Rc<T>>>,
    next: Cell<u32>,
    sweep_at: Cell<usize>,
}

impl<T> Default for Table<T> {
    fn default() -> Table<T> {
        Table {
            entries: RefCell::default(),
            next: Cell::new(1),
            sweep_at: Cell::new(SWEEP_AT),
        }
    }
}

impl<T> Table<T> {
    pub fn insert(&self, make: impl FnOnce(u32) -> T) -> u32 {
        let id = self.fresh_id();
        let entry = Rc::new(make(id));
        self.entries.borrow_mut().insert(id, entry);
        id
    }

    /// The next id that is not in use, so a wrapped counter never replaces a live entry.
    fn fresh_id(&self) -> u32 {
        loop {
            let id = self.next.get();
            self.next.set(id.wrapping_add(1).max(1));
            if !self.entries.borrow().contains_key(&id) {
                return id;
            }
        }
    }

    pub fn get(&self, id: u32) -> Option<Rc<T>> {
        self.entries.borrow().get(&id).cloned()
    }

    pub fn remove(&self, id: u32) -> Option<Rc<T>> {
        self.entries.borrow_mut().remove(&id)
    }

    pub fn clear(&self) {
        let dropped = self.entries.take();
        self.sweep_at.set(SWEEP_AT);
        drop(dropped);
    }

    pub fn any(&self, wanted: impl Fn(&T) -> bool) -> bool {
        self.entries.borrow().values().any(|entry| wanted(entry))
    }

    /// Drop the entries of `ids`, all of them after they have left the table.
    pub fn drop_all(&self, ids: impl IntoIterator<Item = u32>) {
        let dropped: Vec<_> = ids.into_iter().map(|id| self.remove(id)).collect();
        drop(dropped);
    }

    pub fn drop_where(&self, doomed: impl Fn(&T) -> bool) {
        let mut entries = self.entries.borrow_mut();
        let dropped: Vec<_> = entries.extract_if(|_, entry| doomed(entry)).collect();
        drop(entries);
        drop(dropped);
    }

    /// Drop the entries whose JavaScript object is gone, as Node does when it collects one. Each
    /// sweep waits until the table has doubled, so that an insert stays cheap.
    pub fn sweep(&self, is_abandoned: impl Fn(&T) -> bool) {
        let count = || self.entries.borrow().len();
        if count() < self.sweep_at.get() {
            return;
        }
        self.drop_where(is_abandoned);
        self.sweep_at.set((count() * 2).max(SWEEP_AT));
    }

    #[cfg(test)]
    pub fn set_next(&self, id: u32) {
        self.next.set(id);
    }
}
