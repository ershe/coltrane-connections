import test from "node:test";
import assert from "node:assert/strict";
import {
  mapInstrumentToRole,
  parseRawNetworkData,
  transformNetworkJsonToGraph,
} from "../src/projects/fresh-reset/utils/networkTransform.ts";
import {
  filterAndSortMusicians,
  filterRecordClumps,
  paginateItems,
} from "../src/projects/fresh-reset/utils/musicianExplorer.ts";

test("parseRawNetworkData validates valid payloads and rejects malformed input", () => {
  const valid = parseRawNetworkData({
    musicians: [
      {
        id: 1,
        name: "John Coltrane",
        primary_instrument: "Tenor Saxophone",
        x: 0,
        y: 0,
        z: 0,
      },
    ],
    relationships: [
      {
        session_id: 10,
        musician_id: 1,
        instrument: "Tenor Saxophone",
        role: "Leader",
        session_date: "1957-09-15",
      },
    ],
  });

  assert.equal(valid.musicians.length, 1);
  assert.throws(() => parseRawNetworkData(null), /Invalid network payload/);
  assert.throws(
    () => parseRawNetworkData({ musicians: [{ id: "bad" }], relationships: [] }),
    /malformed musician/,
  );
});

test("mapInstrumentToRole maps instruments to canonical roles", () => {
  assert.equal(mapInstrumentToRole("Tenor Saxophone"), "Saxophone");
  assert.equal(mapInstrumentToRole("Flugelhorn"), "Trumpet");
  assert.equal(mapInstrumentToRole("Hammond Organ"), "Piano");
  assert.equal(mapInstrumentToRole("Double Bass"), "Bass");
  assert.equal(mapInstrumentToRole("Bass Guitar"), "Bass");
  assert.equal(mapInstrumentToRole("Percussion"), "Drums");
  assert.equal(mapInstrumentToRole("Congas"), "Drums");
  assert.equal(mapInstrumentToRole("Valve Trombone"), "Trombone");
  assert.equal(mapInstrumentToRole("Alto Flute"), "Flute");
  assert.equal(mapInstrumentToRole("Bass Clarinet"), "Clarinet");
  assert.equal(mapInstrumentToRole("Electric Guitar"), "Guitar");
  assert.equal(mapInstrumentToRole("Vibraphone"), "Vibraphone");
  assert.equal(mapInstrumentToRole("Violin"), "Strings");
  assert.equal(mapInstrumentToRole("Lead Vocals"), "Vocals");
  assert.equal(mapInstrumentToRole("Producer"), "Other");
});

test("transformNetworkJsonToGraph builds nodes, links, and sorted record clumps", () => {
  const graph = transformNetworkJsonToGraph({
    musicians: [
      { id: 1, name: "John Coltrane", primary_instrument: "Tenor Saxophone", x: 10, y: 20, z: 30 },
      { id: 2, name: "McCoy Tyner", primary_instrument: "Piano", x: 112.5, y: -4.25, z: 88.1 },
      { id: 3, name: "Unused Musician", primary_instrument: "Bass" },
    ],
    relationships: [
      {
        session_id: 100,
        musician_id: 1,
        instrument: "Tenor Saxophone",
        role: "Leader",
        session_date: "1964-12-09",
        album_title: "A Love Supreme",
        release_year: 1965,
      },
      {
        session_id: 100,
        musician_id: 2,
        instrument: "Piano",
        role: "Sideman",
        session_date: "1964-12-09",
        album_title: "A Love Supreme",
        release_year: 1965,
      },
      {
        session_id: 101,
        musician_id: 1,
        instrument: "Tenor Saxophone",
        role: "Leader",
        session_date: "1961-11-02",
        album_title: "Live! at the Village Vanguard",
        release_year: 1962,
      },
      {
        session_id: 101,
        musician_id: 2,
        instrument: "Piano",
        role: "Sideman",
        session_date: "1961-11-02",
        album_title: "Live! at the Village Vanguard",
        release_year: 1962,
      },
    ],
  });

  assert.equal(graph.nodes.length, 2);
  const coltrane = graph.nodes.find((n) => n.isColtrane);
  assert.ok(coltrane);
  assert.equal(coltrane.x, 0);
  assert.equal(coltrane.y, 0);
  assert.equal(coltrane.z, 0);
  assert.equal(coltrane.fx, 0);
  assert.equal(coltrane.earliestYear, 1961);
  assert.equal(coltrane.medianYear, 1964);

  const tyner = graph.nodes.find((n) => n.id === "2");
  assert.ok(tyner);
  assert.equal(tyner.x, 112.5);
  assert.equal(tyner.y, -4.25);
  assert.equal(tyner.z, 88.1);
  assert.equal(tyner.sessionYears.length, 2);
  assert.ok(tyner.earliestSessionYear !== null);
  assert.ok(tyner.earliestSessionYear > 1961.8 && tyner.earliestSessionYear < 1961.9);
  assert.ok(tyner.sessionYears[1] > 1964.9 && tyner.sessionYears[1] < 1965);

  assert.equal(graph.links.length, 1);
  assert.equal(graph.links[0].weight, 2);

  assert.equal(graph.records.length, 2);
  assert.equal(graph.records[0].title, "Live! at the Village Vanguard");
  assert.equal(graph.records[1].title, "A Love Supreme");
});

