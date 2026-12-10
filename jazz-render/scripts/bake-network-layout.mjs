import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
} from "d3-force-3d";
import {
  GRAPH_LAYOUT_CONFIG,
  NODE_VISUAL_CONFIG,
} from "../src/projects/fresh-reset/constants/networkGraph.ts";
import {
  parseRawNetworkData,
  transformNetworkJsonToGraph,
} from "../src/projects/fresh-reset/utils/networkTransform.ts";

const BAKE_TICKS = 200;
const COORDINATE_PRECISION = 100;

function roundCoordinate(value) {
  return Math.round((value ?? 0) * COORDINATE_PRECISION) / COORDINATE_PRECISION;
}

function yearToRadius(year) {
  const { minYear, maxYear, innerRadius, yearStep } = GRAPH_LAYOUT_CONFIG;
  if (year === null) {
    return innerRadius + (maxYear - minYear) * 0.5 * yearStep;
  }
  const clamped = Math.max(minYear, Math.min(maxYear, year));
  return innerRadius + (clamped - minYear) * yearStep;
}

function getNodeRadius(node) {
  if (node.isColtrane) {
    return NODE_VISUAL_CONFIG.coltraneRadius;
  }
  return Math.min(
    NODE_VISUAL_CONFIG.maxCollaboratorRadius,
    NODE_VISUAL_CONFIG.baseCollaboratorRadius +
      Math.sqrt(node.sessionCount) * NODE_VISUAL_CONFIG.sessionRadiusScale,
  );
}

function createChronologicalRadialForce() {
  let radialNodes = [];

  function force(alpha) {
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
  }

  force.initialize = (nodes) => {
    radialNodes = nodes;
  };

  return force;
}

function main() {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const networkPath = path.resolve(scriptDir, "../public/data/network.json");

  const rawText = fs.readFileSync(networkPath, "utf8");
  const rawPayload = parseRawNetworkData(JSON.parse(rawText));
  const graphData = transformNetworkJsonToGraph(rawPayload);

  const { nodes, links } = graphData;
  console.log(
    `Baking 3D layout for ${nodes.length} connected nodes and ${links.length} links (${BAKE_TICKS} ticks)...`,
  );

  const simulation = forceSimulation(nodes, 3)
    .force("charge", forceManyBody().strength(GRAPH_LAYOUT_CONFIG.chargeStrength))
    .force(
      "link",
      forceLink(links)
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
      forceCollide(
        (node) => getNodeRadius(node) + GRAPH_LAYOUT_CONFIG.collisionPadding,
      ),
    )
    .force("radial", createChronologicalRadialForce())
    .stop();

  const startMs = Date.now();
  simulation.tick(BAKE_TICKS);
  const elapsedMs = Date.now() - startMs;

  const bakedPositionById = new Map();
  for (const node of nodes) {
    bakedPositionById.set(node.id, {
      x: node.isColtrane ? 0 : roundCoordinate(node.x),
      y: node.isColtrane ? 0 : roundCoordinate(node.y),
      z: node.isColtrane ? 0 : roundCoordinate(node.z),
    });
  }

  for (const musician of rawPayload.musicians) {
    const pos = bakedPositionById.get(String(musician.id));
    if (pos) {
      musician.x = pos.x;
      musician.y = pos.y;
      musician.z = pos.z;
    }
  }

  fs.writeFileSync(networkPath, JSON.stringify(rawPayload, null, 2), "utf8");
  console.log(`Baked coordinates written to ${networkPath} in ${elapsedMs}ms.`);
}

main();
