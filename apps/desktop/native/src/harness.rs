//! Keep the selected model bound to one immutable request, with cancellation and timeout.
use crate::{
    providers::{self, Profile},
    storage::Storage,
};
use agent_core::{
    context as agent,
    context::{
        gate::{
            ContentOrigin, GateDecision, ModelCallKind, OutboundModelRequest, ScreenOutcome,
            SourceRef, ToolCallRequest,
        },
        Reference, Turn,
    },
    memory::evidence::EvidenceKind,
    memory::service::outbound,
};
use agent_runtime::{
    error::RuntimeError,
    middleware::RunContext,
    provider::{DeltaSink, FinishReason, ModelProvider, ModelResponse},
    retrieval::{RetrievalBudget, RetrievalOp, RetrievalSession, StopReason},
    runner::AgentRuntime,
    security::SecurityGate,
    BoxFuture,
};
use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;
type Result<T> = std::result::Result<T, &'static str>;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio_util::sync::CancellationToken;

const PREVIEW_TTL: Duration = Duration::from_secs(300);
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct RetrievalSummary {
    pub found: usize,
    pub read: usize,
    pub added_references: usize,
    pub stop_reason: StopReason,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SentRef {
    Memory {
        id: String,
        #[serde(rename = "scopeId")]
        scope_id: String,
        category: String,
        version: i64,
    },
    Trip {
        id: String,
        #[serde(rename = "scopeId")]
        scope_id: String,
        version: i64,
    },
    Wiki {
        title: String,
        version: Option<u64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        sources: Option<Vec<String>>,
    },
}

#[derive(Serialize, Clone)]
pub struct Preview {
    id: String,
    destination: String,
    request: Value,
    local: bool,
    extraction: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    sent: Option<Vec<SentRef>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retrieval: Option<RetrievalSummary>,
}
struct Prepared {
    guard: Option<outbound::Guard>,
    extraction: Option<crate::memory_extract::Receipt>,
    chat: i64,
    scope_id: String,
    active_sources: Vec<SourceRef>,
    expires: std::time::Instant,
    profile: Profile,
    preview: Preview,
}
#[derive(Default)]
pub struct Harness {
    pending: Arc<Mutex<Option<Prepared>>>,
    running: Mutex<Option<(String, CancellationToken)>>,
}

struct DesktopSecurityGate {
    db: Arc<Mutex<Connection>>,
    guard: outbound::Guard,
}

impl SecurityGate for DesktopSecurityGate {
    fn authorize_model_call<'a>(
        &'a self,
        _ctx: &'a RunContext,
        _req: &'a OutboundModelRequest,
    ) -> BoxFuture<'a, std::result::Result<GateDecision, RuntimeError>> {
        Box::pin(async move {
            let db = self.db.lock().unwrap_or_else(|e| e.into_inner());
            Ok(match self.guard.check(&db) {
                Ok(()) => GateDecision::Allow,
                Err(_) => GateDecision::Deny {
                    reason: "referenceError",
                },
            })
        })
    }

    fn authorize_tool<'a>(
        &'a self,
        _ctx: &'a RunContext,
        _call: &'a ToolCallRequest,
    ) -> BoxFuture<'a, std::result::Result<GateDecision, RuntimeError>> {
        Box::pin(async {
            Ok(GateDecision::Deny {
                reason: "referenceError",
            })
        })
    }

    fn screen_input<'a>(
        &'a self,
        _origin: ContentOrigin,
        _text: &'a str,
    ) -> BoxFuture<'a, std::result::Result<ScreenOutcome, RuntimeError>> {
        Box::pin(async { Ok(ScreenOutcome::Pass) })
    }
}

struct DesktopStreamingProvider {
    profile: Profile,
    destination: String,
    request: Value,
}

impl ModelProvider for DesktopStreamingProvider {
    fn complete<'a>(
        &'a self,
        req: &'a OutboundModelRequest,
        cancel: CancellationToken,
    ) -> BoxFuture<'a, std::result::Result<ModelResponse, RuntimeError>> {
        self.complete_stream(req, cancel, None)
    }

    fn complete_stream<'a>(
        &'a self,
        _req: &'a OutboundModelRequest,
        cancel: CancellationToken,
        on_delta: Option<DeltaSink>,
    ) -> BoxFuture<'a, std::result::Result<ModelResponse, RuntimeError>> {
        let profile = self.profile.clone();
        let destination = self.destination.clone();
        let request = self.request.clone();
        Box::pin(async move {
            if cancel.is_cancelled() {
                return Err(RuntimeError::Cancelled);
            }
            let text = providers::generate(profile, &destination, &request, |chunk| {
                if cancel.is_cancelled() {
                    return Err("cancelled");
                }
                if let Some(sink) = &on_delta {
                    sink(chunk).map_err(|_| "cancelled")?;
                }
                Ok(())
            })
            .await
            .map_err(|code| {
                if code == "cancelled" {
                    RuntimeError::Cancelled
                } else {
                    RuntimeError::Provider(code.to_owned())
                }
            })?;
            Ok(ModelResponse {
                text,
                tool_calls: Vec::new(),
                finish_reason: FinishReason::Stop,
            })
        })
    }
}

struct BoundTurn {
    guard: outbound::Guard,
    references: Vec<Reference>,
    active_sources: Vec<SourceRef>,
    sent: Vec<SentRef>,
    retrieval: Option<RetrievalSummary>,
}

