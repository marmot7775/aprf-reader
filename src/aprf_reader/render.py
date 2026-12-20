"""Write a stream summary as Markdown or as a self-contained HTML page."""

from __future__ import annotations

import html
import math
import re
from datetime import date, timedelta

from . import __version__
from .load import Loaded
from .report import DRAFT
from .summary import SHARE, Row, Stream, copies_line, count_text, grouped, share_text, streams

WARNINGS_NOTE = "Read anyway. Each names the draft section it departs from, or the case the draft leaves open."


def _warning(w: str, times: int, where: str, detail: str) -> str:
    return f"{w}. {_plural(times, 'time')}, first in {where}" + (f": {detail}" if detail else "")


NO_COUNTS = "These reports carry no counts."
# A count with no day to show: see Stream._series
NO_WHOLE_DAY = "no day has it from every segment"
# The unwanted share of a stream whose days with both counts had no mail (Stream.share_no_mail)
NO_MAIL = "no inbox or unwanted mail"

CAVEAT = (
    "Providers may round counts into buckets of a size they choose (Comcast's are steps of 100). "
    "A bucketed count is the bucket's upper bound: a ceiling, not an exact figure. "
    "So the unwanted share, unwanted as a part of inbox plus unwanted, is given as a range: "
    "every share the buckets allow. "
    "Placement counts mail received that day; engagement counts actions taken that day on mail "
    "from any day, so dividing an engagement count by a placement count gives a ratio nobody measured."
)


def _n(v: int | None, low: int | None = None) -> str:
    """A table cell: blank for a count the report does not carry."""
    return "" if v is None else count_text(v, low)


# CommonMark section 2.1 ends a line at LF, CR or CRLF; U+2028 and U+2029 are line breaks to
# other readers. Each becomes one space, so provider text cannot split a table row.
_LINE_BREAKS = re.compile(r"\r\n|[\r\n\u2028\u2029]")


def _md(text: str) -> str:
    """Provider text in a Markdown line. Control characters are written as \\xNN as in the
    terminal view, since piped Markdown often ends up in a terminal (less -R, cat)."""
    return clean(_LINE_BREAKS.sub(" ", text.replace("\\", "\\\\").replace("|", "\\|")))


_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")


def clean(text: str) -> str:
    """Provider text for a terminal: C0 and C1 control characters and DEL written as \\xNN, so a
    report cannot move the cursor, erase a line or set a title."""
    return _CONTROL.sub(lambda m: f"\\x{ord(m[0]):02x}", text)


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def _counts(loaded: Loaded, ss: list[Stream]) -> str:
    return f"{_plural(len(loaded.reports), 'report')} in {_plural(len(ss), 'stream')}."


def _span(s: Stream) -> str:
    gap = f", {_plural(s.missing, 'day')} with no report" if s.missing else ""
    days = str(s.first) if s.first == s.last else f"{s.first} to {s.last}"
    return f"{days}: {_plural(len(s.by_day), 'report')}{gap}"


def _day(row: Row) -> str:
    return str(row.day) if row.until == row.day else f"{row.day} to {row.until}"


def _headers(s: Stream) -> list[str]:
    """Column names, with the unwanted share after the placement counts when there is one."""
    cols = list(s.titles)
    if s.share_cols:
        cols.insert(s.share_at, SHARE)
    return cols


def _cells(s: Stream, row: Row) -> list[str]:
    out = [_n(v, low) for v, low in zip(row.values, row.low, strict=True)]
    if s.share_cols:
        out.insert(s.share_at, share_text(s.row_share(row)))
    return out


def _trends(s: Stream) -> list[list[tuple[int, int]]]:
    """One line per column of _headers. The share's line runs through the middle of its range."""
    out = [s.trend(i) for i in range(len(s.columns))]
    if s.share_cols:
        out.insert(s.share_at, [(x, lo + hi) for x, (lo, hi) in s.share_trend])
    return out


def _lows(s: Stream) -> list[dict[int, int]]:
    """Beside each line of _trends: the low of each of its days that came as a range."""
    out = [s.lows(i) for i in range(len(s.columns))]
    if s.share_cols:
        out.insert(s.share_at, {})
    return out


