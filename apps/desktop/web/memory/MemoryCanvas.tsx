import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Maximize2, Minus, Plus } from "lucide-react";
import type { Page } from "@agent-runtime/memory/client";
import { formatEventDates } from "../chat/turnContext";
import {
  hashSeed,
  SKETCH_HATCHES,
  sketchCirclePath,
  sketchDoubleCircle,
} from "../shared/sketch";
import "./memory-canvas.css";

type MemoryHit = Page["hits"][number];

type CanvasNode = {
  id: string;
  hit?: MemoryHit;
  kind: "entity" | "decision" | "event" | "preference" | "trip";
  label: string;
  sub?: string;
  fullText: string;
  x: number;
  y: number;
  r: number;
  seed: number;
  degree: number;
  pending?: boolean;
};

type CanvasEdge = {
  id: string;
  from: string;
  to: string;
  kind: "entity" | "source";
  label?: string;
};

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "have", "will", "not",
  "are", "was", "use", "using", "used", "prefer", "prefers", "decide", "decided",
  "decision", "project", "like", "likes", "want", "wants", "always", "usually",
  "我们", "决定", "使用", "采用", "选择", "偏好", "喜欢", "习惯", "平时", "计划",
  "打算", "项目", "需要", "应该", "以后", "最近", "这个", "那个", "一个", "进行",
  "已经", "没有", "不要", "不用", "关于", "目前", "现在", "自己", "可以", "还是",
]);

function trimText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : clean;
}

/**
 * Extracts salient entity/topic terms (Latin proper nouns/tech terms + CJK phrases)
 * from a memory's title and excerpt so real concepts form Obsidian-style hub nodes.
 */
function extractElements(title: string, excerpt: string): string[] {
  const raw = `${title} ${excerpt}`.trim();
  if (!raw) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const push = (term: string) => {
    const clean = term.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (STOPWORDS.has(key) || seen.has(key)) return;
    seen.add(key);
    found.push(clean);
  };

  // 1. Latin / alphanumeric entities (e.g. Atlas, SQLite, DeepSeek, macOS)
  const latinMatches = raw.match(/[A-Za-z][A-Za-z0-9._-]{1,24}/g) ?? [];
  for (const m of latinMatches) {
    if (m.length >= 2) push(m);
  }

  // 2. Concise CJK phrases from title first, then excerpt
  const cjkSource = title.trim() || excerpt.trim();
  const cjkChunks = cjkSource.match(/[\u4e00-\u9fff]{2,8}/g) ?? [];
  for (const chunk of cjkChunks) {
    // Strip common leading/trailing verb phrases
    const trimmed = chunk
      .replace(/^(我们|决定|采用|使用|喜欢|偏好|习惯|平时|计划|关于)/, "")
      .replace(/(项目|决策|偏好|事件|计划)$/, "");
    const candidate = trimmed.length >= 2 ? trimmed : chunk;
    if (candidate.length >= 2 && candidate.length <= 6) {
      push(candidate);
    }
  }

  return found.slice(0, 3);
}

/**
 * Deterministic lightweight force-directed relaxation so hubs settle near the center
 * and linked memories cluster organically like an Obsidian graph without overlap.
 */