const MAX_RETRIEVAL_TERMS: usize = 10;

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x20000..=0x2A6DF
    )
}

fn is_cjk_splitter(ch: char) -> bool {
    matches!(
        ch,
        '的' | '了' | '吗' | '呢' | '吧' | '啊' | '呀' | '哦' | '把' | '被' | '给' | '让' | '在'
            | '是' | '有' | '和' | '与' | '对' | '为' | '我' | '你' | '他' | '她' | '它' | '们'
            | '这' | '那' | '什' | '么' | '怎' | '哪' | '用' | '请' | '帮' | '问' | '说'
            | '要' | '想' | '能' | '会' | '就' | '都' | '也' | '还' | '很' | '太' | '最' | '更'
    )
}

fn is_stopword(term: &str) -> bool {
    matches!(
        term,
        "the"
            | "and"
            | "this"
            | "that"
            | "tell"
            | "what"
            | "when"
            | "where"
            | "how"
            | "why"
            | "about"
            | "with"
            | "for"
            | "have"
            | "has"
            | "had"
            | "please"
            | "does"
            | "did"
            | "are"
            | "was"
            | "were"
            | "can"
            | "could"
            | "you"
            | "your"
            | "would"
            | "from"
            | "into"
            | "want"
            | "should"
            | "need"
            | "our"
            | "their"
            | "there"
            | "which"
            | "been"
            | "being"
            | "帮我"
            | "请问"
            | "怎么"
            | "如何"
            | "什么"
            | "时候"
            | "一个"
            | "这个"
            | "那个"
            | "哪些"
            | "可以"
            | "需要"
            | "介绍"
            | "一下"
            | "关于"
            | "还有"
            | "是否"
            | "多少"
            | "告诉"
            | "详细"
            | "资料"
            | "文档"
            | "知识"
            | "根据"
            | "为什么"
            | "为何"
            | "按照"
    )
}

/// Extract searchable Latin tokens and CJK terms/bigrams from a natural-language question
/// so `evidence::lookup`'s span matcher works on conversational desktop prompts.
fn extract_retrieval_terms(query: &str) -> Vec<String> {
    use std::collections::HashSet;

    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut latin_terms: Vec<String> = Vec::new();
    let mut cjk_terms: Vec<String> = Vec::new();

    let mut latin_buf = String::new();
    let mut cjk_buf: Vec<char> = Vec::new();

    let flush_latin = |buf: &mut String, out: &mut Vec<String>, seen: &mut HashSet<String>| {
        if buf.is_empty() {
            return;
        }
        let token = std::mem::take(buf);
        let lower = token.to_lowercase();
        let keep = (lower.len() >= 3
            || (lower.len() >= 2 && token.chars().any(|c| c.is_ascii_digit())))
            && !is_stopword(&lower);
        if keep && seen.insert(lower) {
            out.push(token);
        }
    };

    let flush_cjk = |buf: &mut Vec<char>, out: &mut Vec<String>, seen: &mut HashSet<String>| {
        if buf.len() < 2 {
            buf.clear();
            return;
        }
        let chars = std::mem::take(buf);
        if chars.len() <= 4 {
            let whole: String = chars.iter().collect();
            if !is_stopword(&whole) && seen.insert(whole.clone()) {
                out.push(whole);
            }
        }
        if chars.len() > 2 {
            for pair in chars.windows(2) {
                let bigram: String = pair.iter().collect();
                if !is_stopword(&bigram) && seen.insert(bigram.clone()) {
                    out.push(bigram);
                }
            }
        }
    };

    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() {
            flush_cjk(&mut cjk_buf, &mut cjk_terms, &mut seen);
            latin_buf.push(ch);
        } else if is_cjk(ch) {
            flush_latin(&mut latin_buf, &mut latin_terms, &mut seen);
            if is_cjk_splitter(ch) {
                flush_cjk(&mut cjk_buf, &mut cjk_terms, &mut seen);
            } else {
                cjk_buf.push(ch);
            }
        } else {
            flush_latin(&mut latin_buf, &mut latin_terms, &mut seen);
            flush_cjk(&mut cjk_buf, &mut cjk_terms, &mut seen);
        }
    }
    flush_latin(&mut latin_buf, &mut latin_terms, &mut seen);
    flush_cjk(&mut cjk_buf, &mut cjk_terms, &mut seen);

    // Prefer more specific (longer / capitalized) Latin terms first, then CJK terms.
    latin_terms.sort_by(|a, b| {
        let a_cap = a.chars().next().is_some_and(|c| c.is_ascii_uppercase());
        let b_cap = b.chars().next().is_some_and(|c| c.is_ascii_uppercase());
        b_cap.cmp(&a_cap).then_with(|| b.len().cmp(&a.len()))
    });

    let mut combined = Vec::with_capacity(MAX_RETRIEVAL_TERMS);
    for t in latin_terms.into_iter().chain(cjk_terms.into_iter()) {
        if combined.len() >= MAX_RETRIEVAL_TERMS {
            break;
        }
        combined.push(t);
    }

    if combined.is_empty() && trimmed.chars().count() >= 2 {
        combined.push(trimmed.to_owned());
    }
    combined
}

