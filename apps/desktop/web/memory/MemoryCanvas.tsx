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
  kind: "space" | "decision" | "event" | "preference" | "trip";
  label: string;
  sub?: string;
  fullText: string;
  x: number;
  y: number;
  r: number;
  seed: number;
  pending?: boolean;
};

type CanvasEdge = {
  id: string;
  from: string;
  to: string;
  kind: "hub" | "source";
  label?: string;
};

function trimText(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : clean;
}

function buildGraph(
  hits: MemoryHit[],
  t: (key: string) => string,
): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const cx = 440;
  const cy = 280;
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];

  if (!hits.length) {
    return { nodes, edges };
  }

  // Group by category and place organically across the warm paper canvas
  // without an artificial "Personal" hub node in the center.
  const ordered = [...hits].sort((a, b) => {
    const rank = (h: MemoryHit) =>
      h.semantic_key === "trip"
        ? 1
        : h.kind === "decision"
          ? 0
          : h.kind === "event"
            ? 2
            : 3;
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return (
      (b.evidence_count ?? b.citations.length) -
      (a.evidence_count ?? a.citations.length)
    );
  });

  const n = ordered.length;
  const goldenAngle = 2.399963229728653;

  ordered.forEach((h, idx) => {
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

    let x = cx;
    let y = cy;
    if (n === 1) {
      x = cx;
      y = cy;
    } else if (n === 2) {
      x = cx + (idx === 0 ? -135 : 135);
      y = cy + (idx === 0 ? -18 : 18);
    } else if (n <= 6) {
      const angle = -Math.PI * 0.65 + (2 * Math.PI * idx) / n;
      const rx = n <= 3 ? 155 : 195;
      const ry = n <= 3 ? 105 : 135;
      const jitterX = (((seed % 29) - 14) / 14) * 14;
      const jitterY = ((((seed >> 5) % 29) - 14) / 14) * 12;
      x = Math.round(cx + rx * Math.cos(angle) + jitterX);
      y = Math.round(cy + ry * Math.sin(angle) + jitterY);
    } else {
      const spread = Math.sqrt((idx + 0.6) / n);
      const angle = idx * goldenAngle + 0.4;
      x = Math.round(cx + spread * 310 * Math.cos(angle));
      y = Math.round(cy + spread * 205 * Math.sin(angle));
    }

    nodes.push({
      id: h.memory_id,
      hit: h,
      kind,
      label: trimText(titleText, 8),
      sub: dates ? trimText(dates, 10) : t(kind === "trip" ? "tripEvent" : kind),
      fullText,
      x,
      y,
      r: Math.min(46, 36 + Math.min(evidenceCount, 3) * 3),
      seed,
      pending: h.confirmation === "pending",
    });
  });

  // Connect memories that share an underlying conversation or document source.
  const bySource = new Map<string, string[]>();
  for (const h of ordered) {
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

  // Soft chain between same-category memories when no source edge connects them yet.
  const byKind = new Map<CanvasNode["kind"], CanvasNode[]>();
  for (const node of nodes) {
    const list = byKind.get(node.kind) ?? [];
    list.push(node);
    byKind.set(node.kind, list);
  }
  for (const [kind, group] of byKind) {
    for (let i = 0; i + 1 < group.length; i++) {
      const a = group[i];
      const b = group[i + 1];
      const pair = [a.id, b.id].sort().join("::");
      if (seenPairs.has(pair)) continue;
      seenPairs.add(pair);
      edges.push({
        id: `kind:${pair}`,
        from: a.id,
        to: b.id,
        kind: "hub",
        label: t(kind === "trip" ? "tripEvent" : kind),
      });
    }
  }

  return { nodes, edges };
}

function curveGeometry(a: CanvasNode, b: CanvasNode, bend = 16) {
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
  onSelect,
}: {
  hits: MemoryHit[];
  spaceLabel?: string;
  selectedId?: string;
  onSelect: (memoryId: string) => void;
}) {
  const { t } = useTranslation();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const { nodes, edges } = useMemo(() => buildGraph(hits, t), [hits, t]);

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const activeId = hoveredId ?? selectedId ?? null;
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

          {/* Colored-pencil diagonal hatch patterns */}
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

          {/* Soft paper backdrop behind node labels so text stays crisp over pencil hatching */}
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
            const bend = edge.kind === "source" ? 30 : idx % 2 === 0 ? 15 : -15;
            const { path, lx, ly } = curveGeometry(a, b, bend);
            const showLabel =
              edge.label && (edge.kind === "source" || highlighted || hits.length <= 6);
            const pillW = Math.max(36, (edge.label?.length ?? 2) * 10 + 16);
            return (
              <g
                key={edge.id}
                style={{ opacity: dimmed ? 0.16 : 1 }}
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

          {/* Colored-pencil sketched nodes */}
          {nodes.map((node) => {
            const isSelected = selectedId === node.id;
            const isHovered = hoveredId === node.id;
            const isRelated = activeId !== null && focusSet.has(node.id);
            const isDimmed = activeId !== null && !isRelated;
            const clickable = node.kind !== "space";
            const active = isSelected || isHovered;
            const [strokeA, strokeB] = sketchDoubleCircle(node.r, node.seed, 1.55);
            const haloPath = sketchCirclePath(node.r + 6, node.seed + 31, 1.9, 0.35);

            return (
              <g
                key={node.id}
                transform={`translate(${node.x}, ${node.y})`}
                className={`mc-node kind-${node.kind}${isSelected ? " selected" : ""}${isHovered ? " hovered" : ""}${clickable ? " clickable" : ""}`}
                style={{ opacity: isDimmed ? 0.24 : 1 }}
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => {
                  if (clickable) onSelect(node.id);
                }}
              >
                <g className="mc-node-inner">
                  {/* Soft paper base circle + colored-pencil hatch fill */}
                  <circle r={node.r - 1} className="mc-paper-base" />
                  <circle
                    r={node.r - 1.5}
                    fill={`url(#mc-hatch-${node.kind})`}
                    className="mc-hatch-fill"
                  />
                  {/* Soft wash under text for crisp readability */}
                  <circle r={node.r * 0.78} fill="url(#mc-label-wash)" />

                  {/* Animated hand-drawn selection ring */}
                  {active && (
                    <path d={haloPath} className="mc-sketch-halo" />
                  )}

                  {/* Double-pass colored-pencil strokes */}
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
          }}
        >
          <Maximize2 size={12} />
        </button>
      </div>

      {hoveredNode && hoveredNode.kind !== "space" && (
        <div className="memory-canvas-tooltip" role="status">
          <span className={`memory-kind-pill ${hoveredNode.kind}`}>
            <i className="memory-kind-dot" aria-hidden="true" />
            {t(hoveredNode.kind === "trip" ? "tripEvent" : hoveredNode.kind)}
          </span>
          <p>{hoveredNode.fullText}</p>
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
