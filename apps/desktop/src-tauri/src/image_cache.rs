use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

struct CacheEntry {
    value: String,
    bytes: usize,
}

pub struct ImageCache {
    entries: HashMap<String, CacheEntry>,
    order: VecDeque<String>,
    bytes: usize,
    max_bytes: usize,
}

impl ImageCache {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            entries: HashMap::new(),
            order: VecDeque::new(),
            bytes: 0,
            max_bytes,
        }
    }

    pub fn get(&mut self, key: &str) -> Option<String> {
        let value = self.entries.get(key)?.value.clone();
        self.order.retain(|entry| entry != key);
        self.order.push_back(key.to_string());
        Some(value)
    }

    pub fn insert(&mut self, key: String, value: String) {
        let bytes = value.len();
        if bytes > self.max_bytes {
            return;
        }

        if let Some(previous) = self.entries.remove(&key) {
            self.bytes = self.bytes.saturating_sub(previous.bytes);
            self.order.retain(|entry| entry != &key);
        }

        while self.bytes + bytes > self.max_bytes {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(entry) = self.entries.remove(&oldest) {
                self.bytes = self.bytes.saturating_sub(entry.bytes);
            }
        }

        self.bytes += bytes;
        self.entries
            .insert(key.clone(), CacheEntry { value, bytes });
        self.order.push_back(key);
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    #[cfg(test)]
    pub fn bytes(&self) -> usize {
        self.bytes
    }
}

pub struct ImageCacheState(pub Mutex<ImageCache>);

impl Default for ImageCacheState {
    fn default() -> Self {
        Self(Mutex::new(ImageCache::new(32 * 1024 * 1024)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evicts_least_recently_used_entries() {
        let mut cache = ImageCache::new(10);
        cache.insert("a".to_string(), "123456".to_string());
        cache.insert("b".to_string(), "123456".to_string());

        assert_eq!(cache.len(), 1);
        assert_eq!(cache.get("a"), None);
        assert_eq!(cache.get("b"), Some("123456".to_string()));
    }

    #[test]
    fn recent_reads_survive_eviction() {
        let mut cache = ImageCache::new(12);
        cache.insert("a".to_string(), "123456".to_string());
        cache.insert("b".to_string(), "123456".to_string());
        assert_eq!(cache.get("a"), Some("123456".to_string()));
        cache.insert("c".to_string(), "123456".to_string());

        assert_eq!(cache.get("a"), Some("123456".to_string()));
        assert_eq!(cache.get("b"), None);
        assert_eq!(cache.get("c"), Some("123456".to_string()));
    }

    #[test]
    fn replaces_an_existing_key_without_double_counting() {
        let mut cache = ImageCache::new(10);
        cache.insert("a".to_string(), "1234".to_string());
        cache.insert("a".to_string(), "12345678".to_string());

        assert_eq!(cache.len(), 1);
        assert_eq!(cache.bytes(), 8);
        assert_eq!(cache.get("a"), Some("12345678".to_string()));
    }
}
