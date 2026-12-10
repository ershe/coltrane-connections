"""Export cleaned Coltrane collaboration data from coltrane.db to static JSON files."""

import datetime
import json
import os
import re
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = Path(__file__).resolve().parent / "coltrane.db"
OVERRIDES_PATH = Path(__file__).resolve().parent / "session-overrides.json"
PUBLIC_DATA_DIR = ROOT / "jazz-render" / "public" / "data"
DIST_DATA_DIR = ROOT / "jazz-render" / "dist" / "data"

NON_PERFORMING_KEYWORDS = [
    "written", "writer", "songwriter", "compose", "composed", "composer",
    "arrange", "arranged", "arranger", "produce", "produced", "producer",
    "co-producer", "production", "manager", "engineer", "engineered",
    "engineering", "master", "mastered", "mastering", "remaster", "remastered",
    "mix", "mixed", "mixing", "record", "recorded", "recording", "design",
    "designed", "designer", "art", "artwork", "photo", "photography",
    "photographer", "graphics", "liner", "sleeve", "compile", "compiled",
    "compiler", "coordinator", "executive", "presenter", "text", "typography",
    "layout", "music by", "lyrics", "words by", "lacquer", "research",
    "illustration", "illustrated", "illustrator", "supervised", "directed by",
    "director", "featuring", "transfer", "transferred", "restoration",
    "reissue", "conductor", "conducted", "cover", "painting", "drawing",
    "portrait", "notes", "booklet", "edit", "edited", "editor", "management",
    "a&r", "tape", "cutting", "technician", "assistant", "consultant",
    "transcribed", "transcription", "copyist", "contractor", "translated",
    "translator", "booking", "tuner", "accompanied by", "guest", "narrator",
    "mc", "band", "ensemble",
]

GENERIC_ROLES = {
    "performer", "musician", "artist", "soloist", "featured", "other",
}

ENSEMBLE_KEYWORDS = [
    "orchestra", "ensemble", "quintet", "quartet", "sextet", "septet",
    "octet", "big band", "chorus", "choir", "and his ",
]

COMPILATION_TITLE_KEYWORDS = [
    "collection", "standards", "anthology", "best of", "greatest",
    "bootleg series", "sound of new york", "private recordings",
    "essential ", "definitive ",
]


LEADER_ROLES = {"Leader", "Co-Leader"}

NON_PERFORMING_REGEX = re.compile(
    r"\b(" + "|".join(re.escape(kw) for kw in NON_PERFORMING_KEYWORDS) + r")\b",
    re.IGNORECASE,
)


def is_performing_instrument(instrument: str | None, role: str | None = None) -> bool:
    if not instrument:
        return False
    low = instrument.lower().strip()
    if not low:
        return False
    if low == "performer" and role in LEADER_ROLES:
        return True
    if low in GENERIC_ROLES:
        return False
    return not NON_PERFORMING_REGEX.search(low)


def clean_musician_name(name: str) -> str:
    return re.sub(r"\s*\(\d+\)$", "", name).strip()


def is_ensemble_name(name: str) -> bool:
    low = name.lower()
    return any(kw in low for kw in ENSEMBLE_KEYWORDS)


def is_compilation_session(title: str | None, release_year: int | None, musician_count: int) -> bool:
    t = (title or "").lower()
    if any(kw in t for kw in COMPILATION_TITLE_KEYWORDS):
        return True
    if musician_count > 18 and (release_year is None or release_year > 1967):
        return True
    return False


COLTRANE_START_YEAR = 1946
COLTRANE_DEATH_YEAR = 1967
CURATED_DATE_PRECISIONS = {"exact", "manual", "day_curated"}

MONTH_INDEX_BY_NAME = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}

_MONTH_PATTERN = (
    r"Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|"
    r"Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?"
)
_LIFETIME_YEAR_PATTERN = r"19(?:4[6-9]|5\d|6[0-7])"

ISO_DATE_REGEX = re.compile(rf"\b({_LIFETIME_YEAR_PATTERN})-(\d{{2}})-(\d{{2}})\b")
MONTH_DAY_YEAR_REGEX = re.compile(
    rf"\b({_MONTH_PATTERN})\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?,?\s+({_LIFETIME_YEAR_PATTERN})\b",
    re.IGNORECASE,
)
DAY_MONTH_YEAR_REGEX = re.compile(
    rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+({_MONTH_PATTERN})\.?,?\s+({_LIFETIME_YEAR_PATTERN})\b",
    re.IGNORECASE,
)
LIFETIME_YEAR_REGEX = re.compile(rf"\b({_LIFETIME_YEAR_PATTERN})\b")


def _validate_iso_date(year: int, month: int, day: int) -> str | None:
    if not (COLTRANE_START_YEAR <= year <= COLTRANE_DEATH_YEAR):
        return None
    try:
        return datetime.date(year, month, day).isoformat()
    except ValueError:
        return None