fn retrieve_v4_references(
    db: &Connection,
    scope_id: &str,
    include_prefs: bool,
    query: &str,
    references: &mut Vec<Reference>,
    binding_refs: &mut Vec<Value>,
) -> RetrievalSummary {
    use std::collections::{HashMap, HashSet};

    let terms = extract_retrieval_terms(query);
    if terms.is_empty() {
        return RetrievalSummary {
            found: 0,
            read: 0,
            added_references: 0,
            stop_reason: StopReason::SimpleQuerySkipped,
        };
    }

    let budget = RetrievalBudget {
        max_reads: terms.len().max(6) + 2,
        ..RetrievalBudget::default()
    };
    let mut session = RetrievalSession::new(scope_id, budget, CancellationToken::new());
    let mut stop_reason = StopReason::SufficientEvidence;
    let mut hit_scores: HashMap<(EvidenceKind, String, String), usize> = HashMap::new();

    for term in &terms {
        let op = RetrievalOp::Search {
            query: term.clone(),
            sources: Some(vec![EvidenceKind::Memory, EvidenceKind::Wiki]),
            limit: Some(8),
        };
        match session.execute_op(db, &op) {
            Ok(agent_runtime::retrieval::OpOutcome::Hits { hits, .. }) => {
                for hit in hits {
                    let key = (
                        hit.kind,
                        hit.span.source_ref.scope_id.clone(),
                        hit.span.source_ref.native_key.clone(),
                    );
                    *hit_scores.entry(key).or_insert(0) += 1;
                }
            }
            Ok(_) => {}
            Err(StopReason::DuplicateOp | StopReason::NoProgress) => continue,
            Err(reason) => {
                stop_reason = reason;
                break;
            }
        }
    }

    // Rank hits by how many distinct query terms matched, preserving discovery order on ties.
    let mut ranked_hits: Vec<(usize, usize, &agent_core::memory::evidence::EvidenceHit)> = session
        .hits
        .iter()
        .enumerate()
        .map(|(idx, hit)| {
            let key = (
                hit.kind,
                hit.span.source_ref.scope_id.clone(),
                hit.span.source_ref.native_key.clone(),
            );
            let score = hit_scores.get(&key).copied().unwrap_or(1);
            (score, idx, hit)
        })
        .collect();
    ranked_hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    let mut seen_memories: HashSet<(String, String)> = HashSet::new();
    let mut seen_wiki_pages: HashSet<String> = HashSet::new();
    let mut wiki_excerpt_bytes: usize = 0;
    for (key, reference) in binding_refs.iter().zip(references.iter()) {
        match reference {
            Reference::Memory { .. } | Reference::Trip { .. } => {
                if let (Some(sc), Some(id)) = (
                    key.get("scope_id").and_then(Value::as_str),
                    key.get("id").and_then(Value::as_str),
                ) {
                    seen_memories.insert((sc.to_owned(), id.to_owned()));
                }
            }
            Reference::Wiki { excerpt, .. } => {
                wiki_excerpt_bytes += excerpt.len();
                if let Some(page) = key.get("page").and_then(Value::as_str) {
                    seen_wiki_pages.insert(page.trim().to_lowercase());
                }
            }
        }
    }

    let mut mem_count = references
        .iter()
        .filter(|r| matches!(r, Reference::Memory { .. }))
        .count();
    let mut wiki_count = references
        .iter()
        .filter(|r| matches!(r, Reference::Wiki { .. }))
        .count();
    let mut added = 0usize;

    for (_, _, hit) in ranked_hits {
        match hit.kind {
            EvidenceKind::Memory if mem_count < 2 => {
                let src_scope = hit.span.source_ref.scope_id.as_str();
                let mem_id = hit.span.source_ref.native_key.as_str();
                if src_scope != scope_id && !(include_prefs && src_scope == "personal") {
                    continue;
                }
                if seen_memories.contains(&(src_scope.to_owned(), mem_id.to_owned())) {
                    continue;
                }
                let Ok(record) = outbound::eligible(db, src_scope, mem_id) else {
                    continue;
                };
                if record["semantic_key"] == "trip"
                    || (src_scope != scope_id && record["kind"] != "preference")
                {
                    continue;
                }
                let Some(category) = record["kind"].as_str() else {
                    continue;
                };
                let Some(version) = record["version"].as_i64() else {
                    continue;
                };
                let Ok(excerpt) = outbound::memory_excerpt(&record) else {
                    continue;
                };
                if excerpt.trim().is_empty() || excerpt.len() > 1200 {
                    continue;
                }
                let candidate = Reference::Memory {
                    category: category.to_owned(),
                    excerpt,
                };
                if references.contains(&candidate) {
                    continue;
                }
                references.push(candidate);
                binding_refs.push(serde_json::json!({
                    "id": mem_id,
                    "scope_id": src_scope,
                    "version": version,
                }));
                seen_memories.insert((src_scope.to_owned(), mem_id.to_owned()));
                mem_count += 1;
                added += 1;
            }
            EvidenceKind::Wiki if wiki_count < 2 => {
                if scope_id != "personal" {
                    continue;
                }
                let excerpt = hit.span.excerpt.trim();
                if hit.title.trim().is_empty()
                    || hit.title.len() > 512
                    || excerpt.is_empty()
                    || wiki_excerpt_bytes + excerpt.len() > 6000
                {
                    continue;
                }
                if references
                    .iter()
                    .any(|r| matches!(r, Reference::Wiki { title, .. } if title == &hit.title))
                {
                    continue;
                }
                let page = hit.span.source_ref.native_key.clone();
                let page_dedup = page.trim().to_lowercase();
                if seen_wiki_pages.contains(&page_dedup) {
                    continue;
                }
                let (version, sources) = if let Ok(ver) = hit.span.source_ref.revision.parse::<u64>()
                {
                    (Some(ver), Vec::new())
                } else if let Some(source_id) = hit.span.source_ref.revision.strip_prefix("auto:") {
                    if source_id.is_empty() {
                        continue;
                    }
                    (None, vec![source_id.to_owned()])
                } else {
                    continue;
                };
                wiki_excerpt_bytes += excerpt.len();
                references.push(Reference::Wiki {
                    title: hit.title.clone(),
                    excerpt: excerpt.to_owned(),
                    version,
                });
                binding_refs.push(serde_json::json!({
                    "page": page,
                    "sources": sources,
                }));
                seen_wiki_pages.insert(page_dedup);
                wiki_count += 1;
                added += 1;
            }
            _ => {}
        }
    }

    RetrievalSummary {
        found: session.ledger.found.len(),
        read: session.ledger.read.len(),
        added_references: added,
        stop_reason,
    }
}

