import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import {
  ChevronLeft,
  ChevronRight,
  Disc3,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  SlidersHorizontal,
  Users,
  X,
} from "lucide-react";
import {
  NODE_VISUAL_CONFIG,
  ROLE_COLORS,
} from "@/projects/fresh-reset/constants/networkGraph";
import {
  parseRawNetworkData,
  useMusicianNetworkData,
} from "@/projects/fresh-reset/hooks/useMusicianNetworkData";
import MusicianNetworkGraph from "@/projects/fresh-reset/components/MusicianNetworkGraph";
import type {
  MusicianNode,
  MusicianRole,
  RawNetworkData,
  RecordClump,
} from "@/projects/fresh-reset/types/network";
import {
  EXPLORER_ITEMS_PER_PAGE,
  type ExplorerTab,
  filterAndSortMusicians,
  filterRecordClumps,
  paginateItems,
} from "@/projects/fresh-reset/utils/musicianExplorer";

const NETWORK_DATA_URL = "/data/network.json";
const ROLES = (Object.keys(ROLE_COLORS) as readonly MusicianRole[]).filter(
  (role) => role !== "Other",
);

function getMusicianDotColor(node: MusicianNode): string {
  return node.isColtrane
    ? NODE_VISUAL_CONFIG.coltraneColor
    : ROLE_COLORS[node.role];
}