def parse_full_lifetime_date(text: str | None) -> str | None:
    if not text:
        return None

    iso_match = ISO_DATE_REGEX.search(text)
    if iso_match:
        validated = _validate_iso_date(
            int(iso_match.group(1)), int(iso_match.group(2)), int(iso_match.group(3))
        )
        if validated:
            return validated

    mdy_match = MONTH_DAY_YEAR_REGEX.search(text)
    if mdy_match:
        month = MONTH_INDEX_BY_NAME.get(mdy_match.group(1).lower())
        if month:
            validated = _validate_iso_date(
                int(mdy_match.group(3)), month, int(mdy_match.group(2))
            )
            if validated:
                return validated

    dmy_match = DAY_MONTH_YEAR_REGEX.search(text)
    if dmy_match:
        month = MONTH_INDEX_BY_NAME.get(dmy_match.group(2).lower())
        if month:
            validated = _validate_iso_date(
                int(dmy_match.group(3)), month, int(dmy_match.group(1))
            )
            if validated:
                return validated

    return None


def load_session_overrides(path: Path = OVERRIDES_PATH) -> dict:
    if not path.exists():
        return {"releases": {}, "masters": {}}
    raw = json.loads(path.read_text(encoding="utf-8"))
    return {
        "releases": raw.get("releases") or {},
        "masters": raw.get("masters") or {},
    }


def find_session_override(
    overrides: dict | None,
    discogs_release_id: int | None,
    discogs_master_id: int | None,
) -> dict | None:
    if not overrides:
        return None
    if discogs_release_id is not None:
        hit = overrides.get("releases", {}).get(str(discogs_release_id))
        if hit:
            return hit
    if discogs_master_id is not None:
        hit = overrides.get("masters", {}).get(str(discogs_master_id))
        if hit:
            return hit
    return None


def infer_recording_session_date(
    session_date: str | None,
    date_precision: str | None,
    release_year: int | None,
    album_title: str | None,
    notes: str | None,
    override: dict | None = None,
) -> str | None:
    if override and override.get("session_date"):
        return override["session_date"]

    parsed_year: int | None = None
    if session_date:
        try:
            parsed_year = int(session_date[:4])
        except ValueError:
            parsed_year = None
        if (
            parsed_year is not None
            and COLTRANE_START_YEAR <= parsed_year <= COLTRANE_DEATH_YEAR
            and date_precision in CURATED_DATE_PRECISIONS
        ):
            return session_date

    # Recover full calendar date (YYYY-MM-DD) from liner notes or title when available.
    for text in (notes, album_title):
        full_date = parse_full_lifetime_date(text)
        if full_date:
            return full_date

    if (
        parsed_year is not None
        and COLTRANE_START_YEAR <= parsed_year <= COLTRANE_DEATH_YEAR
    ):
        return session_date

    # Fall back to recovering the 1946-1967 recording year from notes or title.
    for text in (notes, album_title):
        if text:
            match = LIFETIME_YEAR_REGEX.search(text)
            if match:
                return f"{match.group(1)}-01-01"

    if release_year is not None and COLTRANE_START_YEAR <= release_year <= COLTRANE_DEATH_YEAR:
        return f"{release_year}-01-01"

    return session_date


def main() -> None:
    overrides = load_session_overrides()
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        _run_export(conn, overrides)
    finally:
        conn.close()


