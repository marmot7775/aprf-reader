"""--check: what is new since the last look, one line each, for a daily run from cron."""

from __future__ import annotations

from datetime import date, timedelta

from .load import Loaded
from .render import clean
from .summary import streams

# A report for a day is sent the day after, so a day is only missed two days on
LATE_AFTER = 2


def alerts(loaded: Loaded, today: date, within: int, gaps: bool = True) -> list[str]:
    """One line per finding dated in the last `within` days before today: a change worth a
    look, by its later day, a week that ran higher or lower than the one before, by the last
    report's day, or a run of days with no report, by its first day. A run is one
    line however long it gets, so the line is the same on every day it is found. A day counts
    as missed once it is LATE_AFTER days old, and a provider sends no report for a day with
    no mail, so a missed day is a question, not a fault."""
    since = today - timedelta(within)
    out: list[tuple[date, str]] = []
    for s in streams(loaded.reports):
        name = clean(f"{s.source}: {s.heading}, selector {s.selector}")
        out += [(d, f"{name}: {clean(text)}") for d, text in s.change_list if since <= d <= today]
        # The week-on-week finding is about the days up to the last report
        if since <= s.last <= today:
            out += [(s.last, f"{name}: {clean(text)}") for text in s.weeks]
        if not gaps:
            continue
        for d in sorted(s.by_day):
            gap = d + timedelta(1)
            if gap not in s.by_day and since <= gap <= today - timedelta(LATE_AFTER):
                out.append((gap, f"{name}: no report from {gap}; the last one is for {d}."))
    return [text for _, text in sorted(out, key=lambda a: a[0])]
