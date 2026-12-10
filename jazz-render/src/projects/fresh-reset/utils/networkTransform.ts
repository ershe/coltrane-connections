import { NETWORK_DATA_CONFIG } from "../constants/networkGraph.ts";
import type {
  MusicianGraphData,
  MusicianLink,
  MusicianNode,
  MusicianRole,
  RawNetworkData,
  RawNetworkMusician,
  RawNetworkRelationship,
  RecordClump,
} from "../types/network";

interface RoleKeywordRule {
  readonly role: MusicianRole;
  readonly keywords: readonly string[];
}

const INSTRUMENT_ROLE_RULES: readonly RoleKeywordRule[] = [
  { role: "Saxophone", keywords: ["sax"] },
  { role: "Trumpet", keywords: ["trumpet", "cornet", "flugelhorn"] },
  { role: "Piano", keywords: ["piano", "organ", "key"] },
  { role: "Bass", keywords: ["bass"] },
  { role: "Drums", keywords: ["drum", "percussion"] },
  { role: "Trombone", keywords: ["trombone"] },
];

interface SessionAccumulator {
  readonly musicianIds: string[];
  readonly albumTitle: string | null;
  readonly releaseYear: number | null;
}

interface RecordAccumulator {
  readonly title: string;
  releaseYear: number | null;
  readonly musicianIds: Set<string>;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isFinite(value));
}

function isRawNetworkMusician(value: unknown): value is RawNetworkMusician {
  return (
    isObjectRecord(value) &&
    typeof value.id === "number" &&
    typeof value.name === "string" &&
    typeof value.primary_instrument === "string" &&
    isOptionalFiniteNumber(value.x) &&
    isOptionalFiniteNumber(value.y) &&
    isOptionalFiniteNumber(value.z)
  );
}

function isRawNetworkRelationship(
  value: unknown,
): value is RawNetworkRelationship {
  return (
    isObjectRecord(value) &&
    typeof value.session_id === "number" &&
    typeof value.musician_id === "number" &&
    typeof value.instrument === "string" &&
    typeof value.role === "string" &&
    (value.session_date === null || typeof value.session_date === "string")
  );
}

/**
 * Validates raw network JSON at the fetch boundary.
 */
export function parseRawNetworkData(payload: unknown): RawNetworkData {
  if (
    !isObjectRecord(payload) ||
    !Array.isArray(payload.musicians) ||
    !Array.isArray(payload.relationships)
  ) {
    throw new Error("Invalid network payload: missing musicians or relationships");
  }

  if (!payload.musicians.every(isRawNetworkMusician)) {
    throw new Error("Invalid network payload: malformed musician entry");
  }

  if (!payload.relationships.every(isRawNetworkRelationship)) {
    throw new Error("Invalid network payload: malformed relationship entry");
  }

  return {
    musicians: payload.musicians,
    relationships: payload.relationships,
  };
}

/**
 * Maps a raw instrument string to a canonical visualization role.
 */
export function mapInstrumentToRole(instrument: string): MusicianRole {
  const lower = instrument.toLowerCase();
  for (const rule of INSTRUMENT_ROLE_RULES) {
    if (rule.keywords.some((keyword) => lower.includes(keyword))) {
      return rule.role;
    }
  }
  return "Other";
}

function extractValidSessionYear(rel: RawNetworkRelationship): number | null {
  const dateYear = rel.session_date
    ? Number.parseInt(rel.session_date.slice(0, 4), 10)
    : Number.NaN;
  const candidateYear = Number.isFinite(dateYear)
    ? dateYear
    : (rel.release_year ?? Number.NaN);

  if (
    Number.isFinite(candidateYear) &&
    candidateYear >= NETWORK_DATA_CONFIG.minSessionYear &&
    candidateYear <= NETWORK_DATA_CONFIG.maxSessionYear
  ) {
    return candidateYear;
  }
  return null;
}

function buildCollaborationLinks(
  sessionsMap: ReadonlyMap<number, SessionAccumulator>,
): MusicianLink[] {
  const linkMap = new Map<string, MusicianLink>();

  for (const session of sessionsMap.values()) {
    const { musicianIds, albumTitle } = session;
    for (let i = 0; i < musicianIds.length; i++) {
      for (let j = i + 1; j < musicianIds.length; j++) {
        const first = musicianIds[i];
        const second = musicianIds[j];
        const [source, target] = first < second ? [first, second] : [second, first];
        const linkKey = `${source}::${target}`;

        const existing = linkMap.get(linkKey);
        if (existing) {
          existing.weight += 1;
          if (albumTitle && !existing.albums.includes(albumTitle)) {
            existing.albums.push(albumTitle);
          }
        } else {
          linkMap.set(linkKey, {
            source,
            target,
            weight: 1,
            albums: albumTitle ? [albumTitle] : [],
          });
        }
      }
    }
  }

  return Array.from(linkMap.values());
}

