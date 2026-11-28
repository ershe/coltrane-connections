import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ForceGraph3D, { type ForceGraphMethods } from "react-force-graph-3d";
import * as THREE from "three";
import SpriteText from "three-spritetext";
import type {
  MusicianGraphData,
  MusicianLink,
  MusicianNode,
  MusicianRole,
  RecordClump,
} from "../types/network";

export const ROLE_COLORS: Record<MusicianRole, string> = {
  Saxophone: "#f59e0b",
  Trumpet: "#38bdf8",
  Piano: "#a78bfa",
  Bass: "#34d399",
  Drums: "#fb7185",
  Trombone: "#fb923c",
  Other: "#94a3b8",
};

interface MusicianNetworkGraphProps {
  graphData: MusicianGraphData;
  selectedNodeId?: string | null;
  activeRecord?: RecordClump | null;
  onSelectNode?: (node: MusicianNode | null) => void;
}

interface DisposableResources {
  geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>;
  textures: Set<THREE.Texture>;
}

interface ChargeForce {
  strength: (value: number) => ChargeForce;
}

interface LinkForce {
  distance: (value: number | ((link: MusicianLink) => number)) => LinkForce;
}

function getEndpointId(endpoint: string | MusicianNode): string {
  return typeof endpoint === "string" ? endpoint : endpoint.id;
}

