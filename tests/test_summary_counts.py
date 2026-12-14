"""Counts a report leaves out, and counts with awkward names, in the summary.

Each case runs the page's reader too and requires the same output, as
test_web_parity.py does."""

import json
import shutil
from pathlib import Path

import pytest

from aprf_reader.load import load
from aprf_reader.render import to_html, to_markdown, to_terminal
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


# ---- a version that appears or goes missing is not a version change ----

CHANGED = "Report version changed from 1 to 2 on 2026-10-04: the provider may have changed what a category counts."


@pytest.mark.parametrize("versions,notes", [
    ([None, "1"], ["Reports carry a version from 2026-10-02: 1."]),
    (["1", None], ["Report version is missing on 2026-10-02."]),
    (["1", None, "1"], ["Report version is missing on 2026-10-02."]),
    (["1", None, None, "2"], ["Report version is missing on 2026-10-02.", CHANGED]),
    ([None, None, "1", "2"], ["Reports carry a version from 2026-10-03: 1.", CHANGED]),
    (["1", "1", "1", "2"], [CHANGED]),
    (["1", "1"], []),
    ([None, None], []),
])
def test_version_notes(tmp_path, versions, notes):
    reports = [rep(i, [{"classification": {"inbox": 1}}]) for i in range(len(versions))]
    for r, v in zip(reports, versions):
        r["header"]["version"] = v
    (s,) = streams(read(tmp_path, reports).reports)
    assert s.notes == notes


# ---- a segment that leaves a count out is missing, not zero ----

def seg(name: str, inbox: int | None = 1000, **engagement) -> dict:
    out = {"segment": [name], "engagement": engagement or {"negative": 0}}
    if inbox is not None:
        out["classification"] = {"inbox": inbox, "unwanted": 0}
    return out


def test_a_segment_that_leaves_a_count_out_is_not_summed_as_zero(tmp_path):
    loaded = read(tmp_path, [rep(0, [seg("A"), seg("B"), seg("C")]),
                             rep(1, [seg("A"), seg("B", None), seg("C", None)])])
    (s,) = streams(loaded.reports)
    assert s.changes == []
    # Day two carries inbox for one segment of three, so it has no comparable sum
    assert s.trend(0) == [(0, 3000)]
    # negative is carried by every segment on both days, so something was compared
    assert s.not_compared is None
    # The table still shows what each segment sent
    assert "| 2026-10-02 | A | 1,000 | 0 | 0% | 0 |" in to_markdown(loaded)
    assert "| 2026-10-02 | B |  |  |  | 0 |" in to_markdown(loaded)


def test_a_partial_day_is_not_compared_with_the_day_after_either(tmp_path):
    loaded = read(tmp_path, [rep(0, [seg("A"), seg("B", None)]), rep(1, [seg("A"), seg("B")]),
                             rep(2, [seg("A", 100), seg("B", 100)])])
    (s,) = streams(loaded.reports)
    assert s.trend(0) == [(1, 2000), (2, 200)]
    assert s.changes == ["inbox fell from 2,000 on 2026-10-02 to 200 on 2026-10-03."]


def test_a_segment_that_never_carries_a_count_does_not_hide_it(tmp_path):
    # B reports engagement only, every day; the inbox sum is A's on both days and comparable
    loaded = read(tmp_path, [rep(0, [seg("A", 1000), seg("B", None)]), rep(1, [seg("A", 400), seg("B", None)])])
    (s,) = streams(loaded.reports)
    assert s.trend(0) == [(0, 1000), (1, 400)]
    assert s.changes == ["inbox fell from 1,000 on 2026-10-01 to 400 on 2026-10-02."]


def test_a_segment_absent_from_a_day_does_not_hide_the_day(tmp_path):
    loaded = read(tmp_path, [rep(0, [seg("A"), seg("B")]), rep(1, [seg("A")])])
    (s,) = streams(loaded.reports)
    assert s.trend(0) == [(0, 2000), (1, 1000)]


# ---- a count that stops being reported is shown against the days that carry it ----

def stopped(days: int = 10, carried: int = 3) -> list:
    inbox = [5000, 4000, 3000]
    return [rep(d, [{"classification": {"inbox": inbox[d], "unwanted": 100}, "engagement": {"negative": 100}}
                    if d < carried else {"engagement": {"negative": 100}}]) for d in range(days)]


def test_terminal_dates_a_count_that_stopped_and_scales_it_over_the_stream(tmp_path):
    loaded = read(tmp_path, stopped())
    lines = {line.split()[0]: line for line in to_terminal(loaded, color=False).splitlines() if line.startswith("  ")
             and line.split() and not line.startswith("  unwanted share")}
    # The latest inbox count is from Oct 3, not the stream's last day
    assert "3,000 on Oct 3" in lines["inbox"]
    assert "every day" not in lines["unwanted"] and "100 when reported" in lines["unwanted"]
    assert "100 every day" in lines["negative"] and " on Oct" not in lines["negative"]
    # Three bars, then a space for each of the seven days without the count
    assert lines["inbox"].rstrip("\n").endswith("█▆▅" + " " * 7)
    assert lines["negative"].endswith("▄" * 10)


def test_saved_page_trend_line_stops_where_the_count_stops(tmp_path):
    loaded = read(tmp_path, stopped())
    # 96 wide over nine days: day 2 is at 21.3, not stretched to the right edge
    assert "M0.0,1.0 L10.7,4.6 L21.3,8.2" in to_html(loaded)


def test_a_count_no_day_has_from_every_segment_still_gets_a_row(tmp_path):
    # A carries inbox on day one only and B on day two only, so neither day has a whole sum
    a = lambda inbox: {"segment": ["A"], **({"classification": {"inbox": inbox}} if inbox else {}), "engagement": {"negative": 1}}
    b = lambda inbox: {"segment": ["B"], **({"classification": {"inbox": inbox}} if inbox else {}), "engagement": {"negative": 1}}
    loaded = read(tmp_path, [rep(0, [a(10), b(None)]), rep(1, [a(None), b(20)])])
    (s,) = streams(loaded.reports)
    assert s.trend(0) == []
    assert "no day has it from every segment" in to_terminal(loaded, color=False)
    assert "| 2026-10-01 | A | 10 | 1 |" in to_markdown(loaded)
