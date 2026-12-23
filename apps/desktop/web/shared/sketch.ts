//! Deterministic colored-pencil sketchy SVG path & hatch palette helpers.

export function hashSeed(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededNoise(seed: number, step: number): number {
  const x = Math.sin(seed * 0.001 + step * 12.9898) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1; // [-1, 1]
}

/**
 * Generates a hand-drawn closed circle path centered at (0, 0) with subtle
 * colored-pencil wobble and natural start/end overlap.
 */
export function sketchCirclePath(
  r: number,
  seed: number,
  wobble = 1.6,
  extraArc = 0.24,
): string {
  const steps = 16;
  const startAngle = seededNoise(seed, 0) * Math.PI;
  const totalAngle = Math.PI * 2 + extraArc;
  const pts: Array<{ x: number; y: number }> = [];

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const angle = startAngle + t * totalAngle;
    const dr = seededNoise(seed, i + 1) * wobble;
    const rx = r + dr;
    const ry = r + seededNoise(seed + 17, i + 3) * wobble;
    pts.push({
      x: +(Math.cos(angle) * rx).toFixed(2),
      y: +(Math.sin(angle) * ry).toFixed(2),
    });
  }

  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const curr = pts[i];
    const mx = +((prev.x + curr.x) / 2).toFixed(2);
    const my = +((prev.y + curr.y) / 2).toFixed(2);
    d += ` Q ${prev.x} ${prev.y} ${mx} ${my}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

/**
 * Generates two slightly offset sketchy strokes for an authentic double-pass
 * colored-pencil outline.
 */
export function sketchDoubleCircle(
  r: number,
  seed: number,
  wobble = 1.5,
): [string, string] {
  return [
    sketchCirclePath(r, seed, wobble, 0.28),
    sketchCirclePath(r + 0.6, seed + 97, wobble * 1.15, 0.16),
  ];
}

export const SKETCH_HATCHES = [
  { id: "space", stroke: "#e5a33c", angle: -32, spacing: 5.5, opacity: 0.24 },
  { id: "decision", stroke: "#6396c8", angle: -38, spacing: 5.5, opacity: 0.24 },
  { id: "event", stroke: "#78b865", angle: 34, spacing: 5.5, opacity: 0.24 },
  { id: "preference", stroke: "#9d75b8", angle: -26, spacing: 5.5, opacity: 0.24 },
  { id: "trip", stroke: "#5fb4a2", angle: 42, spacing: 5.5, opacity: 0.24 },
  { id: "wiki", stroke: "#5fb4a2", angle: 36, spacing: 5.2, opacity: 0.24 },
  { id: "new", stroke: "#e06f60", angle: -42, spacing: 5.2, opacity: 0.24 },
] as const;
