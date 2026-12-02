"""Checks on one report against the draft: sdi_used, segment parts, refused values and deep
nesting. Where the web page reads the same input, the test also runs the page's reader and
requires the same output, as test_web_parity.py does."""

import json
import shutil
from pathlib import Path

import pytest

from aprf_reader.load import load
from aprf_reader.render import to_markdown
from aprf_reader.summary import streams
from test_web_parity import same

DAY = 86400
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(NODE is None, reason="node is not installed")
SDI_WARNING = "sdi_used is not N/A, N/F, or the sdi value as published in DNS (section 5.2.1)"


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


# ---- sdi_used: the separator is one printable ASCII character other than ; = , ----

@pytest.mark.parametrize("value", ["X-Signer-Info,-", "Hdr,^", "Hdr,!", "Hdr,~", "Hdr,+", "Hdr,:", "Hdr,<", "Hdr,>", "a;b,-"])
def test_valid_sdi_is_kept_whole(tmp_path, value):
    p = put(tmp_path / "r.json", rep(0, sdi_used=value))
    loaded = load([p])
    assert not loaded.warnings
    assert streams(loaded.reports)[0].notes == [f"SDI used: {value}"]
    check([p])


@pytest.mark.parametrize("value", ["Hdr,é", "Hdr,\x00", "Hdr,\x7f", "Hdr,\x1c", "Hdr,\x85", "Hdr,﻿", "Hdr,\U0001f600",
                                   "Hdr, ", "Hdr,;", "Hdr,=", "Hdr,,", "Hdr,^^", "Hdr,", "Hdr,^\n", "H dr,^"])
def test_sdi_separator_outside_printable_ascii_brings_the_warning(tmp_path, value):
    p = put(tmp_path / "r.json", rep(0, sdi_used=value))
    assert [w for w, _, _ in load([p]).warnings] == [SDI_WARNING]
    check([p])


def test_comcast_decoration_is_still_trimmed(tmp_path):
    p = put(tmp_path / "r.json", [rep(0, sdi_used=" - N/A - Beta - Not in use"), rep(1, sdi_used="- X-Thing -")])
    loaded = load([p])
    assert [r.sdi_used for r in loaded.reports] == ["N/A - Beta - Not in use", "X-Thing"]
    check([p])


# ---- a segment has at most four parts (section 4.3) ----

def test_segment_with_more_than_four_parts_is_read_with_a_warning(tmp_path):
    seg = lambda *path: {"segment": list(path), "classification": {"inbox": 1}}
    p = put(tmp_path / "r.json", rep(0, [seg("a", "b", "c", "d"), seg("a", "b", "c", "d", "e", "f"), seg(*"abcde"), seg(*"uvwxyz")],
                                     sdi_used="Hdr,^"))
    loaded = load([p])
    assert loaded.warnings == [
        ("segment has 6 parts; section 4.3 allows four. Read as given", "body[1]", str(p)),
        ("segment has 5 parts; section 4.3 allows four. Read as given", "body[2]", str(p)),
        ("segment has 6 parts; section 4.3 allows four. Read as given", "body[3]", str(p))]
    assert "| 2026-10-01 | a / b / c / d / e / f | 1 |" in to_markdown(loaded)
    check([p])
