"""Group reports into streams: one provider, signing domain and selector over time."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from functools import cached_property
from math import gcd

from .report import ENGAGEMENT_NAMES, PLACEMENT_NAMES, Report, name_order, uses_sdi


# Counts where a jump up is bad news, or a drop is
CHANGES = {"unwanted": "rise", "negative": "rise", "inbox": "fall"}
# A move must be at least two of the stream's steps, and never needs to be more than 200:
# Comcast counts in steps of 100. Section 6 leaves bucketing and bucket size to each provider.
MIN_MOVE = 200
# A slow move never doubles overnight. The last WEEK days are held against the WEEK before:
# each needs WEEK_DAYS days that carry the count, and the median day must be half again as
# high (or a third lower, for a count where a drop is the bad news) and move by min_move.
WEEK = 7
WEEK_DAYS = 4
# How far apart two counts must be to be a change, the greater as (times, over) the lesser:
# twice from one day to the next, half again from one week's median day to the next week's.
DAY_MOVE = (2, 1)
WEEK_MOVE = (3, 2)
# Why a stream with no changes was not checked for any (Stream.not_compared)
ONE_REPORT = "One report day so far, so nothing to compare."
NOTHING_COMPARED = ("Nothing to compare: no two reports in a row carry an inbox, unwanted "
                    "or negative count.")
RANGE_TOO_WIDE = ("Nothing to compare: where two reports in a row carry an inbox, unwanted or negative "
                  "count, a range is too wide to show a move or to rule one out.")
# The row for a report day whose body has no segments
NO_COUNTS_ROW = "no counts"
# The column worked out from two placement counts: unwanted as a part of inbox plus unwanted
SHARE = "unwanted share"


def count_text(n: int, low: int | None = None) -> str:
    """A count as its report gives it: "1,000", or "0 to 1,000" for one given as a range."""
    return f"{n:,}" if low is None or low == n else f"{low:,} to {n:,}"


def span_text(span: tuple[int, int]) -> str:
    """A day's (low, high) inside a sentence: "1,000", or "between 0 and 1,000" for a day with
    a count given as a range. "from 0 to 1,000 on Monday to 2,300" would read as two moves."""
    low, high = span
    return f"{high:,}" if low == high else f"between {low:,} and {high:,}"


def _median(days: list[tuple[int, int]]) -> tuple[int, int]:
    """A week's median day as (low, high): the middle of its days' lows and the middle of their
    highs, the lower middle of an even number. With a range among the days that is every value
    the median can take; for plain counts it is one of them, a count the provider sent."""
    mid = (len(days) - 1) // 2
    return sorted(low for low, _ in days)[mid], sorted(high for _, high in days)[mid]


def share_text(share: tuple[int, int] | None) -> str:
    """A share as text: "4.8%" when it is known, "3.9 to 4.8%" when buckets leave a range."""
    if share is None:
        return ""
    lo, hi = share
    if lo == hi:
        return f"{lo // 10}%" if lo % 10 == 0 else f"{lo // 10}.{lo % 10}%"
    return f"{lo // 10}.{lo % 10} to {hi // 10}.{hi % 10}%"


@dataclass(frozen=True)
class Row:
    day: date
    # For a gap, the last missing day of the run; equal to day otherwise
    until: date
    # None for a run of days with no report
    segment: str | None
    values: tuple[int | None, ...] = ()
    # Beside each value: the lower bound of a count the report gives as a range, else None
    low: tuple[int | None, ...] = ()


@dataclass
class Stream:
    source: str
    # As the stream's first report writes them; streams group by domain_key and the selector
    # without case, so bücher.example and xn--bcher-kva.example are one stream
    domain: str
    selector: str
    by_day: dict[date, Report]
    domain_key: str = ""

    @property
    def heading(self) -> str:
        """The domain as written, with the form it is grouped by when that looks different."""
        return self.domain if self.domain.lower() == self.domain_key else f"{self.domain} ({self.domain_key})"

    @cached_property
    def first(self) -> date:
        return min(self.by_day)

    @cached_property
    def last(self) -> date:
        return max(self.by_day)

    @cached_property
    def missing(self) -> int:
        return (self.last - self.first).days + 1 - len(self.by_day)

    def _names(self, attr: str, order: tuple[str, ...]) -> list[str]:
        seen = {k for r in self.by_day.values() for s in r.segments for k in getattr(s, attr)}
        return [k for k in order if k in seen] + sorted(seen - set(order), key=name_order)

    @cached_property
    def columns(self) -> list[tuple[str, str]]:
        """(attribute, name) pairs: placement counts, then engagement counts."""
        return ([("classification", k) for k in self._names("classification", PLACEMENT_NAMES)]
                + [("engagement", k) for k in self._names("engagement", ENGAGEMENT_NAMES)])

    @cached_property
    def rows(self) -> list[Row]:
        """One row per segment per report day; one row per run of days with no report."""
        out: list[Row] = []
        prev: date | None = None
        for d in sorted(self.by_day):
            if prev is not None and (d - prev).days > 1:
                out.append(Row(prev + timedelta(1), d - timedelta(1), None))
            segments = self.by_day[d].segments
            if not segments:
                # A report with no segments is a day the provider reported, with nothing to count
                blank = (None,) * len(self.columns)
                out.append(Row(d, d, NO_COUNTS_ROW, blank, blank))
            for s in segments:
                vals = tuple(getattr(s, a).get(k) for a, k in self.columns)
                lows = tuple(s.low[a].get(k) for a, k in self.columns)
                out.append(Row(d, d, " / ".join(p or "(blank)" for p in s.path) or "all mail", vals, lows))
            prev = d
        return out

    def _day_values(self, col: int) -> list[tuple[int, list[tuple[int, int | None]] | None]]:
        """(day offset from first, each segment's count) for each report day, a count as
        (count, the lower bound its report gives or None); None for a day whose segments do
        not carry this count, which is missing, not zero. So is a day when a segment leaves
        out a count it carries on another day: the sum of the rest is not the day's count. A
        segment that never carries the count, or is not in the day's report at all, does not
        make the day missing."""
        a, k = self.columns[col]
        carriers = {s.path for r in self.by_day.values() for s in r.segments if k in getattr(s, a)}
        out = []
        for d, r in sorted(self.by_day.items()):
            have = [(getattr(s, a)[k], s.low[a].get(k)) for s in r.segments if k in getattr(s, a)]
            partial = any(k not in getattr(s, a) and s.path in carriers for s in r.segments)
            out.append(((d - self.first).days, have if have and not partial else None))
        return out

    def _series(self, col: int) -> list[tuple[int, tuple[int, int] | None]]:
        """(day offset from first, (low, high)) for each report day: the sum across segments
        as the report gives it, low below high only when a count came as a range. None for a
        day that does not carry the count (_day_values)."""
        def summed(have: list[tuple[int, int | None]]) -> tuple[int, int]:
            return sum(n if low is None else low for n, low in have), sum(n for n, _ in have)
        return [(x, None if have is None else summed(have)) for x, have in self._day_values(col)]

    def trend(self, col: int) -> list[tuple[int, int]]:
        """The series without its missing days, each day at its high: the figure the provider
        sent, or the top of a range. A skipped day leaves a gap in the line."""
        return [(x, v[1]) for x, v in self._series(col) if v is not None]

    def lows(self, col: int) -> dict[int, int]:
        """{day offset: the day's low} for the days of trend that came as a range."""
        return {x: v[0] for x, v in self._series(col) if v is not None and v[0] != v[1]}

    @cached_property
    def step(self) -> int:
        """The step every count in the stream is a multiple of: 100 for Comcast's buckets,
        1 for exact counts, 0 when every count is zero."""
        return gcd(*(n for r in self.by_day.values() for s in r.segments
                     for c in (s.classification, s.engagement) for n in c.values()))

    @cached_property
    def min_move(self) -> int:
        """A move of one step is rounding, so a change must be two steps, up to 200."""
        return min(MIN_MOVE, 2 * self.step) if self.step else MIN_MOVE

    @cached_property
    def share_cols(self) -> tuple[int, int] | None:
        """The inbox and unwanted placement columns, or None when the stream lacks either."""
        at = {k: i for i, (a, k) in enumerate(self.columns) if a == "classification"}
        return (at["inbox"], at["unwanted"]) if "inbox" in at and "unwanted" in at else None

    @cached_property
    def share_at(self) -> int:
        """Where the share column goes: after the placement counts, before engagement."""
        return sum(a == "classification" for a, _ in self.columns)

    def bounds(self, n: int, low: int | None = None) -> tuple[int, int]:
        """(least, most) a count can stand for. A count given as a range states its least:
        low. Any other bucketed count is its bucket's upper bound (section 6), so 700 in
        steps of 100 is 601 to 700, and 0 is 0."""
        if low is None:
            low = n if self.step <= 1 else max(0, n - self.step + 1)
        return low, n

    def share(self, unwanted: list[tuple[int, int]], inbox: list[tuple[int, int]]) -> tuple[int, int] | None:
        """Unwanted as a part of inbox plus unwanted, as (low, high) in tenths of a percent:
        every share the counts allow, low rounded down and high rounded up. Each list is one
        count per segment as its bounds, since each segment's count is rounded by itself.
        None when both are zero. The step is the largest the counts allow (step), which is
        the real bucket size or a multiple of it, so the range is never too narrow for one
        bucket size; a provider that uses larger buckets for larger counts is not allowed for."""
        ul, il = (sum(least for least, _ in counts) for counts in (unwanted, inbox))
        u, i = (sum(most for _, most in counts) for counts in (unwanted, inbox))
        if u + i == 0:
            return None
        if (ul, il) == (u, i):
            # Exact counts: one figure, rounded to the nearest tenth
            t = (2000 * u + u + i) // (2 * (u + i))
            return t, t
        # The least share is the least unwanted against the most inbox, and the greatest the
        # reverse. A count given as a range can stand for no mail at all, so the two ends where
        # that would divide by zero are said outright: with no inbox mail the share is all of
        # it, and with no unwanted mail none of it.
        return 1000 * ul // (ul + i) if i else 1000, -(-1000 * u // (u + il)) if u else 0

    def row_share(self, row: Row) -> tuple[int, int] | None:
        """One segment's share on one day; None when the row lacks either count."""
        if self.share_cols is None or not row.values:
            return None
        i, u = (None if row.values[c] is None else self.bounds(row.values[c], row.low[c]) for c in self.share_cols)
        return None if i is None or u is None else self.share([u], [i])

    @cached_property
    def share_series(self) -> list[tuple[int, tuple[int, int] | None]]:
        """(day offset from first, the day's share) for each report day; None for a day
        without a whole inbox count or a whole unwanted count (_day_values)."""
        if self.share_cols is None:
            return []
        inbox, unwanted = (self._day_values(c) for c in self.share_cols)
        each = lambda counts: [self.bounds(n, low) for n, low in counts]
        return [(x, None if i is None or u is None else self.share(each(u), each(i)))
                for (x, i), (_, u) in zip(inbox, unwanted)]

    @cached_property
    def share_trend(self) -> list[tuple[int, tuple[int, int]]]:
        """The share series without the days that have none."""
        return [(x, v) for x, v in self.share_series if v is not None]

    def _moved(self, rule: str, old: tuple[int, int], new: tuple[int, int], by: tuple[int, int]) -> bool | None:
        """Whether a count moved the way its rule watches for, up for "rise" and down for
        "fall", from old to new, each a (low, high): the greater at least `by` times the
        lesser, and min_move more, since a move of one bucket is rounding. A count given as a
        range can stand for anything in it, so this is True only when the two are that far
        apart at their nearest ends, False when they are not even at their farthest, and None
        when a range leaves it open. Two plain counts never leave it open."""
        lesser, greater = (old, new) if rule == "rise" else (new, old)
        times, over = by

        def apart(least: int, most: int) -> bool:
            return over * most >= times * least and most - least >= self.min_move

        if apart(lesser[1], greater[0]):
            return True
        return None if apart(lesser[0], greater[1]) else False

    @cached_property
    def not_compared(self) -> str | None:
        """Why no day could be held against the one before, or None when one was. "No changes"
        is only an all-clear when something was compared, and two days are compared only when
        their counts settle whether there was a move (_moved)."""
        if len(self.by_day) < 2:
            return ONE_REPORT
        reason = NOTHING_COMPARED
        for col, (_, k) in enumerate(self.columns):
            if k not in CHANGES:
                continue
            pts = self._series(col)
            for (_, old), (_, new) in zip(pts, pts[1:]):
                if old is None or new is None:
                    continue
                if self._moved(CHANGES[k], old, new, DAY_MOVE) is not None:
                    return None
                reason = RANGE_TOO_WIDE
        return reason

    @cached_property
    def changes(self) -> list[str]:
        """Day-to-day moves big enough to look at, between one report day and the next."""
        return [text for _, text in self.change_list]

    @cached_property
    def change_list(self) -> list[tuple[date, str]]:
        """(the later day, the change as text), in day order."""
        out = []
        for col, (_, k) in enumerate(self.columns):
            rule = CHANGES.get(k)
            if rule is None:
                continue
            pts = self._series(col)
            for (x0, old), (x1, new) in zip(pts, pts[1:]):
                # Nothing is computed across a day that does not carry the count
                if old is None or new is None or not self._moved(rule, old, new, DAY_MOVE):
                    continue
                verb = "rose" if rule == "rise" else "fell"
                d0, d1 = self.first + timedelta(x0), self.first + timedelta(x1)
                out.append((d1, f"{k} {verb} from {span_text(old)} on {d0} to {span_text(new)} on {d1}."))
        return sorted(out, key=lambda c: c[0])

    @cached_property
    def weeks(self) -> list[str]:
        """The latest week against the week before, for a move too slow to show day to day.
        The median day stands for a week (_median), so one spike, already a change, does not
        carry it."""
        out = []
        end = (self.last - self.first).days
        for col, (_, k) in enumerate(self.columns):
            rule = CHANGES.get(k)
            if rule is None:
                continue
            pts = [(x, v) for x, v in self._series(col) if v is not None]
            late = [v for x, v in pts if end - WEEK < x <= end]
            early = [v for x, v in pts if end - 2 * WEEK < x <= end - WEEK]
            if min(len(late), len(early)) < WEEK_DAYS:
                continue
            new, old = _median(late), _median(early)
            if not self._moved(rule, old, new, WEEK_MOVE):
                continue
            way = "higher" if rule == "rise" else "lower"
            out.append(f"{k} ran {way} over the {WEEK} days to {self.last} than the {WEEK} days before: "
                       f"the median day was {span_text(new)}, against {span_text(old)}.")
        return out

    @cached_property
    def ranged(self) -> list[tuple[date, int, int]]:
        """(day, low, high) of each count a report gives as a range, by day, then segment,
        then column."""
        return [(d, s.low[a][k], getattr(s, a)[k]) for d, r in sorted(self.by_day.items())
                for s in r.segments for a, k in self.columns if k in s.low[a]]

    @cached_property
    def notes(self) -> list[str]:
        out = []
        # prev is the day before's version; stated is the last version a report gave. A missing
        # version has its own warning and is not the provider marking a change (section 5.2.1).
        prev: str | None = None
        stated = ""
        for d, r in sorted(self.by_day.items()):
            if prev is not None and r.version != prev:
                if not r.version:
                    out.append(f"Report version is missing on {d}.")
                elif not stated:
                    out.append(f"Reports carry a version from {d}: {r.version}.")
                elif r.version != stated:
                    out.append(f"Report version changed from {stated} to {r.version} on {d}: "
                               "the provider may have changed what a category counts.")
            prev, stated = r.version, r.version or stated
        # "TBD" is the draft samples' placeholder
        out += [f"Provider note: {t}" for t in sorted({r.extra_info for r in self.by_day.values()} - {"", "TBD"}, key=name_order)]
        sdi = sorted({r.sdi_used for r in self.by_day.values() if uses_sdi(r.sdi_used)}, key=name_order)
        if sdi:
            out.append("SDI used: " + ", ".join(sdi))
        if self.ranged:
            _, low, high = self.ranged[0]
            days, reports = len({d for d, _, _ in self.ranged}), len(self.by_day)
            out.append(f"A count came as a range, such as {low:,} to {high:,}, on {days} of {reports} report "
                       f"day{'' if reports == 1 else 's'}: a volume under the provider's smallest bucket (section 6). "
                       "Trends are drawn at the top of the range, and a change is called only when the whole "
                       "range supports it.")
        return out


def streams(reports: list[Report]) -> list[Stream]:
    groups: dict[tuple[str, str, str], dict[date, Report]] = defaultdict(dict)
    for r in reports:
        groups[r.stream_key][r.day] = r
    out = []
    for (src, dom, _), days in sorted(groups.items(), key=lambda g: tuple(map(name_order, g[0]))):
        first = days[min(days)]
        out.append(Stream(src, first.dkim_domain, first.dkim_selector, days, dom))
    return out


def grouped(warnings: list[tuple[str, str, str]]) -> list[tuple[str, int, str, str]]:
    """(warning, times, first where, first detail), in the order first seen."""
    out: dict[str, list] = {}
    for w, d, where in warnings:
        if w in out:
            out[w][1] += 1
        else:
            out[w] = [w, 1, where, d]
    return [tuple(v) for v in out.values()]


def copies_line(n: int) -> str:
    return (f"{n} file{'s' if n != 1 else ''} repeated a report already read, such as the same report "
            "saved as .json and as .eml, and counted once.")


def to_dict(loaded) -> dict:
    """The summary as plain data, for --json and for checking the web page against."""
    reports, skipped = loaded.reports, loaded.skipped
    return {
        "reports": len(reports),
        "streams": [{
            "source": s.source, "domain": s.domain, "domain_key": s.domain_key, "selector": s.selector,
            "first": str(s.first), "last": str(s.last), "missing_days": s.missing,
            "columns": [k for _, k in s.columns],
            "days": [{"day": str(d), "version": r.version, "segments": [
                {"segment": list(seg.path), "classification": seg.classification, "engagement": seg.engagement,
                 "low": seg.low}
                for seg in r.segments]} for d, r in sorted(s.by_day.items())],
            "step": s.step,
            "unwanted_share": [{"day": str(s.first + timedelta(x)), "low": lo / 10, "high": hi / 10}
                               for x, (lo, hi) in s.share_trend],
            "changes": s.changes, "week_on_week": s.weeks, "not_compared": s.not_compared, "notes": s.notes,
        } for s in streams(reports)],
        "skipped": [{"where": w, "reason": r} for w, r in skipped],
        "warnings": [{"warning": w, "times": n, "first": where, "detail": d} for w, n, where, d in grouped(loaded.warnings)],
        "copies": loaded.copies,
    }