export default function MusicianNetworkGraph({
  graphData,
  selectedNodeId,
  activeRecord,
  onSelectNode,
}: MusicianNetworkGraphProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const graphRef = useRef<
    ForceGraphMethods<MusicianNode, MusicianLink> | undefined
  >(undefined);
  const resourcesRef = useRef<DisposableResources>({
    geometries: new Set(),
    materials: new Set(),
    textures: new Set(),
  });

  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
    width: typeof window !== "undefined" ? window.innerWidth : 1200,
    height: typeof window !== "undefined" ? window.innerHeight : 800,
  });
  const [hoveredNode, setHoveredNode] = useState<MusicianNode | null>(null);

  const activeRecordMemberSet = useMemo(() => {
    if (!activeRecord) return null;
    return new Set(activeRecord.musicianIds);
  }, [activeRecord]);

  const disposeResources = useCallback(() => {
    const { geometries, materials, textures } = resourcesRef.current;
    geometries.forEach((geometry) => geometry.dispose());
    materials.forEach((material) => material.dispose());
    textures.forEach((texture) => texture.dispose());
    geometries.clear();
    materials.clear();
    textures.clear();
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setDimensions({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        });
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(container);

    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const fg = graphRef.current;
    if (!fg) return;

    const chargeForce = fg.d3Force("charge") as unknown as
      | ChargeForce
      | undefined;
    chargeForce?.strength(-180);

    const linkForce = fg.d3Force("link") as unknown as LinkForce | undefined;
    linkForce?.distance((link: MusicianLink) =>
      Math.max(26, 125 - Math.min(link.weight, 10) * 9),
    );
  }, [graphData]);

  // Fly camera to selected musician (whether clicked in 3D or chosen from the search list)
  useEffect(() => {
    if (!selectedNodeId) return;
    const fg = graphRef.current;
    if (!fg) return;

    const node = graphData.nodes.find((n) => n.id === selectedNodeId);
    if (!node) return;

    const x = node.x ?? 0;
    const y = node.y ?? 0;
    const z = node.z ?? 0;
    const distance = 120;
    const distRatio = 1 + distance / Math.hypot(x, y, z || 1);

    fg.cameraPosition(
      { x: x * distRatio, y: y * distRatio, z: z * distRatio },
      { x, y, z },
      800,
    );
  }, [selectedNodeId, graphData.nodes]);

  // Fly camera to centroid of the selected record clump
  useEffect(() => {
    if (!activeRecordMemberSet || activeRecordMemberSet.size === 0) return;
    const fg = graphRef.current;
    if (!fg) return;

    const members = graphData.nodes.filter((n) =>
      activeRecordMemberSet.has(n.id),
    );
    if (members.length === 0) return;

    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (const m of members) {
      cx += m.x ?? 0;
      cy += m.y ?? 0;
      cz += m.z ?? 0;
    }
    cx /= members.length;
    cy /= members.length;
    cz /= members.length;

    let maxRadius = 60;
    for (const m of members) {
      const d = Math.hypot((m.x ?? 0) - cx, (m.y ?? 0) - cy, (m.z ?? 0) - cz);
      if (d > maxRadius) maxRadius = d;
    }

    const viewDist = Math.max(150, maxRadius * 2.1);
    const len = Math.hypot(cx, cy, cz) || 1;
    fg.cameraPosition(
      {
        x: cx + (cx / len) * viewDist,
        y: cy + (cy / len) * viewDist * 0.4 + 40,
        z: cz + (cz / len) * viewDist,
      },
      { x: cx, y: cy, z: cz },
      900,
    );
  }, [activeRecordMemberSet, graphData.nodes]);

  useEffect(() => {
    return () => {
      disposeResources();
    };
  }, [disposeResources, graphData, activeRecordMemberSet, selectedNodeId]);

  const buildNodeObject = useCallback(
    (node: MusicianNode): THREE.Object3D => {
      const group = new THREE.Group();
      const isSelected = selectedNodeId === node.id;
      const inActiveRecord = activeRecordMemberSet?.has(node.id) ?? false;
      const isDimmed = Boolean(
        activeRecordMemberSet && !inActiveRecord && !isSelected,
      );

      const radius = node.isColtrane
        ? 7.8
        : Math.min(6.4, 3.0 + Math.sqrt(node.sessionCount) * 0.9);

      const geometry = new THREE.SphereGeometry(radius, 16, 16);
      const colorHex = ROLE_COLORS[node.role];
      const material = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: isDimmed,
        opacity: isDimmed ? 0.14 : 1,
      });

      resourcesRef.current.geometries.add(geometry);
      resourcesRef.current.materials.add(material);

      const sphere = new THREE.Mesh(geometry, material);
      group.add(sphere);

      if (inActiveRecord || isSelected) {
        const ringGeo = new THREE.RingGeometry(radius + 1.4, radius + 2.4, 24);
        const ringMat = new THREE.MeshBasicMaterial({
          color: isSelected ? "#ffffff" : "#f59e0b",
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.9,
        });
        resourcesRef.current.geometries.add(ringGeo);
        resourcesRef.current.materials.add(ringMat);
        const ring = new THREE.Mesh(ringGeo, ringMat);
        group.add(ring);
      }

      const showLabel =
        isSelected ||
        inActiveRecord ||
        (!activeRecordMemberSet &&
          (node.isColtrane || node.sessionCount >= 12));

      if (showLabel) {
        const label = new SpriteText(node.name);
        label.color =
          isSelected || inActiveRecord || node.isColtrane
            ? "#f8fafc"
            : "#cbd5e1";
        label.textHeight = node.isColtrane ? 4.5 : inActiveRecord ? 3.6 : 3.2;
        label.fontFace = "JetBrains Mono Variable, monospace";
        label.backgroundColor = inActiveRecord
          ? "rgba(180, 83, 9, 0.82)"
          : "rgba(15, 23, 42, 0.78)";
        label.padding = 1.6;
        label.borderRadius = 2;
        label.position.set(0, radius + 5.5, 0);

        const spriteMaterial = label.material as THREE.SpriteMaterial;
        resourcesRef.current.materials.add(spriteMaterial);
        if (spriteMaterial.map) {
          resourcesRef.current.textures.add(spriteMaterial.map);
        }

        group.add(label);
      }
      return group;
    },
    [selectedNodeId, activeRecordMemberSet],
  );

  const handleNodeClick = useCallback(
    (node: MusicianNode) => {
      onSelectNode?.(node);
    },
    [onSelectNode],
  );

  const handleNodeHover = useCallback((node: MusicianNode | null) => {
    setHoveredNode(node);
    if (containerRef.current) {
      containerRef.current.style.cursor = node ? "pointer" : "grab";
    }
  }, []);

  const isLinkHighlighted = useCallback(
    (link: MusicianLink): boolean => {
      const s = getEndpointId(link.source);
      const t = getEndpointId(link.target);
      if (activeRecordMemberSet) {
        return activeRecordMemberSet.has(s) && activeRecordMemberSet.has(t);
      }
      if (selectedNodeId) {
        return s === selectedNodeId || t === selectedNodeId;
      }
      return false;
    },
    [activeRecordMemberSet, selectedNodeId],
  );

  const getLinkWidth = useCallback(
    (link: MusicianLink): number => {
      if (isLinkHighlighted(link)) {
        return Math.min(4.2, 1.8 + link.weight * 0.5);
      }
      return Math.min(3.2, 0.6 + link.weight * 0.45);
    },
    [isLinkHighlighted],
  );

  const getLinkParticles = useCallback(
    (link: MusicianLink): number => {
      if (activeRecordMemberSet || selectedNodeId) {
        return isLinkHighlighted(link) ? 3 : 0;
      }
      return Math.min(4, link.weight);
    },
    [activeRecordMemberSet, selectedNodeId, isLinkHighlighted],
  );

  const getLinkParticleSpeed = useCallback((link: MusicianLink): number => {
    return 0.003 + Math.min(link.weight, 4) * 0.0012;
  }, []);

  const getLinkColor = useCallback(
    (link: MusicianLink): string => {
      if (activeRecordMemberSet || selectedNodeId) {
        return isLinkHighlighted(link)
          ? "rgba(245, 158, 11, 0.85)"
          : "rgba(148, 163, 184, 0.05)";
      }
      return link.weight > 1
        ? "rgba(245, 158, 11, 0.48)"
        : "rgba(148, 163, 184, 0.22)";
    },
    [activeRecordMemberSet, selectedNodeId, isLinkHighlighted],
  );

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden bg-slate-950"
    >
      <ForceGraph3D<MusicianNode, MusicianLink>
        ref={graphRef}
        width={dimensions.width}
        height={dimensions.height}
        graphData={graphData}
        backgroundColor="#020617"
        nodeThreeObject={buildNodeObject}
        nodeThreeObjectExtend={false}
        onNodeClick={handleNodeClick}
        onNodeHover={handleNodeHover}
        onBackgroundClick={() => onSelectNode?.(null)}
        linkWidth={getLinkWidth}
        linkColor={getLinkColor}
        linkDirectionalParticles={getLinkParticles}
        linkDirectionalParticleWidth={1.8}
        linkDirectionalParticleSpeed={getLinkParticleSpeed}
        cooldownTicks={120}
      />

      {hoveredNode ? (
        <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 z-20 rounded-lg border border-slate-700/80 bg-slate-900/90 px-3 py-2 text-xs text-slate-100 shadow-lg backdrop-blur">
          <div className="font-semibold">{hoveredNode.name}</div>
          <div className="text-slate-300">
            {hoveredNode.role} &middot; {hoveredNode.sessionCount}{" "}
            {hoveredNode.sessionCount === 1 ? "session" : "sessions"}
          </div>
        </div>
      ) : null}
    </div>
  );
}
