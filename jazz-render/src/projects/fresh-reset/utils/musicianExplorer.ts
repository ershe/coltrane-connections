import type {
  MusicianNode,
  MusicianRole,
  RecordClump,
} from "../types/network";

export type ExplorerTab = "musicians" | "records";

export const EXPLORER_ITEMS_PER_PAGE = 50;

// Prioritized list of Coltrane's most notable bandmates and collaborators
const FAMOUS_COLLABORATOR_ORDER: readonly string[] = [
  "mccoy tyner",
  "elvin jones",
  "jimmy garrison",
  "miles davis",
  "pharoah sanders",
  "alice coltrane",
  "eric dolphy",
  "reggie workman",
  "paul chambers",
  "red garland",
  "philly joe jones",
  "cannonball adderley",
  "bill evans",
  "thelonious monk",
  "sonny rollins",
  "duke ellington",
  "wayne shorter",
  "johnny hartman",
  "tommy flanagan",
  "lee morgan",
  "freddie hubbard",
  "art blakey",
  "wynton kelly",
  "hank mobley",
  "rashied ali",
  "roy haynes",
  "steve davis",
  "art davis",
  "donald byrd",
  "kenneth burrell",
  "kenny burrell",
  "cecil taylor",
  "ornette coleman",
  "dizzy gillespie",
  "stan getz",
  "coleman hawkins",
  "wes montgomery",
  "bud powell",
  "max roach",
  "charles mingus",
];

const FAMOUS_COLLABORATOR_RANK = new Map<string, number>(
  FAMOUS_COLLABORATOR_ORDER.map((name, index) => [name, index]),
);

function compareMusicians(a: MusicianNode, b: MusicianNode): number {
  if (a.isColtrane !== b.isColtrane) {
    return a.isColtrane ? -1 : 1;
  }

  const rankA = FAMOUS_COLLABORATOR_RANK.get(a.name.toLowerCase());
  const rankB = FAMOUS_COLLABORATOR_RANK.get(b.name.toLowerCase());
  const isFamousA = rankA !== undefined;
  const isFamousB = rankB !== undefined;

  if (isFamousA !== isFamousB) {
    return isFamousA ? -1 : 1;
  }
  if (isFamousA && isFamousB && rankA !== rankB) {
    return rankA - rankB;
  }
  if (b.sessionCount !== a.sessionCount) {
    return b.sessionCount - a.sessionCount;
  }
  return a.name.localeCompare(b.name);
}

/**
 * Filters and sorts musician nodes by role and search query.
 */
export function filterAndSortMusicians(
  nodes: readonly MusicianNode[],
  searchQuery: string,
  roleFilter: MusicianRole | "All",
): MusicianNode[] {
  const normalizedQuery = searchQuery.trim().toLowerCase();

  return nodes
    .filter((node) => {
      if (roleFilter !== "All" && node.role !== roleFilter) {
        return false;
      }
      if (!normalizedQuery) {
        return true;
      }
      return (
        node.name.toLowerCase().includes(normalizedQuery) ||
        node.instruments.some((inst) =>
          inst.toLowerCase().includes(normalizedQuery),
        ) ||
        node.albums.some((album) =>
          album.toLowerCase().includes(normalizedQuery),
        )
      );
    })
    .sort(compareMusicians);
}

/**
 * Filters record clumps by title or release year.
 */
export function filterRecordClumps(
  records: readonly RecordClump[],
  searchQuery: string,
): RecordClump[] {
  const normalizedQuery = searchQuery.trim().toLowerCase();
  if (!normalizedQuery) {
    return [...records];
  }

  return records.filter(
    (record) =>
      record.title.toLowerCase().includes(normalizedQuery) ||
      (record.releaseYear !== null &&
        String(record.releaseYear).includes(normalizedQuery)),
  );
}

export interface PaginationWindow<T> {
  readonly items: T[];
  readonly currentPage: number;
  readonly totalPages: number;
  readonly startItem: number;
  readonly endItem: number;
}

/**
 * Computes a deterministic page slice and 1-based display bounds.
 */
export function paginateItems<T>(
  allItems: readonly T[],
  requestedPage: number,
  itemsPerPage: number = EXPLORER_ITEMS_PER_PAGE,
): PaginationWindow<T> {
  const totalPages = Math.max(1, Math.ceil(allItems.length / itemsPerPage));
  const currentPage = Math.max(1, Math.min(requestedPage, totalPages));
  const startIndex = (currentPage - 1) * itemsPerPage;
  const items = allItems.slice(startIndex, startIndex + itemsPerPage);
  const startItem = allItems.length === 0 ? 0 : startIndex + 1;
  const endItem = Math.min(currentPage * itemsPerPage, allItems.length);

  return {
    items,
    currentPage,
    totalPages,
    startItem,
    endItem,
  };
}
