import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type Force,
} from "d3-force-3d";
import {
  GRAPH_LAYOUT_CONFIG,
  NODE_VISUAL_CONFIG,
} from "../constants/networkGraph.ts";
import type {
  MusicianGraphData,
  MusicianLink,
  MusicianNode,
} from "../types/network";

const GOLDEN_ANGLE_RAD = Math.PI * (3 - Math.sqrt(5));

/**
 * Maps a chronological year (1949–1967) to a radial distance in the 3D disc.
 */
export function yearToRadius(year: number | null): number {
  const { minYear, maxYear, innerRadius, yearStep } = GRAPH_LAYOUT_CONFIG;
  if (year === null) {
    return innerRadius + (maxYear - minYear) * 0.5 * yearStep;
  }
  const clamped = Math.max(minYear, Math.min(maxYear, year));
  return innerRadius + (clamped - minYear) * yearStep;
}

/**
 * Computes the rendered sphere radius for a musician node.
 */
export function getNodeRadius(node: MusicianNode): number {
  if (node.isColtrane) {
    return NODE_VISUAL_CONFIG.coltraneRadius;
  }
  return Math.min(
    NODE_VISUAL_CONFIG.maxCollaboratorRadius,
    NODE_VISUAL_CONFIG.baseCollaboratorRadius +
      Math.sqrt(node.sessionCount) * NODE_VISUAL_CONFIG.sessionRadiusScale,
  );
}

/**
 * Returns the minimum required center-to-center distance between two nodes,
 * accounting for both sphere radii, outline sphere scale, and visual padding.
 */
export function getRequiredClearance(
  nodeA: MusicianNode,
  nodeB: MusicianNode,
): number {
  const radiusA = getNodeRadius(nodeA);
  const radiusB = getNodeRadius(nodeB);
  const outlineAllowance =
    (radiusA + radiusB) * (NODE_VISUAL_CONFIG.outlineScaleMultiplier - 1);
  return (
    radiusA +
    radiusB +
    outlineAllowance +
    GRAPH_LAYOUT_CONFIG.separationPadding
  );
}

function getNodeChronologicalYear(node: MusicianNode): number | null {
  return node.earliestSessionYear ?? node.earliestYear ?? node.medianYear;
}

function getLinkEndpointId(endpoint: string | MusicianNode): string {
  return typeof endpoint === "string" ? endpoint : endpoint.id;
}

function pinColtraneAtOrigin(node: MusicianNode): void {
  node.x = 0;
  node.y = 0;
  node.z = 0;
  node.vx = 0;
  node.vy = 0;
  node.vz = 0;
  node.fx = 0;
  node.fy = 0;
  node.fz = 0;
}

/**
 * Seeds musicians deterministically around chronological rings without randomness.
 */
function seedChronologicalPositions(nodes: MusicianNode[]): void {
  const ringBuckets = new Map<number, MusicianNode[]>();

  for (const node of nodes) {
    if (node.isColtrane) {
      pinColtraneAtOrigin(node);
      continue;
    }

    const ringKey = Math.round(yearToRadius(getNodeChronologicalYear(node)));
    const bucket = ringBuckets.get(ringKey);
    if (bucket) {
      bucket.push(node);
    } else {
      ringBuckets.set(ringKey, [node]);
    }
  }

  const sortedRingKeys = Array.from(ringBuckets.keys()).sort((a, b) => a - b);
  const halfBandSpan = (GRAPH_LAYOUT_CONFIG.verticalStaggerBands - 1) * 0.5;

  for (let ringIndex = 0; ringIndex < sortedRingKeys.length; ringIndex++) {
    const ringNodes = ringBuckets.get(sortedRingKeys[ringIndex]);
    if (!ringNodes) continue;

    ringNodes.sort((a, b) => a.id.localeCompare(b.id));
    const ringAngleOffset = ringIndex * GOLDEN_ANGLE_RAD;
    const ringCount = ringNodes.length;

    for (let i = 0; i < ringCount; i++) {
      const node = ringNodes[i];
      const targetRadius = yearToRadius(getNodeChronologicalYear(node));
      const angle = ringAngleOffset + (i / ringCount) * Math.PI * 2;
      const bandOffset =
        (i % GRAPH_LAYOUT_CONFIG.verticalStaggerBands) - halfBandSpan;

      node.x = Math.cos(angle) * targetRadius;
      node.y = bandOffset * GRAPH_LAYOUT_CONFIG.verticalStaggerStep;
      node.z = Math.sin(angle) * targetRadius;
      node.vx = 0;
      node.vy = 0;
      node.vz = 0;
    }
  }
}