function relaxLayout(nodes: CanvasNode[], edges: CanvasEdge[], cx: number, cy: number) {
  const map = new Map(nodes.map((n) => [n.id, n]));
  const vx = new Map<string, number>();
  const vy = new Map<string, number>();
  for (const n of nodes) {
    vx.set(n.id, 0);
    vy.set(n.id, 0);
  }

  const iterations = 48;
  for (let iter = 0; iter < iterations; iter++) {
    // Pairwise repulsion
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist < 1) {
          dx = ((a.seed % 7) - 3) || 1;
          dy = (((b.seed >> 3) % 7) - 3) || 1;
          dist = Math.hypot(dx, dy);
        }
        const minDist = a.r + b.r + 48;
        const repulse = dist < minDist ? (minDist - dist) * 0.16 : 900 / (dist * dist);
        const fx = (dx / dist) * repulse;
        const fy = (dy / dist) * repulse;
        vx.set(a.id, (vx.get(a.id) ?? 0) - fx);
        vy.set(a.id, (vy.get(a.id) ?? 0) - fy);
        vx.set(b.id, (vx.get(b.id) ?? 0) + fx);
        vy.set(b.id, (vy.get(b.id) ?? 0) + fy);
      }
    }

    // Spring attraction along edges
    for (const e of edges) {
      const a = map.get(e.from);
      const b = map.get(e.to);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ideal = e.kind === "entity" ? a.r + b.r + 74 : a.r + b.r + 95;
      const pull = (dist - ideal) * 0.045;
      const fx = (dx / dist) * pull;
      const fy = (dy / dist) * pull;
      vx.set(a.id, (vx.get(a.id) ?? 0) + fx);
      vy.set(a.id, (vy.get(a.id) ?? 0) + fy);
      vx.set(b.id, (vx.get(b.id) ?? 0) - fx);
      vy.set(b.id, (vy.get(b.id) ?? 0) - fy);
    }

    // Gentle centering gravity (stronger on higher-degree entity hubs)
    for (const n of nodes) {
      const gravity = n.kind === "entity" ? 0.045 : 0.016;
      vx.set(n.id, ((vx.get(n.id) ?? 0) + (cx - n.x) * gravity) * 0.78);
      vy.set(n.id, ((vy.get(n.id) ?? 0) + (cy - n.y) * gravity) * 0.78);
      n.x = Math.max(76, Math.min(804, n.x + (vx.get(n.id) ?? 0)));
      n.y = Math.max(74, Math.min(486, n.y + (vy.get(n.id) ?? 0)));
    }
  }

  for (const n of nodes) {
    n.x = Math.round(n.x);
    n.y = Math.round(n.y);
  }
}

function buildGraph(
  hits: MemoryHit[],
  t: (key: string, opts?: Record<string, unknown>) => string,
): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const cx = 440;
  const cy = 280;
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];

  if (!hits.length) {
    return { nodes, edges };
  }

  // Extract candidate elements from every memory
  const memElements = new Map<string, string[]>();
  const elementCounts = new Map<string, { display: string; memIds: string[] }>();

  for (const h of hits) {
    const els = extractElements(h.title || "", h.excerpt || "");
    memElements.set(h.memory_id, els);
    for (const el of els) {
      const key = el.toLowerCase();
      const entry = elementCounts.get(key) ?? { display: el, memIds: [] };
      if (!entry.memIds.includes(h.memory_id)) entry.memIds.push(h.memory_id);
      elementCounts.set(key, entry);
    }
  }

  // Pick extracted entity hubs: prefer shared elements (degree >= 2), otherwise top salient elements
  const rankedElements = [...elementCounts.entries()].sort((a, b) => {
    const diff = b[1].memIds.length - a[1].memIds.length;
    if (diff !== 0) return diff;
    return b[1].display.length - a[1].display.length;
  });

  const sharedHubs = rankedElements.filter(([, v]) => v.memIds.length >= 2).slice(0, 5);
  const chosenHubs =
    sharedHubs.length > 0
      ? sharedHubs
      : rankedElements.slice(0, Math.min(3, Math.max(1, Math.ceil(hits.length / 2))));

  const hubKeys = new Set(chosenHubs.map(([k]) => k));

  // Place entity hubs near the center
  chosenHubs.forEach(([key, info], idx) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * idx) / Math.max(chosenHubs.length, 1);
    const radius = chosenHubs.length === 1 ? 0 : 92;
    const deg = info.memIds.length;
    nodes.push({
      id: `entity:${key}`,
      kind: "entity",
      label: trimText(info.display, 8),
      sub: t("graphEntityHub"),
      fullText: `${info.display} · ${t("graphEntityCount", { count: deg })}`,
      x: Math.round(cx + radius * Math.cos(angle)),
      y: Math.round(cy + radius * Math.sin(angle)),
      r: Math.min(46, 36 + Math.min(deg, 5) * 2.5),
      seed: hashSeed(`entity:${key}`),
      degree: deg,
    });
  });

  // Place memory nodes around the hubs
  hits.forEach((h, idx) => {
    const kind: CanvasNode["kind"] =
      h.semantic_key === "trip"
        ? "trip"
        : h.kind === "decision" || h.kind === "event" || h.kind === "preference"
          ? h.kind
          : "decision";

    const dates = formatEventDates(h.event);
    const titleText = h.title?.trim() || h.excerpt?.trim() || t(kind);
    const fullText = h.excerpt?.trim() || titleText;
    const evidenceCount = h.evidence_count ?? h.citations.length;
    const seed = hashSeed(h.memory_id);
    const angle = -Math.PI * 0.68 + (2 * Math.PI * idx) / Math.max(hits.length, 1);
    const rx = 215 + (idx % 2) * 32;
    const ry = 152 + (idx % 2) * 20;

    nodes.push({
      id: h.memory_id,
      hit: h,
      kind,
      label: trimText(titleText, 8),
      sub: dates ? trimText(dates, 10) : t(kind === "trip" ? "tripEvent" : kind),
      fullText,
      x: Math.round(cx + rx * Math.cos(angle)),
      y: Math.round(cy + ry * Math.sin(angle)),
      r: Math.min(39, 31 + Math.min(evidenceCount, 3) * 2.5),
      seed,
      degree: 1,
      pending: h.confirmation === "pending",
    });

    // Connect memory to its matching extracted entity hubs
    const els = memElements.get(h.memory_id) ?? [];
    for (const el of els) {
      const key = el.toLowerCase();
      if (hubKeys.has(key)) {
        edges.push({
          id: `ent:${key}:${h.memory_id}`,
          from: `entity:${key}`,
          to: h.memory_id,
          kind: "entity",
        });
      }
    }
  });

  // Also connect memories sharing the same conversation/document source
  const bySource = new Map<string, string[]>();
  for (const h of hits) {
    for (const c of h.citations) {
      const list = bySource.get(c.source_id) ?? [];
      if (!list.includes(h.memory_id)) list.push(h.memory_id);
      bySource.set(c.source_id, list);
    }
  }
  const seenPairs = new Set<string>();
  for (const ids of bySource.values()) {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const pair = [ids[i], ids[j]].sort().join("::");
        if (seenPairs.has(pair)) continue;
        seenPairs.add(pair);
        edges.push({
          id: `src:${pair}`,
          from: ids[i],
          to: ids[j],
          kind: "source",
          label: t("graphSameSource"),
        });
      }
    }
  }

  relaxLayout(nodes, edges, cx, cy);
  return { nodes, edges };
}