def to_markdown(loaded: Loaded) -> str:
    ss = streams(loaded.reports)
    lines = ["# APRF placement summary", "", f"{_counts(loaded, ss)} {CAVEAT}", ""]
    for s in ss:
        lines += [f"## {_md(s.source)}: {_md(s.heading)}, selector {_md(s.selector)}", "", _span(s), ""]
        cols = _headers(s)
        if not cols:
            lines += [NO_COUNTS, ""]
            continue
        lines.append("| Day | Segment | " + " | ".join(_md(c) for c in cols) + " |")
        lines.append("|---|---|" + "---:|" * len(cols))
        for row in s.rows:
            if row.segment is None:
                lines.append(f"| {_day(row)} | no report |" + " |" * len(cols))
            else:
                lines.append(f"| {row.day} | {_md(row.segment)} | " + " | ".join(_cells(s, row)) + " |")
        lines.append("")
        if s.changes or s.weeks:
            lines += ["Changes worth a look:", ""] + [f"- {_md(c)}" for c in s.changes + s.weeks] + [""]
        if s.notes:
            lines += [f"- {_md(n)}" for n in s.notes] + [""]
    if loaded.warnings:
        lines += ["## Warnings", "", WARNINGS_NOTE, ""] + [f"- {_md(_warning(*g))}" for g in grouped(loaded.warnings)] + [""]
    if loaded.skipped:
        lines += ["## Skipped", ""] + [f"- {_md(w)}: {_md(r)}" for w, r in loaded.skipped] + [""]
    if loaded.copies:
        lines += [copies_line(loaded.copies), ""]
    lines.append(f"Read by aprf-reader {__version__} against {DRAFT}.")
    return "\n".join(lines) + "\n"


def _tenth(v: float) -> str:
    """One decimal, a half rounded up. Python's format and JavaScript's toFixed disagree on a
    half (12.25 is 12.2 to one and 12.3 to the other), so both sides round this way."""
    return f"{math.floor(v * 10 + 0.5) / 10:.1f}"


def _spark(points: list[tuple[int, int]], span: int) -> str:
    """Line over (day offset, value) points, broken where days are missing. span is the
    stream's last day offset, so a count that stops early stops early on the line."""
    if len(points) < 2:
        return ""
    w, h = 96, 20
    top = max(v for _, v in points) or 1
    step = w / span
    path, prev = [], None
    for x, v in points:
        cmd = "L" if prev is not None and x - prev == 1 else "M"
        path.append(f"{cmd}{_tenth(x * step)},{_tenth(h - 1 - (v / top) * (h - 2))}")
        prev = x
    return (f'<svg class="spark" viewBox="-1 0 {w + 2} {h}" width="{w}" height="{h}" aria-hidden="true">'
            f'<path d="{" ".join(path)}" fill="none" stroke="currentColor" stroke-width="1.5" '
            'stroke-linecap="round"/></svg>')


CSS = """
:root{--bg:#fff;--fg:#1a1a1a;--muted:#5f6368;--line:#dadce0;--gap:#f6f6f6;--accent:#1a5fb4}
@media (prefers-color-scheme:dark){:root{--bg:#161616;--fg:#e8e8e8;--muted:#a0a0a0;--line:#3a3a3a;--gap:#202020;--accent:#78aeed}}
body{background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;margin:0 auto;max-width:960px;padding:24px 16px}
h1{font-size:1.5rem}h2{font-size:1.15rem;margin-top:2rem}
.muted{color:var(--muted)}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{border-bottom:1px solid var(--line);padding:4px 8px;text-align:right;white-space:nowrap}
th:nth-child(-n+2),td:nth-child(-n+2){text-align:left}
tr.gap td{background:var(--gap);color:var(--muted)}tr.trend td{border-bottom:2px solid var(--line)}
.spark{color:var(--accent);vertical-align:middle}
"""


