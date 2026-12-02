"""How names are compared and ordered: every sort is in the page's order, and international
domain names group the same way in both readers. Each case also runs the page's reader and
requires the same output, as test_web_parity.py does."""

import json
import shutil
import zipfile
from pathlib import Path

import pytest

from aprf_reader.load import load
from aprf_reader.summary import streams
from test_web_parity import same, web

DAY = 86400
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(NODE is None, reason="node is not installed")


def rep(day: int, body=None, **header) -> dict:
    start = 1790812800 + day * DAY  # 2026-10-01
    h = {"version": 1, "source": "P", "dkim_domain": "example.com", "dkim_selector": "s1",
         "report_start": start, "report_end": start + DAY - 1, "sdi_used": "N/A", **header}
    return {"header": h, "body": [{"classification": {"inbox": 1000}}] if body is None else body}


def put(path: Path, obj) -> Path:
    path.write_text(obj if isinstance(obj, str) else json.dumps(obj), encoding="utf-8")
    return path


def check(paths: list[Path]) -> None:
    """The page reads these files as the command line does, when node is here to run it."""
    if NODE:
        same(paths)


# ---- every sort is in the page's order, one UTF-16 code unit at a time ----

# U+FF21 sorts after U+1F600 by UTF-16 code unit and before it by code point
WIDE, ASTRAL = "Ａ", "\U0001f600"


def test_zip_members_are_read_in_the_pages_order(tmp_path):
    z = tmp_path / "ord.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr(f"{WIDE}.json", json.dumps(rep(0, [{"classification": {"inbox": 111}}])))
        f.writestr(f"{ASTRAL}.json", json.dumps(rep(0, [{"classification": {"inbox": 222}}])))
    (r,) = load([z]).reports
    # The astral name is read first, so the full-width one is the later copy and is kept
    assert r.segments[0].classification == {"inbox": 111}
    check([z])


def test_columns_warnings_notes_and_streams_are_in_the_pages_order(tmp_path):
    counts = {"inbox": 1, WIDE: 2, ASTRAL: 3}
    p = put(tmp_path / "r.json", [
        rep(0, [{"classification": counts, "engagement": dict(counts, positive=1)}], extra_info=WIDE),
        rep(1, [{"classification": counts}], extra_info=ASTRAL),
        rep(0, source=WIDE, sdi_used="H,^"), rep(1, source=WIDE, sdi_used=WIDE),
        rep(2, source=WIDE, sdi_used=ASTRAL), rep(0, source=ASTRAL)])
    loaded = load([p])
    ss = streams(loaded.reports)
    assert [s.source for s in ss] == ["P", ASTRAL, WIDE]
    assert [k for _, k in ss[0].columns] == ["inbox", ASTRAL, WIDE, "positive", "inbox", ASTRAL, WIDE]
    assert ss[0].notes == [f"Provider note: {ASTRAL}", f"Provider note: {WIDE}"]
    assert ss[2].notes == [f"SDI used: H,^, {ASTRAL}, {WIDE}"]
    keys = [w.split('"')[1] for w, _, _ in loaded.warnings if " key " in w]
    assert keys[:4] == [ASTRAL, WIDE, "inbox", ASTRAL]
    check([p])
