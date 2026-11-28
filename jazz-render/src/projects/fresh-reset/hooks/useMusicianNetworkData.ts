import { useMemo } from "react";
import type {
  MusicianGraphData,
  MusicianLink,
  MusicianNode,
  MusicianRole,
  RawNetworkData,
  RecordClump,
} from "../types/network";

function mapInstrumentToRole(instrument: string): MusicianRole {
  const lower = instrument.toLowerCase();
  if (lower.includes("sax")) return "Saxophone";
  if (
    lower.includes("trumpet") ||
    lower.includes("cornet") ||
    lower.includes("flugelhorn")
  ) {
    return "Trumpet";
  }
  if (lower.includes("piano") || lower.includes("organ") || lower.includes("key")) {
    return "Piano";
  }
  if (lower.includes("bass")) return "Bass";
  if (lower.includes("drum") || lower.includes("percussion")) return "Drums";
  if (lower.includes("trombone")) return "Trombone";
  return "Other";
}

export function transformNetworkJsonToGraph(
  raw: RawNetworkData | null,
): MusicianGraphData {
  if (!raw) {
    return { nodes: [], links: [], records: [] };
  }

  const nodeMap = new Map<string, MusicianNode>();
  const musicianSessionsMap = new Map<string, Set<number>>();
  const musicianYearsMap = new Map<string, number[]>();
  for (const m of raw.musicians) {
    const id = String(m.id);
    const isColtrane = m.name.toLowerCase() === "john coltrane";
    nodeMap.set(id, {
      id,
      name: m.name,
      role: mapInstrumentToRole(m.primary_instrument || ""),
      instruments: m.primary_instrument ? [m.primary_instrument] : [],
      sessionCount: 0,
      albums: [],
      earliestYear: null,
      medianYear: null,
      isColtrane,
      ...(isColtrane ? { fx: 0, fy: 0, fz: 0 } : {}),
    });
    musicianSessionsMap.set(id, new Set());
    musicianYearsMap.set(id, []);
  }

  const sessionsMap = new Map<
    number,
    { musicianIds: string[]; albumTitle: string | null; releaseYear: number | null }
  >();
  const recordMap = new Map<
    string,
    { title: string; releaseYear: number | null; musicianIds: Set<string> }
  >();

  for (const rel of raw.relationships) {
    const musicianId = String(rel.musician_id);
    const node = nodeMap.get(musicianId);
    if (!node) continue;

    const mSessions = musicianSessionsMap.get(musicianId)!;
    if (!mSessions.has(rel.session_id)) {
      mSessions.add(rel.session_id);
      node.sessionCount = mSessions.size;

      const dateYear = rel.session_date
        ? Number.parseInt(rel.session_date.slice(0, 4), 10)
        : NaN;
      const candidateYear = Number.isFinite(dateYear)
        ? dateYear
        : (rel.release_year ?? NaN);
      if (
        Number.isFinite(candidateYear) &&
        candidateYear >= 1946 &&
        candidateYear <= 1967
      ) {
        musicianYearsMap.get(musicianId)!.push(candidateYear);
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
      const rec = recordMap.get(rel.album_title);
      if (rec) {
        rec.musicianIds.add(musicianId);
        if (!rec.releaseYear && rel.release_year) {
          rec.releaseYear = rel.release_year;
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

  const linkMap = new Map<string, MusicianLink>();
  for (const session of sessionsMap.values()) {
    const { musicianIds, albumTitle } = session;
    for (let i = 0; i < musicianIds.length; i++) {
      for (let j = i + 1; j < musicianIds.length; j++) {
        const a = musicianIds[i];
        const b = musicianIds[j];
        const [source, target] = a < b ? [a, b] : [b, a];
        const key = `${source}::${target}`;

        const existing = linkMap.get(key);
        if (existing) {
          existing.weight += 1;
          if (albumTitle && !existing.albums.includes(albumTitle)) {
            existing.albums.push(albumTitle);
          }
        } else {
          linkMap.set(key, {
            source,
            target,
            weight: 1,
            albums: albumTitle ? [albumTitle] : [],
          });
        }
      }
    }
  }

  const connectedNodes = Array.from(nodeMap.values())
    .filter((n) => n.sessionCount > 0)
    .map((n) => {
      const yrs = musicianYearsMap.get(n.id) ?? [];
      if (yrs.length > 0) {
        const sorted = [...yrs].sort((a, b) => a - b);
        n.earliestYear = sorted[0];
        n.medianYear = sorted[Math.floor(sorted.length / 2)];
      }
      return n;
    });

  const records: RecordClump[] = Array.from(recordMap.values())
    .filter((r) => r.musicianIds.size >= 2)
    .map((r) => ({
      id: r.title,
      title: r.title,
      releaseYear: r.releaseYear,
      musicianIds: Array.from(r.musicianIds),
    }))
    .sort((a, b) => {
      const ya = a.releaseYear ?? 9999;
      const yb = b.releaseYear ?? 9999;
      if (ya !== yb) return ya - yb;
      return a.title.localeCompare(b.title);
    });

  return {
    nodes: connectedNodes,
    links: Array.from(linkMap.values()),
    records,
  };
}

export function useMusicianNetworkData(
  raw: RawNetworkData | null,
): MusicianGraphData {
  return useMemo(() => transformNetworkJsonToGraph(raw), [raw]);
}
