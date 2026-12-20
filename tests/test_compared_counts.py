"""What a stream's all-clear names, which counts a change rule watches, and the unwanted
share on days whose counts cannot give one. Each case runs the page's reader too."""

from aprf_reader.render import NO_MAIL, NO_WHOLE_DAY, to_markdown, to_terminal
from aprf_reader.summary import streams, to_dict
from test_summary_counts import read, rep


def stream(tmp_path, reports):
    loaded = read(tmp_path, reports)
    (s,) = streams(loaded.reports)
    return loaded, s


def flat(text: str) -> str:
    return " ".join(text.split())


# ---- the all-clear names only the counts that were compared ----

def test_the_all_clear_does_not_name_placement_ranges_it_never_compared(tmp_path):
    body = [{"classification": {"inbox": "0-1000", "unwanted": "0-1000"}, "engagement": {"negative": 0, "positive": 0}}]
    loaded, s = stream(tmp_path, [rep(d, body) for d in range(5)])
    assert s.not_compared is None and s.compared == ["negative"]
    assert s.all_clear == ("No big day-to-day moves in negative counts. Not compared: inbox and unwanted, "
                           "where a range is too wide to show a move or to rule one out.")
    assert s.all_clear in flat(to_terminal(loaded, color=False))
    assert to_dict(loaded)["streams"][0]["compared"] == ["negative"]


def test_the_all_clear_does_not_name_counts_the_stream_does_not_have(tmp_path):
    _, s = stream(tmp_path, [rep(d, [{"engagement": {"negative": 100 * (d + 1)}}]) for d in range(4)])
    assert s.all_clear == "No big day-to-day moves in negative counts."


def test_the_all_clear_for_all_three_reads_as_before(tmp_path):
    body = [{"classification": {"inbox": 1000, "unwanted": 100}, "engagement": {"negative": 10}}]
    _, s = stream(tmp_path, [rep(d, body) for d in range(3)])
    assert s.all_clear == "No big day-to-day moves in inbox, unwanted, or negative counts."


def test_a_count_no_two_reports_in_a_row_carry_is_named_as_not_compared(tmp_path):
    reports = [rep(0, [{"classification": {"inbox": 1000, "unwanted": 100}}]), rep(1, [{"classification": {"inbox": 1000}}]),
               rep(2, [{"classification": {"inbox": 1000, "unwanted": 100}}])]
    _, s = stream(tmp_path, reports)
    assert s.all_clear == "No big day-to-day moves in inbox counts. Not compared: unwanted, which no two reports in a row carry."


# ---- a placement count and an engagement count with the same name ----

def test_a_placement_count_named_negative_is_not_a_negative_reaction(tmp_path):
    loaded, s = stream(tmp_path, [rep(0, [{"classification": {"inbox": 1000, "negative": 100}, "engagement": {"negative": 100}}]),
                                  rep(1, [{"classification": {"inbox": 1000, "negative": 1000}, "engagement": {"negative": 100}}])])
    assert s.titles == ["inbox", "negative (placement)", "negative (engagement)"]
    assert s.changes == []
    assert "| Day | Segment | inbox | negative (placement) | negative (engagement) |" in to_markdown(loaded)
    assert to_dict(loaded)["streams"][0]["columns"] == s.titles
    # The engagement count is the one watched for a rise
    _, s = stream(tmp_path, [rep(0, [{"classification": {"negative": 100}, "engagement": {"negative": 100}}]),
                             rep(1, [{"classification": {"negative": 100}, "engagement": {"negative": 1000}}])])
    assert s.changes == ["negative (engagement) rose from 100 on 2026-10-01 to 1,000 on 2026-10-02."]


def test_an_engagement_count_named_inbox_gets_no_placement_rule(tmp_path):
    _, s = stream(tmp_path, [rep(0, [{"engagement": {"inbox": 1000}}]), rep(1, [{"engagement": {"inbox": 10}}])])
    assert s.changes == [] and s.compared == []


# ---- the unwanted share ----

def test_a_segment_without_an_unwanted_count_leaves_the_day_without_a_share(tmp_path):
    body = [{"segment": ["A"], "classification": {"inbox": 1000, "unwanted": 500}}, {"segment": ["B"], "classification": {"inbox": 9000}}]
    loaded, s = stream(tmp_path, [rep(d, body) for d in range(3)])
    assert s.share_trend == [] and not s.share_no_mail
    assert to_dict(loaded)["streams"][0]["unwanted_share"] == []
    # Segment A's own row still has its share
    assert "| 2026-10-01 | A | 1,000 | 500 | 0.0 to 50.0% |" in to_markdown(loaded)
    assert NO_WHOLE_DAY in to_terminal(loaded, color=False)


def test_no_mail_is_not_called_missing_counts(tmp_path):
    loaded, s = stream(tmp_path, [rep(d, [{"classification": {"inbox": 0, "unwanted": 0}}]) for d in range(3)])
    assert s.share_trend == [] and s.share_no_mail
    term = to_terminal(loaded, color=False)
    share_line = next(line for line in term.splitlines() if line.strip().startswith("unwanted share"))
    assert NO_MAIL in share_line and NO_WHOLE_DAY not in share_line
