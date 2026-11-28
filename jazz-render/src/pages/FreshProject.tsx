import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { Disc3, PanelLeftClose, PanelLeftOpen, Search, Users, X } from "lucide-react";
import { useMusicianNetworkData } from "@/projects/fresh-reset/hooks/useMusicianNetworkData";
import MusicianNetworkGraph, {
  ROLE_COLORS,
} from "@/projects/fresh-reset/components/MusicianNetworkGraph";
import type {
  MusicianNode,
  MusicianRole,
  RawNetworkData,
  RecordClump,
} from "@/projects/fresh-reset/types/network";

type ExplorerTab = "musicians" | "records";

export default function FreshProject() {
  const [rawData, setRawData] = useState<RawNetworkData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedNode, setSelectedNode] = useState<MusicianNode | null>(null);
  const [activeRecord, setActiveRecord] = useState<RecordClump | null>(null);

  const [explorerOpen, setExplorerOpen] = useState(true);
  const [activeTab, setActiveTab] = useState<ExplorerTab>("musicians");
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<MusicianRole | "All">("All");

  useEffect(() => {
    let cancelled = false;

    async function loadNetwork() {
      try {
        setIsLoading(true);
        const response = await fetch("/data/network.json");
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const json: RawNetworkData = await response.json();
        if (!cancelled) {
          setRawData(json);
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
  const roles = Object.keys(ROLE_COLORS) as MusicianRole[];

  const nodeById = useMemo(() => {
    const map = new Map<string, MusicianNode>();
    for (const n of graphData.nodes) {
      map.set(n.id, n);
    }
    return map;
  }, [graphData.nodes]);

  const recordByTitle = useMemo(() => {
    const map = new Map<string, RecordClump>();
    for (const r of graphData.records) {
      map.set(r.title, r);
    }
    return map;
  }, [graphData.records]);

  const filteredMusicians = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...graphData.nodes]
      .filter((n) => {
        if (roleFilter !== "All" && n.role !== roleFilter) return false;
        if (!q) return true;
        return (
          n.name.toLowerCase().includes(q) ||
          n.instruments.some((i) => i.toLowerCase().includes(q)) ||
          n.albums.some((a) => a.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        if (a.isColtrane !== b.isColtrane) return a.isColtrane ? -1 : 1;
        if (b.sessionCount !== a.sessionCount) {
          return b.sessionCount - a.sessionCount;
        }
        return a.name.localeCompare(b.name);
      });
  }, [graphData.nodes, searchQuery, roleFilter]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return graphData.records.filter((r) => {
      if (!q) return true;
      return (
        r.title.toLowerCase().includes(q) ||
        (r.releaseYear ? String(r.releaseYear).includes(q) : false)
      );
    });
  }, [graphData.records, searchQuery]);

  const handleSelectMusician = (node: MusicianNode | null) => {
    setSelectedNode(node);
    if (node) {
      setActiveRecord(null);
    }
  };

  const handleSelectRecord = (record: RecordClump | null) => {
    setActiveRecord(record);
    if (record) {
      setSelectedNode(null);
    }
  };

  const handleSelectAlbumByTitle = (title: string) => {
    const rec = recordByTitle.get(title);
    if (rec) {
      setActiveTab("records");
      handleSelectRecord(rec);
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
            onSelectNode={handleSelectMusician}
          />
        )}
      </div>

      {/* Floating Top Header & Role Legend */}
      <header className="pointer-events-none absolute top-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-3">
        <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-slate-800/80 bg-slate-900/80 px-3.5 py-2 backdrop-blur-md shadow-lg">
          <button
            type="button"
            onClick={() => setExplorerOpen((prev) => !prev)}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
            title={explorerOpen ? "Hide Explorer" : "Show Explorer"}
          >
            {explorerOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>
          <div>
            <h1 className="text-sm sm:text-base font-bold tracking-tight text-white leading-none">
              Coltrane Collaborator Network
            </h1>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {graphData.nodes.length} musicians &middot;{" "}
              {graphData.links.length} connections &middot;{" "}
              {graphData.records.length} records
            </p>
          </div>
        </div>

        {/* Role Filter Pills */}
        <div className="pointer-events-auto hidden md:flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-800/80 bg-slate-900/80 px-3 py-1.5 backdrop-blur-md shadow-lg text-xs">
          <button
            type="button"
            onClick={() => setRoleFilter("All")}
            className={`rounded-full px-2.5 py-0.5 transition-colors ${
              roleFilter === "All"
                ? "bg-slate-700 text-white font-medium"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            All
          </button>
          {roles.map((role) => (
            <button
              key={role}
              type="button"
              onClick={() =>
                setRoleFilter((prev) => (prev === role ? "All" : role))
              }
              className={`flex items-center gap-1.5 rounded-full px-2.5 py-0.5 transition-colors ${
                roleFilter === role
                  ? "bg-slate-700 text-white font-medium"
                  : "text-slate-300 hover:bg-slate-800/80"
              }`}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: ROLE_COLORS[role] }}
              />
              <span>{role}</span>
            </button>
          ))}
        </div>

        {/* Compact Navigation */}
        <nav className="pointer-events-auto flex items-center gap-3 rounded-xl border border-slate-800/80 bg-slate-900/80 px-3.5 py-2 text-xs font-medium backdrop-blur-md shadow-lg">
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
        <aside className="absolute top-20 bottom-4 left-3 z-20 w-72 sm:w-80 flex flex-col rounded-xl border border-slate-800/80 bg-slate-900/85 backdrop-blur-md shadow-2xl overflow-hidden">
          {/* Tabs */}
          <div className="grid grid-cols-2 border-b border-slate-800 text-xs font-medium">
            <button
              type="button"
              onClick={() => setActiveTab("musicians")}
              className={`flex items-center justify-center gap-1.5 py-2.5 transition-colors ${
                activeTab === "musicians"
                  ? "bg-slate-800/80 text-amber-400 border-b-2 border-amber-400"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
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
              <Disc3 className="h-3.5 w-3.5" />
              <span>Record Clumps ({filteredRecords.length})</span>
            </button>
          </div>

          {/* Search Input */}
          <div className="p-2.5 border-b border-slate-800/80">
            <div className="relative flex items-center">
              <Search className="absolute left-2.5 h-3.5 w-3.5 text-slate-400 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  activeTab === "musicians"
                    ? "Search musicians, instruments..."
                    : "Search records or year..."
                }
                className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 pl-8 pr-7 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500/70"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 text-slate-400 hover:text-slate-200"
                  title="Clear search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Scrollable List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60">
            {activeTab === "musicians" ? (
              filteredMusicians.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500">
                  No musicians match "{searchQuery}".
                </div>
              ) : (
                filteredMusicians.map((node) => {
                  const isSelected = selectedNode?.id === node.id;
                  return (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => handleSelectMusician(node)}
                      className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                        isSelected
                          ? "bg-amber-500/15 text-white"
                          : "hover:bg-slate-800/60 text-slate-200"
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: ROLE_COLORS[node.role] }}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate">
                            {node.name}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">
                            {node.instruments.slice(0, 2).join(", ") || node.role}
                          </div>
                        </div>
                      </div>
                      <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                        {node.sessionCount}
                      </span>
                    </button>
                  );
                })
              )
            ) : filteredRecords.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500">
                No records match "{searchQuery}".
              </div>
            ) : (
              filteredRecords.map((rec) => {
                const isSelected = activeRecord?.id === rec.id;
                return (
                  <button
                    key={rec.id}
                    type="button"
                    onClick={() =>
                      handleSelectRecord(isSelected ? null : rec)
                    }
                    className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                      isSelected
                        ? "bg-amber-500/15 text-white"
                        : "hover:bg-slate-800/60 text-slate-200"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate">
                        {rec.title}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {rec.releaseYear ?? "Unknown year"} &middot;{" "}
                        {rec.musicianIds.length} musicians
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Floating Right Inspector: Selected Musician or Active Record Clump */}
      {(selectedNode || activeRecord) && (
        <aside className="absolute top-20 right-3 z-20 w-72 sm:w-80 max-h-[calc(100vh-6rem)] flex flex-col rounded-xl border border-slate-800/80 bg-slate-900/85 p-4 backdrop-blur-md shadow-2xl overflow-y-auto">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-800">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-400">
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
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {activeRecord ? (
            <div className="mt-3 flex flex-col gap-3 text-sm">
              <div>
                <h2 className="text-base font-bold text-white leading-snug">
                  {activeRecord.title}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {activeRecord.releaseYear ?? "Unknown year"} &middot;{" "}
                  {activeRecord.musicianIds.length} musicians on this record
                </p>
              </div>
              <div className="flex flex-col gap-1 pt-2 border-t border-slate-800">
                <span className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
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
                          className="w-full text-left flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs hover:bg-slate-800/80 transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="h-2 w-2 rounded-full shrink-0"
                              style={{
                                backgroundColor: ROLE_COLORS[member.role],
                              }}
                            />
                            <span className="truncate text-slate-200">
                              {member.name}
                            </span>
                          </span>
                          <span className="text-[11px] text-slate-400 shrink-0">
                            {member.role}
                          </span>
                        </button>
                      </li>
                    ))}
                </ul>
              </div>
            </div>
          ) : selectedNode ? (
            <div className="mt-3 flex flex-col gap-3 text-sm">
              <div>
                <h2 className="text-base font-bold text-white">
                  {selectedNode.name}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {selectedNode.instruments.join(", ") || "Unknown instrument"}
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-300">
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: ROLE_COLORS[selectedNode.role] }}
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
                  <span className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
                    Records ({selectedNode.albums.length}) — click to show clump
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
                            className={`w-full text-left rounded-md px-2 py-1 text-xs truncate transition-colors ${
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
