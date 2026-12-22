import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import type { Reference } from "@agent-runtime/context/references";
import type { Memory } from "@agent-runtime/memory/records";
import type { MemoryNoticeItem } from "@agent-runtime/memory/projection";
import type { Turn } from "./session";
import "./retrieval-graph.css";

type NodeKind = "query" | "memory" | "wiki" | "trip" | "new" | "space";

type GraphNode = {
  id: string;
  label: string;
  kind: NodeKind;
  x: number;
  y: number;
  memoryId?: string;
  dashed?: boolean;
};

function trimLabel(text: string, max = 12): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const chars = Array.from(clean);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : clean;
}

function layoutSatellites(count: number): Array<{ x: number; y: number }> {
  if (count <= 0) return [];
  const cx = 120;
  const cy = 78;
  const rx = 80;
  const ry = 52;
  const startAngle = -Math.PI / 2;
  return Array.from({ length: count }, (_, i) => {
    const angle = startAngle + (2 * Math.PI * i) / count;
    return {
      x: Math.round(cx + rx * Math.cos(angle)),
      y: Math.round(cy + ry * Math.sin(angle)),
    };
  });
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
          rawRefs.push({
            id: key,
            label: trimLabel(ref.excerpt || t(ref.category), 11),
            kind: "memory",
            memoryId: ref.id,
          });
        } else if (ref.kind === "wiki") {
          const key = `w:${ref.title}`;
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(ref.title, 11),
            kind: "wiki",
          });
        } else if (ref.kind === "trip") {
          const key = "trip";
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(t("tripRef"), 11),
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
          const mem = memoryById.get(ref.id);
          rawRefs.push({
            id: key,
            label: trimLabel(mem?.text || t(ref.category), 11),
            kind: "memory",
            memoryId: ref.id,
          });
        } else if (ref.kind === "wiki") {
          const key = `w:${ref.title}`;
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(ref.title, 11),
            kind: "wiki",
          });
        } else if (ref.kind === "trip") {
          const key = "trip";
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(t("tripRef"), 11),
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
            label: trimLabel(ref.title, 11),
            kind: "wiki",
          });
        } else if (ref.kind === "trip") {
          const key = "trip";
          if (seen.has(key)) continue;
          seen.add(key);
          rawRefs.push({
            id: key,
            label: trimLabel(t("tripRef"), 11),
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
        const mem = memoryById.get(localRef.id);
        rawRefs.push({
          id: key,
          label: trimLabel(mem?.text || t(localRef.category), 11),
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
      rawRefs.push({
        id: key,
        label: trimLabel(item.title || item.body, 11),
        kind: "new",
        memoryId: item.id,
        dashed: true,
      });
    }

    const questionText = searching ? pendingQuestion : activeTurn?.question;

    if (searching || rawRefs.length > 0) {
      const coords = layoutSatellites(rawRefs.length);
      const centerNode: GraphNode = {
        id: "center",
        label: trimLabel(questionText || t("retrievalGraphCurrent"), 10),
        kind: "query",
        x: 120,
        y: 78,
      };
      const satNodes: GraphNode[] = rawRefs.map((item, idx) => ({
        ...item,
        x: coords[idx].x,
        y: coords[idx].y,
      }));
      return {
        center: centerNode,
        satellites: satNodes,
        mode: searching ? ("searching" as const) : ("active" as const),
      };
    }

    if (recentMemories.length > 0) {
      const top = recentMemories.slice(0, 5);
      const coords = layoutSatellites(top.length);
      const centerNode: GraphNode = {
        id: "center",
        label: trimLabel(spaceName || t("memory"), 10),
        kind: "space",
        x: 120,
        y: 78,
      };
      const satNodes: GraphNode[] = top.map((m, idx) => ({
        id: `m:${m.id}`,
        label: trimLabel(m.text, 11),
        kind: "memory",
        memoryId: m.id,
        x: coords[idx].x,
        y: coords[idx].y,
      }));
      return {
        center: centerNode,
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
          <Sparkles size={13} />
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
          {center ? (
            <>
              <svg
                viewBox="0 0 240 156"
                className="retrieval-graph-svg"
                role="img"
                aria-label={t("retrievalGraphTitle")}
              >
                <defs>
                  <pattern
                    id="rg-dot-grid"
                    width="16"
                    height="16"
                    patternUnits="userSpaceOnUse"
                  >
                    <circle
                      cx="1"
                      cy="1"
                      r="0.8"
                      fill="rgba(120, 96, 68, 0.16)"
                    />
                  </pattern>
                </defs>
                <rect width="100%" height="100%" fill="url(#rg-dot-grid)" />

                {satellites.map((node) => {
                  const active =
                    hoveredId === null ||
                    hoveredId === node.id ||
                    hoveredId === "center";
                  return (
                    <line
                      key={`edge:${node.id}`}
                      x1={center.x}
                      y1={center.y}
                      x2={node.x}
                      y2={node.y}
                      className={`rg-edge kind-${node.kind}${node.dashed ? " dashed" : ""}${searching ? " animated" : ""}`}
                      style={{ opacity: active ? 1 : 0.22 }}
                    />
                  );
                })}

                {satellites.map((node) => {
                  const active = hoveredId === null || hoveredId === node.id;
                  return (
                    <g
                      key={node.id}
                      transform={`translate(${node.x}, ${node.y})`}
                      className={`rg-node kind-${node.kind}${node.memoryId ? " clickable" : ""}`}
                      style={{ opacity: active ? 1 : 0.32 }}
                      onMouseEnter={() => setHoveredId(node.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onClick={() => {
                        if (node.memoryId) onSelectMemory(node.memoryId);
                      }}
                    >
                      <rect
                        x={-34}
                        y={-11}
                        width={68}
                        height={22}
                        rx={11}
                        className="rg-pill"
                      />
                      <text y={3.5} textAnchor="middle" className="rg-label">
                        {node.label}
                      </text>
                    </g>
                  );
                })}

                <g
                  transform={`translate(${center.x}, ${center.y})`}
                  className={`rg-node kind-${center.kind}${onInspectTurn && mode === "active" ? " clickable" : ""}`}
                  onMouseEnter={() => setHoveredId("center")}
                  onMouseLeave={() => setHoveredId(null)}
                  onClick={() => {
                    if (mode === "active" && onInspectTurn) onInspectTurn();
                  }}
                >
                  {searching && (
                    <circle r={24} className="rg-center-halo" />
                  )}
                  <rect
                    x={-38}
                    y={-13}
                    width={76}
                    height={26}
                    rx={13}
                    className="rg-pill rg-center-pill"
                  />
                  <text y={4} textAnchor="middle" className="rg-label rg-center-label">
                    {center.label}
                  </text>
                </g>
              </svg>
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
