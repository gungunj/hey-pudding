import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Minus, Plus, RotateCcw } from "lucide-react";
import type { Page } from "@agent-runtime/memory/client";
type MemoryHit = Page["hits"][number];
import { formatEventDates } from "../chat/turnContext";
import "./memory-canvas.css";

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
  spaceLabel: string,
  t: (key: string) => string,
): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const cx = 420;
  const cy = 270;
  const nodes: CanvasNode[] = [
    {
      id: "__space__",
      kind: "space",
      label: trimText(spaceLabel || t("personalSpace"), 8),
      sub: `${hits.length}`,
      fullText: spaceLabel || t("personalSpace"),
      x: cx,
      y: cy,
      r: 36,
    },
  ];
  const edges: CanvasEdge[] = [];

  if (!hits.length) {
    return { nodes, edges };
  }

  // Group hits by kind so same-category memories cluster naturally around the hub.
  const ordered = [...hits].sort((a, b) => {
    const rank = (h: MemoryHit) =>
      h.semantic_key === "trip"
        ? 1
        : h.kind === "decision"
          ? 0
          : h.kind === "event"
            ? 2
            : 3;
    return rank(a) - rank(b);
  });

  const innerCap = Math.min(ordered.length, 8);
  const outerCount = Math.max(0, ordered.length - innerCap);

  ordered.forEach((h, idx) => {
    const isInner = idx < innerCap;
    const ringIdx = isInner ? idx : idx - innerCap;
    const ringTotal = isInner ? innerCap : outerCount;
    const angleOffset = isInner ? -Math.PI / 2 : -Math.PI / 2 + Math.PI / Math.max(ringTotal, 1);
    const angle = angleOffset + (2 * Math.PI * ringIdx) / Math.max(ringTotal, 1);
    const rx = isInner ? (ordered.length <= 4 ? 170 : 185) : 310;
    const ry = isInner ? (ordered.length <= 4 ? 125 : 138) : 215;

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

    nodes.push({
      id: h.memory_id,
      hit: h,
      kind,
      label: trimText(titleText, 9),
      sub: dates ? trimText(dates, 10) : t(kind === "trip" ? "tripEvent" : kind),
      fullText,
      x: Math.round(cx + rx * Math.cos(angle)),
      y: Math.round(cy + ry * Math.sin(angle)),
      r: Math.min(34, 26 + Math.min(evidenceCount, 4) * 2),
      pending: h.confirmation === "pending",
    });

    edges.push({
      id: `hub:${h.memory_id}`,
      from: "__space__",
      to: h.memory_id,
      kind: "hub",
    });
  });

  // Connect memories that share an underlying conversation/document source.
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

  return { nodes, edges };
}

function curvePath(a: CanvasNode, b: CanvasNode, bend = 0): string {
  if (bend === 0) {
    return `M ${a.x} ${a.y} L ${b.x} ${b.y}`;
  }
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const cx = mx - (dy / len) * bend;
  const cy = my + (dx / len) * bend;
  return `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`;
}

export function MemoryCanvas({
  hits,
  spaceLabel,
  selectedId,
  onSelect,
}: {
  hits: MemoryHit[];
  spaceLabel: string;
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

  const { nodes, edges } = useMemo(
    () => buildGraph(hits, spaceLabel, t),
    [hits, spaceLabel, t],
  );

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
          setScale((s) => Math.min(1.8, Math.max(0.65, s - e.deltaY * 0.002)));
        }
      }}
    >
      <div className="memory-canvas-toolbar">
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
        <div className="memory-canvas-controls">
          <button
            type="button"
            aria-label={t("graphZoomOut")}
            title={t("graphZoomOut")}
            onClick={() => setScale((s) => Math.max(0.65, +(s - 0.15).toFixed(2)))}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            aria-label={t("graphResetView")}
            title={t("graphResetView")}
            onClick={() => {
              setScale(1);
              setPan({ x: 0, y: 0 });
            }}
          >
            <RotateCcw size={13} />
          </button>
          <button
            type="button"
            aria-label={t("graphZoomIn")}
            title={t("graphZoomIn")}
            onClick={() => setScale((s) => Math.min(1.8, +(s + 0.15).toFixed(2)))}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      <svg
        viewBox="0 0 840 540"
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
            width="24"
            height="24"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="1.5" cy="1.5" r="1" fill="rgba(120, 96, 68, 0.16)" />
          </pattern>
          <radialGradient id="mc-hub-glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="rgba(200, 116, 30, 0.16)" />
            <stop offset="100%" stopColor="rgba(200, 116, 30, 0)" />
          </radialGradient>
          <filter id="mc-shadow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow
              dx="0"
              dy="3"
              stdDeviation="4"
              floodColor="#3b2612"
              floodOpacity="0.08"
            />
          </filter>
        </defs>

        <rect width="100%" height="100%" fill="url(#mc-dot-grid)" />

        <g
          transform={`translate(${420 + pan.x}, ${270 + pan.y}) scale(${scale}) translate(-420, -270)`}
        >
          {/* Subtle orbital rings around the space hub */}
          <circle cx={420} cy={270} r={148} className="mc-orbit" />
          <circle cx={420} cy={270} r={260} className="mc-orbit outer" />
          <circle cx={420} cy={270} r={82} fill="url(#mc-hub-glow)" />

          {/* Edges */}
          {edges.map((edge) => {
            const a = nodeMap.get(edge.from);
            const b = nodeMap.get(edge.to);
            if (!a || !b) return null;
            const highlighted =
              activeId !== null &&
              (edge.from === activeId || edge.to === activeId);
            const dimmed = activeId !== null && !highlighted;
            const path = curvePath(a, b, edge.kind === "source" ? 24 : 0);
            return (
              <path
                key={edge.id}
                d={path}
                className={`mc-edge kind-${edge.kind}${highlighted ? " highlighted" : ""}`}
                style={{ opacity: dimmed ? 0.16 : 1 }}
              />
            );
          })}

          {/* Nodes */}
          {nodes.map((node) => {
            const isSelected = selectedId === node.id;
            const isHovered = hoveredId === node.id;
            const isRelated = activeId !== null && focusSet.has(node.id);
            const isDimmed = activeId !== null && !isRelated;
            const clickable = node.kind !== "space";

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
                {(isSelected || isHovered) && (
                  <circle r={node.r + 7} className="mc-halo" />
                )}
                <circle
                  r={node.r}
                  className="mc-circle"
                  filter="url(#mc-shadow)"
                  strokeDasharray={node.pending ? "4 3" : undefined}
                />
                <text
                  textAnchor="middle"
                  dy={node.sub ? "-2" : "3.5"}
                  className="mc-label"
                >
                  {node.label}
                </text>
                {node.sub && (
                  <text textAnchor="middle" dy="12" className="mc-sub">
                    {node.sub}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>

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
