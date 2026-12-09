/**
 * Where a visitor came from, taken from `?utm_source=`. Only the sources the app compares are kept by name (edit the
 * list to suit the app's outreach); anything else is "other", so a visitor can't make up rows in the counts.
 */
export const TRAFFIC_SOURCES = ["ads", "direct-note", "none", "other"] as const;
export type TrafficSource = (typeof TRAFFIC_SOURCES)[number];

export function trafficSource(value: string | null | undefined): TrafficSource {
  const source = value?.trim().toLowerCase();
  if (!source) return "none";
  return TRAFFIC_SOURCES.find((known) => known === source) ?? "other";
}