fn derive_sources_and_sent(
    binding_refs: &[Value],
    references: &[Reference],
    fallback_scope: &str,
) -> (Vec<SourceRef>, Vec<SentRef>) {
    let mut active_sources = Vec::new();
    let mut sent = Vec::new();
    for (key, reference) in binding_refs.iter().zip(references) {
        match reference {
            Reference::Memory { category, .. } => {
                let id = key["id"].as_str().unwrap_or_default().to_owned();
                let sc = key["scope_id"]
                    .as_str()
                    .unwrap_or(fallback_scope)
                    .to_owned();
                let version = key["version"].as_i64().unwrap_or(1);
                let src = SourceRef::Memory {
                    scope_id: sc.clone(),
                    id: id.clone(),
                    version,
                };
                if !active_sources.contains(&src) {
                    active_sources.push(src);
                }
                sent.push(SentRef::Memory {
                    id,
                    scope_id: sc,
                    category: category.clone(),
                    version,
                });
            }
            Reference::Trip { .. } => {
                let id = key["id"].as_str().unwrap_or_default().to_owned();
                let sc = key["scope_id"]
                    .as_str()
                    .unwrap_or(fallback_scope)
                    .to_owned();
                let version = key["version"].as_i64().unwrap_or(1);
                let src = SourceRef::Memory {
                    scope_id: sc.clone(),
                    id: id.clone(),
                    version,
                };
                if !active_sources.contains(&src) {
                    active_sources.push(src);
                }
                sent.push(SentRef::Trip {
                    id,
                    scope_id: sc,
                    version,
                });
            }
            Reference::Wiki { title, version, .. } => {
                let page = key["page"].as_str().unwrap_or(title).to_owned();
                let sources: Vec<String> = serde_json::from_value(key["sources"].clone())
                    .unwrap_or_default();
                let src = SourceRef::Wiki {
                    page,
                    version: version.and_then(|v| i64::try_from(v).ok()),
                    material_ids: sources.clone(),
                };
                if !active_sources.contains(&src) {
                    active_sources.push(src);
                }
                sent.push(SentRef::Wiki {
                    title: title.clone(),
                    version: *version,
                    sources: (!sources.is_empty()).then_some(sources),
                });
            }
        }
    }
    (active_sources, sent)
}

fn bind_turn_references(
    db: &Connection,
    bindings: &Value,
    mut references: Vec<Reference>,
    history: &mut Vec<Turn>,
    question: &str,
) -> Result<BoundTurn> {
    let scope_id = bindings["scope_id"]
        .as_str()
        .unwrap_or("personal")
        .to_owned();
    let include_prefs = bindings["preferences"] == true && scope_id != "personal";
    let auto_retrieve = bindings["auto_retrieve"].as_bool().unwrap_or(false);
    let retrieval_query = bindings["retrieval_query"]
        .as_str()
        .unwrap_or(question);
    let mut effective_bindings = bindings.clone();
    let mut binding_refs = effective_bindings
        .get("references")
        .and_then(Value::as_array)
        .cloned()
        .ok_or("referenceError")?;
    if binding_refs.len() != references.len() {
        return Err("referenceError");
    }

    let retrieval = if auto_retrieve && retrieval_query.trim().chars().count() >= 2 {
        Some(retrieve_v4_references(
            db,
            &scope_id,
            include_prefs,
            retrieval_query,
            &mut references,
            &mut binding_refs,
        ))
    } else {
        None
    };

    effective_bindings["references"] = Value::Array(binding_refs.clone());
    // Bind and validate the complete reference set (including v4-retrieved sources and revisions).
    let guard = outbound::bind(db, &effective_bindings, &references, history)
        .map_err(|_| "referenceError")?;
    let (active_sources, sent) = derive_sources_and_sent(&binding_refs, &references, &scope_id);

    Ok(BoundTurn {
        guard,
        references,
        active_sources,
        sent,
        retrieval,
    })
}

