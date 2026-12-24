//! Native `GET /api/investor-eye/graph` — render-ready relationship graph
//! aggregated from stored `Relationship` edges (country/company/commodity/
//! sector/market/security), with kind filters, minimum weight, per-kind caps,
//! bounded node count and focus-neighbourhood mode.

use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Query, State};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use be_db::JddsDb;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::investor_companies::country_by_iso2;
use crate::investor_countries::COUNTRIES;

#[derive(Clone)]
struct GraphState {
    db: JddsDb,
}

pub fn build_investor_graph_router(db: JddsDb) -> Router {
    Router::new()
        .route("/api/investor-eye/graph", get(get_graph))
        .with_state(GraphState { db })
}

fn now_iso() -> String {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let (days, rem) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    format!(
        "{:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        y + if m <= 2 { 1 } else { 0 },
        rem / 3_600_000,
        (rem % 3_600_000) / 60_000,
        (rem % 60_000) / 1000,
        rem % 1000
    )
}

fn class_rank(class: &str) -> i32 {
    match class {
        "OBSERVED" => 3,
        "HISTORICAL" => 2,
        "INFERRED" => 1,
        "AI-INTERPRETED" => 0,
        _ => 0,
    }
}

fn iso2_for_country_id(id: &str) -> Option<String> {
    if let Some(def) = country_by_iso2(id) {
        return Some(def.iso2.to_string());
    }
    let key = id.trim().to_lowercase();
    if key.is_empty() {
        return None;
    }
    for c in COUNTRIES {
        if c.name.to_lowercase() == key {
            return Some(c.iso2.to_string());
        }
    }
    for c in COUNTRIES {
        for alias in c.aliases {
            if alias.to_lowercase() == key {
                return Some(c.iso2.to_string());
            }
        }
    }
    None
}

#[derive(Clone)]
struct Edge {
    from_kind: String,
    from_id: String,
    from_name: String,
    to_kind: String,
    to_id: String,
    to_name: String,
    relation: String,
    relation_class: String,
    weight: f64,
}

#[derive(Clone)]
struct GraphNode {
    id: String,
    kind: String,
    name: String,
    degree: i64,
    weight: f64,
    iso2: Option<String>,
}

#[derive(Clone)]
struct GraphLink {
    source: String,
    target: String,
    relation: String,
    relation_class: String,
    weight: f64,
    relations: Vec<String>,
}

struct BuildOptions<'a> {
    max_nodes: usize,
    min_weight: f64,
    kinds: &'a [String],
    max_per_kind: HashMap<String, usize>,
    provenance: &'a str,
}