function curveGeometry(a: CanvasNode, b: CanvasNode, bend = 14) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const cx = mx - (dy / len) * bend;
  const cy = my + (dx / len) * bend;
  const lx = 0.25 * a.x + 0.5 * cx + 0.25 * b.x;
  const ly = 0.25 * a.y + 0.5 * cy + 0.25 * b.y;
  return {
    path: `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`,
    lx,
    ly,
  };
}

export function MemoryCanvas({
  hits,
  selectedId,
  hasMore,
  truncated,
  onLoadMore,
  onSelect,
}: {
  hits: MemoryHit[];
  spaceLabel?: string;
  selectedId?: string;
  hasMore?: boolean;
  truncated?: boolean;
  onLoadMore?: () => void;
  onSelect: (memoryId: string) => void;
}) {
  const { t } = useTranslation();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedHubId, setFocusedHubId] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const { nodes, edges } = useMemo(
    () => buildGraph(hits, (key, opts) => (opts ? t(key, opts) : t(key))),
    [hits, t],
  );
  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const activeId = hoveredId ?? focusedHubId ?? selectedId ?? null;
  const focusSet = useMemo(() => {
    const set = new Set<string>();
    if (!activeId) return set;
    set.add(activeId);
    for (const e of edges) {
      if (e.from === activeId) set.add(e.to);
      if (e.to === activeId) set.add(e.from);
    }
    return set;
  }, [activeId, edges]);

  const hoveredNode = hoveredId ? nodeMap.get(hoveredId) : undefined;

  return (
    <div
      className="memory-canvas-wrap"
      onWheel={(e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          setScale((s) => Math.min(1.75, Math.max(0.65, s - e.deltaY * 0.002)));
        }
      }}
    >
      <div className="memory-canvas-legend" aria-hidden="true">
        <span className="legend-item entity">
          <i />
          {t("graphEntityHub")}
        </span>
        <span className="legend-item decision">
          <i />
          {t("decision")}
        </span>
        <span className="legend-item event">
          <i />
          {t("event")}
        </span>
        <span className="legend-item preference">
          <i />
          {t("preference")}
        </span>
      </div>

      <svg
        viewBox="0 0 880 560"
        className="memory-canvas-svg"
        role="img"
        aria-label={t("memoryGraphLabel")}
        onPointerDown={(e) => {
          if ((e.target as Element).closest(".mc-node")) return;
          setFocusedHubId(null);
          dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            originX: pan.x,
            originY: pan.y,
          };
          (e.currentTarget as Element).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = dragRef.current;
          if (!d) return;
          setPan({
            x: d.originX + (e.clientX - d.startX),
            y: d.originY + (e.clientY - d.startY),
          });
        }}
        onPointerUp={() => {
          dragRef.current = null;
        }}
      >
        <defs>
          <pattern
            id="mc-dot-grid"
            width="26"
            height="26"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="1.5" cy="1.5" r="0.85" fill="rgba(168, 152, 134, 0.22)" />
          </pattern>

          {SKETCH_HATCHES.map((h) => (
            <pattern
              key={h.id}
              id={`mc-hatch-${h.id}`}
              width={h.spacing}
              height={h.spacing}
              patternUnits="userSpaceOnUse"
              patternTransform={`rotate(${h.angle})`}
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2={h.spacing}
                stroke={h.stroke}
                strokeWidth="1.25"
                strokeOpacity={h.opacity}
              />
            </pattern>
          ))}

          <radialGradient id="mc-label-wash" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(255, 254, 251, 0.92)" />
            <stop offset="68%" stopColor="rgba(255, 254, 251, 0.72)" />
            <stop offset="100%" stopColor="rgba(255, 254, 251, 0)" />
          </radialGradient>
        </defs>

        <rect width="100%" height="100%" fill="url(#mc-dot-grid)" />

        <g
          transform={`translate(${440 + pan.x}, ${280 + pan.y}) scale(${scale}) translate(-440, -280)`}
        >
          {/* Edges */}
          {edges.map((edge, idx) => {
            const a = nodeMap.get(edge.from);
            const b = nodeMap.get(edge.to);
            if (!a || !b) return null;
            const highlighted =
              activeId !== null &&
              (edge.from === activeId || edge.to === activeId);
            const dimmed = activeId !== null && !highlighted;
            const bend = edge.kind === "source" ? 28 : idx % 2 === 0 ? 12 : -12;
            const { path, lx, ly } = curveGeometry(a, b, bend);
            const showLabel = edge.label && (edge.kind === "source" || highlighted);
            const pillW = Math.max(36, (edge.label?.length ?? 2) * 10 + 16);
            return (
              <g
                key={edge.id}
                style={{ opacity: dimmed ? 0.14 : 1 }}
                className="mc-edge-group"
              >
                <path
                  d={path}
                  className={`mc-edge kind-${edge.kind}${highlighted ? " highlighted" : ""}`}
                />
                {highlighted && <path d={path} className="mc-edge-flow" />}
                {showLabel && (
                  <g transform={`translate(${lx}, ${ly})`}>
                    <rect
                      x={-pillW / 2}
                      y={-10}
                      width={pillW}
                      height={20}
                      rx={10}
                      className={`mc-edge-pill${highlighted ? " highlighted" : ""}`}
                    />
                    <text
                      textAnchor="middle"
                      dy="3.5"
                      className={`mc-edge-label${highlighted ? " highlighted" : ""}`}
                    >
                      {edge.label}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Colored-pencil nodes: extracted entity hubs + memory nodes */}
          {nodes.map((node) => {
            const isSelected =
              node.kind === "entity"
                ? focusedHubId === node.id
                : selectedId === node.id;
            const isHovered = hoveredId === node.id;
            const isRelated = activeId !== null && focusSet.has(node.id);
            const isDimmed = activeId !== null && !isRelated;
            const active = isSelected || isHovered;
            const hatchKey = node.kind === "entity" ? "space" : node.kind;
            const [strokeA, strokeB] = sketchDoubleCircle(node.r, node.seed, 1.55);
            const haloPath = sketchCirclePath(node.r + 6, node.seed + 31, 1.9, 0.35);

            const activateNode = () => {
              if (node.kind === "entity") {
                setFocusedHubId((cur) => (cur === node.id ? null : node.id));
              } else {
                setFocusedHubId(null);
                onSelect(node.id);
              }
            };

            return (
              <g
                key={node.id}
                transform={`translate(${node.x}, ${node.y})`}
                className={`mc-node kind-${node.kind}${isSelected ? " selected" : ""}${isHovered ? " hovered" : ""} clickable`}
                style={{ opacity: isDimmed ? 0.22 : 1 }}
                role="button"
                tabIndex={0}
                aria-label={node.fullText}
                aria-pressed={isSelected}
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId(null)}
                onFocus={() => setHoveredId(node.id)}
                onBlur={() =>
                  setHoveredId((cur) => (cur === node.id ? null : cur))
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    activateNode();
                  } else if (e.key === "Escape") {
                    setFocusedHubId(null);
                    setHoveredId(null);
                  }
                }}
                onClick={activateNode}
              >
                <g className="mc-node-inner">
                  <circle r={node.r - 1} className="mc-paper-base" />
                  <circle
                    r={node.r - 1.5}
                    fill={`url(#mc-hatch-${hatchKey})`}
                    className="mc-hatch-fill"
                  />
                  <circle r={node.r * 0.78} fill="url(#mc-label-wash)" />

                  {active && <path d={haloPath} className="mc-sketch-halo" />}

                  <path
                    d={strokeA}
                    className="mc-sketch-stroke primary"
                    strokeDasharray={node.pending ? "5 4" : undefined}
                  />
                  <path d={strokeB} className="mc-sketch-stroke secondary" />

                  <text
                    textAnchor="middle"
                    dy={node.sub ? "-2" : "4"}
                    className="mc-label"
                  >
                    {node.label}
                  </text>
                  {node.sub && (
                    <text textAnchor="middle" dy="13" className="mc-sub">
                      {node.sub}
                    </text>
                  )}
                </g>
              </g>
            );
          })}
        </g>
      </svg>

      <div className="memory-canvas-zoom">
        <button
          type="button"
          aria-label={t("graphZoomOut")}
          title={t("graphZoomOut")}
          onClick={() => setScale((s) => Math.max(0.65, +(s - 0.15).toFixed(2)))}
        >
          <Minus size={13} />
        </button>
        <span className="zoom-value">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          aria-label={t("graphZoomIn")}
          title={t("graphZoomIn")}
          onClick={() => setScale((s) => Math.min(1.75, +(s + 0.15).toFixed(2)))}
        >
          <Plus size={13} />
        </button>
        <i className="zoom-sep" aria-hidden="true" />
        <button
          type="button"
          aria-label={t("graphResetView")}
          title={t("graphResetView")}
          onClick={() => {
            setScale(1);
            setPan({ x: 0, y: 0 });
            setFocusedHubId(null);
          }}
        >
          <Maximize2 size={12} />
        </button>
      </div>

      {hoveredNode && (
        <div className="memory-canvas-tooltip" role="status">
          <span className={`memory-kind-pill ${hoveredNode.kind === "entity" ? "decision" : hoveredNode.kind}`}>
            <i className="memory-kind-dot" aria-hidden="true" />
            {hoveredNode.kind === "entity"
              ? t("graphEntityHub")
              : t(hoveredNode.kind === "trip" ? "tripEvent" : hoveredNode.kind)}
          </span>
          <p>{hoveredNode.fullText}</p>
        </div>
      )}

      {(hasMore || truncated) && (
        <div className="memory-canvas-pagination">
          {hasMore && onLoadMore ? (
            <button
              type="button"
              className="memory-canvas-more"
              onClick={onLoadMore}
            >
              {t("moreClaims")}
            </button>
          ) : truncated ? (
            <small className="memory-canvas-truncated">
              {t("claimPartial")}
            </small>
          ) : null}
        </div>
      )}

      {!hits.length && (
        <div className="memory-canvas-empty">
          <p>{t("emptyMemories")}</p>
        </div>
      )}
    </div>
  );
}
