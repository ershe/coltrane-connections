import type { TimelineYear } from "@/types";

const TIMELINE_ENDPOINT = "/api/timeline";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTimelineYear(value: unknown): value is TimelineYear {
  if (!isRecord(value)) return false;
  if (typeof value.year !== "number" || !Array.isArray(value.musicians)) {
    return false;
  }
  return value.musicians.every(
    (musician) =>
      isRecord(musician) &&
      typeof musician.id === "number" &&
      typeof musician.name === "string" &&
      Array.isArray(musician.albums),
  );
}

/**
 * Fetches and validates the chronological Coltrane discography timeline.
 */
export async function fetchArchivedTimelineData(): Promise<TimelineYear[]> {
  const response = await fetch(TIMELINE_ENDPOINT);

  if (!response.ok) {
    throw new Error(`Timeline request failed with status ${response.status}`);
  }

  const payload: unknown = await response.json();
  if (!Array.isArray(payload) || !payload.every(isTimelineYear)) {
    throw new Error("Invalid timeline payload received from server");
  }

  return payload;
}
