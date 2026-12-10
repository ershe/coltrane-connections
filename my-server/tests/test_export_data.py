"""Unit tests for session date inference, overrides, and JSON export in export-data.py."""

import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).resolve().parent.parent / "export-data.py"
SPEC = importlib.util.spec_from_file_location("export_data", MODULE_PATH)
export_data = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(export_data)


class TestDateParsingAndInference(unittest.TestCase):
    def test_parse_full_lifetime_date_formats(self) -> None:
        self.assertEqual(
            export_data.parse_full_lifetime_date("Recorded on February 15, 1967 at Van Gelder Studio."),
            "1967-02-15",
        )
        self.assertEqual(
            export_data.parse_full_lifetime_date("Session: 15 Feb 1967, Englewood Cliffs"),
            "1967-02-15",
        )
        self.assertEqual(
            export_data.parse_full_lifetime_date("Date: 1967-02-15"),
            "1967-02-15",
        )

    def test_parse_full_lifetime_date_rejects_invalid_or_out_of_range(self) -> None:
        self.assertIsNone(export_data.parse_full_lifetime_date("February 30, 1967"))
        self.assertIsNone(export_data.parse_full_lifetime_date("Released March 10, 1995"))
        self.assertIsNone(export_data.parse_full_lifetime_date("Recorded in 1944"))

    def test_infer_recording_session_date_precedence(self) -> None:
        override = {"session_date": "1967-02-15", "date_precision": "exact"}
        self.assertEqual(
            export_data.infer_recording_session_date(
                "1995-01-01", "year_release", 1995, "Stellar Regions", "Released 1995", override=override
            ),
            "1967-02-15",
        )
        # Curated date in DB is preserved over notes heuristics
        self.assertEqual(
            export_data.infer_recording_session_date(
                "1967-02-15", "exact", 1995, "Stellar Regions", "Recorded March 1967"
            ),
            "1967-02-15",
        )
        # Uncurated year-only date upgrades when notes contain a full date
        self.assertEqual(
            export_data.infer_recording_session_date(
                "1967-01-01", "year_release", 1995, "Stellar Regions", "Recorded Feb 15, 1967"
            ),
            "1967-02-15",
        )
        # Falls back to year-only when only a 1946-1967 year is in notes
        self.assertEqual(
            export_data.infer_recording_session_date(
                "1995-01-01", "year_release", 1995, "Stellar Regions", "Recorded in 1967"
            ),
            "1967-01-01",
        )

    def test_find_session_override_by_release_or_master(self) -> None:
        overrides = {
            "releases": {"1172049": {"session_date": "1967-02-15"}},
            "masters": {"75823": {"session_date": "1967-02-15"}},
        }
        self.assertEqual(
            export_data.find_session_override(overrides, 1172049, None),
            {"session_date": "1967-02-15"},
        )
        self.assertEqual(
            export_data.find_session_override(overrides, 999999, 75823),
            {"session_date": "1967-02-15"},
        )
        self.assertIsNone(export_data.find_session_override(overrides, 1, 2))


class TestExportPosthumousTimeline(unittest.TestCase):
    def test_posthumous_release_appears_in_network_and_timeline(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)
            db_path = tmp / "test.db"
            overrides_path = tmp / "overrides.json"
            public_dir = tmp / "public"
            dist_dir = tmp / "dist"
            public_dir.mkdir()

            overrides_path.write_text(
                json.dumps({
                    "releases": {
                        "1172049": {
                            "title": "Stellar Regions",
                            "session_date": "1967-02-15",
                            "date_precision": "exact",
                        }
                    },
                    "masters": {},
                }),
                encoding="utf-8",
            )

            conn = sqlite3.connect(db_path)
            conn.executescript(
                """
                CREATE TABLE musicians (id INTEGER PRIMARY KEY, discogs_id INTEGER UNIQUE, name TEXT NOT NULL, primary_instrument TEXT);
                CREATE TABLE albums (id INTEGER PRIMARY KEY, discogs_release_id INTEGER UNIQUE, discogs_master_id INTEGER, title TEXT NOT NULL, release_year INTEGER, label TEXT, catalog_number TEXT, is_leader INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE sessions (id INTEGER PRIMARY KEY, album_id INTEGER, discogs_release_id INTEGER UNIQUE, session_date TEXT, date_precision TEXT NOT NULL DEFAULT 'year_release', location TEXT, release_country TEXT, notes TEXT);
                CREATE TABLE tracks (id INTEGER PRIMARY KEY, album_id INTEGER, session_id INTEGER, title TEXT NOT NULL, track_number INTEGER);
                CREATE TABLE session_musicians (session_id INTEGER NOT NULL, musician_id INTEGER NOT NULL, instrument TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'Sideman', PRIMARY KEY (session_id, musician_id, instrument));
                """
            )
            conn.execute("INSERT INTO musicians VALUES (1, 97545, 'John Coltrane', 'Tenor Saxophone')")
            conn.execute("INSERT INTO musicians VALUES (2, 2001, 'Alice Coltrane', 'Piano')")
            conn.execute("INSERT INTO albums VALUES (10, 1172049, 75823, 'Stellar Regions', 1995, 'Impulse!', 'IMP 169', 1)")
            conn.execute("INSERT INTO sessions VALUES (100, 10, 1172049, '1995-01-01', 'year_release', NULL, 'US', 'Posthumous release')")
            conn.execute("INSERT INTO session_musicians VALUES (100, 1, 'Tenor Saxophone', 'Leader')")
            conn.execute("INSERT INTO session_musicians VALUES (100, 2, 'Piano', 'Sideman')")
            conn.commit()
            conn.close()

            orig_db = export_data.DB_PATH
            orig_ovr = export_data.OVERRIDES_PATH
            orig_pub = export_data.PUBLIC_DATA_DIR
            orig_dist = export_data.DIST_DATA_DIR
            try:
                export_data.DB_PATH = db_path
                export_data.OVERRIDES_PATH = overrides_path
                export_data.PUBLIC_DATA_DIR = public_dir
                export_data.DIST_DATA_DIR = dist_dir
                export_data.main()
            finally:
                export_data.DB_PATH = orig_db
                export_data.OVERRIDES_PATH = orig_ovr
                export_data.PUBLIC_DATA_DIR = orig_pub
                export_data.DIST_DATA_DIR = orig_dist

            network = json.loads((public_dir / "network.json").read_text(encoding="utf-8"))
            timeline = json.loads((public_dir / "timeline.json").read_text(encoding="utf-8"))

            self.assertEqual(len(network["relationships"]), 2)
            self.assertTrue(all(r["session_date"] == "1967-02-15" for r in network["relationships"]))
            self.assertEqual(len(timeline), 1)
            self.assertEqual(timeline[0]["year"], 1967)
            self.assertEqual(timeline[0]["musicians"][0]["name"], "Alice Coltrane")
            self.assertEqual(timeline[0]["musicians"][0]["albums"][0]["title"], "Stellar Regions")


if __name__ == "__main__":
    unittest.main()