test("musicianExplorer filters, sorts, and paginates deterministically", () => {
  const graph = transformNetworkJsonToGraph({
    musicians: [
      { id: 1, name: "John Coltrane", primary_instrument: "Tenor Saxophone" },
      { id: 2, name: "McCoy Tyner", primary_instrument: "Piano" },
      { id: 3, name: "Session Player", primary_instrument: "Piano" },
    ],
    relationships: [
      {
        session_id: 1,
        musician_id: 1,
        instrument: "Tenor Saxophone",
        role: "Leader",
        session_date: "1960-10-21",
        album_title: "My Favorite Things",
        release_year: 1961,
      },
      {
        session_id: 1,
        musician_id: 2,
        instrument: "Piano",
        role: "Sideman",
        session_date: "1960-10-21",
        album_title: "My Favorite Things",
        release_year: 1961,
      },
      {
        session_id: 1,
        musician_id: 3,
        instrument: "Piano",
        role: "Sideman",
        session_date: "1960-10-21",
        album_title: "My Favorite Things",
        release_year: 1961,
      },
    ],
  });

  const pianists = filterAndSortMusicians(graph.nodes, "", "Piano");
  assert.deepEqual(
    pianists.map((m) => m.name),
    ["McCoy Tyner", "Session Player"],
  );

  const records = filterRecordClumps(graph.records, "1961");
  assert.equal(records.length, 1);

  const page = paginateItems(pianists, 1, 1);
  assert.equal(page.items.length, 1);
  assert.equal(page.totalPages, 2);
  assert.equal(page.startItem, 1);
  assert.equal(page.endItem, 1);
});

test("transformNetworkJsonToGraph infers real instrument role when primary_instrument is a non-instrument credit", () => {
  const graph = transformNetworkJsonToGraph({
    musicians: [
      { id: 154, name: "Miles Davis", primary_instrument: "Composed By" },
    ],
    relationships: [
      {
        session_id: 1,
        musician_id: 154,
        instrument: "Composed By",
        role: "Composer",
        session_date: "1959-03-02",
      },
      {
        session_id: 2,
        musician_id: 154,
        instrument: "Trumpet",
        role: "Leader",
        session_date: "1959-03-02",
      },
    ],
  });

  assert.equal(graph.nodes.length, 1);
  assert.equal(graph.nodes[0].role, "Trumpet");
});

test("transformNetworkJsonToGraph excludes people who play no real instruments", () => {
  const graph = transformNetworkJsonToGraph({
    musicians: [
      { id: 1, name: "John Coltrane", primary_instrument: "Tenor Saxophone" },
      { id: 2, name: "Francis Wolff", primary_instrument: "Photography By" },
    ],
    relationships: [
      {
        session_id: 1,
        musician_id: 1,
        instrument: "Tenor Saxophone",
        role: "Leader",
        session_date: "1957-09-15",
        album_title: "Blue Train",
        release_year: 1958,
      },
      {
        session_id: 1,
        musician_id: 2,
        instrument: "Photography By",
        role: "Photography",
        session_date: "1957-09-15",
        album_title: "Blue Train",
        release_year: 1958,
      },
    ],
  });

  assert.equal(graph.nodes.length, 1);
  assert.equal(graph.nodes[0].name, "John Coltrane");
  assert.equal(graph.links.length, 0);
  assert.equal(graph.records.length, 0);
});

test("transformNetworkJsonToGraph includes posthumously released lifetime recordings", () => {
  const graph = transformNetworkJsonToGraph({
    musicians: [
      { id: 1, name: "John Coltrane", primary_instrument: "Tenor Saxophone" },
      { id: 2, name: "Alice Coltrane", primary_instrument: "Piano" },
    ],
    relationships: [
      {
        session_id: 1,
        musician_id: 1,
        instrument: "Tenor Saxophone",
        role: "Leader",
        session_date: "1967-02-15",
        album_title: "Stellar Regions",
        release_year: 1995,
      },
      {
        session_id: 1,
        musician_id: 2,
        instrument: "Piano",
        role: "Sideman",
        session_date: "1967-02-15",
        album_title: "Stellar Regions",
        release_year: 1995,
      },
    ],
  });

  assert.equal(graph.nodes.length, 2);
  const alice = graph.nodes.find((n) => n.name === "Alice Coltrane");
  assert.ok(alice);
  assert.equal(alice.earliestYear, 1967);
  assert.equal(graph.records.length, 1);
  assert.equal(graph.records[0].title, "Stellar Regions");
});

test("transformNetworkJsonToGraph deduplicates same-date sessions in sessionYears", () => {
  const graph = transformNetworkJsonToGraph({
    musicians: [
      { id: 1, name: "John Coltrane", primary_instrument: "Tenor Saxophone" },
      { id: 2, name: "McCoy Tyner", primary_instrument: "Piano" },
    ],
    relationships: [
      {
        session_id: 1,
        musician_id: 1,
        instrument: "Tenor Saxophone",
        role: "Leader",
        session_date: "1960-10-21",
      },
      {
        session_id: 1,
        musician_id: 2,
        instrument: "Piano",
        role: "Sideman",
        session_date: "1960-10-21",
      },
      {
        session_id: 2,
        musician_id: 1,
        instrument: "Tenor Saxophone",
        role: "Leader",
        session_date: "1960-10-21",
      },
      {
        session_id: 2,
        musician_id: 2,
        instrument: "Piano",
        role: "Sideman",
        session_date: "1960-10-21",
      },
      {
        session_id: 3,
        musician_id: 1,
        instrument: "Tenor Saxophone",
        role: "Leader",
        session_date: "1964-12-09",
      },
      {
        session_id: 3,
        musician_id: 2,
        instrument: "Piano",
        role: "Sideman",
        session_date: "1964-12-09",
      },
    ],
  });

  const tyner = graph.nodes.find((n) => n.id === "2");
  assert.ok(tyner);
  assert.equal(tyner.sessionCount, 3);
  assert.equal(tyner.sessionYears.length, 2);
});