function createChronologicalRadialForce(): Force<MusicianNode> {
  let radialNodes: MusicianNode[] = [];

  const force: Force<MusicianNode> = (alpha: number) => {
    const strength = GRAPH_LAYOUT_CONFIG.radialForceFactor * alpha;
    for (const node of radialNodes) {
      if (node.isColtrane) {
        pinColtraneAtOrigin(node);
        continue;
      }

      const targetRadius = yearToRadius(getNodeChronologicalYear(node));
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

  force.initialize = (nodes: MusicianNode[]) => {
    radialNodes = nodes;
  };

  return force;
}

function computeDeterministicUnitVector(
  indexA: number,
  indexB: number,
): readonly [number, number, number] {
  const angle = (((indexA * 7 + indexB * 13) % 360) * Math.PI) / 180;
  const rawX = Math.cos(angle);
  const rawY = GRAPH_LAYOUT_CONFIG.zeroOverlapUnitY;
  const rawZ = Math.sin(angle);
  const length = Math.hypot(rawX, rawY, rawZ) || 1;
  return [rawX / length, rawY / length, rawZ / length];
}

/**
 * Runs a deterministic pairwise separation sweep until zero pairs violate clearance
 * or the safety iteration cap is reached. Coltrane remains pinned at (0, 0, 0).
 */
function resolveOverlapsDeterministically(nodes: MusicianNode[]): void {
  const count = nodes.length;

  for (
    let iteration = 0;
    iteration < GRAPH_LAYOUT_CONFIG.maxSeparationIterations;
    iteration++
  ) {
    let hadOverlap = false;

    for (let i = 0; i < count; i++) {
      const nodeA = nodes[i];
      for (let j = i + 1; j < count; j++) {
        const nodeB = nodes[j];

        const dx = (nodeB.x ?? 0) - (nodeA.x ?? 0);
        const dy = (nodeB.y ?? 0) - (nodeA.y ?? 0);
        const dz = (nodeB.z ?? 0) - (nodeA.z ?? 0);
        const distSq = dx * dx + dy * dy + dz * dz;
        const required = getRequiredClearance(nodeA, nodeB);

        if (distSq > required * required) {
          continue;
        }

        hadOverlap = true;
        const dist = Math.sqrt(distSq);
        const [ux, uy, uz] =
          distSq < GRAPH_LAYOUT_CONFIG.minSeparationDistanceSq
            ? computeDeterministicUnitVector(i, j)
            : [dx / dist, dy / dist, dz / dist];

        const pushDistance =
          required - dist + GRAPH_LAYOUT_CONFIG.separationEpsilon;

        if (nodeA.isColtrane) {
          pinColtraneAtOrigin(nodeA);
          nodeB.x = (nodeB.x ?? 0) + ux * pushDistance;
          nodeB.y = (nodeB.y ?? 0) + uy * pushDistance;
          nodeB.z = (nodeB.z ?? 0) + uz * pushDistance;
        } else if (nodeB.isColtrane) {
          pinColtraneAtOrigin(nodeB);
          nodeA.x = (nodeA.x ?? 0) - ux * pushDistance;
          nodeA.y = (nodeA.y ?? 0) - uy * pushDistance;
          nodeA.z = (nodeA.z ?? 0) - uz * pushDistance;
        } else {
          const halfPush = pushDistance * 0.5;
          nodeA.x = (nodeA.x ?? 0) - ux * halfPush;
          nodeA.y = (nodeA.y ?? 0) - uy * halfPush;
          nodeA.z = (nodeA.z ?? 0) - uz * halfPush;
          nodeB.x = (nodeB.x ?? 0) + ux * halfPush;
          nodeB.y = (nodeB.y ?? 0) + uy * halfPush;
          nodeB.z = (nodeB.z ?? 0) + uz * halfPush;
        }
      }
    }

    if (!hadOverlap) {
      break;
    }
  }
}

function ensureUniqueCoordinates(nodes: MusicianNode[]): void {
  const seen = new Set<string>();

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.isColtrane) {
      pinColtraneAtOrigin(node);
      seen.add("0,0,0");
      continue;
    }

    let key = `${node.x ?? 0},${node.y ?? 0},${node.z ?? 0}`;
    let attempt = 0;
    while (seen.has(key)) {
      attempt += 1;
      const [ux, uy, uz] = computeDeterministicUnitVector(i, attempt);
      const step = GRAPH_LAYOUT_CONFIG.separationEpsilon * attempt;
      node.x = (node.x ?? 0) + ux * step;
      node.y = (node.y ?? 0) + uy * step;
      node.z = (node.z ?? 0) + uz * step;
      key = `${node.x},${node.y},${node.z}`;
    }
    seen.add(key);
  }
}

