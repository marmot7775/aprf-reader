"""The APRF report format, per draft-ietf-mailmaint-aprf-02.

Everything that knows field names lives here, so a new draft revision is an
edit to this file.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import Decimal

DRAFT = "draft-ietf-mailmaint-aprf-02"

# Names the draft defines, in display order; providers may add others
PLACEMENT_NAMES = ("inbox", "unwanted")
ENGAGEMENT_NAMES = ("positive", "neutral", "negative")
# sdi_used values that mean no SDI was applied (section 5.2.1), compared on
# the first word without case or trailing punctuation
NO_SDI = ("", "N/A", "N/F")


def uses_sdi(value: str) -> bool:
    first = value.split(" ", 1)[0].rstrip(";,.").upper()
    return first not in NO_SDI


DAY = 86400
ONE_DAY = "not one UTC day from 00:00:00 to 23:59:59, which draft section 5.1 requires"
# Placement names section 6 gives as examples; engagement names section 5.2.2 lists
NAMED_CLASSIFICATION = ("inbox", "unwanted", "forwarded", "promotional")
# sdi as published in DNS (section 4): a header field name, a comma, one separator character.
# Section 4.3: the separator MUST be a printable ASCII character and MUST NOT be any of ";=,".
# The field name may hold ";" itself.
SDI_FORMAT = re.compile(r"[!-9;-~]+,[!-+\--:<>-~]")
# Section 4.3: "There MUST be a limit of four parts within the header."
MAX_SEGMENT_PARTS = 4


class ReportError(ValueError):
    """The data is not an APRF report this module can read. about is (source, domain,
    selector, day) when the header could be read and only the body was refused, so a daily
    check can say that day's report came and was skipped, rather than that it is missing."""

    about: tuple[str, str, str, date] | None = None


@dataclass(frozen=True)
class Segment:
    # () when the report is flat (no SDI); otherwise up to four values, broad to narrow
    path: tuple[str, ...]
    # Provider-defined names (inbox, unwanted, ...) to bucket upper bounds
    classification: dict[str, int] = field(default_factory=dict)
    engagement: dict[str, int] = field(default_factory=dict)
    # Under "classification" and "engagement", by name: the lower bound of each count the report
    # gives as a bucket string ("0-1000", section 6). The count itself is the string's upper bound.
    low: dict[str, dict[str, int]] = field(default_factory=lambda: {"classification": {}, "engagement": {}})


@dataclass(frozen=True)
class Report:
    source: str
    dkim_domain: str
    dkim_selector: str
    report_start: int
    report_end: int
    version: str
    sdi_used: str
    contact_info: str
    extra_info: str
    segments: tuple[Segment, ...]
    # (warning, detail) where the report departs from the draft but can still be read
    warnings: tuple[tuple[str, str], ...] = ()

    @property
    def day(self) -> date:
        # Section 8: the report's date is its ending date, in UTC
        return _day(self.report_end)

    @property
    def stream_key(self) -> tuple[str, str, str]:
        return (self.source, name_key(self.dkim_domain), self.dkim_selector.lower())

    @property
    def key(self) -> tuple[str, str, str, date]:
        return (*self.stream_key, self.day)


def name_order(name: str) -> bytes:
    """A sort key that orders text one UTF-16 code unit at a time, as the web page compares
    strings, so files, columns, warnings and streams come in the same order in both."""
    return name.encode("utf-16-be", "surrogatepass")


def _plain(name: str) -> bool:
    """Only letters, digits, dots and hyphens (the page tests the same Unicode classes)."""
    return all(c in ".-" or unicodedata.category(c)[0] in "LN" for c in name)


