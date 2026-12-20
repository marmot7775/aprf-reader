"""--check: what is new since the last look, one line each, for a daily run from cron."""

from __future__ import annotations

from datetime import date, timedelta

from .load import EMPTY_ZIP, NO_MESSAGES, Loaded
from .render import clean
from .report import name_key
from .summary import streams

# A report for a day is sent the day after, so a day is only missed two days on
LATE_AFTER = 2
# Skips that are mail or files with no report in them, not reports that failed: a mailbox
# folder often holds other mail, so these are not news
NO_REPORT_IN = ("with no report attached", "no report attachment, which section 8 calls for", NO_MESSAGES, EMPTY_ZIP)


def _back(day: date, days: int) -> date:
    """day less days, or the first date there is when that reaches before it."""
    return day - timedelta(min(days, (day - date.min).days))


def alerts(loaded: Loaded, today: date, within: int, gaps: bool = True) -> list[str]:
    """One line per finding dated in the last `within` days before today: a change worth a
    look, by its later day, a week that ran higher or lower than the one before, by the last
    report's day, a report that came and was skipped, by its day, or a run of days with no
    report, by its first day. A run is one line however long it gets while it is open, so the
    line is the same on every day it is found; once a later report comes, the line names the
    reports either side. A day counts as missed once it is LATE_AFTER days old, and a provider
    sends no report for a day with no mail, so a missed day is a question, not a fault. A
    skipped file whose day cannot be read is a line of its own on every run (--seen keeps it
    to one)."""
    since, late = _back(today, within), _back(today, LATE_AFTER)
    out: list[tuple[date, str]] = []
    # Refused reports whose header was read: their days came, so they are not missing
    refused: dict[tuple[str, str, str], set[date]] = {}
    for where, reason in loaded.skipped:
        if reason.endswith(NO_REPORT_IN) or reason.startswith(NO_REPORT_IN):
            continue
        about = loaded.refused.get(where)
        if about is None:
            out.append((date.min, f"skipped {clean(where)}: {clean(reason)}"))
            continue
        source, domain, selector, day = about
        refused.setdefault((source, name_key(domain), selector.lower()), set()).add(day)
        if since <= day <= today:
            name = clean(f"{source}: {domain}, selector {selector}")
            out.append((day, f"{name}: report for {day} skipped ({clean(where)}): {clean(reason)}"))
    for s in streams(loaded.reports):
        name = clean(f"{s.source}: {s.heading}, selector {s.selector}")
        out += [(d, f"{name}: {clean(text)}") for d, text in s.change_list if since <= d <= today]
        # The week-on-week finding is about the days up to the last report
        if since <= s.last <= today:
            out += [(s.last, f"{name}: {clean(text)}") for text in s.weeks]
        if not gaps:
            continue
        came = refused.get((s.source, s.domain_key, s.selector.lower()), set())
        days = sorted(s.by_day)
        for d in days:
            gap = d + timedelta(1)
            while gap in came:
                gap += timedelta(1)
            if gap in s.by_day or not since <= gap <= late:
                continue
            after = [x for x in days if x > gap] + sorted(x for x in came if x > gap)
            if not after:
                out.append((gap, f"{name}: no report from {gap}; the last one is for {d}."))
                continue
            nxt = min(after)
            run = str(gap) if nxt - gap == timedelta(1) else f"{gap} to {nxt - timedelta(1)}"
            out.append((gap, f"{name}: no report for {run}; reports came for {d} and {nxt}."))
    return [text for _, text in sorted(out, key=lambda a: a[0])]
