//! Shared SQLite semantic layer (v4 Phase 3):
//! - Stable `page_id` mapping for Wiki pages
//! - Dynamic entities with aliases and strict concept / product_model / personal_instance separation
//! - Rebuildable topic views preserving user-pinned topics
//! - Typed `knowledge_edges` (6 relations) with deterministic/user/suggested origin separation
//! - Acyclic `derivations` with `WITH RECURSIVE` root-evidence deduplication
use crate::memory::service::{err, invalid, now, uid, R};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntityKind {
    Concept,
    ProductModel,
    PersonalInstance,
    Project,
    Person,
    Other,
}

impl EntityKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Concept => "concept",
            Self::ProductModel => "product_model",
            Self::PersonalInstance => "personal_instance",
            Self::Project => "project",
            Self::Person => "person",
            Self::Other => "other",
        }
    }

    fn from_str(raw: &str) -> Self {
        match raw {
            "concept" => Self::Concept,
            "product_model" => Self::ProductModel,
            "personal_instance" => Self::PersonalInstance,
            "project" => Self::Project,
            "person" => Self::Person,
            _ => Self::Other,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EntityRecord {
    pub id: String,
    pub scope_id: String,
    pub kind: EntityKind,
    pub canonical_name: String,
    pub description: String,
    pub aliases: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeRelation {
    EvidencedBy,
    LinksTo,
    RelatesTo,
    DependsOn,
    Supersedes,
    ConflictsWith,
}

impl EdgeRelation {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::EvidencedBy => "evidenced_by",
            Self::LinksTo => "links_to",
            Self::RelatesTo => "relates_to",
            Self::DependsOn => "depends_on",
            Self::Supersedes => "supersedes",
            Self::ConflictsWith => "conflicts_with",
        }
    }

    fn from_str(raw: &str) -> Self {
        match raw {
            "evidenced_by" => Self::EvidencedBy,
            "links_to" => Self::LinksTo,
            "relates_to" => Self::RelatesTo,
            "depends_on" => Self::DependsOn,
            "supersedes" => Self::Supersedes,
            _ => Self::ConflictsWith,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeOrigin {
    Deterministic,
    User,
    Suggested,
}

impl EdgeOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Deterministic => "deterministic",
            Self::User => "user",
            Self::Suggested => "suggested",
        }
    }

    fn from_str(raw: &str) -> Self {
        match raw {
            "deterministic" => Self::Deterministic,
            "user" => Self::User,
            _ => Self::Suggested,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewEdge {
    pub scope_id: String,
    pub src_kind: String,
    pub src_id: String,
    pub dst_kind: String,
    pub dst_id: String,
    pub relation: EdgeRelation,
    pub origin: EdgeOrigin,
    pub evidence_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KnowledgeEdge {
    pub id: String,
    pub scope_id: String,
    pub src_kind: String,
    pub src_id: String,
    pub dst_kind: String,
    pub dst_id: String,
    pub relation: EdgeRelation,
    pub origin: EdgeOrigin,
    pub evidence_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewDerivation {
    pub scope_id: String,
    pub artifact_kind: String,
    pub artifact_id: String,
    pub artifact_version: String,
    pub source_kind: String,
    pub source_id: String,
    pub source_version: String,
    pub method: String,
    pub role: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct RootSource {
    pub kind: String,
    pub id: String,
    pub version: String,
}

fn stable_slug(title: &str) -> String {
    let trimmed = title.trim().to_lowercase();
    let digest = format!("{:x}", Sha256::digest(trimmed.as_bytes()));
    format!("p-{}", &digest[..16])
}

/// Backfills stable `page_id` rows from existing `wiki_revisions` during v8 migration.
pub fn backfill_wiki_pages(db: &Connection) -> rusqlite::Result<usize> {
    let mut stmt = db.prepare("SELECT DISTINCT page FROM wiki_revisions ORDER BY page")?;
    let pages: Vec<String> = stmt
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut inserted = 0usize;
    for title in pages {
        let slug = stable_slug(&title);
        let id = format!("wiki:{slug}");
        inserted += db.execute(
            "INSERT OR IGNORE INTO wiki_pages(page_id,scope_id,title,slug) VALUES(?1,'personal',?2,?3)",
            params![id, title, slug],
        )?;
    }
    Ok(inserted)
}

/// Returns an existing stable `page_id` for `title` or creates a new one.
pub fn ensure_wiki_page_id(db: &Connection, title: &str) -> R<String> {
    let clean = title.trim();
    if clean.is_empty() || clean.len() > 256 {
        return Err(invalid());
    }
    if let Some(existing) = db
        .query_row(
            "SELECT page_id FROM wiki_pages WHERE scope_id='personal' AND lower(title)=lower(?1)",
            [clean],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        return Ok(existing);
    }
    let slug = stable_slug(clean);
    let page_id = format!("wiki:{slug}");
    db.execute(
        "INSERT OR IGNORE INTO wiki_pages(page_id,scope_id,title,slug,created_at,updated_at)
         VALUES(?1,'personal',?2,?3,?4,?4)",
        params![page_id, clean, slug, now()],
    )?;
    Ok(page_id)
}

/// Renames a Wiki page while preserving its stable `page_id`.
pub fn rename_wiki_page(db: &Connection, page_id: &str, new_title: &str) -> R<()> {
    let clean = new_title.trim();
    if clean.is_empty() || clean.len() > 256 {
        return Err(invalid());
    }
    let changed = db.execute(
        "UPDATE wiki_pages SET title=?1, updated_at=?2 WHERE page_id=?3",
        params![clean, now(), page_id],
    )?;
    if changed == 0 {
        return Err(err("unavailable"));
    }
    Ok(())
}

/// Upserts an entity scoped by `(scope_id, entity_kind, lower(canonical_name))`.
/// Never merges distinct `EntityKind` values (e.g., `product_model` vs `personal_instance`).
pub fn upsert_entity(
    db: &Connection,
    scope_id: &str,
    kind: EntityKind,
    canonical_name: &str,
    description: &str,
    aliases: &[&str],
) -> R<EntityRecord> {
    let name = canonical_name.trim();
    if name.is_empty() || name.len() > 256 {
        return Err(invalid());
    }
    let desc = description.trim();
    let existing: Option<String> = db
        .query_row(
            "SELECT id FROM entities
             WHERE scope_id=?1 AND entity_kind=?2 AND lower(canonical_name)=lower(?3) AND status='active'",
            params![scope_id, kind.as_str(), name],
            |r| r.get(0),
        )
        .optional()?;
    let id = match existing {
        Some(id) => {
            if !desc.is_empty() {
                db.execute(
                    "UPDATE entities SET description=?1, updated_at=?2 WHERE id=?3",
                    params![desc, now(), id],
                )?;
            }
            id
        }
        None => {
            let new_id = format!("ent_{}", uid(db)?);
            db.execute(
                "INSERT INTO entities(id,scope_id,entity_kind,canonical_name,description,status,created_at,updated_at)
                 VALUES(?1,?2,?3,?4,?5,'active',?6,?6)",
                params![new_id, scope_id, kind.as_str(), name, desc, now()],
            )?;
            new_id
        }
    };
    for alias in aliases {
        let a = alias.trim();
        if !a.is_empty() && a.len() <= 256 {
            db.execute(
                "INSERT OR IGNORE INTO entity_aliases(entity_id,alias) VALUES(?1,?2)",
                params![id, a],
            )?;
        }
    }
    load_entity(db, &id)
}

fn load_entity(db: &Connection, id: &str) -> R<EntityRecord> {
    let (scope_id, kind_raw, canonical_name, description): (String, String, String, String) = db
        .query_row(
            "SELECT scope_id, entity_kind, canonical_name, description
             FROM entities WHERE id=?1 AND status='active'",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or_else(|| err("unavailable"))?;
    let mut stmt =
        db.prepare("SELECT alias FROM entity_aliases WHERE entity_id=?1 ORDER BY alias")?;
    let aliases: Vec<String> = stmt
        .query_map([id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(EntityRecord {
        id: id.to_owned(),
        scope_id,
        kind: EntityKind::from_str(&kind_raw),
        canonical_name,
        description,
        aliases,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewMention {
    pub scope_id: String,
    pub source_kind: String,
    pub source_id: String,
    pub surface: String,
    pub entity_id: Option<String>,
    pub binding_origin: String,
}

/// Records a surface mention linking a source (`memory`, `wiki`, `material`, or `turn`)
/// to an optional resolved entity within `scope_id`.
pub fn record_mention(db: &Connection, input: &NewMention) -> R<String> {
    let surface = input.surface.trim();
    if surface.is_empty()
        || surface.len() > 256
        || input.source_id.trim().is_empty()
        || !matches!(
            input.source_kind.as_str(),
            "memory" | "wiki" | "material" | "turn"
        )
        || !matches!(
            input.binding_origin.as_str(),
            "explicit" | "user" | "inferred"
        )
    {
        return Err(invalid());
    }
    if let Some(ref eid) = input.entity_id {
        let valid: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM entities WHERE id=?1 AND scope_id=?2 AND status='active')",
            params![eid, input.scope_id],
            |r| r.get(0),
        )?;
        if !valid {
            return Err(err("unavailable"));
        }
    }
    let id = format!("mnt_{}", uid(db)?);
    db.execute(
        "INSERT INTO semantic_mentions(id,scope_id,source_kind,source_id,surface,entity_id,binding_origin,created_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![
            id,
            input.scope_id,
            input.source_kind,
            input.source_id,
            surface,
            input.entity_id,
            input.binding_origin,
            now(),
        ],
    )?;
    Ok(id)
}

/// Resolves entities matching `surface` by canonical name or alias within `scope_id`,
/// keeping distinct `EntityKind` candidates separate (no forced merging).
pub fn resolve_entities(
    db: &Connection,
    scope_id: &str,
    surface: &str,
    limit: usize,
) -> R<Vec<EntityRecord>> {
    let q = surface.trim();
    if q.is_empty() || limit == 0 {
        return Err(invalid());
    }
    let mut stmt = db.prepare(
        "SELECT DISTINCT e.id
         FROM entities e
         LEFT JOIN entity_aliases a ON a.entity_id = e.id
         WHERE e.scope_id = ?1 AND e.status = 'active'
           AND (lower(e.canonical_name) = lower(?2)
                OR lower(a.alias) = lower(?2)
                OR instr(lower(e.canonical_name), lower(?2)) > 0)
         ORDER BY (lower(e.canonical_name) = lower(?2)) DESC, e.entity_kind ASC, e.canonical_name ASC
         LIMIT ?3",
    )?;
    let ids: Vec<String> = stmt
        .query_map(params![scope_id, q, limit.min(50) as i64], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        out.push(load_entity(db, &id)?);
    }
    Ok(out)
}

/// Inserts a typed edge in `knowledge_edges`.
pub fn upsert_edge(db: &Connection, edge: &NewEdge) -> R<String> {
    if edge.src_id.trim().is_empty() || edge.dst_id.trim().is_empty() {
        return Err(invalid());
    }
    if let Some(existing) = db
        .query_row(
            "SELECT id FROM knowledge_edges
             WHERE scope_id=?1 AND src_kind=?2 AND src_id=?3
               AND dst_kind=?4 AND dst_id=?5 AND relation=?6 AND origin=?7 AND status='active'",
            params![
                edge.scope_id,
                edge.src_kind,
                edge.src_id,
                edge.dst_kind,
                edge.dst_id,
                edge.relation.as_str(),
                edge.origin.as_str(),
            ],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        return Ok(existing);
    }
    let id = format!("edge_{}", uid(db)?);
    db.execute(
        "INSERT INTO knowledge_edges(id,scope_id,src_kind,src_id,dst_kind,dst_id,relation,origin,evidence_id,status,created_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'active',?10)",
        params![
            id,
            edge.scope_id,
            edge.src_kind,
            edge.src_id,
            edge.dst_kind,
            edge.dst_id,
            edge.relation.as_str(),
            edge.origin.as_str(),
            edge.evidence_id,
            now(),
        ],
    )?;
    Ok(id)
}

/// Expands active 1-hop edges from `(src_kind, src_id)` within `scope_id`.
/// Setting `include_suggested = false` disables model-inferred relations without
/// affecting deterministic or user-confirmed links.
pub fn expand_edges_1hop(
    db: &Connection,
    scope_id: &str,
    src_kind: &str,
    src_id: &str,
    include_suggested: bool,
    limit: usize,
) -> R<Vec<KnowledgeEdge>> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let mut stmt = db.prepare(
        "SELECT id, scope_id, src_kind, src_id, dst_kind, dst_id, relation, origin, evidence_id
         FROM knowledge_edges
         WHERE scope_id = ?1 AND src_kind = ?2 AND src_id = ?3 AND status = 'active'
           AND (?4 = 1 OR origin != 'suggested')
         ORDER BY created_at DESC, id ASC
         LIMIT ?5",
    )?;
    let rows = stmt.query_map(
        params![
            scope_id,
            src_kind,
            src_id,
            i32::from(include_suggested),
            limit.min(50) as i64
        ],
        |r| {
            Ok(KnowledgeEdge {
                id: r.get(0)?,
                scope_id: r.get(1)?,
                src_kind: r.get(2)?,
                src_id: r.get(3)?,
                dst_kind: r.get(4)?,
                dst_id: r.get(5)?,
                relation: EdgeRelation::from_str(&r.get::<_, String>(6)?),
                origin: EdgeOrigin::from_str(&r.get::<_, String>(7)?),
                evidence_id: r.get(8)?,
            })
        },
    )?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Records an acyclic derivation edge (`artifact <- source`).
/// Rejects self-loops and transitive cycles using `WITH RECURSIVE`.
pub fn record_derivation(db: &Connection, input: &NewDerivation) -> R<String> {
    if input.artifact_kind == input.source_kind && input.artifact_id == input.source_id {
        return Err(err("invalidState"));
    }
    // Cycle check: would following existing derivations from `source` reach `artifact`?
    let creates_cycle: bool = db.query_row(
        "WITH RECURSIVE chain(kind, id, depth) AS (
             SELECT ?2, ?3, 0
             UNION ALL
             SELECT d.source_kind, d.source_id, c.depth + 1
             FROM derivations d
             JOIN chain c ON d.artifact_kind = c.kind AND d.artifact_id = c.id
             WHERE d.scope_id = ?1 AND d.status = 'active' AND c.depth < 32
         )
         SELECT EXISTS(SELECT 1 FROM chain WHERE kind = ?4 AND id = ?5)",
        params![
            input.scope_id,
            input.source_kind,
            input.source_id,
            input.artifact_kind,
            input.artifact_id,
        ],
        |r| r.get(0),
    )?;
    if creates_cycle {
        return Err(err("invalidState"));
    }
    let id = format!("drv_{}", uid(db)?);
    db.execute(
        "INSERT INTO derivations(
            id,scope_id,artifact_kind,artifact_id,artifact_version,
            source_kind,source_id,source_version,method,role,status,created_at
         ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,'active',?11)",
        params![
            id,
            input.scope_id,
            input.artifact_kind,
            input.artifact_id,
            input.artifact_version,
            input.source_kind,
            input.source_id,
            input.source_version,
            input.method,
            input.role,
            now(),
        ],
    )?;
    Ok(id)
}

/// Resolves deduplicated root evidence sources for an artifact by traversing
/// active `derivations` to leaf sources via `WITH RECURSIVE`, matching `artifact_version`
/// at every hop so multi-version artifacts never bleed evidence across versions.
/// Ensures `Material -> Auto Wiki -> Chat Answer` counts as strictly 1 root source.
pub fn root_evidence_sources(
    db: &Connection,
    scope_id: &str,
    artifact_kind: &str,
    artifact_id: &str,
    artifact_version: Option<&str>,
) -> R<Vec<RootSource>> {
    let mut stmt = db.prepare(
        "WITH RECURSIVE lineage(kind, id, version, depth) AS (
             SELECT source_kind, source_id, source_version, 1
             FROM derivations
             WHERE scope_id = ?1
               AND artifact_kind = ?2
               AND artifact_id = ?3
               AND (?4 IS NULL OR artifact_version = ?4)
               AND status = 'active'
             UNION ALL
             SELECT d.source_kind, d.source_id, d.source_version, l.depth + 1
             FROM derivations d
             JOIN lineage l
               ON d.artifact_kind = l.kind
              AND d.artifact_id = l.id
              AND d.artifact_version = l.version
             WHERE d.scope_id = ?1 AND d.status = 'active' AND l.depth < 32
         )
         SELECT DISTINCT l.kind, l.id, l.version
         FROM lineage l
         WHERE NOT EXISTS(
             SELECT 1 FROM derivations d
             WHERE d.scope_id = ?1
               AND d.artifact_kind = l.kind
               AND d.artifact_id = l.id
               AND d.artifact_version = l.version
               AND d.status = 'active'
         )
         ORDER BY l.kind ASC, l.id ASC, l.version ASC",
    )?;
    let rows = stmt.query_map(
        params![scope_id, artifact_kind, artifact_id, artifact_version],
        |r| {
            Ok(RootSource {
                kind: r.get(0)?,
                id: r.get(1)?,
                version: r.get(2)?,
            })
        },
    )?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Rebuilds auto-generated topic views from active memories and entities while
/// preserving user-pinned (`pinned = 1`) topics untouched.
pub fn rebuild_topics(db: &Connection, scope_id: &str) -> R<usize> {
    db.execute(
        "DELETE FROM topics WHERE scope_id = ?1 AND pinned = 0",
        [scope_id],
    )?;
    let mut created = 0usize;
    let mut stmt = db.prepare(
        "SELECT id, title FROM memories
         WHERE scope_id = ?1 AND status = 'active' AND confirmation = 'confirmed'
         ORDER BY updated_at DESC",
    )?;
    let rows: Vec<(String, String)> = stmt
        .query_map([scope_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (mem_id, title) in rows {
        let label = title.trim();
        if label.is_empty() {
            continue;
        }
        let topic_id = match db
            .query_row(
                "SELECT id FROM topics WHERE scope_id = ?1 AND lower(label) = lower(?2)",
                params![scope_id, label],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            Some(id) => id,
            None => {
                let id = format!("top_{}", uid(db)?);
                db.execute(
                    "INSERT INTO topics(id,scope_id,label,pinned,updated_at) VALUES(?1,?2,?3,0,?4)",
                    params![id, scope_id, label, now()],
                )?;
                created += 1;
                id
            }
        };
        db.execute(
            "INSERT OR IGNORE INTO topic_members(topic_id,target_kind,target_id,origin)
             VALUES(?1,'memory',?2,'auto')",
            params![topic_id, mem_id],
        )?;
    }
    Ok(created)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::service::execute;
    use crate::storage::open;
    use serde_json::json;

    #[test]
    fn stable_wiki_page_id_survives_rename() {
        let dir = tempfile::tempdir().unwrap();
        let db = open(dir.path()).unwrap();

        let id1 = ensure_wiki_page_id(&db, "Atlas Architecture").unwrap();
        assert_eq!(ensure_wiki_page_id(&db, "atlas architecture").unwrap(), id1);

        rename_wiki_page(&db, &id1, "Atlas Storage Notes").unwrap();
        assert_eq!(ensure_wiki_page_id(&db, "Atlas Storage Notes").unwrap(), id1);
    }

    #[test]
    fn separates_concept_product_model_and_personal_instance_under_shared_alias() {
        let dir = tempfile::tempdir().unwrap();
        let db = open(dir.path()).unwrap();

        let concept = upsert_entity(
            &db,
            "personal",
            EntityKind::Concept,
            "3D 打印机",
            "FDM desktop 3D printer",
            &["printer"],
        )
        .unwrap();
        let model = upsert_entity(
            &db,
            "personal",
            EntityKind::ProductModel,
            "拓竹 A1",
            "Bambu Lab A1 model",
            &["A1", "Bambu A1"],
        )
        .unwrap();
        let instance = upsert_entity(
            &db,
            "personal",
            EntityKind::PersonalInstance,
            "我书房那台 A1",
            "My study room printer",
            &["A1", "书房 A1"],
        )
        .unwrap();

        assert_ne!(concept.id, model.id);
        assert_ne!(model.id, instance.id);

        // Resolving alias "A1" returns both model and personal instance without merging.
        let found = resolve_entities(&db, "personal", "A1", 10).unwrap();
        assert_eq!(found.len(), 2);
        let kinds: Vec<EntityKind> = found.iter().map(|e| e.kind).collect();
        assert!(kinds.contains(&EntityKind::ProductModel));
        assert!(kinds.contains(&EntityKind::PersonalInstance));
    }

    #[test]
    fn deduplicates_root_evidence_and_rejects_derivation_cycles() {
        let dir = tempfile::tempdir().unwrap();
        let db = open(dir.path()).unwrap();

        // Material -> Auto Wiki -> Chat Answer (and another direct link from Material -> Chat Answer)
        record_derivation(
            &db,
            &NewDerivation {
                scope_id: "personal".into(),
                artifact_kind: "wiki".into(),
                artifact_id: "wiki:a1".into(),
                artifact_version: "1".into(),
                source_kind: "material".into(),
                source_id: "mat-manual".into(),
                source_version: "rev1".into(),
                method: "auto_wiki".into(),
                role: "primary".into(),
            },
        )
        .unwrap();
        record_derivation(
            &db,
            &NewDerivation {
                scope_id: "personal".into(),
                artifact_kind: "turn".into(),
                artifact_id: "1:2".into(),
                artifact_version: "1".into(),
                source_kind: "wiki".into(),
                source_id: "wiki:a1".into(),
                source_version: "1".into(),
                method: "chat_answer".into(),
                role: "primary".into(),
            },
        )
        .unwrap();
        record_derivation(
            &db,
            &NewDerivation {
                scope_id: "personal".into(),
                artifact_kind: "turn".into(),
                artifact_id: "1:2".into(),
                artifact_version: "1".into(),
                source_kind: "material".into(),
                source_id: "mat-manual".into(),
                source_version: "rev1".into(),
                method: "chat_answer".into(),
                role: "primary".into(),
            },
        )
        .unwrap();

        // Both paths collapse to strictly 1 root source.
        let roots = root_evidence_sources(&db, "personal", "turn", "1:2", Some("1")).unwrap();
        assert_eq!(roots.len(), 1);
        assert_eq!(roots[0].kind, "material");
        assert_eq!(roots[0].id, "mat-manual");

        // Multi-version isolation: Wiki v2 derived from mat-v2 must not leak into an answer
        // derived solely from Wiki v1.
        record_derivation(
            &db,
            &NewDerivation {
                scope_id: "personal".into(),
                artifact_kind: "wiki".into(),
                artifact_id: "wiki:a1".into(),
                artifact_version: "2".into(),
                source_kind: "material".into(),
                source_id: "mat-v2".into(),
                source_version: "rev1".into(),
                method: "auto_wiki".into(),
                role: "primary".into(),
            },
        )
        .unwrap();
        record_derivation(
            &db,
            &NewDerivation {
                scope_id: "personal".into(),
                artifact_kind: "turn".into(),
                artifact_id: "1:3".into(),
                artifact_version: "1".into(),
                source_kind: "wiki".into(),
                source_id: "wiki:a1".into(),
                source_version: "1".into(),
                method: "chat_answer".into(),
                role: "primary".into(),
            },
        )
        .unwrap();
        let v1_roots = root_evidence_sources(&db, "personal", "turn", "1:3", Some("1")).unwrap();
        assert_eq!(v1_roots.len(), 1);
        assert_eq!(v1_roots[0].id, "mat-manual");

        let v2_wiki_roots =
            root_evidence_sources(&db, "personal", "wiki", "wiki:a1", Some("2")).unwrap();
        assert_eq!(v2_wiki_roots.len(), 1);
        assert_eq!(v2_wiki_roots[0].id, "mat-v2");

        // Attempting a cycle (mat-manual <- turn 1:2) is rejected.
        let cycle = record_derivation(
            &db,
            &NewDerivation {
                scope_id: "personal".into(),
                artifact_kind: "material".into(),
                artifact_id: "mat-manual".into(),
                artifact_version: "rev1".into(),
                source_kind: "turn".into(),
                source_id: "1:2".into(),
                source_version: "1".into(),
                method: "bad_cycle".into(),
                role: "primary".into(),
            },
        );
        assert!(cycle.is_err());
    }

    #[test]
    fn suggested_edges_toggle_and_forget_cascades_same_transaction() {
        let dir = tempfile::tempdir().unwrap();
        let mut db = open(dir.path()).unwrap();

        let stored = execute(
            &mut db,
            &json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "m-edge",
                "kind": "decision",
                "title": "Atlas DB",
                "body": "Use SQLite locally"
            }),
        )
        .unwrap();
        let mem_id = stored["memory_id"].as_str().unwrap().to_owned();
        db.execute(
            "INSERT INTO materials(id,name,kind,body) VALUES('mat-e','spec.md','text',?)",
            [b"spec"],
        )
        .unwrap();

        upsert_edge(
            &db,
            &NewEdge {
                scope_id: "personal".into(),
                src_kind: "memory".into(),
                src_id: mem_id.clone(),
                dst_kind: "material".into(),
                dst_id: "mat-e".into(),
                relation: EdgeRelation::EvidencedBy,
                origin: EdgeOrigin::Deterministic,
                evidence_id: Some(mem_id.clone()),
            },
        )
        .unwrap();
        upsert_edge(
            &db,
            &NewEdge {
                scope_id: "personal".into(),
                src_kind: "memory".into(),
                src_id: mem_id.clone(),
                dst_kind: "wiki".into(),
                dst_id: "wiki:atlas".into(),
                relation: EdgeRelation::RelatesTo,
                origin: EdgeOrigin::Suggested,
                evidence_id: None,
            },
        )
        .unwrap();

        // Disabling suggested edges preserves deterministic links cleanly.
        let det_only = expand_edges_1hop(&db, "personal", "memory", &mem_id, false, 10).unwrap();
        assert_eq!(det_only.len(), 1);
        assert_eq!(det_only[0].origin, EdgeOrigin::Deterministic);

        let all = expand_edges_1hop(&db, "personal", "memory", &mem_id, true, 10).unwrap();
        assert_eq!(all.len(), 2);

        // Rebuild topics + create a pinned topic.
        db.execute(
            "INSERT INTO topics(id,scope_id,label,pinned) VALUES('top-pin','personal','Pinned Work',1)",
            [],
        )
        .unwrap();
        assert!(rebuild_topics(&db, "personal").unwrap() >= 1);
        let pinned_exists: bool = db
            .query_row("SELECT EXISTS(SELECT 1 FROM topics WHERE id='top-pin')", [], |r| r.get(0))
            .unwrap();
        assert!(pinned_exists);

        // Forgetting the memory atomically removes its edges and topic memberships.
        execute(
            &mut db,
            &json!({
                "action": "forget",
                "scope_id": "personal",
                "op_id": "forget-edge",
                "memory_id": mem_id,
                "expected_version": 1
            }),
        )
        .unwrap();
        assert!(expand_edges_1hop(&db, "personal", "memory", &mem_id, true, 10)
            .unwrap()
            .is_empty());
        let member_count: i64 = db
            .query_row(
                "SELECT count(*) FROM topic_members WHERE target_kind='memory' AND target_id=?1",
                [&mem_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(member_count, 0);
    }
}
