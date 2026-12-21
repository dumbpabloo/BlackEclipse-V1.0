//! Graph Studio node-registry metadata + run-needs summarization.
//!
//! `node_registry.json` is generated from the TS registry
//! (`src/lib/graph-studio/registry.ts`) with type/version/label/capabilities/
//! sideEffects. Mirrors `summarizeRunNeeds` in `run-authorization.ts`.

use std::collections::{BTreeSet, HashMap};
use std::sync::OnceLock;

use serde_json::Value;

#[derive(Clone, Debug)]
pub(crate) struct NodeMeta {
    pub label: String,
    pub capabilities: Vec<String>,
    pub side_effects: String,
}

fn registry() -> &'static HashMap<(String, String), NodeMeta> {
    static REG: OnceLock<HashMap<(String, String), NodeMeta>> = OnceLock::new();
    REG.get_or_init(|| {
        let defs: Vec<Value> =
            serde_json::from_str(include_str!("node_registry.json")).unwrap_or_default();
        let mut map = HashMap::new();
        for def in defs {
            let Some(ty) = def.get("type").and_then(Value::as_str) else {
                continue;
            };
            let version = def
                .get("version")
                .and_then(Value::as_str)
                .unwrap_or("1.0.0")
                .to_string();
            let label = def
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or(ty)
                .to_string();
            let capabilities = def
                .get("capabilities")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let side_effects = def
                .get("sideEffects")
                .and_then(Value::as_str)
                .unwrap_or("none")
                .to_string();
            map.insert(
                (ty.to_string(), version),
                NodeMeta {
                    label,
                    capabilities,
                    side_effects,
                },
            );
        }
        map
    })
}

fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |s: &str| -> Vec<i64> {
        s.split('.')
            .map(|p| p.parse::<i64>().unwrap_or(0))
            .collect()
    };
    let av = parse(a);
    let bv = parse(b);
    for i in 0..av.len().max(bv.len()) {
        let x = av.get(i).copied().unwrap_or(0);
        let y = bv.get(i).copied().unwrap_or(0);
        if x != y {
            return x.cmp(&y);
        }
    }
    std::cmp::Ordering::Equal
}

pub(crate) fn get_node_definition(node_type: &str, version: Option<&str>) -> Option<NodeMeta> {
    let reg = registry();
    if let Some(v) = version.filter(|s| !s.is_empty()) {
        return reg.get(&(node_type.to_string(), v.to_string())).cloned();
    }
    let mut best: Option<(String, &NodeMeta)> = None;
    for ((ty, ver), meta) in reg.iter() {
        if ty != node_type {
            continue;
        }
        match &best {
            Some((best_ver, _)) if compare_versions(&best_ver, ver) != std::cmp::Ordering::Less => {}
            _ => best = Some((ver.clone(), meta)),
        }
    }
    best.map(|(_, meta)| meta.clone())
}

#[derive(Clone, Debug, Default)]
pub(crate) struct RunNeedsSummary {
    pub required_capabilities: Vec<String>,
    pub model_nodes: Vec<String>,
    pub network_nodes: Vec<String>,
    pub write_nodes: Vec<String>,
    pub write_node_types: Vec<String>,
    pub write_scopes: Vec<String>,
    pub trading_nodes: Vec<String>,
    pub requires_model: bool,
    pub requires_network: bool,
    pub unknown_nodes: Vec<String>,
}

fn graph_nodes(ir: &Value) -> Vec<&Value> {
    ir.get("nodes")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().collect())
        .unwrap_or_default()
}