def name_key(domain: str) -> str:
    """DNS names compare without case, and bücher.example is xn--bcher-kva.example.

    The rule is spelled out here and in aprf.js nameKey, step for step, so the two cannot
    differ: each character in lower case, NFKC, then every label that is not ASCII written as
    xn-- and its Punycode (RFC 3492). That keeps ß and final sigma as letters of their own, as
    IDNA 2008 and browsers (UTS 46, non-transitional) do, so straße.example is not
    strasse.example. Python's idna codec is IDNA 2003 and folds them, and refuses an empty or
    long label; a browser's URL parser reads some names as IPv4. Neither is used.
    shortcut: this is not the whole of UTS 46 (no bidi or joiner checks); it only groups streams."""
    d = domain.lower()
    if d.isascii() or not _plain(d):
        return d
    n = domain
    # Twice, since NFKC can bring back a capital (a script H becomes H)
    for _ in range(2):
        # Character by character, so a capital sigma is a small sigma wherever it stands
        n = unicodedata.normalize("NFKC", "".join(c.lower() for c in n))
    if not _plain(n):
        return d
    return ".".join(label if label.isascii() else "xn--" + label.encode("punycode").decode("ascii")
                    for label in n.split("."))


def _day(epoch: int) -> date:
    return datetime.fromtimestamp(epoch, UTC).date()


# JavaScript numbers are exact only up to here; the web page reads the same files
MAX_COUNT = 2**53 - 1


def _int(v: object) -> int | None:
    """An integer, or a float with nothing after the point (100.0); otherwise None."""
    if isinstance(v, bool):
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return v if isinstance(v, int) else None


# Section 6 of -02: when a provider saw less than its smallest bucket, the count "SHOULD contain a
# string that demonstrates that lowest bucket", as "inbox": "0-1000". Such a count is read as the
# range it names, with a warning: the upper bound is the count, as section 6 suggests for any
# bucket, and the lower bound is kept beside it (Segment.low), so nothing downstream takes the
# upper bound for a number the provider counted.
# The list is still settling the form (all strings, a fixed 100, or 1), so the whole rule lives in
# BUCKET and _bucket here and in aprf.js BUCKET and bucket.
BUCKET = re.compile(r"(0|[1-9][0-9]{0,15})-(0|[1-9][0-9]{0,15})")
BUCKET_READ = "count is a bucket string (section 6); read as that range"


def _bucket(v: object) -> tuple[int, int] | None:
    """(lower bound, upper bound) of a bucket string such as "0-1000"; None for anything else."""
    m = BUCKET.fullmatch(v) if isinstance(v, str) else None
    if m is None or int(m[1]) > int(m[2]):
        return None
    return int(m[1]), int(m[2])


_INDEX = re.compile(r"0|[1-9][0-9]{0,9}")


def _js_keys(d: dict) -> list:
    """An object's keys in the order JavaScript lists them: whole numbers up to 2**32 - 2
    first, lowest first, then the rest as written. The page checks counts in this order."""
    index = lambda k: isinstance(k, str) and _INDEX.fullmatch(k) is not None and int(k) <= 2**32 - 2
    return sorted((k for k in d if index(k)), key=int) + [k for k in d if not index(k)]


def _js_number(v: int | float) -> str:
    """A number as JavaScript prints it: every number is a double there, a whole one has no
    point, and the exponent form starts at 1e21 and below 1e-6."""
    try:
        f = float(v)
    except OverflowError:
        return "null"
    if not math.isfinite(f):
        return "null"
    if f == 0:
        return "0"
    # repr gives the shortest digits that read back as the same double, as JavaScript does
    sign, digits, exp = Decimal(repr(f)).as_tuple()
    d = "".join(map(str, digits)).rstrip("0")
    n = len(digits) + exp  # where the point goes, counted from the first digit
    if len(d) <= n <= 21:
        text = d + "0" * (n - len(d))
    elif 0 < n <= 21:
        text = d[:n] + "." + d[n:]
    elif -6 < n <= 0:
        text = "0." + "0" * -n + d
    else:
        text = d[0] + ("." + d[1:] if len(d) > 1 else "") + f"e{'+' if n > 0 else '-'}{abs(n - 1)}"
    return "-" + text if sign else text


