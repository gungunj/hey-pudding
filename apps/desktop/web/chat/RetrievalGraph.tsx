import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import type { Reference } from "@agent-runtime/context/references";
import type { Memory } from "@agent-runtime/memory/records";
import type { MemoryNoticeItem } from "@agent-runtime/memory/projection";
import type { Turn } from "./session";
import {
  hashSeed,
  SKETCH_HATCHES,
  sketchDoubleCircle,
} from "../shared/sketch";
import "./retrieval-graph.css";

type NodeKind = "query" | "memory" | "wiki" | "trip" | "new" | "space";

type GraphNode = {
  id: string;
  label: string;
  fullText: string;
  kind: NodeKind;
  x: number;
  y: number;
  r: number;
  seed: number;
  memoryId?: string;
  dashed?: boolean;
};

function trimLabel(text: string, max = 8): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : clean;
}

function layoutSatellites(count: number): Array<{ x: number; y: number }> {
  if (count <= 0) return [];
  const cx = 140;
  const cy = 112;
  const rx = count <= 3 ? 82 : 90;
  const ry = count <= 3 ? 68 : 74;
  const startAngle = -Math.PI / 2;
  return Array.from({ length: count }, (_, i) => {
    const angle = startAngle + (2 * Math.PI * i) / count;
    return {
      x: Math.round(cx + rx * Math.cos(angle)),
      y: Math.round(cy + ry * Math.sin(angle)),
    };
  });
}

function arcPath(ax: number, ay: number, bx: number, by: number, bend: number) {
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy) || 1;
  const cx = mx - (dy / len) * bend;
  const cy = my + (dx / len) * bend;
  return `M ${ax} ${ay} Q ${cx} ${cy} ${bx} ${by}`;
}

function hatchIdFor(kind: NodeKind): string {
  if (kind === "query" || kind === "space") return "space";
  if (kind === "memory") return "decision";
  if (kind === "wiki") return "wiki";
  if (kind === "trip") return "trip";
  return "new";
}