fn summarize_graph(ir: &Value, summary: &mut RunNeedsSummary, capabilities: &mut BTreeSet<String>, scopes: &mut BTreeSet<String>) {
    for node in graph_nodes(ir) {
        let node_type = node.get("type").and_then(Value::as_str).unwrap_or("");
        let node_version = node.get("version").and_then(Value::as_str);
        let Some(def) = get_node_definition(node_type, node_version) else {
            summary.unknown_nodes.push(format!(
                "{node_type}@{}",
                node_version.unwrap_or("")
            ));
            continue;
        };
        for cap in &def.capabilities {
            capabilities.insert(cap.clone());
        }
        let label = node
            .get("label")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| def.label.clone());
        match def.side_effects.as_str() {
            "model" => summary.model_nodes.push(label),
            "network" => summary.network_nodes.push(label),
            "write" => {
                summary.write_nodes.push(label);
                summary.write_node_types.push(def_type_string(node_type, &def));
                if node_type == "file.write" {
                    let raw_scope = node
                        .get("config")
                        .and_then(|c| c.get("scope"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let scope = if raw_scope.is_empty() {
                        "workspace".to_string()
                    } else {
                        raw_scope
                    };
                    scopes.insert(scope);
                }
            }
            "trading" => summary.trading_nodes.push(label),
            _ => {}
        }
    }
}

fn def_type_string(node_type: &str, _def: &NodeMeta) -> String {
    node_type.to_string()
}

pub(crate) fn summarize_run_needs(ir: &Value) -> RunNeedsSummary {
    summarize_run_needs_with(ir, &[])
}

pub(crate) fn summarize_run_needs_with(ir: &Value, subworkflows: &[Value]) -> RunNeedsSummary {
    let mut summary = RunNeedsSummary::default();
    let mut capabilities = BTreeSet::new();
    let mut scopes = BTreeSet::new();
    summarize_graph(ir, &mut summary, &mut capabilities, &mut scopes);
    for child in subworkflows {
        summarize_graph(child, &mut summary, &mut capabilities, &mut scopes);
    }
    summary.required_capabilities = capabilities.into_iter().collect();
    summary.write_scopes = scopes.into_iter().collect();
    summary.requires_model = !summary.model_nodes.is_empty();
    summary.requires_network = !summary.network_nodes.is_empty();
    summary
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn summarizes_effects_capabilities_scopes_and_unknowns() {
        let ir = json!({
            "nodes": [
                {"type": "trigger.webhook", "version": "1.0.0", "id": "t"},
                {"type": "integration.http", "version": "1.0.0", "label": "Fetch"},
                {"type": "agent.research", "version": "1.0.0"},
                {"type": "file.write", "version": "1.0.0", "config": {"scope": "exports"}},
                {"type": "video.render", "version": "1.0.0"},
                {"type": "trading.paper_order", "version": "1.0.0"},
                {"type": "nope.unknown", "version": "9.9.9"}
            ]
        });
        let s = summarize_run_needs(&ir);
        assert!(s.requires_network);
        assert!(s.requires_model);
        assert_eq!(s.network_nodes, vec!["Fetch"]);
        assert_eq!(s.model_nodes, vec!["Research agent"]);
        assert_eq!(s.write_nodes, vec!["Write file", "Video render"]);
        assert_eq!(s.write_scopes, vec!["exports"]);
        assert_eq!(s.trading_nodes, vec!["Paper order"]);
        assert_eq!(s.unknown_nodes, vec!["nope.unknown@9.9.9"]);
        assert!(s.required_capabilities.contains(&"network.egress".to_string()));
        assert!(s.required_capabilities.contains(&"file.write".to_string()));
        assert!(s.required_capabilities.contains(&"trading.paper".to_string()));
        assert_eq!(s.required_capabilities, {
            let mut v = s.required_capabilities.clone();
            v.sort();
            v
        });
    }

    #[test]
    fn defaults_file_write_scope_and_lookup_without_version() {
        let ir = json!({
            "nodes": [
                {"type": "file.write", "version": "1.0.0", "config": {}},
                {"type": "trigger.manual"}
            ]
        });
        let s = summarize_run_needs(&ir);
        assert_eq!(s.write_scopes, vec!["workspace"]);
        assert!(s.unknown_nodes.is_empty());
        assert!(get_node_definition("trigger.webhook", None).is_some());
        assert!(get_node_definition("nope", None).is_none());
    }
}
