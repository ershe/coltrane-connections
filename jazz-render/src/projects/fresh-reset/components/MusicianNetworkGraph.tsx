import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ForceGraph3D, { type ForceGraphMethods } from "react-force-graph-3d";
import * as THREE from "three";
import SpriteText from "three-spritetext";
import {
  CAMERA_CONFIG,
  GRAPH_LAYOUT_CONFIG,
  LINK_VISUAL_CONFIG,
  NODE_VISUAL_CONFIG,
  ROLE_COLORS,
} from "../constants/networkGraph";
import type {
  MusicianGraphData,
  MusicianLink,
  MusicianNode,
  RecordClump,
} from "../types/network";

function yearToRadius(year: number | null): number {
  const { minYear, maxYear, innerRadius, yearStep } = GRAPH_LAYOUT_CONFIG;
  if (year === null) {
    return innerRadius + (maxYear - minYear) * 0.5 * yearStep;
  }
  const clamped = Math.max(minYear, Math.min(maxYear, year));
  return innerRadius + (clamped - minYear) * yearStep;
}

function getNodeRadius(node: MusicianNode): number {
  if (node.isColtrane) {
    return NODE_VISUAL_CONFIG.coltraneRadius;
  }
  return Math.min(
    NODE_VISUAL_CONFIG.maxCollaboratorRadius,
    NODE_VISUAL_CONFIG.baseCollaboratorRadius +
      Math.sqrt(node.sessionCount) * NODE_VISUAL_CONFIG.sessionRadiusScale,
  );
}

function getEndpointId(endpoint: string | MusicianNode): string {
  return typeof endpoint === "string" ? endpoint : endpoint.id;
}

interface MusicianNetworkGraphProps {
  readonly graphData: MusicianGraphData;
  readonly selectedNodeId?: string | null;
  readonly activeRecord?: RecordClump | null;
  readonly onSelectNode?: (node: MusicianNode | null) => void;
}

interface DisposableResources {
  readonly geometries: Set<THREE.BufferGeometry>;
  readonly materials: Set<THREE.Material>;
  readonly textures: Set<THREE.Texture>;
}

interface ChargeForce {
  strength: (value: number) => ChargeForce;
}

