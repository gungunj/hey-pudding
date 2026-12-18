import { useMemo } from "react";

export type GraphNodeKind = "event" | "note" | "chat" | "concept" | "task" | "suggestion";

export interface GraphNode {
  id: string;
  label: string;
  sub?: string;
  kind: GraphNodeKind;
  x: number;
  y: number;
  linkedDocId?: string;
  linkedMemoryId?: string;
  sourceQuote?: string;
  forgotten?: boolean;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  relation: string;
  dashed?: boolean;
  crossTopic?: boolean;
}

export function MemoryGraph({
  nodes,
  edges,
  selectedId,
  activeIds,
  compact = false,
  onSelect,
}: {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedId?: string | null;
  activeIds?: string[];
  compact?: boolean;
  onSelect?: (node: GraphNode) => void;
}) {
  const focusSet = useMemo(() => {
    const set = new Set<string>();
    if (selectedId) {
      set.add(selectedId);
      for (const e of edges) {
        if (e.from === selectedId) set.add(e.to);
        if (e.to === selectedId) set.add(e.from);
      }
    } else if (activeIds && activeIds.length > 0) {
      for (const id of activeIds) set.add(id);
    }
    return set;
  }, [selectedId, activeIds, edges]);

  const hasFocus = focusSet.size > 0;
  const nodeMap = useMemo(
    () => new Map(nodes.map((n) => [n.id, n])),
    [nodes],
  );

  const viewBox = compact ? "0 0 380 260" : "0 0 680 390";

  return (
    <div className={`pa-graph-wrap ${compact ? "compact" : ""}`}>
      <svg viewBox={viewBox} className="pa-graph-svg" role="img" aria-label="Memory relation graph">
        {/* Subtle dot grid */}
        <defs>
          <pattern
            id={compact ? "pa-grid-sm" : "pa-grid-lg"}
            width="20"
            height="20"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="1" cy="1" r="0.9" fill="rgba(120, 96, 68, 0.14)" />
          </pattern>
        </defs>
        <rect
          width="100%"
          height="100%"
          fill={`url(#${compact ? "pa-grid-sm" : "pa-grid-lg"})`}
        />

        {/* Edges */}
        {edges.map((edge) => {
          const a = nodeMap.get(edge.from);
          const b = nodeMap.get(edge.to);
          if (!a || !b) return null;

          const isEdgeHighlighted = selectedId
            ? edge.from === selectedId || edge.to === selectedId
            : hasFocus && focusSet.has(edge.from) && focusSet.has(edge.to);

          const isDimmed = hasFocus && !isEdgeHighlighted;
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;

          return (
            <g
              key={edge.id}
              style={{
                opacity: isDimmed ? 0.2 : 1,
                transition: "opacity 0.24s ease",
              }}
            >
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke={
                  isEdgeHighlighted
                    ? "#c8741e"
                    : edge.crossTopic
                      ? "#a68560"
                      : "#cfc5b8"
                }
                strokeWidth={isEdgeHighlighted ? 2.2 : 1.4}
                strokeDasharray={edge.dashed ? "5 4" : edge.crossTopic ? "3 3" : undefined}
              />
              {/* Edge Relation Label */}
              <g transform={`translate(${mx}, ${my})`}>
                <rect
                  x={-(edge.relation.length * 5.2 + 8)}
                  y={-9}
                  width={edge.relation.length * 10.4 + 16}
                  height={18}
                  rx={5}
                  fill={isEdgeHighlighted ? "#fbf1e2" : "#fdfbf7"}
                  stroke={isEdgeHighlighted ? "rgba(200,116,30,0.4)" : "rgba(120,96,68,0.14)"}
                  strokeWidth={1}
                />
                <text
                  textAnchor="middle"
                  dy="3.5"
                  fontSize="9.5"
                  fontWeight={isEdgeHighlighted ? 600 : 400}
                  fill={isEdgeHighlighted ? "#9e510c" : "#7b7166"}
                >
                  {edge.relation}
                </text>
              </g>
            </g>
          );
        })}

        {/* Nodes */}
        {nodes.map((node) => {
          const isPrimary =
            selectedId === node.id || (!selectedId && activeIds?.includes(node.id));
          const isRelated = hasFocus && focusSet.has(node.id);
          const isDimmed = hasFocus && !isRelated;
          const r = node.kind === "event" ? (compact ? 25 : 32) : compact ? 20 : 24;

          const fill = node.forgotten
            ? "#f5f2ec"
            : isPrimary
              ? "#fbf1e2"
              : node.kind === "event"
                ? "#fffaf0"
                : node.kind === "note"
                  ? "#f6f8fc"
                  : node.kind === "task"
                    ? "#f1f8f4"
                    : "#ffffff";

          const stroke = node.forgotten
            ? "#cfc5b8"
            : isPrimary
              ? "#c8741e"
              : isRelated
                ? "#d99243"
                : node.kind === "note"
                  ? "#b8c4de"
                  : node.kind === "task"
                    ? "#a7cfb9"
                    : "#d5ccc0";

          return (
            <g
              key={node.id}
              transform={`translate(${node.x}, ${node.y})`}
              style={{
                cursor: onSelect ? "pointer" : "default",
                opacity: isDimmed ? 0.28 : 1,
                transition: "opacity 0.24s ease",
              }}
              onClick={() => onSelect?.(node)}
            >
              {isPrimary && (
                <circle
                  r={r + 5}
                  fill="none"
                  stroke="rgba(200, 116, 30, 0.24)"
                  strokeWidth="4"
                />
              )}
              <circle
                r={r}
                fill={fill}
                stroke={stroke}
                strokeWidth={isPrimary ? 2.4 : 1.5}
                strokeDasharray={
                  node.kind === "suggestion" || node.forgotten ? "4 3" : undefined
                }
              />
              <text
                textAnchor="middle"
                dy={node.sub && !compact ? "-1" : "3.5"}
                fontSize={node.kind === "event" ? (compact ? "10" : "11.5") : compact ? "9.5" : "10.5"}
                fontWeight={isPrimary || node.kind === "event" ? 650 : 500}
                fill={node.forgotten ? "#9a9085" : "#221d18"}
              >
                {node.label}
              </text>
              {node.sub && !compact && (
                <text
                  textAnchor="middle"
                  dy="13"
                  fontSize="9"
                  fill="#7b7166"
                >
                  {node.sub}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
