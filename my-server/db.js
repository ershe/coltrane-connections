const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const DB_PATH = path.join(__dirname, "coltrane.db");
const OVERRIDES_PATH = path.join(__dirname, "session-overrides.json");
const COLTRANE_ARTIST_ID = 97545;

const db = new Database(DB_PATH);
db.pragma("foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS musicians (
    id INTEGER PRIMARY KEY,
    discogs_id INTEGER UNIQUE,
    name TEXT NOT NULL,
    primary_instrument TEXT
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY,
    album_id INTEGER,
    discogs_release_id INTEGER UNIQUE,
    session_date TEXT,
    date_precision TEXT NOT NULL DEFAULT 'year_release',
    location TEXT,
    release_country TEXT,
    notes TEXT,
    FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS albums (
    id INTEGER PRIMARY KEY,
    discogs_release_id INTEGER UNIQUE,
    discogs_master_id INTEGER,
    title TEXT NOT NULL,
    release_year INTEGER,
    label TEXT,
    catalog_number TEXT,
    is_leader INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS tracks (
    id INTEGER PRIMARY KEY,
    album_id INTEGER,
    session_id INTEGER,
    title TEXT NOT NULL,
    track_number INTEGER,
    FOREIGN KEY (album_id) REFERENCES albums(id) ON DELETE CASCADE,
    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS session_musicians (
    session_id INTEGER NOT NULL,
    musician_id INTEGER NOT NULL,
    instrument TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'Sideman',
    PRIMARY KEY (session_id, musician_id, instrument),
    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
    FOREIGN KEY (musician_id) REFERENCES musicians(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS track_musicians (
    track_id INTEGER NOT NULL,
    musician_id INTEGER NOT NULL,
    instrument TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'Sideman',
    PRIMARY KEY (track_id, musician_id, instrument),
    FOREIGN KEY (track_id) REFERENCES tracks(id) ON DELETE CASCADE,
    FOREIGN KEY (musician_id) REFERENCES musicians(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS musician_instruments (
    musician_id INTEGER NOT NULL,
    instrument TEXT NOT NULL,
    session_count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (musician_id, instrument),
    FOREIGN KEY (musician_id) REFERENCES musicians(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_album_id ON sessions(album_id);
  CREATE INDEX IF NOT EXISTS idx_tracks_album_id ON tracks(album_id);
  CREATE INDEX IF NOT EXISTS idx_tracks_session_id ON tracks(session_id);
  CREATE INDEX IF NOT EXISTS idx_session_musicians_musician_id ON session_musicians(musician_id);
  CREATE INDEX IF NOT EXISTS idx_track_musicians_musician_id ON track_musicians(musician_id);
`);

// Migrate existing sessions tables created before newer columns existed
const sessionColumns = new Set(
  db.prepare("PRAGMA table_info(sessions)").all().map((col) => col.name),
);
if (!sessionColumns.has("album_id")) {
  db.exec(
    "ALTER TABLE sessions ADD COLUMN album_id INTEGER REFERENCES albums(id) ON DELETE CASCADE;",
  );
}
if (!sessionColumns.has("discogs_release_id")) {
  db.exec("ALTER TABLE sessions ADD COLUMN discogs_release_id INTEGER;");
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_discogs_release_id ON sessions(discogs_release_id);",
  );
}
if (!sessionColumns.has("date_precision")) {
  db.exec(
    "ALTER TABLE sessions ADD COLUMN date_precision TEXT NOT NULL DEFAULT 'year_release';",
  );
}
if (!sessionColumns.has("release_country")) {
  db.exec("ALTER TABLE sessions ADD COLUMN release_country TEXT;");
}

const NON_PERFORMING_KEYWORDS = [
  "written",
  "writer",
  "compose",
  "arrange",
  "produce",
  "engineer",
  "master",
  "mix",
  "record",
  "design",
  "art",
  "artwork",
  "photo",
  "liner",
  "sleeve",
  "compile",
  "coordinator",
  "executive",
  "presenter",
  "text",
  "typography",
  "layout",
  "music by",
  "lyrics",
  "words by",
  "lacquer",
  "research",
  "illustration",
  "supervised",
  "directed by",
  "featuring",
  "remaster",
  "transfer",
  "restoration",
  "reissue",
  "conductor",
  "conducted",
  "cover",
  "painting",
  "drawing",
  "portrait",
  "notes",
  "booklet",
  "editor",
  "management",
  "a&r",
  "tape",
  "cutting",
  "technician",
  "assistant",
  "consultant",
  "transcribed",
  "transcription",
  "copyist",
  "contractor",
];

const GENERIC_ROLES = new Set([
  "performer",
  "musician",
  "artist",
  "soloist",
  "featured",
  "other",
]);

const LEADER_ROLES = new Set(["Leader", "Co-Leader"]);

const ENSEMBLE_KEYWORDS = [
  "orchestra",
  "ensemble",
  "quintet",
  "quartet",
  "sextet",
  "septet",
  "octet",
  "big band",
  "chorus",
  "choir",
  "and his ",
];

const COMPILATION_TITLE_KEYWORDS = [
  "collection",
  "standards",
  "anthology",
  "best of",
  "greatest",
  "bootleg series",
  "sound of new york",
  "private recordings",
  "essential ",
  "definitive ",
];

const COMPILATION_BLOAT_MUSICIAN_THRESHOLD = 18;
const COLTRANE_START_YEAR = 1946;
const COLTRANE_DEATH_YEAR = 1967;
const CURATED_DATE_PRECISIONS = new Set(["exact", "manual", "day_curated"]);

const MONTH_INDEX_BY_NAME = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const MONTH_NAME_PATTERN =
  "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";
const LIFETIME_YEAR_PATTERN = "19(?:4[6-9]|5\\d|6[0-7])";
const ISO_DATE_REGEX = new RegExp(`\\b(${LIFETIME_YEAR_PATTERN})-(\\d{2})-(\\d{2})\\b`);
const MONTH_DAY_YEAR_REGEX = new RegExp(
  `\\b(${MONTH_NAME_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(${LIFETIME_YEAR_PATTERN})\\b`,
  "i",
);
const DAY_MONTH_YEAR_REGEX = new RegExp(
  `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_NAME_PATTERN})\\.?,?\\s+(${LIFETIME_YEAR_PATTERN})\\b`,
  "i",
);
const LIFETIME_YEAR_REGEX = new RegExp(`\\b(${LIFETIME_YEAR_PATTERN})\\b`);

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NON_PERFORMING_REGEX = new RegExp(
  `\\b(${NON_PERFORMING_KEYWORDS.map(escapeRegex).join("|")})\\b`,
  "i",
);

function isPerformingInstrument(instrument, sessionRole = null) {
  if (!instrument) return false;
  const normalized = instrument.toLowerCase().trim();
  if (!normalized) return false;
  if (normalized === "performer" && LEADER_ROLES.has(sessionRole)) {
    return true;
  }
  if (GENERIC_ROLES.has(normalized)) return false;
  return !NON_PERFORMING_REGEX.test(normalized);
}

/**
 * Splits a Discogs role string (e.g. "Tenor Saxophone [Uncredited], Liner Notes")
 * into individual performing instrument/role strings.
 */
function extractPerformingRoles(rawRole, { isMainArtist, isColtrane }) {
  const cleaned = (rawRole || "").replace(/\[[^\]]*\]/g, "").trim();
  if (!cleaned) {
    if (isColtrane) return ["Saxophone"];
    if (isMainArtist) return ["Performer"];
    return [];
  }

  const tokens = cleaned
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);

  const performing = tokens.filter((token) => isPerformingInstrument(token));
  if (performing.length > 0) return performing;

  const hasOnlyGeneric = tokens.every((token) =>
    GENERIC_ROLES.has(token.toLowerCase()),
  );
  if (hasOnlyGeneric) {
    if (isColtrane) return ["Saxophone"];
    if (isMainArtist) return ["Performer"];
  }

  return [];
}

function cleanMusicianName(name) {
  return name.replace(/\s*\(\d+\)$/, "").trim();
}

function isEnsembleName(name) {
  const low = name.toLowerCase();
  return ENSEMBLE_KEYWORDS.some((kw) => low.includes(kw));
}

function isCompilationSession(title, releaseYear, musicianCount) {
  const lowTitle = (title || "").toLowerCase();
  if (COMPILATION_TITLE_KEYWORDS.some((kw) => lowTitle.includes(kw))) {
    return true;
  }
  return (
    musicianCount > COMPILATION_BLOAT_MUSICIAN_THRESHOLD &&
    (releaseYear === null || releaseYear === undefined || releaseYear > COLTRANE_DEATH_YEAR)
  );
}

function isValidCalendarDate(year, month, day) {
  if (year < COLTRANE_START_YEAR || year > COLTRANE_DEATH_YEAR) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const candidate = new Date(Date.UTC(year, month - 1, day));
  return (
    candidate.getUTCFullYear() === year &&
    candidate.getUTCMonth() === month - 1 &&
    candidate.getUTCDate() === day
  );
}

function formatIsoDate(year, month, day) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseFullLifetimeDate(text) {
  if (!text) return null;

  const isoMatch = ISO_DATE_REGEX.exec(text);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (isValidCalendarDate(year, month, day)) {
      return formatIsoDate(year, month, day);
    }
  }

  const mdyMatch = MONTH_DAY_YEAR_REGEX.exec(text);
  if (mdyMatch) {
    const month = MONTH_INDEX_BY_NAME[mdyMatch[1].toLowerCase()];
    const day = Number(mdyMatch[2]);
    const year = Number(mdyMatch[3]);
    if (month && isValidCalendarDate(year, month, day)) {
      return formatIsoDate(year, month, day);
    }
  }

  const dmyMatch = DAY_MONTH_YEAR_REGEX.exec(text);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = MONTH_INDEX_BY_NAME[dmyMatch[2].toLowerCase()];
    const year = Number(dmyMatch[3]);
    if (month && isValidCalendarDate(year, month, day)) {
      return formatIsoDate(year, month, day);
    }
  }

  return null;
}

function loadSessionOverrides(overridesPath = OVERRIDES_PATH) {
  if (!fs.existsSync(overridesPath)) {
    return { releases: {}, masters: {} };
  }
  const raw = JSON.parse(fs.readFileSync(overridesPath, "utf-8"));
  return {
    releases: raw.releases || {},
    masters: raw.masters || {},
  };
}

function findSessionOverride(overrides, discogsReleaseId, discogsMasterId) {
  if (!overrides) return null;
  if (discogsReleaseId != null && overrides.releases?.[String(discogsReleaseId)]) {
    return overrides.releases[String(discogsReleaseId)];
  }
  if (discogsMasterId != null && overrides.masters?.[String(discogsMasterId)]) {
    return overrides.masters[String(discogsMasterId)];
  }
  return null;
}

function inferRecordingSessionDate({
  sessionDate,
  datePrecision,
  releaseYear,
  albumTitle,
  notes,
  override = null,
}) {
  if (override?.session_date) {
    return override.session_date;
  }

  if (sessionDate) {
    const parsedYear = Number.parseInt(sessionDate.slice(0, 4), 10);
    if (
      Number.isFinite(parsedYear) &&
      parsedYear >= COLTRANE_START_YEAR &&
      parsedYear <= COLTRANE_DEATH_YEAR &&
      CURATED_DATE_PRECISIONS.has(datePrecision)
    ) {
      return sessionDate;
    }
  }

  for (const text of [notes, albumTitle]) {
    const fullDate = parseFullLifetimeDate(text);
    if (fullDate) return fullDate;
  }

  if (sessionDate) {
    const parsedYear = Number.parseInt(sessionDate.slice(0, 4), 10);
    if (
      Number.isFinite(parsedYear) &&
      parsedYear >= COLTRANE_START_YEAR &&
      parsedYear <= COLTRANE_DEATH_YEAR
    ) {
      return sessionDate;
    }
  }

  for (const text of [notes, albumTitle]) {
    if (!text) continue;
    const yearMatch = LIFETIME_YEAR_REGEX.exec(text);
    if (yearMatch) {
      return `${yearMatch[1]}-01-01`;
    }
  }

  if (
    releaseYear != null &&
    releaseYear >= COLTRANE_START_YEAR &&
    releaseYear <= COLTRANE_DEATH_YEAR
  ) {
    return `${releaseYear}-01-01`;
  }

  return sessionDate ?? null;
}

module.exports = {
  db,
  DB_PATH,
  OVERRIDES_PATH,
  COLTRANE_ARTIST_ID,
  CURATED_DATE_PRECISIONS,
  NON_PERFORMING_KEYWORDS,
  GENERIC_ROLES,
  isPerformingInstrument,
  extractPerformingRoles,
  cleanMusicianName,
  isEnsembleName,
  isCompilationSession,
  loadSessionOverrides,
  findSessionOverride,
  parseFullLifetimeDate,
  inferRecordingSessionDate,
};
