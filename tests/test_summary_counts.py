"""Counts a report leaves out, and counts with awkward names, in the summary.

Each case runs the page's reader too and requires the same output, as
test_web_parity.py does."""

import json
import shutil
from pathlib import Path

import pytest

from aprf_reader.load import load
from aprf_reader.render import to_terminal
from aprf_reader.summary import NOTHING_COMPARED, streams
from test_web_parity import same

DAY = 86400
NODE = shutil.which("node")
ALL_CLEAR = "No big day-to-day moves"


def rep(day: int, body: list) -> dict:
    start = 1790812800 + day * DAY  # 2026-10-01
    return {"header": {"version": 1, "source": "P", "dkim_domain": "example.com", "dkim_selector": "s1",
                       "report_start": start, "report_end": start + DAY - 1, "sdi_used": "N/A"}, "body": body}


def read(tmp_path: Path, reports: list):
    p = tmp_path / "r.json"
    p.write_text(json.dumps(reports))
    if NODE:
        same([p])
    return load([p])


@pytest.mark.parametrize("name", ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"])
def test_a_count_named_like_an_object_member_is_not_a_watched_count(tmp_path, name):
    loaded = read(tmp_path, [rep(0, [{"classification": {name: 100}}]), rep(1, [{"classification": {name: 900}}])])
    (s,) = streams(loaded.reports)
    assert s.changes == [] and s.not_compared == NOTHING_COMPARED
    assert ALL_CLEAR not in to_terminal(loaded, color=False)
