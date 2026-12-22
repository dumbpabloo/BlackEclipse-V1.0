//! Index registry mirroring pure helpers in `src/lib/indices.ts` from the
//! generated `index_defs.json` (extracted from `INDEX_DEFS`).

use std::collections::HashMap;
use std::sync::OnceLock;

fn defs() -> &'static Vec<serde_json::Value> {
    static DEFS: OnceLock<Vec<serde_json::Value>> = OnceLock::new();
    DEFS.get_or_init(|| {
        serde_json::from_str(include_str!("index_defs.json")).unwrap_or_default()
    })
}

fn normalize_key(raw: &str) -> String {
    raw.trim()
        .to_uppercase()
        .chars()
        .filter(|c| !(c.is_whitespace() || matches!(c, '.' | '_' | '-')))
        .collect()
}

fn by_key() -> &'static HashMap<String, usize> {
    static MAP: OnceLock<HashMap<String, usize>> = OnceLock::new();
    MAP.get_or_init(|| {
        let mut map = HashMap::new();
        for (index, def) in defs().iter().enumerate() {
            if let Some(symbol) = def.get("symbol").and_then(|v| v.as_str()) {
                let canonical = normalize_key(symbol);
                map.entry(canonical).or_insert(index);
            }
            if let Some(aliases) = def.get("aliases").and_then(|v| v.as_array()) {
                for alias in aliases.iter().filter_map(|v| v.as_str()) {
                    let key = normalize_key(alias);
                    map.entry(key.clone()).or_insert(index);
                    map.entry(format!("^{key}")).or_insert(index);
                }
            }
        }
        map
    })
}

pub(crate) fn resolve_index(symbol: &str) -> Option<&'static serde_json::Value> {
    if symbol.trim().is_empty() {
        return None;
    }
    let index = *by_key().get(&normalize_key(symbol))?;
    defs().get(index)
}

/// First Yahoo-provided index definition for a market (home-market benchmark).
pub(crate) fn first_yahoo_index_for_market(market: &str) -> Option<(String, String)> {
    let wanted = market.trim().to_uppercase();
    if wanted.is_empty() {
        return None;
    }
    for def in defs() {
        if def.get("market").and_then(|v| v.as_str()).map(|m| m.to_uppercase()) == Some(wanted.clone())
            && def.get("provider").and_then(|v| v.as_str()) == Some("yahoo")
        {
            let symbol = def.get("symbol").and_then(|v| v.as_str())?.to_string();
            let name = def.get("name").and_then(|v| v.as_str()).unwrap_or(&symbol).to_string();
            return Some((symbol, name));
        }
    }
    None
}

/// Free-text index search (name + aliases + searchOnly), best-first.
pub(crate) fn search_indices(query: &str, limit: usize) -> Vec<serde_json::Value> {
    let q = normalize_key(query);
    let q = q.trim_start_matches('^').to_string();
    if q.is_empty() {
        return Vec::new();
    }
    let mut scored: Vec<(i32, usize)> = Vec::new();
    for (index, def) in defs().iter().enumerate() {
        let mut keys: Vec<String> = Vec::new();
        if let Some(sym) = def.get("symbol").and_then(|v| v.as_str()) {
            keys.push(sym.to_string());
        }
        for field in ["aliases", "searchOnly"] {
            if let Some(arr) = def.get(field).and_then(|v| v.as_array()) {
                for item in arr.iter().filter_map(|v| v.as_str()) {
                    keys.push(item.to_string());
                }
            }
        }
        let mut score = 0i32;
        for key in keys {
            let norm = normalize_key(&key);
            let norm = norm.trim_start_matches('^');
            if norm == q {
                score = score.max(100);
            } else if norm.starts_with(&q) {
                score = score.max(60);
            } else if norm.contains(&q) {
                score = score.max(30);
            }
        }
        if let Some(name) = def.get("name").and_then(|v| v.as_str()) {
            let norm = normalize_key(name);
            if norm.contains(&q) {
                score = score.max(40);
            }
        }
        if score > 0 {
            scored.push((score, index));
        }
    }
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored.truncate(limit);
    scored
        .into_iter()
        .filter_map(|(_, idx)| defs().get(idx).cloned())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_index_symbols_aliases_and_ignores_search_only_collisions() {
        let defs = defs();
        assert_eq!(defs.len(), 33);
        assert_eq!(resolve_index("SPX").unwrap()["symbol"], "^GSPC");
        assert_eq!(resolve_index("^spx").unwrap()["symbol"], "^GSPC");
        assert_eq!(resolve_index("GSPC").unwrap()["symbol"], "^GSPC");
        assert_eq!(resolve_index("^GSPC").unwrap()["symbol"], "^GSPC");
        assert_eq!(resolve_index("KSE100").unwrap()["provider"], "psx");
        // Collision-prone searchOnly aliases are not implicitly resolved.
        assert!(resolve_index("DAX").is_none());
        assert_eq!(resolve_index("^GDAXI").unwrap()["market"], "DE");
        assert!(resolve_index("not-an-index").is_none());
        assert!(resolve_index("").is_none());
    }

    #[test]
    fn searches_indices_by_name_and_search_only_aliases() {
        let dax = search_indices("DAX", 6);
        assert_eq!(dax[0]["symbol"], "^GDAXI");
        let nasdaq = search_indices("Nasdaq", 6);
        assert!(nasdaq.iter().any(|d| d["symbol"] == "^IXIC"));
        let shanghai = search_indices("000001", 6);
        assert!(shanghai.iter().any(|d| d["symbol"] == "000001.SS"));
        assert!(search_indices("", 6).is_empty());
        assert!(search_indices("zzzznotanindex", 6).is_empty());
    }
}
