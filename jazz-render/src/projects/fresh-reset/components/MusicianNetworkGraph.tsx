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
  Saxophone: "#F59E0B", // Vibrant Amber / Gold
  Trumpet: "#EF4444",   // Crimson / Coral Red (Brass)
  Trombone: "#EF4444",  // Crimson / Coral Red (Brass)
  Piano: "#0EA5E9",     // Electric Cyan / Sky Blue
  Bass: "#10B981",      // Emerald / Mint Green
  Drums: "#A855F7",     // Vivid Violet / Magenta
  Other: "#F8FAFC",     // Warm Ivory / Crisp White
};

const MIN_YEAR = 1949;
const MAX_YEAR = 1967;
const INNER_RADIUS = 55;
const YEAR_STEP = 20;
const GUIDE_YEARS = [1950, 1954, 1958, 1961, 1964, 1967];

function yearToRadius(year: number | null): number {
  if (year === null) return INNER_RADIUS + (MAX_YEAR - MIN_YEAR) * 0.5 * YEAR_STEP;
  const clamped = Math.max(MIN_YEAR, Math.min(MAX_YEAR, year));
  return INNER_RADIUS + (clamped - MIN_YEAR) * YEAR_STEP;
}

function getNodeRadius(node: MusicianNode): number {
  if (node.isColtrane) return 11;
  return Math.min(9.5, 3.8 + Math.sqrt(node.sessionCount) * 0.95);
}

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
  const guideGroupRef = useRef<THREE.Group | null>(null);

  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
    width: typeof window !== "undefined" ? window.innerWidth : 1200,
    height: typeof window !== "undefined" ? window.innerHeight : 800,
  });
  const [hoveredNode, setHoveredNode] = useState<MusicianNode | null>(null);

  const activeRecordMemberSet = useMemo(() => {
    if (!activeRecord) return null;
    return new Set(activeRecord.musicianIds);
  }, [activeRecord]);

  // Connected neighbor set for selected node dimming
  const connectedToSelectedSet = useMemo(() => {
    if (!selectedNodeId) return null;
    const set = new Set<string>([selectedNodeId]);
    for (const link of graphData.links) {
      const s = getEndpointId(link.source);
      const t = getEndpointId(link.target);
      if (s === selectedNodeId) set.add(t);
      if (t === selectedNodeId) set.add(s);
    }
    return set;
  }, [selectedNodeId, graphData.links]);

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

  // Configure radial chronological layout + collision anti-overlap + link forces
  useEffect(() => {
    const fg = graphRef.current;
    if (!fg) return;

    const chargeForce = fg.d3Force("charge") as unknown as
      | ChargeForce
      | undefined;
    chargeForce?.strength(-140);

    const linkForce = fg.d3Force("link") as unknown as LinkForce | undefined;
    linkForce?.distance((link: MusicianLink) =>
      Math.max(28, 115 - Math.min(link.weight, 10) * 8),
    );

    // Chronological radial force: earliest/median year -> concentric ring distance
    let radialNodes: MusicianNode[] = [];
    const radialForce = (alpha: number) => {
      const strength = 0.22 * alpha;
      for (const node of radialNodes) {
        if (node.isColtrane) {
          node.x = 0;
          node.y = 0;
          node.z = 0;
          continue;
        }
        const targetR = yearToRadius(node.earliestYear ?? node.medianYear);
        const x = node.x ?? 0;
        const z = node.z ?? 0;
        const r = Math.hypot(x, z) || 1;
        const delta = ((targetR - r) / r) * strength;
        node.vx = (node.vx ?? 0) + x * delta;
        node.vz = (node.vz ?? 0) + z * delta;
        // Gently flatten Y toward the chronological plane
        node.vy = (node.vy ?? 0) - (node.y ?? 0) * (0.08 * alpha);
      }
    };
    radialForce.initialize = (nodes: MusicianNode[]) => {
      radialNodes = nodes;
    };
    fg.d3Force("radial", radialForce as unknown as never);

    // Collision force with generous padding so labels & hit targets never overlap
    let collideNodes: MusicianNode[] = [];
    const collideForce = () => {
      for (let i = 0; i < collideNodes.length; i++) {
        const a = collideNodes[i];
        const ra = getNodeRadius(a) + 14;
        for (let j = i + 1; j < collideNodes.length; j++) {
          const b = collideNodes[j];
          const rb = getNodeRadius(b) + 14;
          const minDist = ra + rb;
          const dx = (b.x ?? 0) - (a.x ?? 0);
          const dy = (b.y ?? 0) - (a.y ?? 0);
          const dz = (b.z ?? 0) - (a.z ?? 0);
          const dist = Math.hypot(dx, dy, dz) || 0.01;
          if (dist < minDist) {
            const push = ((minDist - dist) / dist) * 0.35;
            if (!a.isColtrane) {
              a.vx = (a.vx ?? 0) - dx * push;
              a.vy = (a.vy ?? 0) - dy * push;
              a.vz = (a.vz ?? 0) - dz * push;
            }
            if (!b.isColtrane) {
              b.vx = (b.vx ?? 0) + dx * push;
              b.vy = (b.vy ?? 0) + dy * push;
              b.vz = (b.vz ?? 0) + dz * push;
            }
          }
        }
      }
    };
    collideForce.initialize = (nodes: MusicianNode[]) => {
      collideNodes = nodes;
    };
    fg.d3Force("collide", collideForce as unknown as never);
  }, [graphData]);

  // Add subtle concentric year guide rings & labels to the 3D scene
  useEffect(() => {
    const fg = graphRef.current;
    if (!fg) return;
    const scene = fg.scene();
    if (!scene) return;

    if (guideGroupRef.current) {
      scene.remove(guideGroupRef.current);
    }

    const group = new THREE.Group();
    const ringMat = new THREE.LineBasicMaterial({
      color: "#334155",
      transparent: true,
      opacity: 0.35,
    });
    resourcesRef.current.materials.add(ringMat);

    for (const year of GUIDE_YEARS) {
      const r = yearToRadius(year);
      const segments = 96;
      const points: THREE.Vector3[] = [];
      for (let i = 0; i <= segments; i++) {
        const theta = (i / segments) * Math.PI * 2;
        points.push(new THREE.Vector3(Math.cos(theta) * r, 0, Math.sin(theta) * r));
      }
      const lineGeo = new THREE.BufferGeometry().setFromPoints(points);
      resourcesRef.current.geometries.add(lineGeo);
      const circle = new THREE.Line(lineGeo, ringMat);
      group.add(circle);

      const yearLabel = new SpriteText(String(year));
      yearLabel.color = "#64748b";
      yearLabel.textHeight = 4.5;
      yearLabel.fontFace = "JetBrains Mono Variable, monospace";
      yearLabel.backgroundColor = "rgba(2, 6, 23, 0.7)";
      yearLabel.padding = 1.2;
      yearLabel.position.set(r, 2, 0);
      const spriteMat = yearLabel.material as THREE.SpriteMaterial;
      resourcesRef.current.materials.add(spriteMat);
      if (spriteMat.map) resourcesRef.current.textures.add(spriteMat.map);
      group.add(yearLabel);
    }

    guideGroupRef.current = group;
    scene.add(group);

    return () => {
      scene.remove(group);
    };
  }, [graphData]);

  // Fly camera to selected musician
  useEffect(() => {
    if (!selectedNodeId) return;
    const fg = graphRef.current;
    if (!fg) return;

    const node = graphData.nodes.find((n) => n.id === selectedNodeId);
    if (!node) return;

    const x = node.x ?? 0;
    const y = node.y ?? 0;
    const z = node.z ?? 0;
    const distance = 130;
    const distRatio = 1 + distance / Math.hypot(x, y, z || 1);

    fg.cameraPosition(
      { x: x * distRatio, y: y * distRatio + 25, z: z * distRatio },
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
        y: cy + (cy / len) * viewDist * 0.4 + 45,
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
      const isConnectedToSelected = connectedToSelectedSet?.has(node.id) ?? false;

      const isDimmed = Boolean(
        (activeRecordMemberSet && !inActiveRecord && !isSelected) ||
          (connectedToSelectedSet && !isConnectedToSelected),
      );

      const radius = getNodeRadius(node);
      const colorHex = ROLE_COLORS[node.role];

      // High-contrast dark border sphere (1.5px-2px outline effect)
      const borderGeo = new THREE.SphereGeometry(radius + 0.75, 16, 16);
      const borderMat = new THREE.MeshBasicMaterial({
        color: "#020617",
        side: THREE.BackSide,
        transparent: isDimmed,
        opacity: isDimmed ? 0.2 : 0.95,
      });
      resourcesRef.current.geometries.add(borderGeo);
      resourcesRef.current.materials.add(borderMat);
      group.add(new THREE.Mesh(borderGeo, borderMat));

      // Main colored node sphere
      const geometry = new THREE.SphereGeometry(radius, 18, 18);
      const material = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: isDimmed,
        opacity: isDimmed ? 0.2 : 1,
      });
      resourcesRef.current.geometries.add(geometry);
      resourcesRef.current.materials.add(material);
      group.add(new THREE.Mesh(geometry, material));

      // Invisible expanded hit-target sphere for effortless pointer/hover interaction
      const hitGeo = new THREE.SphereGeometry(radius * 1.75, 10, 10);
      const hitMat = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      resourcesRef.current.geometries.add(hitGeo);
      resourcesRef.current.materials.add(hitMat);
      group.add(new THREE.Mesh(hitGeo, hitMat));

      if (inActiveRecord || isSelected) {
        const ringGeo = new THREE.RingGeometry(radius + 1.6, radius + 2.8, 24);
        const ringMat = new THREE.MeshBasicMaterial({
          color: isSelected ? "#ffffff" : "#f59e0b",
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.95,
        });
        resourcesRef.current.geometries.add(ringGeo);
        resourcesRef.current.materials.add(ringMat);
        group.add(new THREE.Mesh(ringGeo, ringMat));
      }

      const isHighFreq = node.isColtrane || node.sessionCount >= 12;
      const showLabel =
        isSelected ||
        inActiveRecord ||
        (!activeRecordMemberSet && !connectedToSelectedSet && isHighFreq);

      if (showLabel) {
        const label = new SpriteText(node.name);
        label.color =
          isSelected || inActiveRecord || node.isColtrane
            ? "#f8fafc"
            : "#e2e8f0";
        label.textHeight = node.isColtrane
          ? 5.2
          : isHighFreq
            ? 4.0
            : inActiveRecord
              ? 3.6
              : 3.2;
        label.fontFace = "JetBrains Mono Variable, monospace";
        label.fontWeight = isHighFreq || isSelected ? "700" : "600";
        label.backgroundColor = inActiveRecord
          ? "rgba(180, 83, 9, 0.88)"
          : "rgba(2, 6, 23, 0.88)";
        label.padding = 1.8;
        label.borderRadius = 2.5;
        label.position.set(0, radius + 6, 0);

        const spriteMaterial = label.material as THREE.SpriteMaterial;
        resourcesRef.current.materials.add(spriteMaterial);
        if (spriteMaterial.map) {
          resourcesRef.current.textures.add(spriteMaterial.map);
        }

        group.add(label);
      }
      return group;
    },
    [selectedNodeId, activeRecordMemberSet, connectedToSelectedSet],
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
        cooldownTicks={140}
      />

      {hoveredNode ? (
        <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 z-20 rounded-lg border border-slate-700/80 bg-slate-900/90 px-3 py-2 text-xs text-slate-100 shadow-lg backdrop-blur">
          <div className="font-semibold">{hoveredNode.name}</div>
          <div className="text-slate-300">
            {hoveredNode.role} &middot; {hoveredNode.sessionCount}{" "}
            {hoveredNode.sessionCount === 1 ? "session" : "sessions"}
            {hoveredNode.earliestYear ? ` · from ${hoveredNode.earliestYear}` : ""}
          </div>
        </div>
      ) : null}
    </div>
  );
}
