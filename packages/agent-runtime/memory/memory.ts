// Deterministic date, timezone, and trip identity utilities.
export type Source = { chat: number; step: number };
export type Trip = {
  version?: number;
  outbound?: boolean;
  source: Source;
  start: string;
  end: string;
  zone: string;
  routeOpen: boolean;
  confirmed: boolean;
  askedAt?: number;
  note?: string;
};
export function day(zone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  return ["year", "month", "day"]
    .map((k) => parts.find((p) => p.type === k)!.value)
    .join("-");
}
export function add(date: string, days: number) {
  const instant = new Date(date + "T00:00:00Z");
  instant.setUTCDate(instant.getUTCDate() + days);
  return instant.toISOString().slice(0, 10);
}
export function validDates(
  start: string,
  end: string,
  zone: string,
  now = new Date(),
) {
  const valid = (v: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    add(v, 0) === v;
  return valid(start) && valid(end) && start <= end && end >= day(zone, now);
}

export function tripId(source: Source): string {
  return `trip:${source.chat}:${source.step}`;
}

export function spaceLabel(
  scope: { id: string; label: string },
  t: (key: string) => string,
): string {
  if (scope.id === "personal" && scope.label === "Personal")
    return t("personalSpace");
  if (scope.id === "global" && scope.label === "Global")
    return t("globalSpace");
  return scope.label;
}
