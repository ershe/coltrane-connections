const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const {
  db,
  COLTRANE_ARTIST_ID,
  extractPerformingRoles,
  cleanMusicianName,
  isEnsembleName,
  loadSessionOverrides,
  findSessionOverride,
} = require("./db");

const sessionOverrides = loadSessionOverrides();

const DISCOGS_TOKEN = process.env.DISCOGS_TOKEN;
const DISCOGS_API_BASE_URL = "https://api.discogs.com";
const USER_AGENT = "ColtraneArchiveApp/4.0 (+http://localhost:3000)";
const RATE_LIMIT_DELAY_MS = 1050;
const LOW_QUOTA_DELAY_MS = 2500;
const LOW_QUOTA_THRESHOLD = 2;
const REQUEST_TIMEOUT_MS = 15000;
const MAX_RETRY_ATTEMPTS = 4;
const BASE_BACKOFF_MS = 2000;
const RELEASES_PER_PAGE = 50;

if (!DISCOGS_TOKEN) {
  console.error("Error: DISCOGS_TOKEN missing in environment variables.");
  process.exit(1);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRetryableStatus(status) {
  return status === 429 || (status >= 500 && status <= 599);
}

function getRetryDelayMs(response, attempt) {
  const retryAfterHeader = response?.headers?.get("retry-after");
  if (retryAfterHeader) {
    const retryAfterSeconds = Number(retryAfterHeader);
    if (!Number.isNaN(retryAfterSeconds) && retryAfterSeconds > 0) {
      return retryAfterSeconds * 1000;
    }
  }
  return BASE_BACKOFF_MS * Math.pow(2, attempt - 1);
}

async function fetchDiscogs(endpoint, attempt = 1) {
  await delay(RATE_LIMIT_DELAY_MS);

  let response;
  try {
    response = await fetch(`${DISCOGS_API_BASE_URL}${endpoint}`, {
      headers: {
        "User-Agent": USER_AGENT,
        Authorization: `Discogs token=${DISCOGS_TOKEN}`,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (networkError) {
    if (attempt < MAX_RETRY_ATTEMPTS) {
      const backoffMs = BASE_BACKOFF_MS * Math.pow(2, attempt - 1);
      console.warn(
        `! Network/timeout error for ${endpoint} (attempt ${attempt}/${MAX_RETRY_ATTEMPTS}): ${networkError.message}. Retrying in ${backoffMs}ms...`,
      );
      await delay(backoffMs);
      return fetchDiscogs(endpoint, attempt + 1);
    }
    throw networkError;
  }

  if (!response.ok) {
    if (isRetryableStatus(response.status) && attempt < MAX_RETRY_ATTEMPTS) {
      const backoffMs = getRetryDelayMs(response, attempt);
      console.warn(
        `! Discogs HTTP ${response.status} for ${endpoint} (attempt ${attempt}/${MAX_RETRY_ATTEMPTS}). Retrying in ${backoffMs}ms...`,
      );
      await delay(backoffMs);
      return fetchDiscogs(endpoint, attempt + 1);
    }
    throw new Error(
      `Discogs API HTTP Error: ${response.status} ${response.statusText}`,
    );
  }

  const remainingQuotaHeader = response.headers.get(
    "x-discogs-ratelimit-remaining",
  );
  if (
    remainingQuotaHeader !== null &&
    Number(remainingQuotaHeader) <= LOW_QUOTA_THRESHOLD
  ) {
    await delay(LOW_QUOTA_DELAY_MS);
  }

  return response.json();
}

/**
 * Flattens Discogs tracklist entries, skipping section headings and expanding
 * index tracks that contain nested sub_tracks.
 */
function flattenPlayableTracks(tracklist) {
  const tracks = [];
  for (const entry of tracklist || []) {
    if (entry.type_ === "heading") continue;

    if (
      entry.type_ === "index" &&
      Array.isArray(entry.sub_tracks) &&
      entry.sub_tracks.length > 0
    ) {
      const parentExtras = entry.extraartists || [];
      for (const subTrack of entry.sub_tracks) {
        if (!subTrack.title || subTrack.type_ === "heading") continue;
        tracks.push({
          title: subTrack.title,
          extraartists: [...parentExtras, ...(subTrack.extraartists || [])],
        });
      }
      continue;
    }

    if (entry.title) {
      tracks.push({
        title: entry.title,
        extraartists: entry.extraartists || [],
      });
    }
  }
  return tracks;
}

const statements = {
  upsertMusician: db.prepare(`
    INSERT INTO musicians (discogs_id, name, primary_instrument)
    VALUES (?, ?, ?)
    ON CONFLICT(discogs_id) DO UPDATE SET
      name = excluded.name,
      primary_instrument = COALESCE(NULLIF(musicians.primary_instrument, ''), excluded.primary_instrument)
    RETURNING id;
  `),
  upsertSession: db.prepare(`
    INSERT INTO sessions (album_id, discogs_release_id, session_date, date_precision, location, release_country, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(discogs_release_id) DO UPDATE SET
      album_id = excluded.album_id,
      session_date = CASE
        WHEN excluded.date_precision IN ('exact', 'manual', 'day_curated') THEN excluded.session_date
        WHEN sessions.date_precision IN ('exact', 'manual', 'day_curated') THEN sessions.session_date
        ELSE excluded.session_date
      END,
      date_precision = CASE
        WHEN excluded.date_precision IN ('exact', 'manual', 'day_curated') THEN excluded.date_precision
        WHEN sessions.date_precision IN ('exact', 'manual', 'day_curated') THEN sessions.date_precision
        ELSE excluded.date_precision
      END,
      location = COALESCE(excluded.location, sessions.location),
      release_country = excluded.release_country,
      notes = excluded.notes
    RETURNING id;
  `),
  upsertAlbum: db.prepare(`
    INSERT INTO albums (discogs_release_id, discogs_master_id, title, release_year, label, catalog_number, is_leader)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(discogs_release_id) DO UPDATE SET
      discogs_master_id = COALESCE(excluded.discogs_master_id, albums.discogs_master_id),
      title = excluded.title,
      release_year = excluded.release_year,
      label = excluded.label,
      catalog_number = COALESCE(excluded.catalog_number, albums.catalog_number),
      is_leader = excluded.is_leader
    RETURNING id;
  `),
  deleteSessionMusicians: db.prepare(`
    DELETE FROM session_musicians WHERE session_id = ?;
  `),
  getAlbumLegacySessionIds: db.prepare(`
    SELECT DISTINCT t.session_id
    FROM tracks t
    JOIN sessions s ON t.session_id = s.id
    WHERE t.album_id = ? AND s.discogs_release_id IS NULL;
  `),
  deleteOrphanLegacySession: db.prepare(`
    DELETE FROM sessions
    WHERE id = ?
      AND discogs_release_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM tracks WHERE session_id = ?);
  `),
  deleteAlbumTracks: db.prepare(`
    DELETE FROM tracks WHERE album_id = ?;
  `),
  insertTrack: db.prepare(`
    INSERT INTO tracks (album_id, session_id, title, track_number)
    VALUES (?, ?, ?, ?)
    RETURNING id;
  `),
  upsertSessionMusician: db.prepare(`
    INSERT INTO session_musicians (session_id, musician_id, instrument, role)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(session_id, musician_id, instrument) DO UPDATE SET
      role = excluded.role;
  `),
  upsertTrackMusician: db.prepare(`
    INSERT INTO track_musicians (track_id, musician_id, instrument, role)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(track_id, musician_id, instrument) DO UPDATE SET
      role = excluded.role;
  `),
};

const syncReleaseTransaction = db.transaction(
  ({
    releaseDetail,
    masterId,
    releaseYear,
    labelName,
    catNo,
    isLeader,
    validPerformers,
    playableTracks,
  }) => {
    const albumRecord = statements.upsertAlbum.get(
      releaseDetail.id,
      masterId,
      releaseDetail.title,
      releaseYear,
      labelName,
      catNo,
      isLeader,
    );

    const override = findSessionOverride(
      sessionOverrides,
      releaseDetail.id,
      masterId,
    );
    const sessionDate =
      override?.session_date || (releaseYear ? `${releaseYear}-01-01` : null);
    const datePrecision = override?.session_date
      ? override.date_precision || "exact"
      : releaseYear
        ? "year_release"
        : "unknown";
    const sessionRecord = statements.upsertSession.get(
      albumRecord.id,
      releaseDetail.id,
      sessionDate,
      datePrecision,
      override?.location || null,
      releaseDetail.country || null,
      releaseDetail.notes || null,
    );

    // Clear prior tracks (and any pre-migration orphaned sessions) and session_musicians
    const legacySessions = statements.getAlbumLegacySessionIds.all(
      albumRecord.id,
    );
    statements.deleteAlbumTracks.run(albumRecord.id);
    for (const legacy of legacySessions) {
      statements.deleteOrphanLegacySession.run(
        legacy.session_id,
        legacy.session_id,
      );
    }
    statements.deleteSessionMusicians.run(sessionRecord.id);

    const musicianIdByDiscogsId = new Map();
    const sessionRoleByDiscogsId = new Map();

    for (const performer of validPerformers.values()) {
      const primaryInstrument =
        performer.role === "Performer" ? null : performer.role;
      const musicianRecord = statements.upsertMusician.get(
        performer.id,
        performer.name,
        primaryInstrument,
      );

      const sessionRole = performer.isLeader
        ? performer.id === COLTRANE_ARTIST_ID
          ? "Leader"
          : "Co-Leader"
        : "Sideman";

      musicianIdByDiscogsId.set(performer.id, musicianRecord.id);
      sessionRoleByDiscogsId.set(performer.id, sessionRole);

      statements.upsertSessionMusician.run(
        sessionRecord.id,
        musicianRecord.id,
        performer.role,
        sessionRole,
      );
    }

    if (Array.isArray(override?.musicians)) {
      for (const extra of override.musicians) {
        if (!extra?.name || !extra?.instrument || !extra?.discogs_id) continue;
        const musicianRecord = statements.upsertMusician.get(
          extra.discogs_id,
          cleanMusicianName(extra.name),
          extra.instrument,
        );
        statements.upsertSessionMusician.run(
          sessionRecord.id,
          musicianRecord.id,
          extra.instrument,
          extra.role || "Sideman",
        );
      }
    }

    playableTracks.forEach((track, index) => {
      const trackRecord = statements.insertTrack.get(
        albumRecord.id,
        sessionRecord.id,
        track.title,
        index + 1,
      );

      for (const artist of track.extraartists) {
        if (!artist.id || !artist.name) continue;
        if (isEnsembleName(artist.name)) continue;

        const musicianDbId = musicianIdByDiscogsId.get(artist.id);
        if (!musicianDbId) continue;

        const trackRoles = extractPerformingRoles(artist.role, {
          isMainArtist: false,
          isColtrane: artist.id === COLTRANE_ARTIST_ID,
        });
        const trackRole = sessionRoleByDiscogsId.get(artist.id) || "Sideman";

        for (const instrument of trackRoles) {
          statements.upsertTrackMusician.run(
            trackRecord.id,
            musicianDbId,
            instrument,
            trackRole,
          );
        }
      }
    });
  },
);

const SKIP_FORMAT_TOKENS = [
  "box set",
  "single",
  "ep",
  '7"',
  "45 rpm",
  "compilation",
  "unofficial",
  "dvd",
  "dvd-video",
  "blu-ray",
  "vhs",
  "video",
];

function recordSkip(skipCounts, title, reason, detail = null) {
  skipCounts.set(reason, (skipCounts.get(reason) || 0) + 1);
  const suffix = detail ? ` (${detail})` : "";
  console.log(`- Skipping "${title}": ${reason}${suffix}`);
}

async function syncColtraneDiscography() {
  console.log("--- Starting Strict Discogs Sync for John Coltrane ---");

  const processedMasterIds = new Set();
  const processedReleaseIds = new Set();
  const skipCounts = new Map();

  let page = 1;
  let totalPages = 1;

  do {
    console.log(`\nFetching page ${page} of releases...`);
    const releaseListData = await fetchDiscogs(
      `/artists/${COLTRANE_ARTIST_ID}/releases?per_page=${RELEASES_PER_PAGE}&page=${page}`,
    );
    totalPages = releaseListData.pagination.pages;

    for (const item of releaseListData.releases) {
      if (
        item.role !== "Main" &&
        item.role !== "Appearance" &&
        item.role !== "TrackAppearance"
      ) {
        recordSkip(skipCounts, item.title, "Unsupported artist role", item.role);
        continue;
      }

      const formatString = (item.format || "").toLowerCase();
      const titleString = (item.title || "").toLowerCase();

      // Filter out compilations, promos, and video formats (DVD, Blu-ray, VHS) at the high level
      const highLevelReasons = [];
      if (
        formatString.includes("compilation") ||
        titleString.includes("greatest hits") ||
        titleString.includes("best of") ||
        titleString.includes("anthology")
      ) {
        highLevelReasons.push("compilation");
      }
      if (formatString.includes("remix") || titleString.includes("remix")) {
        highLevelReasons.push("remix");
      }
      if (formatString.includes("unofficial") || formatString.includes("promo")) {
        highLevelReasons.push("unofficial/promo");
      }
      if (
        formatString.includes("dvd") ||
        formatString.includes("video") ||
        formatString.includes("blu-ray") ||
        formatString.includes("vhs")
      ) {
        highLevelReasons.push("video format");
      }

      if (highLevelReasons.length > 0) {
        recordSkip(
          skipCounts,
          item.title,
          "Excluded at list level",
          highLevelReasons.join(", "),
        );
        continue;
      }

      let targetReleaseId;
      let masterId = null;

      if (item.type === "master") {
        masterId = item.id;
        if (processedMasterIds.has(masterId)) {
          recordSkip(skipCounts, item.title, "Duplicate master ID", `m=${masterId}`);
          continue;
        }
        processedMasterIds.add(masterId);
        if (!item.main_release) {
          recordSkip(skipCounts, item.title, "Master missing main_release");
          continue;
        }
        targetReleaseId = item.main_release;
      } else if (item.type === "release") {
        targetReleaseId = item.id;
      } else {
        recordSkip(skipCounts, item.title, "Unsupported item type", item.type);
        continue;
      }

      if (processedReleaseIds.has(targetReleaseId)) {
        recordSkip(skipCounts, item.title, "Duplicate release ID", `r=${targetReleaseId}`);
        continue;
      }
      processedReleaseIds.add(targetReleaseId);

      try {
        console.log(
          `\nProcessing Original: "${item.title}" [Release ID: ${targetReleaseId}]`,
        );
        const releaseDetail = await fetchDiscogs(
          `/releases/${targetReleaseId}`,
        );

        const formatTokens = (releaseDetail.formats || [])
          .flatMap((f) => [f.name, ...(f.descriptions || [])])
          .filter(Boolean)
          .map((d) => d.toLowerCase());

        // 1. Check for Box Sets, Singles, EPs, and lingering compilations/video
        const matchedFormatTokens = SKIP_FORMAT_TOKENS.filter((token) =>
          formatTokens.includes(token),
        );
        if (matchedFormatTokens.length > 0) {
          recordSkip(
            skipCounts,
            releaseDetail.title,
            "Excluded release format",
            matchedFormatTokens.join(", "),
          );
          continue;
        }

        // 2. Check for Non-Music / Interviews / Spoken Word
        const genres = (releaseDetail.genres || []).map((g) => g.toLowerCase());
        const styles = (releaseDetail.styles || []).map((s) => s.toLowerCase());

        const nonMusicReasons = [];
        if (genres.includes("non-music")) nonMusicReasons.push("genre: non-music");
        if (styles.includes("interview")) nonMusicReasons.push("style: interview");
        if (styles.includes("spoken word")) nonMusicReasons.push("style: spoken word");

        if (nonMusicReasons.length > 0) {
          recordSkip(
            skipCounts,
            releaseDetail.title,
            "Non-music / interview / spoken word",
            nonMusicReasons.join(", "),
          );
          continue;
        }

        // 3. Check for "Various Artists" Samplers
        const isVariousArtists = (releaseDetail.artists || []).some(
          (a) => a.name === "Various" || a.name === "Various Artists",
        );
        if (isVariousArtists) {
          recordSkip(skipCounts, releaseDetail.title, "Various Artists sampler");
          continue;
        }

        const playableTracks = flattenPlayableTracks(releaseDetail.tracklist);

        // Gather all personnel across the album and playable tracks
        const mainArtistIds = new Set(
          (releaseDetail.artists || []).map((artist) => artist.id),
        );
        const rawPersonnel = [
          ...(releaseDetail.artists || []).map((artist) => ({
            ...artist,
            isMainArtist: true,
          })),
          ...(releaseDetail.extraartists || []).map((artist) => ({
            ...artist,
            isMainArtist: false,
          })),
        ];
        for (const track of playableTracks) {
          for (const artist of track.extraartists) {
            rawPersonnel.push({ ...artist, isMainArtist: false });
          }
        }

        // Deduplicate and filter performing roles
        const validPerformers = new Map();
        const specificRolesByMusician = new Set();
        let coltranePerformed = false;

        for (const member of rawPersonnel) {
          if (!member.id || !member.name) continue;
          if (isEnsembleName(member.name)) continue;

          const isColtrane = member.id === COLTRANE_ARTIST_ID;
          const roles = extractPerformingRoles(member.role, {
            isMainArtist: member.isMainArtist,
            isColtrane,
          });
          if (roles.length === 0) continue;

          if (isColtrane) {
            coltranePerformed = true;
          }

          const cleanName = cleanMusicianName(member.name);
          const isLeaderMember = mainArtistIds.has(member.id);

          for (const cleanRole of roles) {
            if (cleanRole !== "Performer") {
              specificRolesByMusician.add(member.id);
            }
            const uniqueKey = `${member.id}-${cleanRole}`;
            if (!validPerformers.has(uniqueKey)) {
              validPerformers.set(uniqueKey, {
                id: member.id,
                name: cleanName,
                role: cleanRole,
                isLeader: isLeaderMember,
              });
            }
          }
        }

        // Drop generic "Performer" fallback if the musician has a specific instrument credit
        for (const [key, performer] of validPerformers.entries()) {
          if (
            performer.role === "Performer" &&
            specificRolesByMusician.has(performer.id)
          ) {
            validPerformers.delete(key);
          }
        }

        // If Coltrane was only a writer on this release, skip inserting the album entirely
        if (!coltranePerformed) {
          recordSkip(
            skipCounts,
            releaseDetail.title,
            "Coltrane did not perform",
            "likely writing/composition credit only",
          );
          continue;
        }

        const isLeader = item.role === "Main" ? 1 : 0;
        const labelName = releaseDetail.labels?.[0]?.name || "Unknown Label";
        const catNo = releaseDetail.labels?.[0]?.catno || null;
        const releaseYear = releaseDetail.year || item.year || null;

        syncReleaseTransaction({
          releaseDetail,
          masterId,
          releaseYear,
          labelName,
          catNo,
          isLeader,
          validPerformers,
          playableTracks,
        });
        console.log(
          `✓ Inserted: "${releaseDetail.title}" (${releaseYear}) with ${validPerformers.size} performing musicians.`,
        );
      } catch (err) {
        console.error(
          `✕ Error syncing release ID ${targetReleaseId}:`,
          err.message,
        );
      }
    }
    page++;
  } while (page <= totalPages);

  // Recompute per-musician instrument counts and deterministic primary_instrument
  db.exec(`
    DELETE FROM musician_instruments;
    INSERT INTO musician_instruments (musician_id, instrument, session_count)
    SELECT musician_id, instrument, COUNT(*) AS session_count
    FROM session_musicians
    WHERE instrument != 'Performer'
    GROUP BY musician_id, instrument;

    UPDATE musicians
    SET primary_instrument = (
      SELECT instrument
      FROM musician_instruments mi
      WHERE mi.musician_id = musicians.id
      ORDER BY mi.session_count DESC, mi.instrument ASC
      LIMIT 1
    )
    WHERE EXISTS (
      SELECT 1 FROM musician_instruments mi WHERE mi.musician_id = musicians.id
    );
  `);

  console.log("\n=========================================");
  console.log("✓ Strict official discography sync complete!");
  if (skipCounts.size > 0) {
    console.log("Skip summary:");
    for (const [reason, count] of skipCounts.entries()) {
      console.log(`  - ${reason}: ${count}`);
    }
  }
  console.log("=========================================");
}

syncColtraneDiscography()
  .catch((err) => {
    console.error("Fatal Sync Error:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    db.close();
  });
