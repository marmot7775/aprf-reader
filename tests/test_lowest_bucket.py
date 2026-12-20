"""A count given as a range: section 6 of -02 has a provider that saw less than its smallest
bucket send that bucket as a string, such as "0-1000". The reader keeps both ends. It shows the
range as sent, works the unwanted share out from it, and calls a change only when every value
in the range makes it one.

Each case runs the page's reader too and requires the same output, as
test_web_parity.py does. The cases that try every count a set of bounds allows do that part
in Python alone."""

import itertools
import json
from datetime import date

import pytest

from aprf_reader.check import alerts
from aprf_reader.load import load
from aprf_reader.render import to_markdown, to_terminal
from aprf_reader.summary import RANGE_TOO_WIDE, count_text, span_text, streams, to_dict
from test_summary_counts import ALL_CLEAR, read, rep

NOTE = ("A count came as a range, such as {}, on {} of {} report days: a volume under the provider's "
        "smallest bucket (section 6). Trends are drawn at the top of the range, and a change is called "
        "only when the whole range supports it.")


def one(inbox, unwanted, **engagement) -> dict:
    return {"classification": {"inbox": inbox, "unwanted": unwanted}, "engagement": engagement}


def stream(tmp_path, reports):
    loaded = read(tmp_path, reports)
    (s,) = streams(loaded.reports)
    return loaded, s


@pytest.mark.parametrize("n,low,cell", [(1000, None, "1,000"), (1000, 0, "0 to 1,000"), (1000, 1, "1 to 1,000"),
                                        (0, 0, "0"), (500, 500, "500")])
def test_a_count_reads_as_its_report_gives_it(n, low, cell):
    assert count_text(n, low) == cell


def test_a_range_inside_a_sentence_says_between():
    # "from 0 to 1,000 on Monday to 2,300 on Tuesday" would read as two moves
    assert span_text((0, 1000)) == "between 0 and 1,000" and span_text((2300, 2300)) == "2,300"


def test_a_range_is_shown_as_sent_and_shared_out_from_both_ends(tmp_path):
    loaded, s = stream(tmp_path, [rep(0, [one(2500, "0-1000")]), rep(1, [one(2300, 1000)])])
    assert not loaded.skipped and s.step == 100
    # A trend takes the top of the range, as it takes any bucket's upper bound
    assert s.trend(1) == [(0, 1000), (1, 1000)] and s.lows(1) == {0: 0} and s.lows(0) == {}
    md = to_markdown(loaded)
    # 0 of 2,500 at the least. At the most 1,000 of 3,401: inbox 2,500 in steps of 100 is 2,401 to 2,500
    assert "| 2026-10-01 | all mail | 2,500 | 0 to 1,000 | 0.0 to 29.5% |" in md
    # The same 1,000 sent as a number is the bucket 901 to 1,000, so its share starts higher
    assert "| 2026-10-02 | all mail | 2,300 | 1,000 | 28.1 to 31.3% |" in md
    assert s.changes == [] and s.notes == [NOTE.format("0 to 1,000", 1, 2)]
    doc = to_dict(loaded)["streams"][0]
    assert doc["days"][0]["segments"] == [{"segment": [], "classification": {"inbox": 2500, "unwanted": 1000},
                                           "engagement": {}, "low": {"classification": {"unwanted": 0}, "engagement": {}}}]
    assert doc["days"][1]["segments"][0]["low"] == {"classification": {}, "engagement": {}}
    assert doc["unwanted_share"] == [{"day": "2026-10-01", "low": 0.0, "high": 29.5},
                                     {"day": "2026-10-02", "low": 28.1, "high": 31.3}]