/**
 * Computes deterministic, zero-overlap 3D coordinates synchronously for the
 * musician collaboration network without mutating the input arrays.
 */
export function computeNetworkLayout(
  graphData: MusicianGraphData,
): MusicianGraphData {
  if (graphData.nodes.length === 0) {
    return {
      nodes: [],
      links: graphData.links.map((link) => ({
        ...link,
        albums: [...link.albums],
      })),
      records: graphData.records,
    };
  }

  const layoutNodes: MusicianNode[] = graphData.nodes.map((node) => ({
    ...node,
    instruments: [...node.instruments],
    albums: [...node.albums],
    sessionYears: [...node.sessionYears],
  }));

  const normalizedLinks: MusicianLink[] = graphData.links.map((link) => ({
    source: getLinkEndpointId(link.source),
    target: getLinkEndpointId(link.target),
    weight: link.weight,
    albums: [...link.albums],
  }));

  const simLinks: MusicianLink[] = normalizedLinks.map((link) => ({
    ...link,
  }));

  seedChronologicalPositions(layoutNodes);

  const simulation = forceSimulation<MusicianNode>(layoutNodes, 3)
    .force("charge", forceManyBody<MusicianNode>().strength(GRAPH_LAYOUT_CONFIG.chargeStrength))
    .force(
      "link",
      forceLink<MusicianNode, MusicianLink>(simLinks)
        .id((d) => d.id)
        .distance((link) =>
          Math.max(
            GRAPH_LAYOUT_CONFIG.minLinkDistance,
            GRAPH_LAYOUT_CONFIG.baseLinkDistance -
              Math.min(link.weight, GRAPH_LAYOUT_CONFIG.maxWeightForLinkDistance) *
                GRAPH_LAYOUT_CONFIG.linkDistanceWeightFactor,
          ),
        ),
    )
    .force(
      "collide",
      forceCollide<MusicianNode>(
        (node) => getNodeRadius(node) + GRAPH_LAYOUT_CONFIG.collisionPadding,
      ),
    )
    .force("radial", createChronologicalRadialForce())
    .stop();

  simulation.tick(GRAPH_LAYOUT_CONFIG.simulationTicks);

  for (const node of layoutNodes) {
    if (node.isColtrane) {
      pinColtraneAtOrigin(node);
    }
  }

  resolveOverlapsDeterministically(layoutNodes);
  ensureUniqueCoordinates(layoutNodes);

  return {
    nodes: layoutNodes,
    links: normalizedLinks,
    records: graphData.records,
  };
}