def _shown(v: object) -> str:
    """A value as it appears in a message, as JavaScript's JSON.stringify writes it, so both
    readers print the same text: a number too large to hold is null, 100.0 is 100, an integer
    past 2**53 is the nearest double, and an object lists its keys in JavaScript's order."""
    if isinstance(v, bool) or v is None or isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, int | float):
        return _js_number(v)
    if isinstance(v, list):
        return "[" + ",".join(_shown(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(f"{json.dumps(k, ensure_ascii=False)}:{_shown(v[k])}" for k in _js_keys(v)) + "}"
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"))


def _counts(value: object, where: str, section: str,
            buckets: dict[str, tuple[int, int]]) -> tuple[dict[str, int], dict[str, int]]:
    """(counts by name, the lower bound of each count given as a bucket string). A bucket string
    also goes into buckets, as shown, with the bounds it is read as."""
    if value is None:
        return {}, {}
    if not isinstance(value, dict):
        raise ReportError(f"{where} is not an object ({section})")
    out, low = {}, {}
    # In the page's order, so when two counts are bad both readers name the same one
    for name in _js_keys(value):
        n = value[name]
        k = _int(n)
        if k is None and (bounds := _bucket(n)) is not None:
            # The count is the bucket's upper bound; its lower bound is kept beside it
            low[str(name)], k = bounds
            buckets.setdefault(_shown(n), bounds)
        if k is None or k < 0 or k > MAX_COUNT:
            raise ReportError(f"{where}.{name} is not a count ({section}): {_shown(n)}")
        out[str(name)] = k
    return out, low


def _segment(item: object, i: int, buckets: dict[str, tuple[int, int]]) -> Segment:
    if not isinstance(item, dict):
        raise ReportError(f"body[{i}] is not an object (section 5.2.2)")
    seg = item.get("segment")
    # Section 5.2.2 says a list of strings; a lone string is read as one item, with a warning
    if seg is None:
        path: tuple[str, ...] = ()
    elif isinstance(seg, str):
        path = (seg,)
    elif isinstance(seg, list) and all(isinstance(s, str) for s in seg):
        path = tuple(seg)
    else:
        raise ReportError(f"body[{i}].segment is not a string or list of strings (section 5.2.2)")
    placement, placement_low = _counts(item.get("classification"), f"body[{i}].classification", "section 6", buckets)
    engagement, engagement_low = _counts(item.get("engagement"), f"body[{i}].engagement", "section 7", buckets)
    return Segment(path, placement, engagement, {"classification": placement_low, "engagement": engagement_low})


def _text(value: object) -> str | None:
    """Header text as both readers write it: a string as is, a whole number without a
    point (1.0 is "1"), another plain number as Python and JavaScript both print it.
    None for anything else (a list, an object, true), and for a number the two would print
    differently."""
    if isinstance(value, str):
        return value
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    if isinstance(value, float):
        if value.is_integer():
            value = int(value)
        elif 1e-4 <= abs(value) < 1e15:
            return repr(value)
        else:
            return None
    return str(value) if abs(value) <= MAX_COUNT else None


# Section 5.2.1 requires source and version; a report without one is still read, with a warning
MISSING_HEADER = {
    "source": "header.source is missing (section 5.2.1); read, with the provider shown as unknown",
    "version": "header.version is missing (section 5.2.1); read",
}


def _header_text(h: dict, name: str) -> str:
    """A header text field: "" when absent or null, an error when present as a list, object or true."""
    if h.get(name) is None:
        return ""
    t = _text(h[name])
    if t is None:
        raise ReportError(f"header.{name} is not text or a number (section 5.2.1)")
    return t


def _report(obj: object) -> Report:
    if not isinstance(obj, dict) or not isinstance(obj.get("header"), dict):
        raise ReportError("no header object (section 5.2.1)")
    h = obj["header"]
    for name in ("dkim_domain", "dkim_selector"):
        if not isinstance(h.get(name), str) or not h[name]:
            raise ReportError(f"header.{name} is missing (section 5.2.1)")
    start, end = _int(h.get("report_start")), _int(h.get("report_end"))
    for name, v in (("report_start", start), ("report_end", end)):
        if v is None:
            raise ReportError(f"header.{name} is not an epoch time (section 5.2.1)")
        # Seconds past 1e11 are beyond the year 5138; up to 1e14 that is milliseconds
        if 10**11 <= abs(v) < 10**14:
            raise ReportError(f"header.{name} looks like milliseconds, not epoch seconds (section 5.2.1): {v}")
    if end < start:
        raise ReportError("header.report_end is before report_start (section 5.1)")
    try:
        _day(end)
    except (OverflowError, OSError, ValueError):
        raise ReportError(f"header.report_end is out of range (section 5.2.1): {_shown(end)}") from None
    if start % DAY or end != start + DAY - 1:
        raise ReportError(ONE_DAY)
    source, version = _header_text(h, "source"), _header_text(h, "version")
    body = obj.get("body", [])
    buckets: dict[str, tuple[int, int]] = {}
    try:
        if not isinstance(body, list):
            raise ReportError("body is not a list of segments (section 5.2.2)")
        segments = tuple(_segment(s, i, buckets) for i, s in enumerate(body))
    except ReportError as e:
        e.about = (source or "unknown", h["dkim_domain"], h["dkim_selector"], _day(end))
        raise
    sdi = _text(h.get("sdi_used")) or ""
    return Report(
        source=source or "unknown",
        dkim_domain=h["dkim_domain"],
        dkim_selector=h["dkim_selector"],
        report_start=start,
        report_end=end,
        version=version,
        # Comcast's beta sends " - N/A - Beta - Not in use"; a well-formed value is kept whole,
        # since its separator may be a hyphen
        sdi_used=sdi if SDI_FORMAT.fullmatch(sdi) else sdi.strip(" -"),
        contact_info=_text(h.get("contact_info")) or "",
        extra_info=_text(h.get("extra_info")) or "",
        segments=segments,
        warnings=_warnings(h, segments) + (
            ((BUCKET_READ, ", ".join(f"{shown} as {low} to {high}" for shown, (low, high) in buckets.items())),)
            if buckets else ()) + tuple(
            ("segment is a string; section 5.2.2 says a list of strings. Read as a one-item list", f"body[{i}]")
            for i, s in enumerate(body) if isinstance(s, dict) and isinstance(s.get("segment"), str)) + tuple(
            (f"segment has {len(s.path)} parts; section 4.3 allows four. Read as given", f"body[{i}]")
            for i, s in enumerate(segments) if len(s.path) > MAX_SEGMENT_PARTS),
    )


def _warnings(h: dict, segments: tuple[Segment, ...]) -> tuple[tuple[str, str], ...]:
    out = []
    for name in ("source", "version"):
        if h.get(name) is None:
            out.append((MISSING_HEADER[name], ""))
    if "sdi_used" not in h:
        out.append(("no sdi_used field; section 5.2.1 requires N/A when no SDI is used", ""))
    else:
        raw = h["sdi_used"]
        if not (raw in ("N/A", "N/F") or (isinstance(raw, str) and SDI_FORMAT.fullmatch(raw))):
            out.append(("sdi_used is not N/A, N/F, or the sdi value as published in DNS (section 5.2.1)",
                        _shown(raw)))
    for name in ("contact_info", "extra_info"):
        if h.get(name) is not None and _text(h[name]) is None:
            out.append((f"header.{name} is not text or a number (section 5.2.1); ignored", ""))
    keys = lambda attr: sorted({k for s in segments for k in getattr(s, attr)}, key=name_order)
    for k in keys("classification"):
        if k not in NAMED_CLASSIFICATION:
            out.append((f"classification key {json.dumps(k, ensure_ascii=False)} is not one section 6 names "
                        "(inbox, unwanted, forwarded, promotional); read as given", ""))
    for k in keys("engagement"):
        if k not in ENGAGEMENT_NAMES:
            out.append((f"engagement key {json.dumps(k, ensure_ascii=False)} is not positive, neutral or "
                        "negative (section 5.2.2); read as given", ""))
    return tuple(out) + _body_warnings(h, segments)


# Section 5.3: with no SDI the report is flat, "just one stanza"; with one, each segment once
DUPLICATE_SEGMENT = "the same segment appears more than once in one report (section 5.3); their counts were summed"
# Section 4.3.1: "If any of the segments are observed to be NULL, at any location, that MUST render
# the SDI invalid, and it should be ignored."
EMPTY_PART = "segment has an empty part, which section 4.3.1 says makes the SDI invalid; read as given"
# Section 5.2.1: sdi_used is N/A when the generator does not use the sdi, N/F when there is none
SEGMENTS_NO_SDI = "segments in the body, though sdi_used says no SDI was used (sections 5.2.1 and 5.3); read as given"
FLAT_WITH_SDI = "sdi_used names an SDI, but the body is not split into segments (sections 5.2.1 and 5.3); read as given"


def segment_name(path: tuple[str, ...]) -> str:
    """A segment as the tables write it: its parts with " / ", or "all mail" for a flat one."""
    return " / ".join(p or "(blank)" for p in path) or "all mail"


def _body_warnings(h: dict, segments: tuple[Segment, ...]) -> tuple[tuple[str, str], ...]:
    out = []
    seen: set[tuple[str, ...]] = set()
    for s in segments:
        if s.path in seen:
            out.append((DUPLICATE_SEGMENT, segment_name(s.path)))
            break
        seen.add(s.path)
    out += [(EMPTY_PART, f"body[{i}]") for i, s in enumerate(segments) if "" in s.path]
    if "sdi_used" in h and segments:
        # Only a well-formed value names an SDI; any other has its own warning
        named = isinstance(h["sdi_used"], str) and SDI_FORMAT.fullmatch(h["sdi_used"]) is not None
        split = any(s.path for s in segments)
        if split and not named:
            out.append((SEGMENTS_NO_SDI, ""))
        elif named and not split:
            out.append((FLAT_WITH_SDI, ""))
    return tuple(out)


# A report nests about four levels deep. Deeper than this is refused in both readers, so a
# hostile value cannot exhaust either one's stack, and the rest of the file is still read.
MAX_DEPTH = 32
TOO_DEEP = "JSON nested too deeply"


def _too_deep(doc: object) -> bool:
    stack = [(doc, 1)]
    while stack:
        v, depth = stack.pop()
        if isinstance(v, dict | list):
            if depth > MAX_DEPTH:
                return True
            stack += [(c, depth + 1) for c in (v.values() if isinstance(v, dict) else v)]
    return False


def _no_constant(name: str) -> None:
    # Python's json takes NaN and Infinity; RFC 8259 and browsers do not
    raise json.JSONDecodeError(f"{name} is not valid JSON", name, 0)


def _number(text: str) -> int | float:
    """A JSON integer. One too large for a JavaScript number reads as Infinity there, and as
    infinity here, so both refuse it with the same reason; int() would also refuse more than
    4,300 digits with an error of its own."""
    f = float(text)
    return f if math.isinf(f) else int(text)


# A backslash escape in JSON text. A \uD800 to \uDFFF escape that is not half of a pair is a
# lone surrogate: valid JSON, but no character, and it cannot be written as UTF-8. Both readers
# read it as U+FFFD, as a browser shows it. Each backslash takes the character after it, so an
# escaped backslash is never read as the start of an escape.
_ESCAPE = re.compile(r"\\(?:u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|(u[dD][89a-fA-F][0-9a-fA-F]{2})|[\s\S])")
_SURROGATE = re.compile(r"\\u[dD][89a-fA-F]")


def _no_lone_surrogates(text: str) -> str:
    if not _SURROGATE.search(text):
        return text
    return _ESCAPE.sub(lambda m: "\\ufffd" if m[1] else m[0], text)


# One JSON token after any white space (RFC 8259): an opening bracket, a closing one, a comma
# or colon, or a string, number or literal
_TOKEN = re.compile(
    r'[ \t\n\r]*(?:([\[{])|([\]}])|([,:])|("(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"'
    r'|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null))')
# Stands in the list for an item nested too deeply to parse
_DEEP = object()


def _deep_items(text: str) -> list[tuple[int, int, int]] | None:
    """(index, start, end) of each item in a top-level list that is nested past MAX_DEPTH, found
    without recursion, so a nesting depth json.loads gives up on is still read. An empty list
    when the document is not a list; None when it is not valid JSON."""
    stack: list[str] = []
    want, pos, found = "value", 0, []
    index, start, deepest = -1, 0, 0
    while m := _TOKEN.match(text, pos):
        opening, closing, mark, scalar = m.groups()
        in_list = len(stack) == 1 and stack[0] == "["
        if opening or scalar:
            if want in ("key", "key or close"):
                if not (scalar and scalar[0] == '"'):
                    return None
                want = ":"
            elif want not in ("value", "value or close"):
                return None
            elif opening:
                if in_list:
                    index, start, deepest = index + 1, m.start(1), 0
                stack.append(opening)
                deepest = max(deepest, len(stack) - 1)
                want = "value or close" if opening == "[" else "key or close"
            else:
                index += in_list
                want = ", or close" if stack else "end"
        elif closing:
            if not stack or (stack[-1] == "[") != (closing == "]") or want not in (
                    ", or close", "value or close" if closing == "]" else "key or close"):
                return None
            stack.pop()
            if len(stack) == 1 and stack[0] == "[" and deepest > MAX_DEPTH:
                found.append((index, start, m.end()))
            want = ", or close" if stack else "end"
        elif mark == ",":
            if want != ", or close" or not stack:
                return None
            want = "value" if stack[-1] == "[" else "key"
        else:
            if want != ":":
                return None
            want = "value"
        pos = m.end()
    if want != "end" or text[pos:].strip(" \t\n\r"):
        return None
    return found if text.lstrip(" \t\n\r")[:1] == "[" else []


def _loads(text: str) -> object:
    return json.loads(text, parse_constant=_no_constant, parse_int=_number)


def _loads_deep(text: str) -> object:
    """A document json.loads ran out of stack on. In a list, each item nested too deeply is
    replaced by _DEEP and the rest is parsed, as the web page reads the same file."""
    deep = _deep_items(text)
    if deep is None:
        raise ReportError("not valid JSON, which section 5 requires: nested too deeply to say where")
    if not deep:
        raise ReportError(TOO_DEEP)
    parts, at = [], 0
    for _, start, end in deep:
        parts += [text[at:start], "null"]
        at = end
    try:
        doc = _loads("".join(parts) + text[at:])
    except RecursionError:
        raise ReportError(TOO_DEEP) from None
    for i, _, _ in deep:
        doc[i] = _DEEP
    return doc


def parse_items(data: bytes) -> list[Report | ReportError]:
    """Each report in a document, or the reason it cannot be read, so one bad
    report does not cost the rest of the file."""
    try:
        # RFC 8259 section 8.1: UTF-8 only. json.loads on bytes would also take UTF-16 and UTF-32,
        # which the web page refuses; a leading byte order mark is allowed, as the browser allows it
        text = _no_lone_surrogates(data.decode("utf-8-sig"))
        try:
            doc = _loads(text)
        except RecursionError:
            doc = _DEEP
    # ValueError is a backstop: JSONDecodeError and UnicodeDecodeError are both ValueErrors
    except ValueError as e:
        raise ReportError(f"not valid JSON, which section 5 requires: {e}") from None
    if doc is _DEEP:
        doc = _loads_deep(text)
    items = doc if isinstance(doc, list) else [doc]
    if not items:
        raise ReportError("empty list")
    out: list[Report | ReportError] = []
    for o in items:
        if o is _DEEP or _too_deep(o):
            out.append(ReportError(TOO_DEEP))
            continue
        try:
            out.append(_report(o))
        except ReportError as e:
            out.append(e)
        except RecursionError:
            out.append(ReportError(TOO_DEEP))
    return out


def parse(data: bytes) -> list[Report]:
    """Parse one report document. The draft's samples wrap reports in a list."""
    items = parse_items(data)
    for r in items:
        if isinstance(r, ReportError):
            raise r
    return items  # type: ignore[return-value]