def test_a_small_sender_is_told_what_the_report_says_and_no_more(tmp_path):
    # Under the smallest bucket every day: the sender the lowest bucket is for
    loaded, s = stream(tmp_path, [rep(d, [one("0-100", "0-100", negative=0)]) for d in range(3)])
    assert len(loaded.reports) == 3 and not loaded.skipped
    # Anything from none of the mail to all of it
    assert [share for _, share in s.share_trend] == [(0, 1000)] * 3
    assert s.changes == [] and s.weeks == [] and s.notes == [NOTE.format("0 to 100", 3, 3)]
    assert "| 2026-10-03 | all mail | 0 to 100 | 0 to 100 | 0.0 to 100.0% | 0 |" in to_markdown(loaded)
    term = [line.split() for line in to_terminal(loaded, color=False).splitlines()]
    # name, latest, then the least and the most over the days: not "100 every day"
    assert ["inbox", "0", "to", "100", "0", "to", "100"] in [line[:7] for line in term]
    assert ["unwanted", "share", "0.0", "to", "100.0%", "0.0", "to", "100.0%"] in [line[:8] for line in term]


def test_the_true_share_is_inside_the_range_whatever_the_bounds(tmp_path):
    # Every pair of bounds up to 3, and every pair of real counts inside them. A count given as
    # a range can stand for no mail at all, which a bucket worked out from the step cannot.
    _, s = stream(tmp_path, [rep(0, [one(1, 1)])])
    spans = [(low, high) for high in range(4) for low in range(high + 1)]
    for ul, u in spans:
        for il, i in spans:
            share = s.share([(ul, u)], [(il, i)])
            real = [1000 * a / (a + b) for a in range(ul, u + 1) for b in range(il, i + 1) if a + b]
            if not u + i:
                assert share is None
            elif (ul, il) == (u, i):
                assert share[0] == share[1] and abs(share[0] - real[0]) <= 0.5
            else:
                # As narrow as whole tenths allow: low rounded down, high rounded up
                assert share == (int(min(real)), -int(-max(real) // 1)), ((ul, u), (il, i))


def test_each_segment_keeps_its_own_range_in_the_days_sum(tmp_path):
    body = [{"segment": ["A"], **one(1000, "0-100")}, {"segment": ["B"], **one(2000, 300)}]
    loaded, s = stream(tmp_path, [rep(0, body)])
    # The day is 300 to 400: A is 0 to 100, and B sent 300
    assert s.trend(1) == [(0, 400)] and s.lows(1) == {0: 300}
    md = to_markdown(loaded)
    assert "| 2026-10-01 | A | 1,000 | 0 to 100 | 0.0 to 10.0% |" in md
    assert "| 2026-10-01 | B | 2,000 | 300 | 9.1 to 13.7% |" in md
    # Least 0 + 201 of 201 + 3,000; most 400 of 400 + 901 + 1,901
    assert s.share_trend == [(0, (62, 125))]
    assert ["unwanted", "300", "to", "400"] in [line.split()[:4] for line in to_terminal(loaded, color=False).splitlines()]


# ---- a change is called only when every value in the range makes it one ----

def days(counts: list, name: str = "unwanted") -> list:
    """One report a day with this count; the other placement count is a steady 5,000."""
    other = "inbox" if name == "unwanted" else "unwanted"
    return [rep(d, [{"classification": {name: v, other: 5000}}]) for d, v in enumerate(counts)]


def test_a_move_out_of_a_range_is_a_change_and_says_where_it_started(tmp_path):
    loaded, s = stream(tmp_path, days(["0-1000", 2300]))
    # At least 1,300 more, wherever in the range the first day lies
    assert s.changes == ["unwanted rose from between 0 and 1,000 on 2026-10-01 to 2,300 on 2026-10-02."]
    assert "! unwanted rose from between 0 and 1,000 on Oct 1 to 2,300 on Oct 2." in to_terminal(loaded, color=False)


@pytest.mark.parametrize("name,counts", [
    # No unwanted mail, then under the smallest bucket: read as 1,000, that was "rose from 0 to 1,000"
    ("unwanted", [0, "0-1000"]),
    # Under the smallest bucket, then 400: read as 1,000, that was "fell from 1,000 to 400"
    ("inbox", ["0-1000", 400]),
    ("unwanted", ["0-1000", "0-1000"]),
    ("inbox", ["0-1000", "0-1000"]),
])
def test_a_move_the_range_does_not_support_is_not_a_change(tmp_path, name, counts):
    loaded, s = stream(tmp_path, days(counts, name))
    assert s.changes == [] and s.not_compared is None
    assert ALL_CLEAR in to_terminal(loaded, color=False)
    # So a daily --check has nothing to send
    assert alerts(loaded, date(2026, 10, 3), 3, gaps=False) == []


def test_a_range_too_wide_to_settle_a_move_is_not_called_steady(tmp_path):
    # No engagement counts, and placement under a smallest bucket of 1,000 every day. One day
    # could be 1 and the next 1,000, or both 500: a move by any rule, or none
    loaded, s = stream(tmp_path, [rep(d, [{"classification": {"inbox": "0-1000", "unwanted": "0-1000"}}]) for d in range(3)])
    assert s.changes == [] and s.not_compared == RANGE_TOO_WIDE
    term = to_terminal(loaded, color=False)
    assert ALL_CLEAR not in term and "too wide to show a move or to rule one out" in " ".join(term.split())
    assert to_dict(loaded)["streams"][0]["not_compared"] == RANGE_TOO_WIDE
    # One count sent as a number on two days in a row is something compared
    _, s = stream(tmp_path, [rep(d, [one("0-1000", "0-1000", negative=0)]) for d in range(3)])
    assert s.not_compared is None
    # So are two ranges far enough apart
    _, s = stream(tmp_path, [rep(d, [{"classification": {"unwanted": v}}]) for d, v in enumerate(["0-100", "500-1000"])])
    assert s.not_compared is None
    assert s.changes == ["unwanted rose from between 0 and 100 on 2026-10-01 to between 500 and 1,000 on 2026-10-02."]


def test_a_range_narrower_than_the_least_move_is_steady(tmp_path):
    # Under a smallest bucket of 100 every day, in steps of 100. A change is a move of 200, and
    # nothing inside 0 to 100 moves that far, so this is the all-clear a move of one bucket gets
    loaded, s = stream(tmp_path, [rep(d, [{"classification": {"inbox": "0-100", "unwanted": "0-100"}}]) for d in range(3)])
    assert s.min_move("classification") == 200 and s.changes == [] and s.not_compared is None
    assert ALL_CLEAR in to_terminal(loaded, color=False)


def test_two_days_settle_a_move_only_when_every_count_they_allow_agrees(tmp_path):
    # Every pair of days from a few bounds, against every pair of real counts inside them. All
    # are in hundreds, so the least move is 200, or two steps where two plain counts alone give
    # a larger step (0 and 400 are in steps of 400). The cases above hold the page's reader to
    # the same answers; 882 pairs are too many to run it on.
    marks = range(0, 600, 100)
    spans = [(low, high) for high in marks for low in marks if low <= high]
    sent = lambda span: span[0] if span[0] == span[1] else f"{span[0]}-{span[1]}"
    real = lambda span: range(span[0], span[1] + 1, 50)
    p = tmp_path / "pair.json"
    for name in ("unwanted", "inbox"):
        for old in spans:
            for new in spans:
                p.write_text(json.dumps([rep(d, [{"classification": {name: sent(v)}}]) for d, v in enumerate((old, new))]))
                (s,) = streams(load([p]).reports)
                # Unwanted at least doubles, or inbox at least halves, and moves by the least move
                least = s.min_move("classification")
                assert least == (200 if old[0] < old[1] or new[0] < new[1] or s.step <= 100 else 2 * s.step)
                calls = {(b >= 2 * a and b - a >= least) if name == "unwanted" else (2 * b <= a and a - b >= least)
                         for a in real(old) for b in real(new)}
                assert bool(s.changes) == (calls == {True}), (name, old, new)
                assert (s.not_compared is None) == (len(calls) == 1), (name, old, new)


def test_a_fall_into_a_range_is_a_change(tmp_path):
    _, s = stream(tmp_path, days([2500, "0-1000"], "inbox"))
    assert s.changes == ["inbox fell from 2,500 on 2026-10-01 to between 0 and 1,000 on 2026-10-02."]


def test_a_week_under_the_smallest_bucket_did_not_run_higher_than_a_week_of_none(tmp_path):
    # Read as 1,000 a day, the later week was "the median day was 1,000, against 0"
    _, s = stream(tmp_path, days([0] * 7 + ["0-1000"] * 7))
    assert s.changes == [] and s.weeks == []


def test_a_week_above_a_week_under_the_smallest_bucket_ran_higher(tmp_path):
    _, s = stream(tmp_path, days(["0-1000"] * 7 + [2000] * 7))
    assert s.changes == ["unwanted rose from between 0 and 1,000 on 2026-10-07 to 2,000 on 2026-10-08."]
    assert s.weeks == ["unwanted ran higher over the 7 days to 2026-10-14 than the 7 days before: "
                       "the median day was 2,000, against between 0 and 1,000."]


def test_a_weeks_median_day_is_a_range_when_its_days_are(tmp_path):
    # Three days of the later week came as a range. Its median day is the middle of the days'
    # lows, 600, to the middle of their highs, 900: wherever those three lie, it is in there
    _, s = stream(tmp_path, days([100] * 7 + ["0-1000", 600, "0-1000", 700, "0-1000", 800, 900]))
    assert s.changes == []
    assert s.weeks == ["unwanted ran higher over the 7 days to 2026-10-14 than the 7 days before: "
                       "the median day was between 600 and 900, against 100."]


def test_a_week_line_is_said_only_when_every_week_the_ranges_allow_says_it(tmp_path):
    # The later week with ranges, against the same week with each range at its low or at its
    # high, every mix of the two
    p = tmp_path / "weeks.json"

    def lines(counts: list) -> set:
        p.write_text(json.dumps(days(counts)))
        (s,) = streams(load([p]).reports)
        return {line.split(":")[0] for line in s.weeks}

    for late in (["0-1000"] * 7, ["600-1000"] * 4 + [900] * 3, ["0-300", "0-300", 700, 700, 800, 900, 900],
                 ["600-2000", 700, "0-1000", 800, 900, "700-900", 1000]):
        ends = [[v] if isinstance(v, int) else [int(n) for n in v.split("-")] for v in late]
        allowed = [lines([400] * 7 + list(week)) for week in itertools.product(*ends)]
        assert lines([400] * 7 + late) == set.intersection(*allowed), late
    # Under the smallest bucket all week may be a week of none, so nothing is said of it
    assert lines([400] * 7 + ["0-1000"] * 7) == set()
    assert lines([400] * 7 + ["600-1000"] * 4 + [900] * 3) == {"unwanted ran higher over the 7 days to 2026-10-14 than the 7 days before"}


def test_a_week_of_inbox_under_the_smallest_bucket_ran_lower(tmp_path):
    # A slow slide into the lowest bucket: no day halves, the week does
    _, s = stream(tmp_path, days([3000] * 7 + [2600, 2200, 1800] + ["0-1000"] * 4, "inbox"))
    assert s.changes == []
    assert s.weeks == ["inbox ran lower over the 7 days to 2026-10-14 than the 7 days before: "
                       "the median day was between 0 and 1,000, against 3,000."]


# ---- the same day twice, and a range where section 6 does not put one ----

def test_the_same_day_as_a_range_and_as_a_number_is_two_different_reports(tmp_path):
    loaded = read(tmp_path, [rep(0, [one(2500, "0-1000")]), rep(0, [one(2500, 1000)])])
    assert len(loaded.reports) == 1 and loaded.reports[0].segments[0].low["classification"] == {}
    assert [d.rsplit("/", 1)[-1] for w, d, _ in loaded.warnings if w.startswith("the same day came twice")] == [
        "r.json report 1 replaced, with different counts"]


def test_an_engagement_count_given_as_a_range_is_read_the_same_way(tmp_path):
    loaded, s = stream(tmp_path, [rep(0, [one(900, 100, negative="0-100")])])
    assert "| 2026-10-01 | all mail | 900 | 100 | 0.1 to 11.1% | 0 to 100 |" in to_markdown(loaded)
    assert s.notes == [NOTE.format("0 to 100", 1, 1).replace("report days", "report day")]
