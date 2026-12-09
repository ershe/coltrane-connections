"""Export cleaned Coltrane collaboration data from coltrane.db to static JSON files."""

import json
import os
import re
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = Path(__file__).resolve().parent / "coltrane.db"
PUBLIC_DATA_DIR = ROOT / "jazz-render" / "public" / "data"
DIST_DATA_DIR = ROOT / "jazz-render" / "dist" / "data"

NON_PERFORMING_KEYWORDS = [
    "written", "writer", "compose", "arrange", "produce", "engineer", "master",
    "mix", "record", "design", "art", "artwork", "photo", "liner", "sleeve",
    "compile", "coordinator", "executive", "presenter", "text", "typography",
    "layout", "music by", "lyrics", "words by", "lacquer", "research",
    "illustration", "supervised", "directed by", "featuring", "remaster",
    "transfer", "restoration", "reissue", "conductor", "conducted", "cover",
    "painting", "drawing", "portrait", "notes", "booklet", "editor",
    "management", "a&r", "tape", "cutting", "technician", "assistant",
    "consultant", "transcribed", "transcription", "copyist", "contractor",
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


def main() -> None:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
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
            a.title AS album_title,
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
                "session_date": r["session_date"],
                "album_title": r["album_title"],
                "release_year": r["release_year"],
                "is_leader": r["is_leader"],
            }
        )

    excluded_sessions = {
        sid
        for sid, m_ids in session_performers.items()
        if is_compilation_session(session_meta[sid][0], session_meta[sid][1], len(m_ids))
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

    # Timeline (1946-1967, cleaned performers)
    timeline_rows = cur.execute(
        """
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
          AND m.discogs_id != 97545
        ORDER BY recording_year ASC, m.name ASC, a.title ASC
        """
    ).fetchall()

    timeline_by_year: dict[int, dict[str, dict]] = {}
    for row in timeline_rows:
        yr = row["recording_year"]
        if yr < 1946 or yr > 1967:
            continue
        if is_ensemble_name(row["musician_name"]):
            continue
        if not is_performing_instrument(row["instrument"], row["role"]):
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
