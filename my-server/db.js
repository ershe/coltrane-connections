const path = require("path");
const Database = require("better-sqlite3");

const DB_PATH = path.join(__dirname, "coltrane.db");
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
const COLTRANE_DEATH_YEAR = 1967;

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

module.exports = {
  db,
  DB_PATH,
  COLTRANE_ARTIST_ID,
  NON_PERFORMING_KEYWORDS,
  GENERIC_ROLES,
  isPerformingInstrument,
  extractPerformingRoles,
  cleanMusicianName,
  isEnsembleName,
  isCompilationSession,
};