export function RetrievalGraph({
  searching,
  pendingQuestion,
  pendingRefs,
  activeTurn,
  recentMemories,
  newItems,
  spaceName,
  onSelectMemory,
  onInspectTurn,
}: {
  searching: boolean;
  pendingQuestion?: string;
  pendingRefs?: Reference[];
  activeTurn?: Turn;
  recentMemories: Memory[];
  newItems: MemoryNoticeItem[];
  spaceName: string;
  onSelectMemory: (id: string) => void;
  onInspectTurn?: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const { center, satellites, mode } = useMemo(() => {
    const rawRefs: Array<{
      id: string;
      label: string;
      fullText: string;
      kind: NodeKind;
      memoryId?: string;
      dashed?: boolean;
    }> = [];

    const memoryById = new Map(recentMemories.map((m) => [m.id, m]));
    const seen = new Set<string>();

    if (searching) {
      for (const ref of pendingRefs ?? []) {
        if (rawRefs.length >= 6) break;
        if (ref.kind === "memory") {
          const key = `m:${ref.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const full = ref.excerpt || t(ref.category);
          rawRefs.push({
            id: key,
            label: trimLabel(full, 7),
            fullText: full,
            kind: "memory",
            memoryId: ref.id,
          });
        } else if (ref.kind === "wiki") {
          const key = `w:${ref.title}`;
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(ref.title, 7),
            fullText: ref.title,
            kind: "wiki",
          });
        } else if (ref.kind === "trip") {
          const key = "trip";
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(t("tripRef"), 7),
            fullText: t("tripRef"),
            kind: "trip",
            memoryId: "trip",
          });
        }
      }
    } else if (activeTurn) {
      for (const ref of activeTurn.context?.sent ?? []) {
        if (rawRefs.length >= 6) break;
        if (ref.kind === "memory") {
          const key = `m:${ref.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const full = memoryById.get(ref.id)?.text || t(ref.category);
          rawRefs.push({
            id: key,
            label: trimLabel(full, 7),
            fullText: full,
            kind: "memory",
            memoryId: ref.id,
          });
        } else if (ref.kind === "wiki") {
          const key = `w:${ref.title}`;
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(ref.title, 7),
            fullText: ref.title,
            kind: "wiki",
          });
        } else if (ref.kind === "trip") {
          const key = "trip";
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(t("tripRef"), 7),
            fullText: t("tripRef"),
            kind: "trip",
            memoryId: "trip",
          });
        }
      }
      for (const ref of activeTurn.references ?? []) {
        if (rawRefs.length >= 6) break;
        if (ref.kind === "wiki") {
          const key = `w:${ref.title}`;
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(ref.title, 7),
            fullText: ref.title,
            kind: "wiki",
          });
        } else if (ref.kind === "trip") {
          const key = "trip";
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(t("tripRef"), 7),
            fullText: t("tripRef"),
            kind: "trip",
            memoryId: "trip",
          });
        }
      }
      for (const localRef of activeTurn.context?.localRelated ?? []) {
        if (rawRefs.length >= 6) break;
        const key = `m:${localRef.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const full = memoryById.get(localRef.id)?.text || t(localRef.category);
        rawRefs.push({
          id: key,
          label: trimLabel(full, 7),
          fullText: full,
          kind: "memory",
          memoryId: localRef.id,
          dashed: true,
        });
      }
    }

    for (const item of newItems) {
      if (rawRefs.length >= 6) break;
      const key = `m:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const full = item.title || item.body;
      rawRefs.push({
        id: key,
        label: trimLabel(full, 7),
        fullText: full,
        kind: "new",
        memoryId: item.id,
        dashed: true,
      });
    }

    const questionText = searching ? pendingQuestion : activeTurn?.question;

    if (searching || rawRefs.length > 0) {
      const coords = layoutSatellites(rawRefs.length);
      const full = questionText || t("retrievalGraphCurrent");
      const centerNode: GraphNode = {
        id: "center",
        label: trimLabel(full, 7),
        fullText: full,
        kind: "query",
        x: 140,
        y: 112,
        r: 31,
        seed: hashSeed(`q:${full}`),
      };
      const satNodes: GraphNode[] = rawRefs.map((item, idx) => ({
        ...item,
        x: coords[idx].x,
        y: coords[idx].y,
        r: 25,
        seed: hashSeed(item.id),
      }));
      return {
        center: centerNode,
        satellites: satNodes,
        mode: searching ? ("searching" as const) : ("active" as const),
      };
    }

    if (recentMemories.length > 0) {
      const top = recentMemories.slice(0, 5);
      const coords =
        top.length === 1
          ? [{ x: 140, y: 112 }]
          : top.length === 2
            ? [
                { x: 92, y: 102 },
                { x: 188, y: 122 },
              ]
            : layoutSatellites(top.length);
      const satNodes: GraphNode[] = top.map((m, idx) => ({
        id: `m:${m.id}`,
        label: trimLabel(m.text, 7),
        fullText: m.text,
        kind: "memory",
        memoryId: m.id,
        x: coords[idx].x,
        y: coords[idx].y,
        r: top.length <= 2 ? 30 : 25,
        seed: hashSeed(m.id),
      }));
      return {
        center: undefined,
        satellites: satNodes,
        mode: "idle" as const,
      };
    }

    return {
      center: undefined,
      satellites: [] as GraphNode[],
      mode: "empty" as const,
    };
  }, [
    searching,
    pendingQuestion,
    pendingRefs,
    activeTurn,
    recentMemories,
    newItems,
    spaceName,
    t,
  ]);

  const statusText =
    mode === "searching"
      ? t("retrievalGraphSearching")
      : mode === "active"
        ? t("retrievalGraphActive", { count: satellites.length })
        : mode === "idle"
          ? t("retrievalGraphIdle")
          : "";

  const centerStrokes = center
    ? sketchDoubleCircle(center.r, center.seed, 1.3)
    : null;

  return (
    <section
      className={`retrieval-graph-panel${searching ? " is-searching" : ""}`}
      aria-label={t("retrievalGraphTitle")}
    >
      <button
        type="button"
        className="retrieval-graph-header"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="retrieval-graph-title">
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Sparkles size={13} className="rg-sparkle-icon" />
          <span>{t("retrievalGraphTitle")}</span>
        </span>
        {statusText && (
          <span className={`retrieval-graph-status mode-${mode}`}>
            {mode === "searching" && <i className="retrieval-pulse-dot" />}
            {statusText}
          </span>
        )}
      </button>

      {open && (
        <div className="retrieval-graph-body">
          {center || satellites.length > 0 ? (
            <>
              <svg
                viewBox="0 0 280 224"
                className="retrieval-graph-svg"
                role="img"
                aria-label={t("retrievalGraphTitle")}
              >
                <defs>
                  <pattern
                    id="rg-dot-grid"
                    width="18"
                    height="18"
                    patternUnits="userSpaceOnUse"
                  >
                    <circle
                      cx="1"
                      cy="1"
                      r="0.8"
                      fill="rgba(168, 152, 134, 0.22)"
                    />
                  </pattern>
                  {SKETCH_HATCHES.map((h) => (
                    <pattern
                      key={h.id}
                      id={`rg-hatch-${h.id}`}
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
                        strokeWidth="1.2"
                        strokeOpacity={h.opacity}
                      />
                    </pattern>
                  ))}
                  <radialGradient id="rg-label-wash" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="rgba(255, 254, 251, 0.92)" />
                    <stop offset="70%" stopColor="rgba(255, 254, 251, 0.7)" />
                    <stop offset="100%" stopColor="rgba(255, 254, 251, 0)" />
                  </radialGradient>
                </defs>

                <rect width="100%" height="100%" fill="url(#rg-dot-grid)" />

                {center &&
                  satellites.map((node, idx) => {
                    const active =
                      hoveredId === null ||
                      hoveredId === node.id ||
                      hoveredId === "center";
                    const path = arcPath(
                      center.x,
                      center.y,
                      node.x,
                      node.y,
                      idx % 2 === 0 ? 11 : -11,
                    );
                    return (
                      <g key={`edge:${node.id}`} style={{ opacity: active ? 1 : 0.2 }}>
                        <path
                          d={path}
                          className={`rg-edge kind-${node.kind}${node.dashed ? " dashed" : ""}`}
                        />
                        {(searching || hoveredId === node.id) && (
                          <path d={path} className="rg-edge-flow" />
                        )}
                      </g>
                    );
                  })}

                {satellites.map((node) => {
                  const active = hoveredId === null || hoveredId === node.id;
                  const [sA, sB] = sketchDoubleCircle(node.r, node.seed, 1.2);
                  const interactive = !!node.memoryId;
                  return (
                    <g
                      key={node.id}
                      transform={`translate(${node.x}, ${node.y})`}
                      className={`rg-node kind-${node.kind}${interactive ? " clickable" : ""}${hoveredId === node.id ? " hovered" : ""}`}
                      style={{ opacity: active ? 1 : 0.28 }}
                      role={interactive ? "button" : undefined}
                      tabIndex={interactive ? 0 : undefined}
                      aria-label={interactive ? node.fullText : undefined}
                      onMouseEnter={() => setHoveredId(node.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onFocus={() => setHoveredId(node.id)}
                      onBlur={() =>
                        setHoveredId((cur) => (cur === node.id ? null : cur))
                      }
                      onKeyDown={(e) => {
                        if (
                          interactive &&
                          (e.key === "Enter" || e.key === " ")
                        ) {
                          e.preventDefault();
                          onSelectMemory(node.memoryId!);
                        }
                      }}
                      onClick={() => {
                        if (node.memoryId) onSelectMemory(node.memoryId);
                      }}
                    >
                      <g className="rg-node-inner">
                        <circle r={node.r - 1} className="rg-paper-base" />
                        <circle
                          r={node.r - 1.5}
                          fill={`url(#rg-hatch-${hatchIdFor(node.kind)})`}
                        />
                        <circle r={node.r * 0.78} fill="url(#rg-label-wash)" />
                        <path
                          d={sA}
                          className="rg-sketch-stroke primary"
                          strokeDasharray={node.dashed ? "4 3" : undefined}
                        />
                        <path d={sB} className="rg-sketch-stroke secondary" />
                        <text y={3.5} textAnchor="middle" className="rg-label">
                          {node.label}
                        </text>
                      </g>
                    </g>
                  );
                })}

                {center && centerStrokes && (
                  <g
                    transform={`translate(${center.x}, ${center.y})`}
                    className={`rg-node kind-${center.kind}${onInspectTurn && mode === "active" ? " clickable" : ""}`}
                    role={onInspectTurn && mode === "active" ? "button" : undefined}
                    tabIndex={onInspectTurn && mode === "active" ? 0 : undefined}
                    aria-label={
                      onInspectTurn && mode === "active"
                        ? center.fullText
                        : undefined
                    }
                    onMouseEnter={() => setHoveredId("center")}
                    onMouseLeave={() => setHoveredId(null)}
                    onFocus={() => setHoveredId("center")}
                    onBlur={() =>
                      setHoveredId((cur) => (cur === "center" ? null : cur))
                    }
                    onKeyDown={(e) => {
                      if (
                        mode === "active" &&
                        onInspectTurn &&
                        (e.key === "Enter" || e.key === " ")
                      ) {
                        e.preventDefault();
                        onInspectTurn();
                      }
                    }}
                    onClick={() => {
                      if (mode === "active" && onInspectTurn) onInspectTurn();
                    }}
                  >
                    {searching && (
                      <>
                        <circle r={center.r} className="rg-ripple r1" />
                        <circle r={center.r} className="rg-ripple r2" />
                      </>
                    )}
                    <g className="rg-node-inner">
                      <circle r={center.r - 1} className="rg-paper-base" />
                      <circle
                        r={center.r - 1.5}
                        fill="url(#rg-hatch-space)"
                      />
                      <circle r={center.r * 0.78} fill="url(#rg-label-wash)" />
                      <path
                        d={centerStrokes[0]}
                        className="rg-sketch-stroke primary"
                      />
                      <path
                        d={centerStrokes[1]}
                        className="rg-sketch-stroke secondary"
                      />
                      <text y={4} textAnchor="middle" className="rg-label rg-center-label">
                        {center.label}
                      </text>
                    </g>
                  </g>
                )}
              </svg>

              {satellites.length > 0 && (
                <div className="rg-chip-list">
                  {satellites.map((node) => (
                    <button
                      key={`chip:${node.id}`}
                      type="button"
                      className={`rg-chip kind-${node.kind}${hoveredId === node.id ? " hovered" : ""}`}
                      onMouseEnter={() => setHoveredId(node.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onClick={() => {
                        if (node.memoryId) onSelectMemory(node.memoryId);
                      }}
                    >
                      <i className="rg-chip-dot" aria-hidden="true" />
                      <span className="truncate">{node.fullText}</span>
                    </button>
                  ))}
                </div>
              )}

              <small className="retrieval-graph-hint">
                {t("retrievalGraphHint")}
              </small>
            </>
          ) : (
            <p className="retrieval-graph-empty">{t("retrievalGraphEmpty")}</p>
          )}
        </div>
      )}
    </section>
  );
}
