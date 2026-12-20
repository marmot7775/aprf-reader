"""The step a stream's counts come in, and the least move that is not rounding.

Placement and engagement counts each get their own step: section 7 buckets engagement
"similar to" placement, not with the same bucket size, so an exact engagement count must not
make bucketed placement counts read as exact. A move of one step is rounding whatever the
step is. Each case runs the page's reader too and requires the same output."""

from aprf_reader.render import to_terminal
from aprf_reader.summary import streams, to_dict
from test_summary_counts import read, rep

ALL_CLEAR = "No big day-to-day moves"


def stream(tmp_path, reports):
    loaded = read(tmp_path, reports)
    (s,) = streams(loaded.reports)
    return loaded, s


def test_an_exact_engagement_count_does_not_narrow_bucketed_placement(tmp_path):
    # Steps of 100 in placement; the share is 3.8 to 4.9% whatever engagement holds
    for engagement in ({"positive": 300, "negative": 200}, {"positive": 310, "negative": 20}, {"positive": 37}):
        # A second day sets the placement grid to steps of 100
        loaded, s = stream(tmp_path, [rep(0, [{"classification": {"inbox": 10000, "unwanted": 500}, "engagement": engagement}]),
                                      rep(1, [{"classification": {"inbox": 9900, "unwanted": 400}}])])
        assert s.step == 100, engagement
        assert to_dict(loaded)["streams"][0]["unwanted_share"][0] == {"day": "2026-10-01", "low": 3.8, "high": 4.9}
    assert s.engagement_step == 37


def test_one_bucket_of_placement_is_rounding_beside_exact_engagement(tmp_path):
    body = lambda unwanted, positive: [{"classification": {"inbox": 10000, "unwanted": unwanted}, "engagement": {"positive": positive}}]
    _, s = stream(tmp_path, [rep(0, body(100, 300)), rep(1, body(200, 37))])
    assert s.changes == [] and s.not_compared is None
    # Exact engagement keeps its own small step: negative 1 to 5 is a rise
    _, s = stream(tmp_path, [rep(0, [{"classification": {"inbox": 10000}, "engagement": {"negative": 1}}]),
                             rep(1, [{"classification": {"inbox": 10000}, "engagement": {"negative": 5}}])])
    assert s.min_move("engagement") == 2
    assert s.changes == ["negative rose from 1 on 2026-10-01 to 5 on 2026-10-02."]


def test_one_bucket_of_ten_thousand_is_rounding(tmp_path):
    two = lambda second: [rep(0, [{"classification": {"inbox": 100000, "unwanted": 10000}}]),
                          rep(1, [{"classification": {"inbox": 100000, "unwanted": second}}])]
    loaded, s = stream(tmp_path, two(20000))
    assert s.step == 10000 and s.min_move("classification") == 20000
    assert s.changes == [] and s.not_compared is None
    assert ALL_CLEAR in to_terminal(loaded, color=False)
    # Two buckets is more than rounding
    _, s = stream(tmp_path, two(30000))
    assert s.changes == ["unwanted rose from 10,000 on 2026-10-01 to 30,000 on 2026-10-02."]


def test_steps_of_100_and_exact_counts_keep_their_least_moves(tmp_path):
    _, s = stream(tmp_path, [rep(0, [{"classification": {"inbox": 300}}]), rep(1, [{"classification": {"inbox": 100}}])])
    assert s.min_move("classification") == 200 and len(s.changes) == 1
    _, s = stream(tmp_path, [rep(0, [{"classification": {"unwanted": 1}}]), rep(1, [{"classification": {"unwanted": 3}}])])
    assert s.min_move("classification") == 2 and len(s.changes) == 1


def test_a_stream_with_a_range_keeps_the_least_move_it_had(tmp_path):
    # The form of the lowest bucket is still open in the working group, so with a count given
    # as a range the least move stays two steps or 200, whichever is smaller
    _, s = stream(tmp_path, [rep(0, [{"classification": {"unwanted": "0-1000"}}]), rep(1, [{"classification": {"unwanted": 3000}}])])
    assert s.step == 1000 and s.min_move("classification") == 200
    assert s.changes == ["unwanted rose from between 0 and 1,000 on 2026-10-01 to 3,000 on 2026-10-02."]


def test_json_gives_both_steps(tmp_path):
    loaded, _ = stream(tmp_path, [rep(0, [{"classification": {"inbox": 1000}, "engagement": {"negative": 5}}])])
    st = to_dict(loaded)["streams"][0]
    assert (st["step"], st["engagement_step"]) == (1000, 5)