fn prepare(
    id: String,
    profile: Profile,
    history: Vec<Turn>,
    question: String,
    references: Vec<Reference>,
) -> Result<Prepared> {
    profile.validate()?;
    let plan = agent::plan(history, question, references)?;
    let request = providers::request(&profile, plan);
    let preview = Preview {
        id,
        request,
        local: profile.local(),
        extraction: false,
        destination: profile.destination(),
        sent: None,
        retrieval: None,
    };
    Ok(Prepared {
        guard: None,
        extraction: None,
        chat: 0,
        scope_id: "personal".into(),
        active_sources: Vec::new(),
        expires: std::time::Instant::now() + PREVIEW_TTL,
        profile,
        preview,
    })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn prepare_turn(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
    bindings: Value,
    state: State<'_, Harness>,
    id: String,
    profile: Profile,
    history: Vec<Turn>,
    question: String,
    references: Option<Vec<Reference>>,
    no_record: Option<bool>,
) -> Result<Preview> {
    crate::storage::require_main_window(&window, "referenceError")?;
    let references = references.unwrap_or_default();
    let mut history = history;
    let scope_id = bindings["scope_id"]
        .as_str()
        .unwrap_or("personal")
        .to_owned();
    let bound = storage.with_db(&window, "storageError", |db| {
        bind_turn_references(db, &bindings, references, &mut history, &question)
    })?;
    let running = state.running.lock().unwrap_or_else(|e| e.into_inner());
    if running.is_some() {
        return Err("busy");
    }
    let mut pending_slot = state.pending.lock().unwrap_or_else(|e| e.into_inner());
    pending_slot.take();
    let extraction = if no_record == Some(true) {
        None
    } else {
        tauri::Manager::state::<crate::memory_extract::Permissions>(&window).prepare(
            &profile,
            &id,
            bindings["scope_id"].as_str().unwrap_or_default(),
            bindings["chat"].as_i64().unwrap_or(-1),
            &question,
        )
    };
    let mut plan = prepare(id.clone(), profile, history, question, bound.references)?;
    plan.guard = Some(bound.guard);
    plan.preview.extraction = extraction.is_some();
    plan.preview.sent = Some(bound.sent);
    plan.preview.retrieval = bound.retrieval;
    plan.extraction = extraction;
    plan.chat = bindings["chat"].as_i64().unwrap_or(0);
    plan.scope_id = scope_id;
    plan.active_sources = bound.active_sources;
    let preview = plan.preview.clone();
    *pending_slot = Some(plan);
    drop(pending_slot);
    drop(running);
    let pending = Arc::downgrade(&state.pending);
    tokio::spawn(async move {
        tokio::time::sleep(PREVIEW_TTL).await;
        if let Some(pending) = pending.upgrade() {
            pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take_if(|p| p.preview.id == id);
        }
    });
    Ok(preview)
}

#[tauri::command]
pub fn cancel_turn(state: State<Harness>, id: String) {
    let mut slot = state.running.lock().unwrap_or_else(|e| e.into_inner());
    state
        .pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take_if(|p| p.preview.id == id);
    if let Some((_, cancel)) = slot.take_if(|(run, _)| *run == id) {
        cancel.cancel();
    }
}

impl Harness {
    fn take_plan(&self, id: &str) -> Result<Prepared> {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        let plan = pending.take_if(|p| p.preview.id == id).ok_or("cancelled")?;
        if std::time::Instant::now() >= plan.expires {
            return Err("timedOut");
        }
        Ok(plan)
    }
}

#[tauri::command]
pub async fn run_turn(
    window: tauri::WebviewWindow,
    storage: State<'_, Storage>,
    state: State<'_, Harness>,
    id: String,
    channel: Channel<String>,
) -> std::result::Result<String, String> {
    let cancel = CancellationToken::new();
    let (plan, db) = {
        let mut running = state.running.lock().unwrap_or_else(|e| e.into_inner());
        if running.is_some() {
            return Err("busy".into());
        }
        crate::storage::require_main_window(&window, "referenceError")?;
        let plan = state.take_plan(&id)?;
        let db = storage
            .shared_db(&window, "storageError")
            .map_err(|e| e.to_owned())?;
        {
            let conn = db.lock().map_err(|_| "storageError".to_owned())?;
            plan.guard
                .as_ref()
                .ok_or("referenceError")?
                .check(&conn)
                .map_err(|_| "referenceError".to_owned())?;
        }
        *running = Some((id.clone(), cancel.clone()));
        (plan, db)
    };
    let guard = match plan.guard {
        Some(g) => g,
        None => {
            state
                .running
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take_if(|(run, _)| *run == id);
            return Err("referenceError".into());
        }
    };
    let gate: Arc<dyn SecurityGate> = Arc::new(DesktopSecurityGate {
        db: db.clone(),
        guard,
    });
    let provider: Arc<dyn ModelProvider> = Arc::new(DesktopStreamingProvider {
        profile: plan.profile,
        destination: plan.preview.destination.clone(),
        request: plan.preview.request.clone(),
    });
    let runtime = AgentRuntime::new(gate, provider, vec![], vec![]);
    let mut ctx = RunContext {
        chat: plan.chat,
        scope_id: plan.scope_id,
        cancel: cancel.clone(),
        db,
        compactions: 0,
    };
    let outbound_req = OutboundModelRequest {
        kind: ModelCallKind::ChatTurn,
        destination: plan.preview.destination,
        is_local: plan.preview.local,
        messages: Vec::new(),
        active_sources: plan.active_sources,
    };
    let sink: DeltaSink = Arc::new(move |text| {
        channel
            .send(text)
            .map_err(|_| RuntimeError::Cancelled)
    });
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("cancelled".into()),
        _ = tokio::time::sleep(Duration::from_secs(120)) => {
            cancel.cancel();
            Err("timedOut".into())
        }
        res = runtime.run_turn_stream(&mut ctx, outbound_req, Some(sink)) => match res {
            Ok(resp) => Ok(resp.text),
            Err(RuntimeError::Cancelled) => Err("cancelled".into()),
            Err(RuntimeError::Denied(reason)) => Err(reason.to_owned()),
            Err(RuntimeError::ApprovalRequired { .. }) => Err("referenceError".into()),
            Err(RuntimeError::ContextOverflow) => Err("inputLimit".into()),
            Err(RuntimeError::Provider(msg)) => Err(msg),
            Err(RuntimeError::Storage(_)) => Err("storageError".into()),
        },
    };
    state
        .running
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take_if(|(run, _)| *run == id);
    if result.is_ok() {
        if let Some(receipt) = plan.extraction {
            tauri::Manager::state::<crate::memory_extract::Permissions>(&window).completed(receipt);
        }
    }
    result
}
#[cfg(test)]
async fn generate(plan: Prepared, emit: impl FnMut(String) -> Result<()>) -> Result<String> {
    providers::generate(
        plan.profile,
        &plan.preview.destination,
        &plan.preview.request,
        emit,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use agent_core::context::Turn;
    use crate::providers::LOCAL;
    fn local() -> Profile {
        Profile {
            provider: "ollama".into(),
            base: LOCAL.into(),
            model: "qwen2.5:7b".into(),
            session_only: false,
        }
    }
    #[test]
    fn budget_limits_history() {
        let history = (0..10)
            .map(|i| Turn {
                question: i.to_string(),
                answer: "ok".into(),
            })
            .collect();
        let plan = prepare("id".into(), local(), history, "now".into(), vec![]).unwrap();
        assert_eq!(
            plan.preview.request["messages"].as_array().unwrap().len(),
            14
        );
        assert!(prepare("id".into(), local(), vec![], "a".repeat(16001), vec![]).is_err());
    }
    #[test]
    fn configured_cloud_plan_is_scoped_and_single_use() {
        let state = Harness::default();
        for (provider, base) in [
            ("openai", "https://api.openai.com/v1"),
            ("deepseek", "https://api.deepseek.com"),
            ("custom", "https://example.com/v1"),
        ] {
            let profile = Profile {
                provider: provider.into(),
                base: base.into(),
                model: "example".into(),
                session_only: false,
            };
            let plan = prepare("cloud".into(), profile, vec![], "hello".into(), vec![]).unwrap();
            assert_eq!(plan.preview.destination, format!("{base}/chat/completions"));
            assert_eq!(plan.preview.request["messages"][0]["role"], "system");
            assert_eq!(plan.preview.request["messages"][1]["content"], "hello");
            assert_eq!(
                plan.preview.request.get("store"),
                (provider == "openai").then_some(&Value::Bool(false))
            );
            assert_eq!(plan.preview.request["stream"], true);
            assert!(plan.preview.request.get("tools").is_none());
            assert!(!plan.preview.local);
            *state.pending.lock().unwrap() = Some(plan);
            assert!(state.take_plan("other").is_err());
            assert!(state.take_plan("cloud").is_ok());
            assert!(state.take_plan("cloud").is_err());
        }
    }

    #[test]
    fn expired_preview_never_runs() {
        let state = Harness::default();
        let mut plan = prepare("old".into(), local(), vec![], "test".into(), vec![]).unwrap();
        plan.expires = std::time::Instant::now();
        *state.pending.lock().unwrap() = Some(plan);
        assert!(matches!(state.take_plan("old"), Err("timedOut")));
    }
    #[tokio::test]
    #[ignore = "requires a running local Ollama with qwen2.5:7b"]
    async fn local_stream() {
        let history = vec![Turn {
            question: "今天的代号是 73621。".into(),
            answer: "好。".into(),
        }];
        let plan = prepare(
            "test".into(),
            local(),
            history,
            "今天的代号是什么？只回复数字。".into(),
            vec![],
        )
        .unwrap();
        let mut parts = Vec::new();
        let response = tokio::time::timeout(
            Duration::from_secs(120),
            generate(plan, |part| {
                parts.push(part);
                Ok(())
            }),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(response.contains("73621"));
        assert_eq!(parts.concat(), response);
        assert!(parts.len() > 1);
    }

    #[tokio::test]
    #[ignore = "requires a running local Ollama with qwen2.5:7b"]
    async fn local_references() {
        let refs = vec![
            Reference::Memory {
                category: "decision".into(),
                excerpt: "我们决定使用项目编号 52687。".into(),
            },
            Reference::Trip {
                start: "2031-05-17".into(),
                end: "2031-05-18".into(),
                zone: "Asia/Shanghai".into(),
                note: None,
            },
            Reference::Wiki {
                title: "集合点".into(),
                excerpt: "集合点的代号是 85462。".into(),
                version: Some(1),
            },
        ];
        let plan = prepare(
            "refs".into(),
            local(),
            vec![],
            "请根据提供的行程和资料，输出行程开始日期（YYYY-MM-DD）、集合点代号和项目编号。".into(),
            refs,
        )
        .unwrap();
        let answer = tokio::time::timeout(Duration::from_secs(120), generate(plan, |_| Ok(())))
            .await
            .unwrap()
            .unwrap();
        assert!(
            answer.contains("2031-05-17") && answer.contains("85462") && answer.contains("52687"),
            "{answer}"
        );
    }

    fn setup_workspace_chat(db: &Connection, scope_id: &str, chat_id: i64) {
        db.execute(
            "INSERT OR REPLACE INTO chats(id, scope_id, draft) VALUES(?1, ?2, '')",
            rusqlite::params![chat_id, scope_id],
        )
        .unwrap();
        db.execute(
            "UPDATE workspace SET state = ?1 WHERE singleton = 1",
            [serde_json::json!({ "selected": chat_id, "nextId": chat_id + 1 }).to_string()],
        )
        .unwrap();
    }

    #[test]
    fn v4_retrieval_collects_scoped_references_and_binds_memory_guard() {
        use agent_core::memory::service::execute;
        use serde_json::json;

        let dir = tempfile::tempdir().unwrap();
        let mut db = agent_core::storage::open(dir.path()).unwrap();
        setup_workspace_chat(&db, "personal", 0);
        let stored = execute(
            &mut db,
            &json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "h-v4-personal",
                "kind": "decision",
                "title": "Atlas DB",
                "body": "Atlas uses SQLite for local storage"
            }),
        )
        .unwrap();
        let mem_id = stored["memory_id"].as_str().unwrap().to_owned();
        let proj = execute(
            &mut db,
            &json!({"action": "create_scope", "op_id": "h-v4-scope", "label": "Other"}),
        )
        .unwrap();
        let other_scope = proj["scope"]["id"].as_str().unwrap().to_owned();
        execute(
            &mut db,
            &json!({
                "action": "store",
                "scope_id": other_scope,
                "op_id": "h-v4-other",
                "kind": "decision",
                "title": "Other DB",
                "body": "Other project uses SQLite too"
            }),
        )
        .unwrap();

        let bindings = json!({
            "chat": 0,
            "scope_id": "personal",
            "preferences": false,
            "auto_retrieve": true,
            "references": []
        });
        let mut history = Vec::new();
        let bound = bind_turn_references(&db, &bindings, Vec::new(), &mut history, "SQLite")
            .unwrap();
        let summary = bound.retrieval.as_ref().unwrap();
        assert!(summary.found >= 1);
        assert_eq!(summary.added_references, 1);
        assert_eq!(bound.references.len(), 1);
        assert_eq!(bound.active_sources.len(), 1);
        assert_eq!(bound.sent.len(), 1);
        assert!(matches!(
            &bound.active_sources[0],
            SourceRef::Memory { scope_id, id, .. } if scope_id == "personal" && id == &mem_id
        ));
        assert!(matches!(
            &bound.sent[0],
            SentRef::Memory { scope_id, id, .. } if scope_id == "personal" && id == &mem_id
        ));
        assert!(bound.guard.check(&db).is_ok());

        // Forgetting the retrieved memory between preview and execution must fail Guard::check.
        execute(
            &mut db,
            &json!({
                "action": "forget",
                "scope_id": "personal",
                "op_id": "h-v4-forget",
                "memory_id": mem_id,
                "expected_version": 1
            }),
        )
        .unwrap();
        assert!(bound.guard.check(&db).is_err());
    }

    #[test]
    fn v4_retrieved_wiki_revision_is_bound_into_outbound_guard() {
        use serde_json::json;

        let dir = tempfile::tempdir().unwrap();
        let db = agent_core::storage::open(dir.path()).unwrap();
        setup_workspace_chat(&db, "personal", 0);
        db.execute(
            "INSERT INTO wiki_revisions(page, version, body) VALUES('atlas architecture', 1, 'Atlas uses SQLite locally.')",
            [],
        )
        .unwrap();

        let bindings = json!({
            "chat": 0,
            "scope_id": "personal",
            "preferences": false,
            "auto_retrieve": true,
            "references": []
        });
        let mut history = Vec::new();
        let bound = bind_turn_references(&db, &bindings, Vec::new(), &mut history, "SQLite")
            .unwrap();
        assert_eq!(bound.references.len(), 1);
        assert!(matches!(
            &bound.references[0],
            Reference::Wiki { version: Some(1), .. }
        ));
        assert!(matches!(
            &bound.sent[0],
            SentRef::Wiki { version: Some(1), sources: None, .. }
        ));
        assert!(bound.guard.check(&db).is_ok());

        // Inserting a newer Wiki revision does not bump memory sequence,
        // yet Guard::check must still reject the stale excerpt.
        db.execute(
            "INSERT INTO wiki_revisions(page, version, body) VALUES('atlas architecture', 2, 'Atlas migrated to Postgres.')",
            [],
        )
        .unwrap();
        assert!(bound.guard.check(&db).is_err());
    }

    #[test]
    fn v4_retrieved_auto_wiki_material_deletion_invalidates_outbound_guard() {
        use serde_json::json;

        let dir = tempfile::tempdir().unwrap();
        let db = agent_core::storage::open(dir.path()).unwrap();
        setup_workspace_chat(&db, "personal", 0);
        db.execute(
            "INSERT INTO materials(id, name, kind, body) VALUES('mat-1', 'notes.md', 'md', X'00')",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO wiki(source, model, entries) VALUES('mat-1', 'local', ?1)",
            [json!([{ "title": "Coast Trail", "summary": "Bay trail has a lighthouse" }]).to_string()],
        )
        .unwrap();

        let bindings = json!({
            "chat": 0,
            "scope_id": "personal",
            "preferences": false,
            "auto_retrieve": true,
            "references": []
        });
        let mut history = Vec::new();
        let bound = bind_turn_references(&db, &bindings, Vec::new(), &mut history, "lighthouse")
            .unwrap();
        assert_eq!(bound.references.len(), 1);
        assert!(matches!(
            &bound.sent[0],
            SentRef::Wiki { version: None, sources: Some(s), .. } if s == &vec!["mat-1".to_owned()]
        ));
        assert!(bound.guard.check(&db).is_ok());

        db.execute("DELETE FROM materials WHERE id = 'mat-1'", [])
            .unwrap();
        assert!(bound.guard.check(&db).is_err());
    }

    #[test]
    fn bind_turn_skips_v4_retrieval_when_auto_retrieve_is_false() {
        use agent_core::memory::service::execute;
        use serde_json::json;

        let dir = tempfile::tempdir().unwrap();
        let mut db = agent_core::storage::open(dir.path()).unwrap();
        setup_workspace_chat(&db, "personal", 0);
        execute(
            &mut db,
            &json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "h-v4-disabled",
                "kind": "decision",
                "title": "Atlas DB",
                "body": "Atlas uses SQLite for local storage"
            }),
        )
        .unwrap();

        let bindings = json!({
            "chat": 0,
            "scope_id": "personal",
            "preferences": false,
            "auto_retrieve": false,
            "references": []
        });
        let mut history = Vec::new();
        let bound = bind_turn_references(&db, &bindings, Vec::new(), &mut history, "SQLite")
            .unwrap();
        assert!(bound.retrieval.is_none());
        assert!(bound.references.is_empty());
        assert!(bound.sent.is_empty());
        assert!(bound.guard.check(&db).is_ok());
    }

    #[test]
    fn v4_retrieval_matches_natural_language_questions_in_english_and_chinese() {
        use agent_core::memory::service::execute;
        use serde_json::json;

        let dir = tempfile::tempdir().unwrap();
        let mut db = agent_core::storage::open(dir.path()).unwrap();
        setup_workspace_chat(&db, "personal", 0);
        execute(
            &mut db,
            &json!({
                "action": "store",
                "scope_id": "personal",
                "op_id": "h-v4-nl-mem",
                "kind": "decision",
                "title": "Atlas DB",
                "body": "Atlas uses SQLite for local storage"
            }),
        )
        .unwrap();
        db.execute(
            "INSERT INTO wiki_revisions(page, version, body) VALUES('海岸步道', 1, '海岸步道沿途有一座白色灯塔。')",
            [],
        )
        .unwrap();

        let bindings = json!({
            "chat": 0,
            "scope_id": "personal",
            "preferences": false,
            "auto_retrieve": true,
            "references": []
        });

        for question in [
            "Why did Atlas choose SQLite?",
            "Atlas 项目为什么决定用 SQLite？",
        ] {
            let mut history = Vec::new();
            let bound = bind_turn_references(&db, &bindings, Vec::new(), &mut history, question)
                .unwrap();
            assert_eq!(bound.references.len(), 1, "question={question}");
            assert!(matches!(&bound.references[0], Reference::Memory { .. }));
            assert!(bound.guard.check(&db).is_ok());
            assert!(prepare("nl".into(), local(), history, question.into(), bound.references).is_ok());
        }

        let mut history = Vec::new();
        let wiki_q = "请帮我介绍一下海岸步道上有什么灯塔？";
        let bound = bind_turn_references(&db, &bindings, Vec::new(), &mut history, wiki_q).unwrap();
        assert_eq!(bound.references.len(), 1);
        assert!(matches!(&bound.references[0], Reference::Wiki { version: Some(1), .. }));
        assert!(bound.guard.check(&db).is_ok());
        assert!(prepare("nl-wiki".into(), local(), history, wiki_q.into(), bound.references).is_ok());
    }

    #[test]
    fn v4_retrieval_deduplicates_identical_memory_content_across_scopes() {
        use agent_core::memory::service::execute;
        use serde_json::json;

        let dir = tempfile::tempdir().unwrap();
        let mut db = agent_core::storage::open(dir.path()).unwrap();
        let proj = execute(
            &mut db,
            &json!({"action": "create_scope", "op_id": "h-v4-dedup-scope", "label": "Atlas"}),
        )
        .unwrap();
        let proj_scope = proj["scope"]["id"].as_str().unwrap().to_owned();
        setup_workspace_chat(&db, &proj_scope, 1);

        for (scope_id, op_id) in [("personal", "h-v4-dup-1"), (proj_scope.as_str(), "h-v4-dup-2")] {
            execute(
                &mut db,
                &json!({
                    "action": "store",
                    "scope_id": scope_id,
                    "op_id": op_id,
                    "kind": "preference",
                    "title": "Reply style",
                    "body": "Prefer concise bullet replies"
                }),
            )
            .unwrap();
        }

        let bindings = json!({
            "chat": 1,
            "scope_id": proj_scope,
            "preferences": true,
            "auto_retrieve": true,
            "references": []
        });
        let mut history = Vec::new();
        let question = "How should I format concise bullet replies?";
        let bound = bind_turn_references(&db, &bindings, Vec::new(), &mut history, question)
            .unwrap();
        assert_eq!(bound.references.len(), 1);
        assert_eq!(bound.sent.len(), 1);
        assert!(bound.guard.check(&db).is_ok());
        // Must pass context::budget::build without duplicate (category, excerpt) referenceError.
        assert!(prepare("dedup".into(), local(), history, question.into(), bound.references).is_ok());
    }
}