def to_html(loaded: Loaded) -> str:
    e = html.escape
    ss = streams(loaded.reports)
    parts = [
        "<!doctype html><html lang=en><head><meta charset=utf-8>",
        '<meta name=viewport content="width=device-width,initial-scale=1">',
        f"<title>APRF placement summary</title><style>{CSS}</style></head><body>",
        "<h1>APRF placement summary</h1>",
        f"<p>{_counts(loaded, ss)}</p><p class=muted>{e(CAVEAT)}</p>",
    ]
    for s in ss:
        cols = _headers(s)
        parts.append(f"<h2>{e(s.source)}: {e(s.heading)}, selector {e(s.selector)}</h2>")
        if not cols:
            parts.append(f"<p class=muted>{e(_span(s))}</p><p>{NO_COUNTS}</p>")
            continue
        parts.append(f"<p class=muted>{e(_span(s))}</p><div class=wrap><table><thead><tr><th>Day<th>Segment")
        parts.append("".join(f"<th>{e(c)}" for c in cols) + "</thead><tbody>")
        parts.append("<tr class=trend><td>Trend<td class=muted>sum per day")
        parts.append("".join(f"<td>{_spark(t, (s.last - s.first).days)}" for t in _trends(s)))
        for row in s.rows:
            if row.segment is None:
                parts.append(f"<tr class=gap><td>{_day(row)}<td>no report" + "<td>" * len(cols))
            else:
                parts.append(f"<tr><td>{row.day}<td>{e(row.segment)}" + "".join(f"<td>{c}" for c in _cells(s, row)))
        parts.append("</tbody></table></div>")
        if s.changes or s.weeks:
            parts.append("<p>Changes worth a look:</p><ul>" + "".join(f"<li>{e(c)}" for c in s.changes + s.weeks) + "</ul>")
        if s.notes:
            parts.append("<ul>" + "".join(f"<li>{e(n)}" for n in s.notes) + "</ul>")
    if loaded.warnings:
        parts.append(f"<h2>Warnings</h2><p class=muted>{WARNINGS_NOTE}</p><ul>"
                     + "".join(f"<li>{e(_warning(*g))}" for g in grouped(loaded.warnings)) + "</ul>")
    if loaded.skipped:
        parts.append("<h2>Skipped</h2><ul>" + "".join(f"<li>{e(w)}: {e(r)}" for w, r in loaded.skipped) + "</ul>")
    if loaded.copies:
        parts.append(f"<p class=muted>{e(copies_line(loaded.copies))}</p>")
    parts.append(f"<p class=muted>Read by aprf-reader {e(__version__)} against {DRAFT}.</p>")
    parts.append("</body></html>")
    return "\n".join(parts) + "\n"


# ---- terminal view ----

BARS = "▁▂▃▄▅▆▇█"
# The same eight heights for a stream that cannot hold the bar characters, such as an ASCII
# or Latin-1 terminal
PLAIN_BARS = "_.:-=+*#"
# Every character the view itself prints outside ASCII
MARKS = BARS + "·✓"


class _Style:
    def __init__(self, color: bool):
        self.on = color

    def __call__(self, code: str, text: str) -> str:
        return f"\033[{code}m{text}\033[0m" if self.on else text

    def bold(self, t: str) -> str: return self("1", t)
    def dim(self, t: str) -> str: return self("2", t)
    def accent(self, t: str) -> str: return self("1;34", t)
    def warn(self, t: str) -> str: return self("33", t)
    def good(self, t: str) -> str: return self("32", t)


