const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseFullLifetimeDate,
  findSessionOverride,
  inferRecordingSessionDate,
  loadSessionOverrides,
} = require("../db");

test("parseFullLifetimeDate parses valid 1946-1967 dates and rejects invalid ones", () => {
  assert.equal(
    parseFullLifetimeDate("Recorded February 15, 1967 at Van Gelder Studio"),
    "1967-02-15",
  );
  assert.equal(
    parseFullLifetimeDate("Session on 15 Feb 1967"),
    "1967-02-15",
  );
  assert.equal(parseFullLifetimeDate("Date: 1967-02-15"), "1967-02-15");
  assert.equal(parseFullLifetimeDate("February 30, 1967"), null);
  assert.equal(parseFullLifetimeDate("Released March 10, 1995"), null);
});

test("inferRecordingSessionDate respects override, curated precision, and notes fallback", () => {
  const overrides = loadSessionOverrides();
  const stellarOverride = findSessionOverride(overrides, 1172049, 75823);
  assert.equal(stellarOverride?.session_date, "1967-02-15");

  assert.equal(
    inferRecordingSessionDate({
      sessionDate: "1995-01-01",
      datePrecision: "year_release",
      releaseYear: 1995,
      albumTitle: "Stellar Regions",
      notes: "Released 1995",
      override: stellarOverride,
    }),
    "1967-02-15",
  );

  assert.equal(
    inferRecordingSessionDate({
      sessionDate: "1967-02-15",
      datePrecision: "exact",
      releaseYear: 1995,
      albumTitle: "Stellar Regions",
      notes: "Recorded March 1967",
    }),
    "1967-02-15",
  );

  assert.equal(
    inferRecordingSessionDate({
      sessionDate: "1967-01-01",
      datePrecision: "year_release",
      releaseYear: 1995,
      albumTitle: "Stellar Regions",
      notes: "Recorded Feb 15, 1967",
    }),
    "1967-02-15",
  );
});
