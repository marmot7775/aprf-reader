"""The unwanted share: unwanted as a part of inbox plus unwanted, as the range buckets allow.

Each case runs the page's reader too and requires the same output, as
test_web_parity.py does."""

import pytest

from aprf_reader.render import to_markdown, to_terminal
from aprf_reader.summary import share_text, streams, to_dict
from test_summary_counts import read, rep


def one(inbox, unwanted, **more) -> dict:
    return {"classification": {"inbox": inbox, "unwanted": unwanted, **more}}


def stream(tmp_path, reports):
    loaded = read(tmp_path, reports)
    (s,) = streams(loaded.reports)
    return loaded, s


@pytest.mark.parametrize("share,text", [
    (None, ""), ((0, 0), "0%"), ((1000, 1000), "100%"), ((48, 48), "4.8%"), ((50, 50), "5%"),
    ((38, 49), "3.8 to 4.9%"), ((0, 10), "0.0 to 1.0%"), ((980, 1000), "98.0 to 100.0%"),
])
def test_share_text(share, text):
    assert share_text(share) == text


def test_bucketed_counts_give_every_share_the_buckets_allow(tmp_path):
    # Steps of 100: unwanted 500 is 401 to 500, inbox 10,000 is 9,901 to 10,000.
    # Least 401 / 10,401 = 3.85%, most 500 / 10,401 = 4.81%; low rounds down, high up.
    loaded, s = stream(tmp_path, [rep(0, [one(10000, 500)]), rep(1, [one(300, 100)])])
    assert s.step == 100
    assert s.share_trend == [(0, (38, 49)), (1, (3, 333))]
    md = to_markdown(loaded)
    assert "| Day | Segment | inbox | unwanted | unwanted share |" in md
    assert "| 2026-10-01 | all mail | 10,000 | 500 | 3.8 to 4.9% |" in md
    # A small sender's range is wide, and says so
    assert "| 2026-10-02 | all mail | 300 | 100 | 0.3 to 33.3% |" in md
    doc = to_dict(loaded)["streams"][0]
    assert doc["step"] == 100
    assert doc["unwanted_share"] == [{"day": "2026-10-01", "low": 3.8, "high": 4.9},
                                     {"day": "2026-10-02", "low": 0.3, "high": 33.3}]


def test_the_true_share_is_always_inside_the_range(tmp_path):
    # Every pair of real counts that rounds up to these buckets
    _, s = stream(tmp_path, [rep(0, [one(300, 200)])])
    assert (s.bounds(200), s.bounds(300)) == ((101, 200), (201, 300))
    lo, hi = s.share([s.bounds(200)], [s.bounds(300)])
    for u in range(101, 201):
        for i in range(201, 301):
            assert lo <= 1000 * u / (u + i) <= hi


def test_exact_counts_give_one_figure(tmp_path):
    loaded, s = stream(tmp_path, [rep(0, [one(9523, 477)]), rep(1, [one(7, 0)])])
    assert s.step == 1
    assert s.share_trend == [(0, (48, 48)), (1, (0, 0))]
    assert "| 9,523 | 477 | 4.8% |" in to_markdown(loaded)


def test_zero_is_none_and_nothing_at_all_has_no_share(tmp_path):
    loaded, s = stream(tmp_path, [rep(0, [one(1000, 0)]), rep(1, [one(0, 100)]), rep(2, [one(0, 0)])])
    # 0 is an empty bucket, so 0 of 1,000 is 0% and 100 of 100 is 100%; 0 of 0 is no share
    assert s.share_series == [(0, (0, 0)), (1, (1000, 1000)), (2, None)]
    md = to_markdown(loaded)
    assert "| 1,000 | 0 | 0% |" in md and "| 0 | 100 | 100% |" in md and "| 0 | 0 |  |" in md


def test_each_segment_is_rounded_by_itself(tmp_path):
    # Two segments of inbox 1,000 and unwanted 100: the day is 2 to 200 of 1,802 to 2,000
    a = {"segment": ["A"], **one(1000, 100)}
    b = {"segment": ["B"], **one(1000, 100)}
    _, s = stream(tmp_path, [rep(0, [a, b])])
    assert s.share_trend == [(0, (2 * 1000 // 2002, -(-200 * 1000 // 2002)))]
    assert s.row_share(s.rows[0]) == (1000 // 1001, -(-100 * 1000 // 1001))


def test_no_share_without_both_counts(tmp_path):
    # No unwanted count at all: no column
    loaded, s = stream(tmp_path, [rep(0, [{"classification": {"inbox": 500}}])])
    assert s.share_cols is None and "| unwanted share |" not in to_markdown(loaded)
    assert to_dict(loaded)["streams"][0]["unwanted_share"] == []


def test_an_engagement_count_named_inbox_is_not_a_placement_count(tmp_path):
    loaded, s = stream(tmp_path, [rep(0, [{"classification": {"unwanted": 100}, "engagement": {"inbox": 900}}])])
    assert s.share_cols is None


def test_a_day_missing_a_count_has_no_share_and_other_placement_counts_stay_out(tmp_path):
    loaded, s = stream(tmp_path, [rep(0, [one(900, 100, promotional=5000)]),
                                  rep(1, [{"classification": {"inbox": 900}}])])
    # promotional is not part of the share: it is unwanted of inbox plus unwanted
    assert s.share_series[0][1] == s.share([s.bounds(100)], [s.bounds(900)]) and s.share_series[1] == (1, None)
    md = to_markdown(loaded)
    # The share sits after every placement count, before engagement
    assert "| inbox | unwanted | promotional | unwanted share |" in md
    assert "| 2026-10-02 | all mail | 900 |  |  |  |" in md


def test_counts_past_what_a_double_holds(tmp_path):
    big = 9007199254740000
    _, s = stream(tmp_path, [rep(0, [one(big, big)]), rep(1, [one(100, 100)])])
    assert s.step == 100
    assert s.share_trend == [(0, (499, 501)), (1, (9, 991))]


def test_terminal_has_a_share_line(tmp_path):
    loaded, _ = stream(tmp_path, [rep(0, [one(10000, 500)]), rep(1, [one(10000, 1100)])])
    line = next(x for x in to_terminal(loaded, color=False).splitlines() if x.startswith("  unwanted share"))
    # Latest, then the span every day's range lies in
    assert "9.0 to 10.0%" in line and "3.8 to 10.0%" in line
