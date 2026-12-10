import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import {
  computeNetworkLayout,
  getRequiredClearance,
} from "../src/projects/fresh-reset/utils/networkLayout.ts";
import {
  parseRawNetworkData,
  transformNetworkJsonToGraph,
} from "../src/projects/fresh-reset/utils/networkTransform.ts";
import type { MusicianGraphData } from "../src/projects/fresh-reset/types/network.ts";

function buildDenseSyntheticGraph(): MusicianGraphData {
  const nodes = [
    {
      id: "1",
      name: "John Coltrane",
      role: "Saxophone" as const,
      instruments: ["Tenor Saxophone"],
      sessionCount: 50,
      albums: ["A Love Supreme"],
      earliestYear: 1955,
      medianYear: 1961,
      earliestSessionYear: 1955,
      sessionYears: [1955, 1961, 1965],
      isColtrane: true,
    },
    ...Array.from({ length: 24 }, (_, idx) => ({
      id: String(idx + 2),
      name: `Musician ${idx + 2}`,
      role: "Piano" as const,
      instruments: ["Piano"],
      sessionCount: (idx % 10) + 1,
      albums: ["Session Album"],
      earliestYear: 1960,
      medianYear: 1960,
      earliestSessionYear: 1960,
      sessionYears: [1960],
      isColtrane: false,
    })),
  ];

  const links = nodes.slice(1).map((node) => ({
    source: "1",
    target: node.id,
    weight: 2,
    albums: ["Session Album"],
  }));

  return { nodes, links, records: [] };
}

test("computeNetworkLayout is deterministic and does not mutate inputs", () => {
  const input = buildDenseSyntheticGraph();
  const snapshotBefore = JSON.stringify(input);

  const firstRun = computeNetworkLayout(input);
  const secondRun = computeNetworkLayout(input);

  assert.equal(JSON.stringify(input), snapshotBefore);
  assert.equal(firstRun.nodes.length, secondRun.nodes.length);

  for (let i = 0; i < firstRun.nodes.length; i++) {
    const a = firstRun.nodes[i];
    const b = secondRun.nodes[i];
    assert.equal(a.x, b.x);
    assert.equal(a.y, b.y);
    assert.equal(a.z, b.z);
  }
});

test("computeNetworkLayout pins John Coltrane at origin and guarantees zero-overlap clearance", () => {
  const layout = computeNetworkLayout(buildDenseSyntheticGraph());

  const coltrane = layout.nodes.find((node) => node.isColtrane);
  assert.ok(coltrane);
  assert.equal(coltrane.x, 0);
  assert.equal(coltrane.y, 0);
  assert.equal(coltrane.z, 0);
  assert.equal(coltrane.fx, 0);
  assert.equal(coltrane.fy, 0);
  assert.equal(coltrane.fz, 0);

  const uniqueCoords = new Set<string>();
  for (let i = 0; i < layout.nodes.length; i++) {
    const a = layout.nodes[i];
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z));
    uniqueCoords.add(`${a.x},${a.y},${a.z}`);

    for (let j = i + 1; j < layout.nodes.length; j++) {
      const b = layout.nodes[j];
      const distance = Math.hypot(
        (b.x ?? 0) - (a.x ?? 0),
        (b.y ?? 0) - (a.y ?? 0),
        (b.z ?? 0) - (a.z ?? 0),
      );
      const required = getRequiredClearance(a, b);
      assert.ok(
        distance > required,
        `Pair (${a.id}, ${b.id}) distance ${distance} <= required ${required}`,
      );
    }
  }

  assert.equal(uniqueCoords.size, layout.nodes.length);
});

test("computeNetworkLayout produces zero-overlap unique coordinates on public/data/network.json", () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const networkPath = path.resolve(testDir, "../public/data/network.json");
  const rawPayload = parseRawNetworkData(
    JSON.parse(fs.readFileSync(networkPath, "utf8")),
  );
  const graph = transformNetworkJsonToGraph(rawPayload);

  const layout = computeNetworkLayout(graph);

  assert.ok(layout.nodes.length > 200);

  const coltrane = layout.nodes.find((node) => node.isColtrane);
  assert.ok(coltrane);
  assert.equal(coltrane.x, 0);
  assert.equal(coltrane.y, 0);
  assert.equal(coltrane.z, 0);

  const uniqueCoords = new Set<string>();
  for (let i = 0; i < layout.nodes.length; i++) {
    const a = layout.nodes[i];
    uniqueCoords.add(`${a.x},${a.y},${a.z}`);
    for (let j = i + 1; j < layout.nodes.length; j++) {
      const b = layout.nodes[j];
      const distance = Math.hypot(
        (b.x ?? 0) - (a.x ?? 0),
        (b.y ?? 0) - (a.y ?? 0),
        (b.z ?? 0) - (a.z ?? 0),
      );
      const required = getRequiredClearance(a, b);
      assert.ok(
        distance > required,
        `Pair (${a.id}, ${b.id}) distance ${distance} <= required ${required}`,
      );
    }
  }

  assert.equal(uniqueCoords.size, layout.nodes.length);
});
