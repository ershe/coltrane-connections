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
  { role: "Trombone", keywords: ["trombone"] },
  { role: "Flute", keywords: ["flute", "piccolo"] },
  { role: "Clarinet", keywords: ["clarinet"] },
  {
    role: "Piano",
    keywords: ["piano", "organ", "key", "accordion", "harpsichord", "celesta", "synth"],
  },
  { role: "Bass", keywords: ["bass"] },
  { role: "Guitar", keywords: ["guitar", "banjo", "ukulele", "mandolin"] },
  {
    role: "Drums",
    keywords: [
      "drum",
      "percussion",
      "conga",
      "bongo",
      "tabla",
      "timbale",
      "maraca",
      "tambourine",
      "cymbal",
      "gong",
    ],
  },
  {
    role: "Vibraphone",
    keywords: ["vibraphone", "vibes", "marimba", "xylophone"],
  },
  { role: "Strings", keywords: ["violin", "viola", "cello", "harp", "strings"] },
  { role: "Vocals", keywords: ["vocal", "voice", "singer"] },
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

function extractValidSessionDate(rel: RawNetworkRelationship): {
  year: number;
  fractionalYear: number;
} | null {
  const dateYear = rel.session_date
    ? Number.parseInt(rel.session_date.slice(0, 4), 10)
    : Number.NaN;
  const candidateYear = Number.isFinite(dateYear)
    ? dateYear
    : (rel.release_year ?? Number.NaN);

  if (
    !Number.isFinite(candidateYear) ||
    candidateYear < NETWORK_DATA_CONFIG.minSessionYear ||
    candidateYear > NETWORK_DATA_CONFIG.maxSessionYear
  ) {
    return null;
  }

  if (Number.isFinite(dateYear) && rel.session_date) {
    const rawMonth = Number.parseInt(rel.session_date.slice(5, 7), 10);
    const rawDay = Number.parseInt(rel.session_date.slice(8, 10), 10);
    const month = Number.isFinite(rawMonth)
      ? Math.max(1, Math.min(12, rawMonth))
      : 1;
    const day = Number.isFinite(rawDay) ? Math.max(1, Math.min(31, rawDay)) : 1;
    const fractionalYear = candidateYear + (month - 1) / 12 + (day - 1) / 365.25;
    return { year: candidateYear, fractionalYear };
  }

  return { year: candidateYear, fractionalYear: candidateYear };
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
  const musicianSessionYearsMap = new Map<string, number[]>();
  const musicianRoleCountsMap = new Map<string, Map<MusicianRole, number>>();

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
      earliestSessionYear: null,
      sessionYears: [],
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
    musicianSessionYearsMap.set(id, []);
    musicianRoleCountsMap.set(id, new Map());
  }

  const sessionsMap = new Map<number, SessionAccumulator>();
  const recordMap = new Map<string, RecordAccumulator>();

  for (const rel of raw.relationships) {
    const musicianId = String(rel.musician_id);
    const node = nodeMap.get(musicianId);
    if (!node) continue;

    const sessions = musicianSessionsMap.get(musicianId);
    const years = musicianYearsMap.get(musicianId);
    const sessionYears = musicianSessionYearsMap.get(musicianId);
    if (sessions && years && sessionYears && !sessions.has(rel.session_id)) {
      sessions.add(rel.session_id);
      node.sessionCount = sessions.size;

      const validDate = extractValidSessionDate(rel);
      if (validDate !== null) {
        years.push(validDate.year);
        sessionYears.push(validDate.fractionalYear);
      }
    }

    if (rel.instrument) {
      if (!node.instruments.includes(rel.instrument)) {
        node.instruments.push(rel.instrument);
      }
      const relRole = mapInstrumentToRole(rel.instrument);
      if (relRole !== "Other") {
        const roleCounts = musicianRoleCountsMap.get(musicianId);
        if (roleCounts) {
          roleCounts.set(relRole, (roleCounts.get(relRole) ?? 0) + 1);
        }
      }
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
      let resolvedRole = node.role;
      if (resolvedRole === "Other") {
        const roleCounts = musicianRoleCountsMap.get(node.id);
        if (roleCounts && roleCounts.size > 0) {
          let bestCount = 0;
          for (const [candidateRole, count] of roleCounts) {
            if (count > bestCount) {
              bestCount = count;
              resolvedRole = candidateRole;
            }
          }
        }
      }

      const years = musicianYearsMap.get(node.id) ?? [];
      const sessionYears = musicianSessionYearsMap.get(node.id) ?? [];
      if (years.length === 0) {
        return resolvedRole === node.role ? node : { ...node, role: resolvedRole };
      }

      const sortedYears = [...years].sort((a, b) => a - b);
      const uniqueSessionYears = Array.from(
        new Set([...sessionYears].sort((a, b) => a - b)),
      );
      return {
        ...node,
        role: resolvedRole,
        earliestYear: sortedYears[0],
        medianYear: sortedYears[Math.floor(sortedYears.length / 2)],
        earliestSessionYear: uniqueSessionYears[0] ?? sortedYears[0],
        sessionYears: uniqueSessionYears,
      };
    })
    .filter((node) => node.role !== "Other");

  const includedNodeIds = new Set(connectedNodes.map((node) => node.id));
  const links = buildCollaborationLinks(sessionsMap).filter(
    (link) =>
      includedNodeIds.has(
        typeof link.source === "string" ? link.source : link.source.id,
      ) &&
      includedNodeIds.has(
        typeof link.target === "string" ? link.target : link.target.id,
      ),
  );
  const filteredRecordMap = new Map<string, RecordAccumulator>();
  for (const [title, record] of recordMap) {
    const filteredIds = new Set(
      Array.from(record.musicianIds).filter((id) => includedNodeIds.has(id)),
    );
    if (filteredIds.size >= NETWORK_DATA_CONFIG.minMusiciansPerRecordClump) {
      filteredRecordMap.set(title, {
        ...record,
        musicianIds: filteredIds,
      });
    }
  }

  return {
    nodes: connectedNodes,
    links,
    records: buildSortedRecordClumps(filteredRecordMap),
  };
}