function buildSortedRecordClumps(
  recordMap: ReadonlyMap<string, RecordAccumulator>,
): RecordClump[] {
  return Array.from(recordMap.values())
    .filter(
      (record) =>
        record.musicianIds.size >= NETWORK_DATA_CONFIG.minMusiciansPerRecordClump,
    )
    .map((record) => ({
      id: record.title,
      title: record.title,
      releaseYear: record.releaseYear,
      musicianIds: Array.from(record.musicianIds),
    }))
    .sort((a, b) => {
      const yearA = a.releaseYear ?? NETWORK_DATA_CONFIG.unknownYearSortFallback;
      const yearB = b.releaseYear ?? NETWORK_DATA_CONFIG.unknownYearSortFallback;
      if (yearA !== yearB) return yearA - yearB;
      return a.title.localeCompare(b.title);
    });
}

/**
 * Transforms raw musician and session relationship rows into a 3D graph dataset.
 */
export function transformNetworkJsonToGraph(
  raw: RawNetworkData | null,
): MusicianGraphData {
  if (!raw) {
    return { nodes: [], links: [], records: [] };
  }

  const nodeMap = new Map<string, MusicianNode>();
  const musicianSessionsMap = new Map<string, Set<number>>();
  const musicianYearsMap = new Map<string, number[]>();

  for (const musician of raw.musicians) {
    const id = String(musician.id);
    const isColtrane =
      musician.name.toLowerCase() === NETWORK_DATA_CONFIG.coltraneCanonicalName;
    nodeMap.set(id, {
      id,
      name: musician.name,
      role: mapInstrumentToRole(musician.primary_instrument || ""),
      instruments: musician.primary_instrument ? [musician.primary_instrument] : [],
      sessionCount: 0,
      albums: [],
      earliestYear: null,
      medianYear: null,
      isColtrane,
      ...(isColtrane
        ? { x: 0, y: 0, z: 0, fx: 0, fy: 0, fz: 0 }
        : musician.x !== undefined &&
            musician.y !== undefined &&
            musician.z !== undefined
          ? { x: musician.x, y: musician.y, z: musician.z }
          : {}),
    });
    musicianSessionsMap.set(id, new Set());
    musicianYearsMap.set(id, []);
  }

  const sessionsMap = new Map<number, SessionAccumulator>();
  const recordMap = new Map<string, RecordAccumulator>();

  for (const rel of raw.relationships) {
    const musicianId = String(rel.musician_id);
    const node = nodeMap.get(musicianId);
    if (!node) continue;

    const sessions = musicianSessionsMap.get(musicianId);
    const years = musicianYearsMap.get(musicianId);
    if (sessions && years && !sessions.has(rel.session_id)) {
      sessions.add(rel.session_id);
      node.sessionCount = sessions.size;

      const validYear = extractValidSessionYear(rel);
      if (validYear !== null) {
        years.push(validYear);
      }
    }

    if (rel.instrument && !node.instruments.includes(rel.instrument)) {
      node.instruments.push(rel.instrument);
    }
    if (rel.album_title && !node.albums.includes(rel.album_title)) {
      node.albums.push(rel.album_title);
    }

    const sessionEntry = sessionsMap.get(rel.session_id);
    if (sessionEntry) {
      if (!sessionEntry.musicianIds.includes(musicianId)) {
        sessionEntry.musicianIds.push(musicianId);
      }
    } else {
      sessionsMap.set(rel.session_id, {
        musicianIds: [musicianId],
        albumTitle: rel.album_title ?? null,
        releaseYear: rel.release_year ?? null,
      });
    }

    if (rel.album_title) {
      const existingRecord = recordMap.get(rel.album_title);
      if (existingRecord) {
        existingRecord.musicianIds.add(musicianId);
        if (!existingRecord.releaseYear && rel.release_year) {
          existingRecord.releaseYear = rel.release_year;
        }
      } else {
        recordMap.set(rel.album_title, {
          title: rel.album_title,
          releaseYear: rel.release_year ?? null,
          musicianIds: new Set([musicianId]),
        });
      }
    }
  }

  const connectedNodes = Array.from(nodeMap.values())
    .filter((node) => node.sessionCount > 0)
    .map((node) => {
      const years = musicianYearsMap.get(node.id) ?? [];
      if (years.length === 0) return node;

      const sortedYears = [...years].sort((a, b) => a - b);
      return {
        ...node,
        earliestYear: sortedYears[0],
        medianYear: sortedYears[Math.floor(sortedYears.length / 2)],
      };
    });

  return {
    nodes: connectedNodes,
    links: buildCollaborationLinks(sessionsMap),
    records: buildSortedRecordClumps(recordMap),
  };
}