interface LinkForce {
  distance: (value: number | ((link: MusicianLink) => number)) => LinkForce;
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
    width:
      typeof window !== "undefined"
        ? window.innerWidth
        : CAMERA_CONFIG.defaultWidth,
    height:
      typeof window !== "undefined"
        ? window.innerHeight
        : CAMERA_CONFIG.defaultHeight,
  });
  const [hoveredNode, setHoveredNode] = useState<MusicianNode | null>(null);

  const activeRecordMemberSet = useMemo(() => {
    if (!activeRecord) return null;
    return new Set(activeRecord.musicianIds);
  }, [activeRecord]);

  const connectedToSelectedSet = useMemo(() => {
    if (!selectedNodeId) return null;
    const connectedIds = new Set<string>([selectedNodeId]);
    for (const link of graphData.links) {
      const sourceId = getEndpointId(link.source);
      const targetId = getEndpointId(link.target);
      if (sourceId === selectedNodeId) connectedIds.add(targetId);
      if (targetId === selectedNodeId) connectedIds.add(sourceId);
    }
    return connectedIds;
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

  // Configure radial chronological layout, collision anti-overlap, and link forces
  useEffect(() => {
    const fg = graphRef.current;
    if (!fg) return;

    const chargeForce = fg.d3Force("charge") as unknown as
      | ChargeForce
      | undefined;
    chargeForce?.strength(GRAPH_LAYOUT_CONFIG.chargeStrength);

    const linkForce = fg.d3Force("link") as unknown as LinkForce | undefined;
    linkForce?.distance((link: MusicianLink) =>
      Math.max(
        GRAPH_LAYOUT_CONFIG.minLinkDistance,
        GRAPH_LAYOUT_CONFIG.baseLinkDistance -
          Math.min(link.weight, GRAPH_LAYOUT_CONFIG.maxWeightForLinkDistance) *
            GRAPH_LAYOUT_CONFIG.linkDistanceWeightFactor,
      ),
    );

    let radialNodes: MusicianNode[] = [];
    const radialForce = (alpha: number) => {
      const strength = GRAPH_LAYOUT_CONFIG.radialForceFactor * alpha;
      for (const node of radialNodes) {
        if (node.isColtrane) {
          node.x = 0;
          node.y = 0;
          node.z = 0;
          continue;
        }
        const targetRadius = yearToRadius(node.earliestYear ?? node.medianYear);
        const x = node.x ?? 0;
        const z = node.z ?? 0;
        const radius = Math.hypot(x, z) || 1;
        const delta = ((targetRadius - radius) / radius) * strength;
        node.vx = (node.vx ?? 0) + x * delta;
        node.vz = (node.vz ?? 0) + z * delta;
        node.vy =
          (node.vy ?? 0) -
          (node.y ?? 0) * (GRAPH_LAYOUT_CONFIG.verticalFlattenFactor * alpha);
      }
    };
    radialForce.initialize = (nodes: MusicianNode[]) => {
      radialNodes = nodes;
    };
    // ForceGraphMethods.d3Force expects a built-in force type; custom forces are valid at runtime.
    fg.d3Force("radial", radialForce as unknown as never);

    let collideNodes: MusicianNode[] = [];
    const collideForce = () => {
      for (let i = 0; i < collideNodes.length; i++) {
        const a = collideNodes[i];
        const radiusA = getNodeRadius(a) + GRAPH_LAYOUT_CONFIG.collisionPadding;
        for (let j = i + 1; j < collideNodes.length; j++) {
          const b = collideNodes[j];
          const radiusB =
            getNodeRadius(b) + GRAPH_LAYOUT_CONFIG.collisionPadding;
          const minDist = radiusA + radiusB;
          const dx = (b.x ?? 0) - (a.x ?? 0);
          const dy = (b.y ?? 0) - (a.y ?? 0);
          const dz = (b.z ?? 0) - (a.z ?? 0);
          const dist =
            Math.hypot(dx, dy, dz) || GRAPH_LAYOUT_CONFIG.minCollisionDistance;
          if (dist < minDist) {
            const push =
              ((minDist - dist) / dist) *
              GRAPH_LAYOUT_CONFIG.collisionPushFactor;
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
    const ringMaterial = new THREE.LineBasicMaterial({
      color: NODE_VISUAL_CONFIG.guideRingColor,
      transparent: true,
      opacity: NODE_VISUAL_CONFIG.guideRingOpacity,
    });
    resourcesRef.current.materials.add(ringMaterial);

    for (const year of GRAPH_LAYOUT_CONFIG.guideYears) {
      const radius = yearToRadius(year);
      const segments = NODE_VISUAL_CONFIG.guideRingSegments;
      const points: THREE.Vector3[] = [];
      for (let i = 0; i <= segments; i++) {
        const theta = (i / segments) * Math.PI * 2;
        points.push(
          new THREE.Vector3(
            Math.cos(theta) * radius,
            0,
            Math.sin(theta) * radius,
          ),
        );
      }
      const lineGeometry = new THREE.BufferGeometry().setFromPoints(points);
      resourcesRef.current.geometries.add(lineGeometry);
      group.add(new THREE.Line(lineGeometry, ringMaterial));

      const yearLabel = new SpriteText(String(year));
      yearLabel.color = NODE_VISUAL_CONFIG.guideLabelColor;
      yearLabel.textHeight = NODE_VISUAL_CONFIG.guideLabelHeight;
      yearLabel.fontFace = NODE_VISUAL_CONFIG.fontFace;
      yearLabel.backgroundColor = "rgba(2, 6, 23, 0.7)";
      yearLabel.padding = NODE_VISUAL_CONFIG.guideLabelPadding;
      yearLabel.position.set(radius, NODE_VISUAL_CONFIG.guideLabelOffsetY, 0);
      const spriteMaterial = yearLabel.material as THREE.SpriteMaterial;
      resourcesRef.current.materials.add(spriteMaterial);
      if (spriteMaterial.map) {
        resourcesRef.current.textures.add(spriteMaterial.map);
      }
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
    const distRatio =
      1 + CAMERA_CONFIG.selectedNodeDistance / Math.hypot(x, y, z || 1);

    fg.cameraPosition(
      {
        x: x * distRatio,
        y: y * distRatio + CAMERA_CONFIG.selectedNodeElevationY,
        z: z * distRatio,
      },
      { x, y, z },
      CAMERA_CONFIG.selectedNodeTransitionMs,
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
    for (const member of members) {
      cx += member.x ?? 0;
      cy += member.y ?? 0;
      cz += member.z ?? 0;
    }
    cx /= members.length;
    cy /= members.length;
    cz /= members.length;

    let maxRadius: number = CAMERA_CONFIG.minClumpRadius;
    for (const member of members) {
      const distance = Math.hypot(
        (member.x ?? 0) - cx,
        (member.y ?? 0) - cy,
        (member.z ?? 0) - cz,
      );
      if (distance > maxRadius) maxRadius = distance;
    }

    const viewDistance = Math.max(
      CAMERA_CONFIG.minClumpViewDistance,
      maxRadius * CAMERA_CONFIG.clumpViewDistanceScale,
    );
    const length = Math.hypot(cx, cy, cz) || 1;
    fg.cameraPosition(
      {
        x: cx + (cx / length) * viewDistance,
        y:
          cy +
          (cy / length) * viewDistance * CAMERA_CONFIG.clumpElevationScaleY +
          CAMERA_CONFIG.clumpElevationOffsetY,
        z: cz + (cz / length) * viewDistance,
      },
      { x: cx, y: cy, z: cz },
      CAMERA_CONFIG.clumpTransitionMs,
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

      // High-contrast dark border sphere for visual separation against links
      const borderGeometry = new THREE.SphereGeometry(
        radius + NODE_VISUAL_CONFIG.borderRadiusOffset,
        16,
        16,
      );
      const borderMaterial = new THREE.MeshBasicMaterial({
        color: NODE_VISUAL_CONFIG.backgroundColor,
        side: THREE.BackSide,
        transparent: isDimmed,
        opacity: isDimmed
          ? NODE_VISUAL_CONFIG.dimmedOpacity
          : NODE_VISUAL_CONFIG.borderOpacity,
      });
      resourcesRef.current.geometries.add(borderGeometry);
      resourcesRef.current.materials.add(borderMaterial);
      group.add(new THREE.Mesh(borderGeometry, borderMaterial));

      const geometry = new THREE.SphereGeometry(radius, 18, 18);
      const material = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: isDimmed,
        opacity: isDimmed ? NODE_VISUAL_CONFIG.dimmedOpacity : 1,
      });
      resourcesRef.current.geometries.add(geometry);
      resourcesRef.current.materials.add(material);
      group.add(new THREE.Mesh(geometry, material));

      // Invisible expanded hit-target sphere for effortless pointer/hover interaction
      const hitGeometry = new THREE.SphereGeometry(
        radius * NODE_VISUAL_CONFIG.hitTargetRadiusMultiplier,
        10,
        10,
      );
      const hitMaterial = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      resourcesRef.current.geometries.add(hitGeometry);
      resourcesRef.current.materials.add(hitMaterial);
      group.add(new THREE.Mesh(hitGeometry, hitMaterial));

      if (inActiveRecord || isSelected) {
        const ringGeometry = new THREE.RingGeometry(
          radius + NODE_VISUAL_CONFIG.selectionRingInnerOffset,
          radius + NODE_VISUAL_CONFIG.selectionRingOuterOffset,
          24,
        );
        const ringMaterial = new THREE.MeshBasicMaterial({
          color: isSelected ? "#ffffff" : "#f59e0b",
          side: THREE.DoubleSide,
          transparent: true,
          opacity: NODE_VISUAL_CONFIG.selectionRingOpacity,
        });
        resourcesRef.current.geometries.add(ringGeometry);
        resourcesRef.current.materials.add(ringMaterial);
        group.add(new THREE.Mesh(ringGeometry, ringMaterial));
      }

      const isHighFreq =
        node.isColtrane ||
        node.sessionCount >= NODE_VISUAL_CONFIG.highFrequencySessionThreshold;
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
        label.fontFace = NODE_VISUAL_CONFIG.fontFace;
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
      const sourceId = getEndpointId(link.source);
      const targetId = getEndpointId(link.target);
      if (activeRecordMemberSet) {
        return (
          activeRecordMemberSet.has(sourceId) &&
          activeRecordMemberSet.has(targetId)
        );
      }
      if (selectedNodeId) {
        return sourceId === selectedNodeId || targetId === selectedNodeId;
      }
      return false;
    },
    [activeRecordMemberSet, selectedNodeId],
  );

  const getLinkWidth = useCallback(
    (link: MusicianLink): number => {
      if (isLinkHighlighted(link)) {
        return Math.min(
          LINK_VISUAL_CONFIG.highlightedMaxWidth,
          LINK_VISUAL_CONFIG.highlightedBaseWidth +
            link.weight * LINK_VISUAL_CONFIG.highlightedWeightScale,
        );
      }
      return Math.min(
        LINK_VISUAL_CONFIG.defaultMaxWidth,
        LINK_VISUAL_CONFIG.defaultBaseWidth +
          link.weight * LINK_VISUAL_CONFIG.defaultWeightScale,
      );
    },
    [isLinkHighlighted],
  );

  const getLinkParticles = useCallback(
    (link: MusicianLink): number => {
      if (activeRecordMemberSet || selectedNodeId) {
        return isLinkHighlighted(link)
          ? LINK_VISUAL_CONFIG.highlightedParticles
          : 0;
      }
      return Math.min(LINK_VISUAL_CONFIG.maxDefaultParticles, link.weight);
    },
    [activeRecordMemberSet, selectedNodeId, isLinkHighlighted],
  );

  const getLinkParticleSpeed = useCallback((link: MusicianLink): number => {
    return (
      LINK_VISUAL_CONFIG.baseParticleSpeed +
      Math.min(link.weight, LINK_VISUAL_CONFIG.maxDefaultParticles) *
        LINK_VISUAL_CONFIG.particleSpeedWeightScale
    );
  }, []);

  const getLinkColor = useCallback(
    (link: MusicianLink): string => {
      if (activeRecordMemberSet || selectedNodeId) {
        return isLinkHighlighted(link)
          ? LINK_VISUAL_CONFIG.highlightedColor
          : LINK_VISUAL_CONFIG.dimmedColor;
      }
      return link.weight > 1
        ? LINK_VISUAL_CONFIG.multiSessionColor
        : LINK_VISUAL_CONFIG.singleSessionColor;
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
        backgroundColor={NODE_VISUAL_CONFIG.backgroundColor}
        nodeThreeObject={buildNodeObject}
        nodeThreeObjectExtend={false}
        onNodeClick={handleNodeClick}
        onNodeHover={handleNodeHover}
        onBackgroundClick={() => onSelectNode?.(null)}
        linkWidth={getLinkWidth}
        linkColor={getLinkColor}
        linkDirectionalParticles={getLinkParticles}
        linkDirectionalParticleWidth={LINK_VISUAL_CONFIG.particleWidth}
        linkDirectionalParticleSpeed={getLinkParticleSpeed}
        cooldownTicks={GRAPH_LAYOUT_CONFIG.cooldownTicks}
      />

      {hoveredNode ? (
        <div className="pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 z-20 rounded-lg border border-slate-700/80 bg-slate-900/90 px-3 py-2 text-xs text-slate-100 shadow-lg backdrop-blur">
          <div className="font-semibold">{hoveredNode.name}</div>
          <div className="text-slate-300">
            {hoveredNode.role} &middot; {hoveredNode.sessionCount}{" "}
            {hoveredNode.sessionCount === 1 ? "session" : "sessions"}
            {hoveredNode.earliestYear
              ? ` · from ${hoveredNode.earliestYear}`
              : ""}
          </div>
        </div>
      ) : null}
    </div>
  );
}