export default function ColtraneNebula() {
  const [rawData, setRawData] = useState<RawNetworkData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedNode, setSelectedNode] = useState<MusicianNode | null>(null);
  const [activeRecord, setActiveRecord] = useState<RecordClump | null>(null);

  const [explorerOpen, setExplorerOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 768,
  );
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<ExplorerTab>("musicians");
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<MusicianRole | "All">("All");
  const [musiciansPage, setMusiciansPage] = useState(1);
  const [recordsPage, setRecordsPage] = useState(1);

  useEffect(() => {
    let cancelled = false;

    async function loadNetwork() {
      try {
        setIsLoading(true);
        setError(null);
        const response = await fetch(NETWORK_DATA_URL);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const payload: unknown = await response.json();
        const validated = parseRawNetworkData(payload);
        if (!cancelled) {
          setRawData(validated);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Failed to load network data",
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    loadNetwork();
    return () => {
      cancelled = true;
    };
  }, []);

  const graphData = useMusicianNetworkData(rawData);

  const nodeById = useMemo(
    () => new Map(graphData.nodes.map((node) => [node.id, node])),
    [graphData.nodes],
  );

  const recordByTitle = useMemo(
    () => new Map(graphData.records.map((record) => [record.title, record])),
    [graphData.records],
  );

  const filteredMusicians = useMemo(
    () => filterAndSortMusicians(graphData.nodes, searchQuery, roleFilter),
    [graphData.nodes, searchQuery, roleFilter],
  );

  const filteredRecords = useMemo(
    () => filterRecordClumps(graphData.records, searchQuery),
    [graphData.records, searchQuery],
  );

  const musiciansWindow = useMemo(
    () =>
      paginateItems(filteredMusicians, musiciansPage, EXPLORER_ITEMS_PER_PAGE),
    [filteredMusicians, musiciansPage],
  );

  const recordsWindow = useMemo(
    () => paginateItems(filteredRecords, recordsPage, EXPLORER_ITEMS_PER_PAGE),
    [filteredRecords, recordsPage],
  );

  const activeTotalItems =
    activeTab === "musicians"
      ? filteredMusicians.length
      : filteredRecords.length;
  const activeWindow =
    activeTab === "musicians" ? musiciansWindow : recordsWindow;

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    setMusiciansPage(1);
    setRecordsPage(1);
  };

  const handleRoleFilterChange = (role: MusicianRole | "All") => {
    setRoleFilter(role);
    setMusiciansPage(1);
  };

  const handlePageChange = (nextPage: number) => {
    if (activeTab === "musicians") {
      setMusiciansPage(
        Math.max(1, Math.min(nextPage, musiciansWindow.totalPages)),
      );
    } else {
      setRecordsPage(Math.max(1, Math.min(nextPage, recordsWindow.totalPages)));
    }
  };

  const handleSelectMusician = (node: MusicianNode | null) => {
    setSelectedNode(node);
    if (node) {
      setActiveRecord(null);
      if (typeof window !== "undefined" && window.innerWidth < 768) {
        setExplorerOpen(false);
      }
    }
  };

  const handleSelectRecord = (record: RecordClump | null) => {
    setActiveRecord(record);
    if (record) {
      setSelectedNode(null);
      if (typeof window !== "undefined" && window.innerWidth < 768) {
        setExplorerOpen(false);
      }
    }
  };

  const handleSelectAlbumByTitle = (title: string) => {
    const record = recordByTitle.get(title);
    if (record) {
      setActiveTab("records");
      handleSelectRecord(record);
    }
  };

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-slate-950 text-slate-100 select-none">
      {/* Full-window 3D Force Graph */}
      <div className="absolute inset-0">
        {error ? (
          <div className="flex h-full w-full items-center justify-center p-6">
            <div className="rounded-xl border border-destructive/50 bg-destructive/10 p-4 text-sm text-destructive">
              Failed to load network data: {error}
            </div>
          </div>
        ) : isLoading ? (
          <div className="flex h-full w-full items-center justify-center text-sm text-slate-300">
            Loading 3D musician network...
          </div>
        ) : (
          <MusicianNetworkGraph
            graphData={graphData}
            selectedNodeId={selectedNode?.id ?? null}
            activeRecord={activeRecord}
            roleFilter={roleFilter}
            onSelectNode={handleSelectMusician}
          />
        )}
      </div>

      {/* Floating Top Header & Unified Mobile Bar */}
      <header className="pointer-events-none absolute top-3 left-3 right-3 z-20 flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 sm:gap-3">
        <div className="pointer-events-auto flex items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-slate-900/85 px-3 py-2 backdrop-blur-md shadow-lg md:shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => {
                setExplorerOpen((prev) => {
                  const next = !prev;
                  if (
                    next &&
                    typeof window !== "undefined" &&
                    window.innerWidth < 768
                  ) {
                    setSelectedNode(null);
                    setActiveRecord(null);
                  }
                  return next;
                });
              }}
              className="rounded-lg p-2 md:p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors shrink-0"
              aria-label={explorerOpen ? "Hide Explorer" : "Show Explorer"}
              title={explorerOpen ? "Hide Explorer" : "Show Explorer"}
            >
              {explorerOpen ? (
                <PanelLeftClose className="h-4 w-4" />
              ) : (
                <PanelLeftOpen className="h-4 w-4" />
              )}
            </button>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base lg:text-lg font-bold tracking-tight text-white leading-none truncate">
                Coltrane Collaborator Network
              </h1>
              <p className="text-[11px] sm:text-xs text-slate-400 mt-1 truncate">
                {graphData.nodes.length} musicians &middot;{" "}
                {graphData.links.length} connections &middot;{" "}
                {graphData.records.length} records
              </p>
            </div>
          </div>

          {/* Mobile Unified Actions: Filter Toggle + Compact Nav */}
          <div className="flex items-center gap-1.5 md:hidden shrink-0">
            <button
              type="button"
              onClick={() => setFiltersOpen((prev) => !prev)}
              className={`relative flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${
                filtersOpen || roleFilter !== "All"
                  ? "bg-slate-800 text-amber-400"
                  : "text-slate-300 hover:bg-slate-800 hover:text-white"
              }`}
              aria-label="Toggle instrument filters"
              aria-expanded={filtersOpen}
              title="Instrument filters"
            >
              <SlidersHorizontal className="h-4 w-4" />
              {roleFilter !== "All" && (
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: ROLE_COLORS[roleFilter] }}
                />
              )}
            </button>
            <Link
              to="/archive"
              className="rounded-lg px-2 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-amber-400 transition-colors"
            >
              Timeline
            </Link>
          </div>
        </div>

        {/* Role Filter Pills (always visible on md+, collapsible on mobile) */}
        <div
          aria-label="Instrument filters"
          className={`pointer-events-auto w-full md:w-auto md:flex-1 md:min-w-0 ${
            filtersOpen ? "flex" : "hidden md:flex"
          } flex-nowrap items-center gap-1.5 overflow-x-auto rounded-xl border border-slate-800/80 bg-slate-900/85 px-3 py-1.5 backdrop-blur-md shadow-lg text-sm`}
        >
          <button
            type="button"
            onClick={() => handleRoleFilterChange("All")}
            className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 transition-colors ${
              roleFilter === "All"
                ? "bg-slate-700 text-white font-medium"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            All
          </button>
          {ROLES.map((role) => (
            <button
              key={role}
              type="button"
              onClick={() =>
                handleRoleFilterChange(roleFilter === role ? "All" : role)
              }
              className={`shrink-0 whitespace-nowrap flex items-center gap-1.5 rounded-full px-3 py-1 transition-colors ${
                roleFilter === role
                  ? "bg-slate-700 text-white font-medium"
                  : "text-slate-300 hover:bg-slate-800/80"
              }`}
            >
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: ROLE_COLORS[role] }}
              />
              <span>{role}</span>
            </button>
          ))}
        </div>

        {/* Desktop Compact Navigation */}
        <nav className="pointer-events-auto hidden md:flex shrink-0 items-center gap-3 rounded-xl border border-slate-800/80 bg-slate-900/85 px-4 py-2.5 text-sm font-medium backdrop-blur-md shadow-lg">
          <Link
            to="/archive"
            className="text-slate-300 hover:text-amber-400 transition-colors"
          >
            Timeline
          </Link>
          <span className="text-slate-700">/</span>
          <Link
            to="/about"
            className="text-slate-300 hover:text-amber-400 transition-colors"
          >
            About
          </Link>
        </nav>
      </header>

      {/* Floating Left Explorer Drawer: Search + Musicians / Record Clumps */}
      {explorerOpen && !isLoading && !error && (
        <aside
          className={`absolute ${
            filtersOpen ? "top-32" : "top-18"
          } md:top-20 bottom-4 left-3 right-16 sm:right-auto sm:w-84 z-20 flex flex-col rounded-xl border border-slate-800/80 bg-slate-900/90 backdrop-blur-md shadow-2xl overflow-hidden`}
        >
          {/* Tabs */}
          <div className="grid grid-cols-2 border-b border-slate-800 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveTab("musicians")}
              className={`flex items-center justify-center gap-1.5 py-2.5 transition-colors ${
                activeTab === "musicians"
                  ? "bg-slate-800/80 text-amber-400 border-b-2 border-amber-400"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Users className="h-4 w-4" />
              <span>Musicians ({filteredMusicians.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("records")}
              className={`flex items-center justify-center gap-1.5 py-2.5 transition-colors ${
                activeTab === "records"
                  ? "bg-slate-800/80 text-amber-400 border-b-2 border-amber-400"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Disc3 className="h-4 w-4" />
              <span>Record Clumps ({filteredRecords.length})</span>
            </button>
          </div>

          {/* Search Input */}
          <div className="p-2.5 border-b border-slate-800/80">
            <div className="relative flex items-center">
              <Search className="absolute left-2.5 h-4 w-4 text-slate-400 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder={
                  activeTab === "musicians"
                    ? "Search musicians, instruments..."
                    : "Search records or year..."
                }
                className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 pl-9 pr-8 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => handleSearchChange("")}
                  className="absolute right-2.5 text-slate-400 hover:text-slate-200"
                  title="Clear search"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>

          {/* Scrollable List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60">
            {activeTab === "musicians" ? (
              filteredMusicians.length === 0 ? (
                <div className="p-4 text-center text-sm text-slate-500">
                  No musicians match &ldquo;{searchQuery}&rdquo;.
                </div>
              ) : (
                musiciansWindow.items.map((node) => {
                  const isSelected = selectedNode?.id === node.id;
                  return (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => handleSelectMusician(node)}
                      className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors ${
                        isSelected
                          ? "bg-amber-500/15 text-white"
                          : "hover:bg-slate-800/60 text-slate-200"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="h-3 w-3 rounded-full shrink-0"
                          style={{ backgroundColor: getMusicianDotColor(node) }}
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-medium truncate">
                            {node.name}
                          </div>
                          <div className="text-xs text-slate-400 truncate">
                            {node.instruments.slice(0, 2).join(", ") ||
                              node.role}
                          </div>
                        </div>
                      </div>
                      <span className="text-xs text-slate-400 tabular-nums shrink-0">
                        {node.sessionCount}
                      </span>
                    </button>
                  );
                })
              )
            ) : filteredRecords.length === 0 ? (
              <div className="p-4 text-center text-sm text-slate-500">
                No records match &ldquo;{searchQuery}&rdquo;.
              </div>
            ) : (
              recordsWindow.items.map((rec) => {
                const isSelected = activeRecord?.id === rec.id;
                return (
                  <button
                    key={rec.id}
                    type="button"
                    onClick={() =>
                      handleSelectRecord(isSelected ? null : rec)
                    }
                    className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors ${
                      isSelected
                        ? "bg-amber-500/15 text-white"
                        : "hover:bg-slate-800/60 text-slate-200"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium truncate">
                        {rec.title}
                      </div>
                      <div className="text-xs text-slate-400">
                        {rec.releaseYear ?? "Unknown year"} &middot;{" "}
                        {rec.musicianIds.length} musicians
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Pagination Footer */}
          {activeTotalItems > 0 && (
            <div className="flex items-center justify-between gap-2 border-t border-slate-800 bg-slate-900/95 px-3 py-2 text-xs text-slate-400">
              <span className="tabular-nums">
                {activeWindow.startItem}&ndash;{activeWindow.endItem} of{" "}
                {activeTotalItems}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={activeWindow.currentPage <= 1}
                  onClick={() =>
                    handlePageChange(activeWindow.currentPage - 1)
                  }
                  className="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-35 disabled:pointer-events-none"
                  title="Previous page"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="px-1.5 tabular-nums text-slate-300">
                  {activeWindow.currentPage} / {activeWindow.totalPages}
                </span>
                <button
                  type="button"
                  disabled={activeWindow.currentPage >= activeWindow.totalPages}
                  onClick={() =>
                    handlePageChange(activeWindow.currentPage + 1)
                  }
                  className="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-35 disabled:pointer-events-none"
                  title="Next page"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </aside>
      )}

      {/* Floating Right Inspector: Selected Musician or Active Record Clump */}
      {(selectedNode || activeRecord) && (
        <aside
          className={`absolute ${
            filtersOpen ? "top-32" : "top-18"
          } md:top-20 left-3 right-16 sm:left-auto sm:right-3 sm:w-84 z-20 max-h-[calc(100vh-6.5rem)] md:max-h-[calc(100vh-6rem)] flex flex-col rounded-xl border border-slate-800/80 bg-slate-900/90 p-4 backdrop-blur-md shadow-2xl overflow-y-auto`}
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
            <span className="text-xs font-semibold uppercase tracking-wider text-amber-400">
              {activeRecord ? "Record Clump" : "Musician Details"}
            </span>
            <button
              type="button"
              onClick={() => {
                setSelectedNode(null);
                setActiveRecord(null);
              }}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              title="Clear selection"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {activeRecord ? (
            <div className="mt-3 flex flex-col gap-3 text-base">
              <div>
                <h2 className="text-lg font-bold text-white leading-snug">
                  {activeRecord.title}
                </h2>
                <p className="text-sm text-slate-400 mt-0.5">
                  {activeRecord.releaseYear ?? "Unknown year"} &middot;{" "}
                  {activeRecord.musicianIds.length} musicians on this record
                </p>
              </div>
              <div className="flex flex-col gap-1 pt-2 border-t border-slate-800">
                <span className="text-xs uppercase tracking-wider text-slate-400 font-medium">
                  Lineup (click to focus)
                </span>
                <ul className="space-y-1 max-h-72 overflow-y-auto pr-1">
                  {activeRecord.musicianIds
                    .map((id) => nodeById.get(id))
                    .filter((n): n is MusicianNode => Boolean(n))
                    .sort((a, b) => b.sessionCount - a.sessionCount)
                    .map((member) => (
                      <li key={member.id}>
                        <button
                          type="button"
                          onClick={() => handleSelectMusician(member)}
                          className="w-full text-left flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-slate-800/80 transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="h-2.5 w-2.5 rounded-full shrink-0"
                              style={{
                                backgroundColor: getMusicianDotColor(member),
                              }}
                            />
                            <span className="truncate text-slate-200">
                              {member.name}
                            </span>
                          </span>
                          <span className="text-xs text-slate-400 shrink-0">
                            {member.role}
                          </span>
                        </button>
                      </li>
                    ))}
                </ul>
              </div>
            </div>
          ) : selectedNode ? (
            <div className="mt-3 flex flex-col gap-3 text-base">
              <div>
                <h2 className="text-lg font-bold text-white">
                  {selectedNode.name}
                </h2>
                <p className="text-sm text-slate-400 mt-0.5">
                  {selectedNode.instruments.join(", ") || "Unknown instrument"}
                </p>
              </div>
              <div className="flex items-center gap-2 text-sm text-slate-300">
                <span
                  className="h-3 w-3 rounded-full"
                  style={{ backgroundColor: getMusicianDotColor(selectedNode) }}
                />
                <span>{selectedNode.role}</span>
                <span>&middot;</span>
                <span>
                  {selectedNode.sessionCount}{" "}
                  {selectedNode.sessionCount === 1 ? "session" : "sessions"}
                </span>
              </div>
              {selectedNode.albums.length > 0 && (
                <div className="flex flex-col gap-1.5 pt-2 border-t border-slate-800">
                  <span className="text-xs uppercase tracking-wider text-slate-400 font-medium">
                    Records ({selectedNode.albums.length}) &mdash; click to show
                    clump
                  </span>
                  <ul className="space-y-1 max-h-64 overflow-y-auto pr-1">
                    {selectedNode.albums.map((album) => {
                      const hasClump = recordByTitle.has(album);
                      return (
                        <li key={album}>
                          <button
                            type="button"
                            disabled={!hasClump}
                            onClick={() => handleSelectAlbumByTitle(album)}
                            className={`w-full text-left rounded-md px-2 py-1.5 text-sm truncate transition-colors ${
                              hasClump
                                ? "text-slate-200 hover:bg-amber-500/15 hover:text-amber-300"
                                : "text-slate-500 cursor-default"
                            }`}
                            title={album}
                          >
                            &bull; {album}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          ) : null}
        </aside>
      )}
    </div>
  );
}