def _bars(points: list[tuple[int, int]], width: int, days: int, bars: str = BARS) -> str:
    """One character per day of the stream, a space for a day with no report or without this
    count; days share a cell when they do not fit."""
    span = days
    cells: list[int | None] = [None] * min(span, width)
    for x, v in points:
        i = x * len(cells) // span
        cells[i] = v if cells[i] is None else max(cells[i], v)
    top = max(v for _, v in points) or 1
    if min(v for _, v in points) == top:
        # A flat line is the same every day; a full bar would read as a peak
        return "".join(" " if v is None else bars[3] for v in cells)
    return "".join(" " if v is None else bars[min(7, v * 7 // top)] if v else bars[0] for v in cells)


def _spread(points: list[tuple[int, int]], reports: int, lows: dict[int, int]) -> str:
    """The least and the most over the days; a day that came as a range reaches down to its low."""
    lo, hi = min(lows.get(x, v) for x, v in points), max(v for _, v in points)
    if lo == hi:
        # "every day" only when every report carries the count
        return f"{lo:,}" if len(points) == 1 else f"{lo:,} every day" if len(points) == reports else f"{lo:,} when reported"
    return f"{lo:,} to {hi:,}"


def _date(d) -> str:
    return f"{d:%b} {d.day}"


def _range(a, b) -> str:
    if a == b:
        return f"{_date(a)}, {a.year}"
    return (_date(a) if a.year == b.year else f"{_date(a)}, {a.year}") + f" to {_date(b)}, {b.year}"


def _wrap(text: str, width: int, indent: str = "") -> list[str]:
    import textwrap
    return textwrap.wrap(text, width=max(40, width), initial_indent=indent, subsequent_indent=indent) or [indent]


def to_terminal(loaded: Loaded, color: bool = True, width: int = 100, plain: bool = False) -> str:
    """A readable overview for a terminal: per stream, each count's latest value, range and trend.
    plain draws the view's own marks in ASCII, for a terminal that cannot show the others."""
    st = _Style(color)
    dot, tick, bars = ("-", "ok", PLAIN_BARS) if plain else ("·", "✓", BARS)
    ss = streams(loaded.reports)
    out = [st.bold("APRF placement summary") + st.dim(f"  {_counts(loaded, ss)}"), ""]
    out += [st.dim(line) for line in _wrap(CAVEAT, min(width, 100))] + [""]
    for s in ss:
        out.append(st.accent(clean(s.heading)) + "  " + st.bold(f"selector {clean(s.selector)}"))
        meta = [clean(s.source), _range(s.first, s.last), _plural(len(s.by_day), "report")]
        line = st.dim(f" {dot} ".join(meta))
        if s.missing:
            line += st.dim(f" {dot} ") + st.warn(f"{_plural(s.missing, 'day')} with no report")
        out += [line, ""]
        names = [clean(k) for k in _headers(s)]
        if not names:
            out += ["  " + st.dim(NO_COUNTS), ""]
            continue
        nw = max([len(n) for n in names] + [5])
        trends, lows = _trends(s), _lows(s)
        span = (s.last - s.first).days
        on = lambda x: "" if x == span else f" on {_date(s.first + timedelta(x))}"
        # A count the latest report does not carry is dated with the day it was last reported
        # A column with no points: on every day some segment left the count out (Stream._series)
        latest = [count_text(t[-1][1], low.get(t[-1][0])) + on(t[-1][0]) if t else "" for t, low in zip(trends, lows)]
        ranges = [_spread(t, len(s.by_day), low) if t else "" for t, low in zip(trends, lows)]
        if s.share_cols and s.share_trend:
            # The share's own text: its latest range, and the span every day's range lies in
            x, last = s.share_trend[-1]
            shares = [v for _, v in s.share_trend]
            latest[s.share_at] = share_text(last) + on(x)
            ranges[s.share_at] = share_text((min(lo for lo, _ in shares), max(hi for _, hi in shares)))
        lw, rw = max(len(x) for x in latest + ["latest"]), max(len(x) for x in ranges + ["range"])
        bw = max(10, min(60, width - (2 + nw + 2 + lw + 2 + rw + 2)))
        out.append(st.dim(f"  {'':<{nw}}  {'latest':>{lw}}  {'range':<{rw}}  trend"))
        _trend = lambda t, empty: (st.accent(_bars(t, bw, span + 1, bars)) if len(t) > 1 else st.dim("one day") if t
                                   else st.dim(empty))
        empties = [NO_WHOLE_DAY] * len(names)
        if s.share_cols and s.share_no_mail:
            empties[s.share_at] = NO_MAIL
        for name, t, l, r, empty in zip(names, trends, latest, ranges, empties):
            out.append(f"  {name:<{nw}}  {st.bold(f'{l:>{lw}}')}  {r:<{rw}}  {_trend(t, empty)}")
        out.append("")
        if s.changes or s.weeks:
            out.append(st.bold("  Changes worth a look"))
            out += [f"  {st.warn('!')} " + re.sub(r"(\d{4})-(\d\d)-(\d\d)", lambda m: _date(date.fromisoformat(m[0])), clean(c))
                    for c in s.changes + s.weeks]
        elif s.not_compared:
            # No changes because nothing could be compared is not an all-clear
            out += [st.dim(line) for line in _wrap(s.not_compared, width - 4, f"  {dot} ")]
        else:
            wrapped = _wrap(s.all_clear, width - 4, "    ")
            out.append(f"  {st.good(tick)} " + st.dim(wrapped[0].strip()))
            out += [st.dim(line) for line in wrapped[1:]]
        for n in s.notes:
            out += _wrap(clean(n), width - 4, f"  {dot} ")
        out.append("")
    if loaded.warnings:
        out.append(st.warn(f"Warnings {len(grouped(loaded.warnings))}"))
        out += [st.dim(line) for line in _wrap(WARNINGS_NOTE, width - 2, "  ")]
        for g in grouped(loaded.warnings):
            out += _wrap(clean(_warning(*g)), width - 2, "  ")
        out.append("")
    if loaded.copies:
        out += [st.dim(line) for line in _wrap(copies_line(loaded.copies), width)] + [""]
    if loaded.skipped:
        out.append(st.warn(f"Skipped {len(loaded.skipped)}"))
        for w, r in loaded.skipped:
            out += [st.dim(line) for line in _wrap(clean(f"{w}: {r}"), width - 2, "  ")]
        out.append("")
    out.append(st.dim(f"aprf-reader {__version__}, {DRAFT}. Daily tables: --markdown, or --html for a page."))
    return "\n".join(out) + "\n"
