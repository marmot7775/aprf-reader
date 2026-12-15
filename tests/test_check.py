"""--check: only what is new, one line each, and an exit status that says there is news."""

import json
from datetime import date

from aprf_reader.check import alerts
from aprf_reader.cli import main
from aprf_reader.load import load
from test_summary_counts import rep  # day 0 is 2026-10-01

NAME = "P: example.com, selector s1: "
ROSE = NAME + "unwanted rose from 100 on 2026-10-04 to 900 on 2026-10-05."


def put(tmp_path, days: dict[int, int]):
    """Reports for the given day offsets, each with this unwanted count."""
    p = tmp_path / "r.json"
    p.write_text(json.dumps([rep(d, [{"classification": {"inbox": 5000, "unwanted": u}}]) for d, u in days.items()]))
    return p


def test_a_change_is_news_while_its_day_is_in_the_window(tmp_path):
    loaded = load([put(tmp_path, {3: 100, 4: 900})])
    assert alerts(loaded, date(2026, 10, 6), 3) == [ROSE]
    assert alerts(loaded, date(2026, 10, 8), 3, gaps=False) == [ROSE]
    # Four days on it is no longer news
    assert alerts(loaded, date(2026, 10, 9), 3, gaps=False) == []
    assert alerts(loaded, date(2026, 10, 9), 30, gaps=False) == [ROSE]


def test_a_missing_report_is_one_line_however_long_the_gap(tmp_path):
    loaded = load([put(tmp_path, {0: 100, 1: 100, 2: 100})])
    line = NAME + "no report from 2026-10-04; the last one is for 2026-10-03."
    # Oct 4's report is sent on Oct 5, so on Oct 5 it is not yet late
    assert alerts(loaded, date(2026, 10, 5), 3) == []
    assert alerts(loaded, date(2026, 10, 6), 3) == [line]
    assert alerts(loaded, date(2026, 10, 7), 3) == [line]
    # A stream that stopped is not reported for ever
    assert alerts(loaded, date(2026, 10, 8), 3) == []
    assert alerts(loaded, date(2026, 10, 6), 3, gaps=False) == []


def test_a_gap_that_closed_is_still_one_line(tmp_path):
    loaded = load([put(tmp_path, {0: 100, 3: 100, 4: 100})])
    assert alerts(loaded, date(2026, 10, 5), 4) == [NAME + "no report from 2026-10-02; the last one is for 2026-10-01."]


def test_cli_prints_only_news_and_exits_3(tmp_path, capsys):
    p = put(tmp_path, {3: 100, 4: 900})
    assert main([str(p), "--check", "--today", "2026-10-06"]) == 3
    out = capsys.readouterr()
    assert out.out == ROSE + "\n" and out.err == ""
    # Nothing new: no output at all, so cron sends no mail
    assert main([str(p), "--check", "--today", "2026-10-20"]) == 0
    out = capsys.readouterr()
    assert out.out == "" and out.err == ""


def test_seen_file_reports_each_thing_once(tmp_path, capsys):
    p, seen = put(tmp_path, {3: 100, 4: 900}), tmp_path / "seen.txt"
    args = [str(p), "--check", "--today", "2026-10-06", "--seen", str(seen)]
    assert main(args) == 3 and capsys.readouterr().out == ROSE + "\n"
    assert seen.read_text() == ROSE + "\n"
    assert main(args) == 0 and capsys.readouterr().out == ""
    # A later finding is added, and only it is printed
    late = NAME + "no report from 2026-10-06; the last one is for 2026-10-05."
    args[3] = "2026-10-08"
    assert main(args) == 3 and capsys.readouterr().out == late + "\n"
    assert seen.read_text() == ROSE + "\n" + late + "\n"


def test_check_is_quiet_about_skips_but_not_about_no_reports(tmp_path, capsys):
    p = put(tmp_path, {3: 100, 4: 100})
    bad = tmp_path / "bad.json"
    bad.write_text("{")
    assert main([str(p), str(bad), "--check", "--today", "2026-10-06"]) == 0
    assert capsys.readouterr().err == ""
    assert main([str(bad), "--check"]) == 1
    assert "no APRF reports found" in capsys.readouterr().err


def test_flags_that_do_not_go_together(tmp_path, capsys):
    import pytest
    p = put(tmp_path, {0: 100})
    for args in (["--check", "--json"], ["--seen", str(tmp_path / "s")], ["--today", "2026-10-06"], ["--check", "--within", "0"]):
        with pytest.raises(SystemExit) as e:
            main([str(p), *args])
        assert e.value.code == 2
    # An unwritable --seen is found before any reading
    assert main([str(p), "--check", "--seen", str(tmp_path / "nowhere" / "seen.txt")]) == 2
    assert "cannot write" in capsys.readouterr().err


def test_a_slow_climb_over_two_weeks_is_news(tmp_path):
    """No day doubles, so there is no day-to-day change; the week against the week before
    is the only finding, and it is dated by the last report."""
    loaded = load([put(tmp_path, {d: 300 + 40 * d for d in range(14)})])
    lines = alerts(loaded, date(2026, 10, 15), 3, gaps=False)
    assert len(lines) == 1 and lines[0].startswith(NAME + "unwanted ran higher over the 7 days to 2026-10-14")
    assert alerts(loaded, date(2026, 10, 25), 3, gaps=False) == []
