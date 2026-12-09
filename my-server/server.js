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
    const rawRelationships = db
      .prepare(
        `
      SELECT DISTINCT
        sm.session_id,
        sm.musician_id,
        sm.instrument,
        sm.role,
        s.session_date,
        a.title AS album_title,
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
      candidateRels.push({
        ...rel,
        musician_id: mappedId,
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
    // Extract the YYYY from the ISO session_date string (e.g. '1959-05-04')
    const rows = db
      .prepare(
        `
      SELECT DISTINCT
        CAST(SUBSTR(s.session_date, 1, 4) AS INTEGER) AS recording_year,
        m.id AS musician_id,
        m.name AS musician_name,
        a.id AS album_id,
        a.title AS album_title,
        sm.instrument,
        sm.role
      FROM sessions s
      LEFT JOIN tracks t ON s.id = t.session_id
      JOIN albums a ON COALESCE(s.album_id, t.album_id) = a.id
      JOIN session_musicians sm ON s.id = sm.session_id
      JOIN musicians m ON sm.musician_id = m.id
      WHERE s.session_date IS NOT NULL
        AND m.discogs_id != ${COLTRANE_ARTIST_ID} -- Exclude Coltrane
      ORDER BY recording_year ASC, m.name ASC, a.title ASC
    `,
      )
      .all();

    const timeline = [];
    let currentYear = null;
    let yearObj = null;

    rows.forEach((row) => {
      if (isEnsembleName(row.musician_name)) return;
      if (!isPerformingInstrument(row.instrument, row.role)) return;
      const cleanName = cleanMusicianName(row.musician_name);

      // 1. Group by the actual Recording Year
      if (row.recording_year !== currentYear) {
        currentYear = row.recording_year;
        yearObj = { year: currentYear, musicians: [] };
        timeline.push(yearObj);
      }

      // 2. Group by Musician (deduped by cleaned name)
      let musObj = yearObj.musicians.find((m) => m.name === cleanName);
      if (!musObj) {
        musObj = { id: row.musician_id, name: cleanName, albums: [] };
        yearObj.musicians.push(musObj);
      }

      // 3. Attach Albums/Sessions
      if (!musObj.albums.find((a) => a.id === row.album_id)) {
        musObj.albums.push({
          id: row.album_id,
          title: row.album_title,
          instrument: row.instrument,
        });
      }
    });

    // Filter out any anomalous years outside his lifetime/active career (e.g., bad data)
    const filteredTimeline = timeline.filter(
      (t) => t.year >= 1946 && t.year <= 1967,
    );

    res.json(filteredTimeline);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`Coltrane Archive API running on http://localhost:${PORT}`);
});