fn build_graph(edges: &[Edge], opts: &BuildOptions<'_>) -> Value {
    let kind_filter: Option<HashSet<&str>> = if opts.kinds.is_empty() {
        None
    } else {
        Some(opts.kinds.iter().map(String::as_str).collect())
    };
    let mut nodes: HashMap<String, GraphNode> = HashMap::new();
    let mut link_order: Vec<String> = Vec::new();
    let mut links: HashMap<String, GraphLink> = HashMap::new();
    let mut edge_count: usize = 0;

    for edge in edges {
        if !edge.weight.is_finite() || edge.weight < opts.min_weight {
            continue;
        }
        if let Some(filter) = &kind_filter {
            if !filter.contains(edge.from_kind.as_str()) || !filter.contains(edge.to_kind.as_str()) {
                continue;
            }
        }
        let from_key = format!("{}:{}", edge.from_kind, edge.from_id);
        let to_key = format!("{}:{}", edge.to_kind, edge.to_id);
        if from_key == to_key {
            continue;
        }
        if !nodes.contains_key(&from_key) {
            let iso2 = if edge.from_kind == "country" {
                iso2_for_country_id(&edge.from_id)
            } else {
                None
            };
            nodes.insert(
                from_key.clone(),
                GraphNode {
                    id: from_key.clone(),
                    kind: edge.from_kind.clone(),
                    name: edge.from_name.clone(),
                    degree: 0,
                    weight: 0.0,
                    iso2,
                },
            );
        }
        if !nodes.contains_key(&to_key) {
            let iso2 = if edge.to_kind == "country" {
                iso2_for_country_id(&edge.to_id)
            } else {
                None
            };
            nodes.insert(
                to_key.clone(),
                GraphNode {
                    id: to_key.clone(),
                    kind: edge.to_kind.clone(),
                    name: edge.to_name.clone(),
                    degree: 0,
                    weight: 0.0,
                    iso2,
                },
            );
        }
        if let Some(node) = nodes.get_mut(&from_key) {
            node.degree += 1;
            node.weight += edge.weight;
        }
        if let Some(node) = nodes.get_mut(&to_key) {
            node.degree += 1;
            node.weight += edge.weight;
        }
        edge_count += 1;

        let mut pair = [from_key.as_str(), to_key.as_str()];
        pair.sort();
        let pair_key = format!("{}~{}", pair[0], pair[1]);
        if let Some(existing) = links.get_mut(&pair_key) {
            existing.weight += edge.weight;
            if !existing.relations.contains(&edge.relation) {
                existing.relations.push(edge.relation.clone());
            }
            if class_rank(&edge.relation_class) > class_rank(&existing.relation_class) {
                existing.relation_class = edge.relation_class.clone();
                existing.relation = edge.relation.clone();
            }
        } else {
            links.insert(
                pair_key.clone(),
                GraphLink {
                    source: from_key.clone(),
                    target: to_key.clone(),
                    relation: edge.relation.clone(),
                    relation_class: edge.relation_class.clone(),
                    weight: edge.weight,
                    relations: vec![edge.relation.clone()],
                },
            );
            link_order.push(pair_key);
        }
    }

    let mut ranked: Vec<GraphNode> = nodes.into_values().collect();
    ranked.sort_by(|a, b| {
        b.degree
            .cmp(&a.degree)
            .then(b.weight.partial_cmp(&a.weight).unwrap_or(std::cmp::Ordering::Equal))
            .then(a.name.cmp(&b.name))
    });
    let total_nodes = ranked.len();

    let eligible: Vec<GraphNode> = if opts.max_per_kind.is_empty() {
        ranked
    } else {
        let mut per_kind: HashMap<String, usize> = HashMap::new();
        ranked
            .into_iter()
            .filter(|n| {
                let Some(cap) = opts.max_per_kind.get(&n.kind) else {
                    return true;
                };
                let used = per_kind.entry(n.kind.clone()).or_insert(0);
                if *used >= *cap {
                    false
                } else {
                    *used += 1;
                    true
                }
            })
            .collect()
    };
    let truncated = eligible.len() > opts.max_nodes;
    let kept_nodes: Vec<GraphNode> = eligible.into_iter().take(opts.max_nodes).collect();
    let kept: HashSet<&str> = kept_nodes.iter().map(|n| n.id.as_str()).collect();

    let mut final_links: Vec<GraphLink> = link_order
        .iter()
        .filter_map(|key| links.get(key))
        .filter(|l| kept.contains(l.source.as_str()) && kept.contains(l.target.as_str()))
        .cloned()
        .collect();
    final_links.sort_by(|a, b| {
        b.weight
            .partial_cmp(&a.weight)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let node_values: Vec<Value> = kept_nodes
        .iter()
        .map(|n| {
            let mut map = Map::new();
            map.insert("id".into(), json!(n.id));
            map.insert("kind".into(), json!(n.kind));
            map.insert("name".into(), json!(n.name));
            map.insert("degree".into(), json!(n.degree));
            map.insert("weight".into(), json!(n.weight));
            if let Some(iso2) = &n.iso2 {
                map.insert("iso2".into(), json!(iso2));
            }
            Value::Object(map)
        })
        .collect();
    let link_values: Vec<Value> = final_links
        .iter()
        .map(|l| {
            json!({
                "source": l.source,
                "target": l.target,
                "relation": l.relation,
                "relationClass": l.relation_class,
                "weight": l.weight,
                "relations": l.relations,
            })
        })
        .collect();
    json!({
        "nodes": node_values,
        "links": link_values,
        "totals": {
            "edges": edge_count,
            "nodes": total_nodes,
            "truncated": truncated,
        },
        "generatedAt": now_iso(),
        "provenance": opts.provenance,
    })
}

async fn query_edges(pool: &sqlx::SqlitePool, min_weight: f64, limit: i64) -> Result<Vec<Edge>, sqlx::Error> {
    let rows = sqlx::query(
        r#"SELECT fromKind, fromId, fromName, toKind, toId, toName, relation, relationClass, weight
           FROM Relationship
           WHERE weight >= ?1
           ORDER BY weight DESC
           LIMIT ?2"#,
    )
    .bind(min_weight)
    .bind(limit)
    .fetch_all(pool)
    .await?;
    Ok(rows
        .iter()
        .map(|row| Edge {
            from_kind: row.get("fromKind"),
            from_id: row.get("fromId"),
            from_name: row.get("fromName"),
            to_kind: row.get("toKind"),
            to_id: row.get("toId"),
            to_name: row.get("toName"),
            relation: row.get("relation"),
            relation_class: row.get("relationClass"),
            weight: row.get::<f64, _>("weight"),
        })
        .collect())
}

fn default_graph(provenance: &str) -> Value {
    json!({
        "nodes": [],
        "links": [],
        "totals": {"edges": 0, "nodes": 0, "truncated": false},
        "generatedAt": now_iso(),
        "provenance": provenance,
    })
}

async fn get_graph(
    State(state): State<GraphState>,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    let kinds: Vec<String> = params
        .get("kinds")
        .map(|raw| {
            raw.split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let min_weight = params
        .get("minWeight")
        .and_then(|raw| raw.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite())
        .map(|n| n.max(0.0))
        .unwrap_or(0.0);
    let max_nodes = params
        .get("maxNodes")
        .and_then(|raw| raw.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite())
        .map(|n| n.clamp(5.0, 500.0) as usize)
        .unwrap_or(150);
    let focus = params
        .get("focus")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let edges = match query_edges(state.db.pool(), min_weight, 2000).await {
        Ok(edges) => edges,
        Err(_) => return Json(default_graph("UNAVAILABLE")).into_response(),
    };
    let provenance = if edges.is_empty() { "UNAVAILABLE" } else { "LIVE" };
    let mut caps: HashMap<String, usize> = HashMap::new();
    caps.insert("company".into(), 45);
    caps.insert("security".into(), 25);
    let opts = BuildOptions {
        max_nodes,
        min_weight,
        kinds: &kinds,
        max_per_kind: caps,
        provenance,
    };
    let mut graph = build_graph(&edges, &opts);

    if let Some(focus) = focus {
        let filtered: Vec<Edge> = edges
            .into_iter()
            .filter(|e| {
                format!("{}:{}", e.from_kind, e.from_id) == focus
                    || format!("{}:{}", e.to_kind, e.to_id) == focus
            })
            .collect();
        let focus_opts = BuildOptions {
            max_nodes: 80,
            min_weight,
            kinds: &kinds,
            max_per_kind: HashMap::new(),
            provenance,
        };
        let mut focused = build_graph(&filtered, &focus_opts);
        if let Some(obj) = focused.as_object_mut() {
            obj.insert("focus".into(), json!(focus));
        }
        return Json(focused).into_response();
    }

    let empty_links = graph
        .get("links")
        .and_then(Value::as_array)
        .map(|a| a.is_empty())
        .unwrap_or(true);
    if empty_links && edges.is_empty() {
        if let Some(obj) = graph.as_object_mut() {
            obj.insert(
                "note".into(),
                json!("No relationships have been derived yet. They are built from ingested events."),
            );
        }
    }
    Json(graph).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::net::TcpListener;

    fn edge(from_kind: &str, from_id: &str, relation: &str, class: &str, to_kind: &str, to_id: &str, weight: f64) -> Edge {
        Edge {
            from_kind: from_kind.into(),
            from_id: from_id.into(),
            from_name: from_id.into(),
            to_kind: to_kind.into(),
            to_id: to_id.into(),
            to_name: to_id.into(),
            relation: relation.into(),
            relation_class: class.into(),
            weight,
        }
    }

    #[test]
    fn collapses_undirected_links_and_applies_caps() {
        let edges = vec![
            edge("country", "US", "exposed_to", "OBSERVED", "commodity", "oil", 0.5),
            edge("commodity", "oil", "affected_by", "INFERRED", "country", "US", 0.25),
            edge("country", "US", "has_market", "OBSERVED", "market", "US", 0.1),
        ];
        let kinds = vec!["country".to_string(), "commodity".to_string(), "market".to_string()];
        let mut caps = HashMap::new();
        caps.insert("company".to_string(), 45usize);
        let opts = BuildOptions {
            max_nodes: 150,
            min_weight: 0.0,
            kinds: &kinds,
            max_per_kind: caps,
            provenance: "LIVE",
        };
        let graph = build_graph(&edges, &opts);
        assert_eq!(graph["totals"]["edges"], 3);
        assert_eq!(graph["totals"]["nodes"], 3);
        assert_eq!(graph["totals"]["truncated"], false);
        let links = graph["links"].as_array().unwrap();
        assert_eq!(links.len(), 2);
        let us_oil = links
            .iter()
            .find(|l| l["relations"].as_array().unwrap().len() == 2)
            .unwrap();
        assert!((us_oil["weight"].as_f64().unwrap() - 0.75).abs() < 1e-9);
        assert_eq!(us_oil["relationClass"], "OBSERVED");
        let us_node = graph["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "country:US")
            .unwrap();
        assert_eq!(us_node["iso2"], "US");
        assert_eq!(us_node["degree"], 3);

        let tight = BuildOptions {
            max_nodes: 1,
            min_weight: 0.0,
            kinds: &kinds,
            max_per_kind: HashMap::new(),
            provenance: "LIVE",
        };
        let small = build_graph(
            &[edges[0].clone(), edges[2].clone()],
            &BuildOptions {
                max_per_kind: {
                    let mut c = HashMap::new();
                    c.insert("market".to_string(), 0usize);
                    c
                },
                ..tight
            },
        );
        assert_eq!(small["totals"]["truncated"], true);
        assert_eq!(small["nodes"].as_array().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn graph_route_reads_edges_and_focus() {
        let path = std::env::temp_dir().join(format!(
            "be-investor-graph-test-{}-{}.db",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let db = JddsDb::open(&path, true).await.unwrap();
        sqlx::query(
            "CREATE TABLE Relationship (id TEXT PRIMARY KEY, edgeKey TEXT, fromKind TEXT, fromId TEXT, fromName TEXT, toKind TEXT, toId TEXT, toName TEXT, relation TEXT, relationClass TEXT, weight REAL, evidence TEXT, provenance TEXT, lastSeen TEXT, createdAt TEXT, updatedAt TEXT)",
        )
        .execute(db.pool())
        .await
        .unwrap();
        for (id, key, fk, fi, fnm, tk, ti, tnm, rel, class, w) in [
            ("r1", "k1", "country", "US", "United States", "commodity", "oil", "oil", "exposed_to", "OBSERVED", 0.8),
            ("r2", "k2", "country", "IR", "Iran", "commodity", "oil", "oil", "exposed_to", "OBSERVED", 0.6),
            ("r3", "k3", "company", "XOM", "Exxon", "country", "US", "United States", "part_of", "INFERRED", 0.2),
        ] {
            sqlx::query(
                "INSERT INTO Relationship (id, edgeKey, fromKind, fromId, fromName, toKind, toId, toName, relation, relationClass, weight, evidence, provenance, lastSeen, createdAt, updatedAt) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,'[]','LIVE','t','t','t')",
            )
            .bind(id)
            .bind(key)
            .bind(fk)
            .bind(fi)
            .bind(fnm)
            .bind(tk)
            .bind(ti)
            .bind(tnm)
            .bind(rel)
            .bind(class)
            .bind(w)
            .execute(db.pool())
            .await
            .unwrap();
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_investor_graph_router(db.clone());
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        let base = format!("http://{addr}");
        let client = crate::safe_http::shared_client();

        let body: Value = client
            .get(format!("{base}/api/investor-eye/graph?minWeight=0.3&maxNodes=50"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(body["provenance"], "LIVE");
        assert_eq!(body["totals"]["edges"], 2);
        assert_eq!(body["totals"]["nodes"], 3);
        let us = body["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["id"] == "country:US")
            .unwrap();
        assert_eq!(us["iso2"], "US");

        let focused: Value = client
            .get(format!("{base}/api/investor-eye/graph?focus=commodity:oil&minWeight=0.3"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(focused["focus"], "commodity:oil");
        assert_eq!(focused["nodes"].as_array().unwrap().len(), 3);
        assert_eq!(focused["links"].as_array().unwrap().len(), 2);

        let empty: Value = client
            .get(format!("{base}/api/investor-eye/graph?minWeight=5"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(empty["provenance"], "UNAVAILABLE");
        assert_eq!(
            empty["note"],
            "No relationships have been derived yet. They are built from ingested events."
        );

        db.pool().close().await;
        drop(db);
        let _ = std::fs::remove_file(&path);
    }
}
