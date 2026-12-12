import contextlib
import io
import json
from pathlib import Path
import runpy
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


class RestoreOsmRefsTest(unittest.TestCase):
    def test_refreshes_refs_and_counts_removed_stale_values(self):
        script = Path(__file__).resolve().parents[2] / "scripts" / "restore-osm-refs.py"
        extract = [
            SimpleNamespace(id=1, tags={"ref": " US 101 "}),
            SimpleNamespace(id=2, tags={}),
            SimpleNamespace(id=3, tags={"ref": " "}),
            SimpleNamespace(id=4, tags={}),
        ]
        osmium = SimpleNamespace(FileProcessor=lambda *_: iter(extract), osm=SimpleNamespace(WAY=1))
        with tempfile.TemporaryDirectory() as directory:
            prepared = Path(directory) / "prepared.json"
            output = Path(directory) / "restored.json"
            prepared.write_text(json.dumps({"features": [
                {"id": "osm-w1", "properties": {"tags": {"highway": "primary", "ref": "old"}}},
                {"id": 2, "properties": {"ref": "stale", "name": "Hill Road"}},
                {"id": 3, "properties": {"tags": {"ref": "stale"}}},
                {"id": 4, "properties": {"name": "Pine Road"}},
            ]}), encoding="utf-8")
            log = io.StringIO()
            with (patch.dict(sys.modules, {"osmium": osmium}),
                  patch.object(sys, "argv", [str(script), "extract.osm.pbf", str(prepared), str(output)]),
                  contextlib.redirect_stdout(log)):
                runpy.run_path(str(script), run_name="__main__")
            result = json.loads(output.read_text(encoding="utf-8"))
        self.assertEqual([feature["properties"] for feature in result["features"]], [
            {"tags": {"highway": "primary", "ref": "US 101"}},
            {"name": "Hill Road"}, {"tags": {}}, {"name": "Pine Road"},
        ])
        self.assertIn("Removed 2 prepared refs absent from the extract.", log.getvalue())