def _run_export(conn: sqlite3.Connection, overrides: dict) -> None:
    cur = conn.cursor()

    raw_musicians = cur.execute(
        "SELECT id, discogs_id, name, primary_instrument FROM musicians"
    ).fetchall()

    canonical_by_name: dict[str, dict] = {}
    id_remap: dict[int, int] = {}

    for m in raw_musicians:
        if is_ensemble_name(m["name"]):
            continue
        cname = clean_musician_name(m["name"])
        pinst = m["primary_instrument"] if is_performing_instrument(m["primary_instrument"]) else None
        if cname not in canonical_by_name:
            canonical_by_name[cname] = {
                "id": m["id"],
                "name": cname,
                "primary_instrument": pinst,
            }
            id_remap[m["id"]] = m["id"]
        else:
            id_remap[m["id"]] = canonical_by_name[cname]["id"]
            if not canonical_by_name[cname]["primary_instrument"] and pinst:
                canonical_by_name[cname]["primary_instrument"] = pinst

    canon_by_id = {v["id"]: v for v in canonical_by_name.values()}

    raw_rels = cur.execute(
        """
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
        """
    ).fetchall()

    # First pass: group cleaned performers by session to detect compilation bloat
    session_performers: dict[int, set[int]] = {}
    session_meta: dict[int, tuple[str | None, int | None]] = {}
    candidate_rels: list[dict] = []
    seen_rel_keys: set[tuple[int, int, str]] = set()

    for r in raw_rels:
        mapped_id = id_remap.get(r["musician_id"])
        if mapped_id is None:
            continue
        if not is_performing_instrument(r["instrument"], r["role"]):
            continue
        override = find_session_override(
            overrides, r["discogs_release_id"], r["discogs_master_id"]
        )
        effective_session_date = infer_recording_session_date(
            r["session_date"],
            r["date_precision"],
            r["release_year"],
            r["album_title"],
            r["notes"],
            override=override,
        )
        key = (r["session_id"], mapped_id, r["instrument"])
        if key in seen_rel_keys:
            continue
        seen_rel_keys.add(key)

        session_performers.setdefault(r["session_id"], set()).add(mapped_id)
        session_meta[r["session_id"]] = (r["album_title"], r["release_year"])
        candidate_rels.append(
            {
                "session_id": r["session_id"],
                "musician_id": mapped_id,
                "instrument": r["instrument"],
                "role": r["role"],
                "session_date": effective_session_date,
                "album_title": r["album_title"],
                "release_year": r["release_year"],
                "is_leader": r["is_leader"],
            }
        )

    coltrane_ids = {
        m["id"]
        for m in canon_by_id.values()
        if m["name"].lower() == "john coltrane"
    }

    excluded_sessions = {
        sid
        for sid, m_ids in session_performers.items()
        if not (m_ids & coltrane_ids)
        or is_compilation_session(session_meta[sid][0], session_meta[sid][1], len(m_ids))
    }

    relationships: list[dict] = []
    active_musician_ids: set[int] = set()
    for rel in candidate_rels:
        if rel["session_id"] in excluded_sessions:
            continue
        active_musician_ids.add(rel["musician_id"])
        if not canon_by_id[rel["musician_id"]]["primary_instrument"]:
            canon_by_id[rel["musician_id"]]["primary_instrument"] = rel["instrument"]
        relationships.append(rel)

    musicians = sorted(
        [m for m in canon_by_id.values() if m["id"] in active_musician_ids],
        key=lambda m: m["id"],
    )

    # Albums (sorted chronologically, nulls last)
    albums = [
        dict(row)
        for row in cur.execute(
            "SELECT * FROM albums ORDER BY release_year IS NULL, release_year ASC, title ASC"
        ).fetchall()
    ]

    # Timeline (1946-1967, using inferred/curated recording session dates)
    timeline_rows = cur.execute(
        """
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
        WHERE m.discogs_id != 97545
        ORDER BY m.name ASC, a.title ASC
        """
    ).fetchall()

    timeline_by_year: dict[int, dict[str, dict]] = {}
    for row in timeline_rows:
        if row["session_id"] in excluded_sessions:
            continue
        if is_ensemble_name(row["musician_name"]):
            continue
        if not is_performing_instrument(row["instrument"], row["role"]):
            continue
        override = find_session_override(
            overrides, row["discogs_release_id"], row["discogs_master_id"]
        )
        effective_date = infer_recording_session_date(
            row["session_date"],
            row["date_precision"],
            row["release_year"],
            row["album_title"],
            row["notes"],
            override=override,
        )
        if not effective_date:
            continue
        try:
            yr = int(effective_date[:4])
        except ValueError:
            continue
        if yr < COLTRANE_START_YEAR or yr > COLTRANE_DEATH_YEAR:
            continue
        cname = clean_musician_name(row["musician_name"])
        mapped_id = id_remap.get(row["musician_id"], row["musician_id"])
        yr_map = timeline_by_year.setdefault(yr, {})
        mus_entry = yr_map.setdefault(
            cname, {"id": mapped_id, "name": cname, "albums": []}
        )
        if not any(a["id"] == row["album_id"] for a in mus_entry["albums"]):
            mus_entry["albums"].append(
                {
                    "id": row["album_id"],
                    "title": row["album_title"],
                    "instrument": row["instrument"],
                }
            )

    timeline = [
        {"year": yr, "musicians": list(yr_map.values())}
        for yr, yr_map in sorted(timeline_by_year.items())
    ]

    outputs = {
        "network.json": {"musicians": musicians, "relationships": relationships},
        "albums.json": albums,
        "timeline.json": timeline,
    }

    for target_dir in (PUBLIC_DATA_DIR, DIST_DATA_DIR):
        if target_dir.exists():
            for fname, payload in outputs.items():
                (target_dir / fname).write_text(
                    json.dumps(payload, indent=2, ensure_ascii=False) + "\n",
                    encoding="utf-8",
                )

    print(
        f"Exported {len(musicians)} musicians, {len(relationships)} relationships "
        f"(excluded {len(excluded_sessions)} compilation/bloat sessions), "
        f"{len(albums)} albums, {len(timeline)} timeline years."
    )


if __name__ == "__main__":
    main()
