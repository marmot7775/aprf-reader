"""A move too slow to show from one day to the next: the last 7 days against the 7 before.

Each case runs the page's reader too and requires the same output."""

import pytest

from aprf_reader.render import to_markdown, to_terminal
from aprf_reader.summary import streams
from test_summary_counts import ALL_CLEAR, rep
from test_summary_counts import read as _read


def read(tmp_path, reports):
    loaded = _read(tmp_path, reports)
    return loaded, streams(loaded.reports)[0]


def days(unwanted: list, inbox: int = 5000) -> list:
    """One report a day; None leaves the day out."""
    return [rep(d, [{"classification": {"inbox": inbox, "unwanted": u}, "engagement": {}}])
            for d, u in enumerate(unwanted) if u is not None]


CLIMB = [300, 300, 300, 400, 400, 400, 400, 500, 500, 600, 600, 700, 700, 800]


def test_a_slow_climb_that_never_doubles_overnight_is_called_out(tmp_path):
    loaded, s = read(tmp_path, days(CLIMB))
    assert s.changes == []
    assert s.weeks == ["unwanted ran higher over the 7 days to 2026-10-14 than the 7 days before: "
                       "the median day was 600, against 400."]
    assert "- unwanted ran higher over the 7 days" in to_markdown(loaded)
    term = to_terminal(loaded, color=False)
    assert "unwanted ran higher over the 7 days to Oct 14" in term and ALL_CLEAR not in term


def test_inbox_running_a_third_lower_is_called_out(tmp_path):
    reports = [rep(d, [{"classification": {"inbox": v}, "engagement": {}}])
               for d, v in enumerate([3000] * 7 + [2600, 2400, 2200, 2000, 1900, 1800, 1700])]
    _, s = read(tmp_path, reports)
    assert s.changes == []
    assert s.weeks == ["inbox ran lower over the 7 days to 2026-10-14 than the 7 days before: "
                       "the median day was 2,000, against 3,000."]


@pytest.mark.parametrize("unwanted", [
    [400] * 7 + [500] * 7,                              # a quarter up is not half again
    [100] * 7 + [200] * 7,                              # doubled, but one bucket: rounding
    [400] * 7 + [400, 400, 400, 400, 400, 400, 2500],  # one spike does not move the median
    [400] * 7 + [900] * 3,                              # three days are not a week
    [400, None, None, None, None, 400, 400] + [900] * 7,  # nor are three in the week before
], ids=["quarter", "one-bucket", "spike", "short-late", "short-early"])
def test_what_is_not_a_week_on_week_move(tmp_path, unwanted):
    _, s = read(tmp_path, days(unwanted))
    assert s.weeks == []


def test_a_gap_inside_a_week_leaves_four_days_to_stand_for_it(tmp_path):
    _, s = read(tmp_path, days([400, 400, None, None, None, 400, 400] + [900, None, 900, None, 900, None, 900]))
    assert s.weeks == ["unwanted ran higher over the 7 days to 2026-10-14 than the 7 days before: "
                       "the median day was 900, against 400."]


def test_the_saved_page_rounds_a_half_the_same_way_on_both_sides(tmp_path):
    """300 of 800 puts a trend point at 12.25, which Python's format and toFixed round apart."""
    from aprf_reader.render import to_html
    loaded, _ = read(tmp_path, days(CLIMB))
    assert "L7.4,12.3 " in to_html(loaded)
