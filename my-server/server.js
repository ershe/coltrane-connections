// my-server/server.js
const express = require("express");
const cors = require("cors");
const {
  db,
  COLTRANE_ARTIST_ID,
  isPerformingInstrument,
  cleanMusicianName,
  isEnsembleName,
  isCompilationSession,
  loadSessionOverrides,
  findSessionOverride,
  inferRecordingSessionDate,
} = require("./db");

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());

// --- API ENDPOINTS FOR REACT ---

// Users endpoints
app.get("/api/users", (req, res) => {
  try {
    const users = db.prepare("SELECT * FROM users ORDER BY id ASC").all();
    res.json(users);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/users", (req, res) => {
  try {
    const { name } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: "Name is required" });
    }
    const info = db.prepare("INSERT INTO users (name) VALUES (?)").run(name.trim());
    const newUser = db.prepare("SELECT * FROM users WHERE id = ?").get(info.lastInsertRowid);
    res.status(201).json(newUser);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Fetch all albums chronologically
app.get("/api/albums", (req, res) => {
  try {
    const albums = db
      .prepare("SELECT * FROM albums ORDER BY release_year ASC")
      .all();
    res.json(albums);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Fetch album details with tracks and session dates
app.get("/api/albums/:id", (req, res) => {
  try {
    const album = db
      .prepare("SELECT * FROM albums WHERE id = ?")
      .get(req.params.id);
    if (!album) return res.status(404).json({ error: "Album not found" });

    const tracks = db
      .prepare(
        `
      SELECT t.*, s.session_date, s.date_precision, s.location, s.release_country
      FROM tracks t
      LEFT JOIN sessions s ON t.session_id = s.id
      WHERE t.album_id = ?
      ORDER BY t.track_number ASC
    `,
      )
      .all(req.params.id);

    const trackCreditRows = db
      .prepare(
        `
      SELECT tm.track_id, tm.musician_id, m.name, tm.instrument, tm.role
      FROM track_musicians tm
      JOIN tracks t ON tm.track_id = t.id
      JOIN musicians m ON tm.musician_id = m.id
      WHERE t.album_id = ?
      ORDER BY m.name ASC
    `,
      )
      .all(req.params.id);

    const creditsByTrackId = new Map();
    for (const credit of trackCreditRows) {
      if (!creditsByTrackId.has(credit.track_id)) {
        creditsByTrackId.set(credit.track_id, []);
      }
      creditsByTrackId.get(credit.track_id).push({
        musician_id: credit.musician_id,
        name: cleanMusicianName(credit.name),
        instrument: credit.instrument,
        role: credit.role,
      });
    }

    const enrichedTracks = tracks.map((track) => ({
      ...track,
      musicians: creditsByTrackId.get(track.id) || [],
    }));

    res.json({ ...album, tracks: enrichedTracks });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Fetch complete network graph data (musicians + session relationships)
app.get("/api/network", (req, res) => {
  try {
    const rawMusicians = db
      .prepare("SELECT id, name, primary_instrument FROM musicians")
      .all();
    const overrides = loadSessionOverrides();
    const rawRelationships = db
      .prepare(
        `
      SELECT DISTINCT
        sm.session_id,
        sm.musician_id,
        sm.instrument,
        sm.role,
        s.session_date,
        s.date_precision,
        s.discogs_release_id,
        s.notes,
        a.title AS album_title,
        a.discogs_master_id,
        a.release_year,
        a.is_leader
      FROM session_musicians sm
      JOIN sessions s ON sm.session_id = s.id
      LEFT JOIN tracks t ON t.session_id = s.id
      LEFT JOIN albums a ON COALESCE(s.album_id, t.album_id) = a.id
      ORDER BY s.session_date ASC
    `,
      )
      .all();

    // Deduplicate musicians by cleaned name and filter out ensembles/non-performers
    const canonicalByName = new Map();
    const canonicalById = new Map();
    const idRemap = new Map();
    for (const m of rawMusicians) {
      if (isEnsembleName(m.name)) continue;
      const cleanName = cleanMusicianName(m.name);
      const existing = canonicalByName.get(cleanName);
      if (!existing) {
        const canonical = {
          id: m.id,
          name: cleanName,
          primary_instrument: isPerformingInstrument(m.primary_instrument)
            ? m.primary_instrument
            : null,
        };
        canonicalByName.set(cleanName, canonical);
        canonicalById.set(m.id, canonical);
        idRemap.set(m.id, m.id);
      } else {
        idRemap.set(m.id, existing.id);
        if (!existing.primary_instrument && isPerformingInstrument(m.primary_instrument)) {
          existing.primary_instrument = m.primary_instrument;
        }
      }
    }

    // First pass: group cleaned performers by session to detect compilation bloat
    const sessionPerformers = new Map();
    const sessionMeta = new Map();
    const candidateRels = [];
    const seenRel = new Set();

    for (const rel of rawRelationships) {
      const mappedId = idRemap.get(rel.musician_id);
      if (!mappedId) continue;
      if (!isPerformingInstrument(rel.instrument, rel.role)) continue;

      const dedupeKey = `${rel.session_id}:${mappedId}:${rel.instrument}`;
      if (seenRel.has(dedupeKey)) continue;
      seenRel.add(dedupeKey);

      if (!sessionPerformers.has(rel.session_id)) {
        sessionPerformers.set(rel.session_id, new Set());
      }
      sessionPerformers.get(rel.session_id).add(mappedId);
      sessionMeta.set(rel.session_id, {
        title: rel.album_title,
        releaseYear: rel.release_year,
      });
      const override = findSessionOverride(
        overrides,
        rel.discogs_release_id,
        rel.discogs_master_id,
      );
      const effectiveSessionDate = inferRecordingSessionDate({
        sessionDate: rel.session_date,
        datePrecision: rel.date_precision,
        releaseYear: rel.release_year,
        albumTitle: rel.album_title,
        notes: rel.notes,
        override,
      });

      candidateRels.push({
        session_id: rel.session_id,
        musician_id: mappedId,
        instrument: rel.instrument,
        role: rel.role,
        session_date: effectiveSessionDate,
        album_title: rel.album_title,
        release_year: rel.release_year,
        is_leader: rel.is_leader,
      });
    }

    const excludedSessions = new Set();
    for (const [sessionId, musicianIds] of sessionPerformers.entries()) {
      const meta = sessionMeta.get(sessionId);
      if (isCompilationSession(meta.title, meta.releaseYear, musicianIds.size)) {
        excludedSessions.add(sessionId);
      }
    }

    const relationships = [];
    const activeMusicianIds = new Set();

    for (const rel of candidateRels) {
      if (excludedSessions.has(rel.session_id)) continue;

      const canon = canonicalById.get(rel.musician_id);
      if (canon && !canon.primary_instrument) {
        canon.primary_instrument = rel.instrument;
      }

      activeMusicianIds.add(rel.musician_id);
      relationships.push(rel);
    }

    const musicians = Array.from(canonicalByName.values()).filter((m) =>
      activeMusicianIds.has(m.id),
    );

    res.json({ musicians, relationships });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/timeline", (req, res) => {
  try {
    const overrides = loadSessionOverrides();
    const rows = db
      .prepare(
        `
      SELECT DISTINCT
        s.id AS session_id,
        s.session_date,
        s.date_precision,
        s.discogs_release_id,
        s.notes,
        m.id AS musician_id,
        m.name AS musician_name,
        a.id AS album_id,
        a.discogs_master_id,
        a.title AS album_title,
        a.release_year,
        sm.instrument,
        sm.role
      FROM sessions s
      LEFT JOIN tracks t ON s.id = t.session_id
      JOIN albums a ON COALESCE(s.album_id, t.album_id) = a.id
      JOIN session_musicians sm ON s.id = sm.session_id
      JOIN musicians m ON sm.musician_id = m.id
      WHERE m.discogs_id != ${COLTRANE_ARTIST_ID} -- Exclude Coltrane
      ORDER BY m.name ASC, a.title ASC
    `,
      )
      .all();

    const byYear = new Map();

    rows.forEach((row) => {
      if (isEnsembleName(row.musician_name)) return;
      if (!isPerformingInstrument(row.instrument, row.role)) return;

      const override = findSessionOverride(
        overrides,
        row.discogs_release_id,
        row.discogs_master_id,
      );
      const effectiveDate = inferRecordingSessionDate({
        sessionDate: row.session_date,
        datePrecision: row.date_precision,
        releaseYear: row.release_year,
        albumTitle: row.album_title,
        notes: row.notes,
        override,
      });
      if (!effectiveDate) return;

      const recordingYear = Number.parseInt(effectiveDate.slice(0, 4), 10);
      if (!Number.isFinite(recordingYear) || recordingYear < 1946 || recordingYear > 1967) {
        return;
      }

      const cleanName = cleanMusicianName(row.musician_name);

      if (!byYear.has(recordingYear)) {
        byYear.set(recordingYear, { year: recordingYear, musicians: [] });
      }
      const yearObj = byYear.get(recordingYear);

      let musObj = yearObj.musicians.find((m) => m.name === cleanName);
      if (!musObj) {
        musObj = { id: row.musician_id, name: cleanName, albums: [] };
        yearObj.musicians.push(musObj);
      }

      if (!musObj.albums.find((a) => a.id === row.album_id)) {
        musObj.albums.push({
          id: row.album_id,
          title: row.album_title,
          instrument: row.instrument,
        });
      }
    });

    const filteredTimeline = Array.from(byYear.values()).sort(
      (a, b) => a.year - b.year,
    );

    res.json(filteredTimeline);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`Coltrane Archive API running on http://localhost:${PORT}`);
});
