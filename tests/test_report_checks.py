"""Checks on one report against the draft: sdi_used, segment parts, refused values and deep
nesting. Where the web page reads the same input, the test also runs the page's reader and
requires the same output, as test_web_parity.py does."""

import json
import random
import shutil
from pathlib import Path

import pytest

from aprf_reader.load import load
from aprf_reader.render import to_markdown
from aprf_reader.report import ReportError, parse_items
from aprf_reader.summary import streams, to_dict
from test_web_parity import _engine, same, web

DAY = 86400
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(NODE is None, reason="node is not installed")
SDI_WARNING = "sdi_used is not N/A, N/F, or the sdi value as published in DNS (section 5.2.1)"


def rep(day: int, body=None, **header) -> dict:
    start = 1790812800 + day * DAY  # 2026-10-01
    h = {"version": 1, "source": "P", "dkim_domain": "example.com", "dkim_selector": "s1",
         "report_start": start, "report_end": start + DAY - 1, "sdi_used": "N/A", **header}
    return {"header": h, "body": [{"classification": {"inbox": 1000}}] if body is None else body}


def put(path: Path, obj) -> Path:
    path.write_text(obj if isinstance(obj, str) else json.dumps(obj), encoding="utf-8")
    return path


def check(paths: list[Path]) -> None:
    """The page reads these files as the command line does, when node is here to run it."""
    if NODE:
        same(paths)


# ---- sdi_used: the separator is one printable ASCII character other than ; = , ----

@pytest.mark.parametrize("value", ["X-Signer-Info,-", "Hdr,^", "Hdr,!", "Hdr,~", "Hdr,+", "Hdr,:", "Hdr,<", "Hdr,>", "a;b,-"])
def test_valid_sdi_is_kept_whole(tmp_path, value):
    # Split into segments, as a named SDI says the body is (sections 5.2.1 and 5.3)
    p = put(tmp_path / "r.json", rep(0, [{"segment": ["A"], "classification": {"inbox": 1000}}], sdi_used=value))
    loaded = load([p])
    assert not loaded.warnings
    assert streams(loaded.reports)[0].notes == [f"SDI used: {value}"]
    check([p])


@pytest.mark.parametrize("value", ["Hdr,é", "Hdr,\x00", "Hdr,\x7f", "Hdr,\x1c", "Hdr,\x85", "Hdr,﻿", "Hdr,\U0001f600",
                                   "Hdr, ", "Hdr,;", "Hdr,=", "Hdr,,", "Hdr,^^", "Hdr,", "Hdr,^\n", "H dr,^"])
def test_sdi_separator_outside_printable_ascii_brings_the_warning(tmp_path, value):
    p = put(tmp_path / "r.json", rep(0, sdi_used=value))
    assert [w for w, _, _ in load([p]).warnings] == [SDI_WARNING]
    check([p])


def test_comcast_decoration_is_still_trimmed(tmp_path):
    p = put(tmp_path / "r.json", [rep(0, sdi_used=" - N/A - Beta - Not in use"), rep(1, sdi_used="- X-Thing -")])
    loaded = load([p])
    assert [r.sdi_used for r in loaded.reports] == ["N/A - Beta - Not in use", "X-Thing"]
    check([p])


# ---- a segment has at most four parts (section 4.3) ----

def test_segment_with_more_than_four_parts_is_read_with_a_warning(tmp_path):
    seg = lambda *path: {"segment": list(path), "classification": {"inbox": 1}}
    p = put(tmp_path / "r.json", rep(0, [seg("a", "b", "c", "d"), seg("a", "b", "c", "d", "e", "f"), seg(*"abcde"), seg(*"uvwxyz")],
                                     sdi_used="Hdr,^"))
    loaded = load([p])
    assert loaded.warnings == [
        ("segment has 6 parts; section 4.3 allows four. Read as given", "body[1]", str(p)),
        ("segment has 5 parts; section 4.3 allows four. Read as given", "body[2]", str(p)),
        ("segment has 6 parts; section 4.3 allows four. Read as given", "body[3]", str(p))]
    assert "| 2026-10-01 | a / b / c / d / e / f | 1 |" in to_markdown(loaded)
    check([p])


# ---- a refused value is printed as the page prints it ----

REFUSED = [
    ({"report_start": 1e21, "report_end": 1e21}, None, "header.report_end is out of range (section 5.2.1): 1e+21"),
    ({"report_start": 1e300, "report_end": 1e300}, None, "header.report_end is out of range (section 5.2.1): 1e+300"),
    ({"report_start": 10**21, "report_end": 10**21}, None, "header.report_end is out of range (section 5.2.1): 1e+21"),
    ({}, {"x": 1e-7}, "body[0].classification.x is not a count (section 6): 1e-7"),
    ({}, {"x": 1.5e-7}, "body[0].classification.x is not a count (section 6): 1.5e-7"),
    ({}, {"x": 0.000001}, "body[0].classification.x is not a count (section 6): 0.000001"),
    ({}, {"x": -2.5}, "body[0].classification.x is not a count (section 6): -2.5"),
    ({}, {"x": [["x", 100000000000000.0]]}, 'body[0].classification.x is not a count (section 6): [["x",100000000000000]]'),
    ({}, {"x": {"b": -0.0, "10": 2**53 + 1, "2": None, "a": [True, 10**400]}},
     'body[0].classification.x is not a count (section 6): {"2":null,"10":9007199254740992,"b":0,"a":[true,null]}'),
    ({}, {"x": 123456789012345678901234567890}, "body[0].classification.x is not a count (section 6): 1.2345678901234568e+29"),
    ({}, {"x": 2**53}, "body[0].classification.x is not a count (section 6): 9007199254740992"),
    # The page meets keys that are whole numbers first, so both name the same bad count
    ({}, {"x": -1, "5": "bad"}, 'body[0].classification.5 is not a count (section 6): "bad"'),
    ({}, {"x": -1, "05": "bad"}, "body[0].classification.x is not a count (section 6): -1"),
]


@pytest.mark.parametrize("header,counts,reason", REFUSED)
def test_refused_value_is_printed_as_the_page_prints_it(tmp_path, header, counts, reason):
    body = None if counts is None else [{"classification": counts}]
    p = put(tmp_path / "r.json", rep(0, body, **header))
    assert load([p]).skipped == [(str(p), reason)]
    check([p])


@pytest.mark.parametrize("value,detail", [(-0.0, "0"), (2**53 + 1, "9007199254740992"), (100.0, "100"),
                                          (1e-7, "1e-7"), ([1.0, {"1": 2.50}], '[1,{"1":2.5}]')])
def test_sdi_used_detail_is_printed_as_the_page_prints_it(tmp_path, value, detail):
    p = put(tmp_path / "r.json", rep(0, sdi_used=value))
    assert (SDI_WARNING, detail, str(p)) in load([p]).warnings
    check([p])


@needs_node
def test_generated_refused_values_read_the_same(tmp_path):
    """Numbers, nesting and key orders drawn at random, with a fixed seed, as counts and header
    values: both readers must skip or warn with the same text."""
    rnd = random.Random(20261116)
    numbers = [0, -0.0, 1, -1, 0.5, 1e-7, 1e-6, 123e-9, 1e20, 1e21, 1.5e22, 1e300, 2**53, 2**53 + 1, -(2**53) - 3,
               10**22, 10**400, 4.35, 0.1 + 0.2, 5e-324, 1.7976931348623157e308, 100.0, 1e15, 123456.789e3]

    def value(depth=0):
        kind = rnd.randrange(8 if depth < 3 else 5)
        if kind < 3:
            n = rnd.choice(numbers)
            return n * rnd.choice([1, -1, 3, 0.1]) if rnd.random() < 0.5 and abs(n) < 1e300 else n
        if kind == 3:
            return rnd.choice([None, True, False, "", "a\"b\\c\né ", "\U0001f600"])
        if kind == 4:
            return rnd.uniform(-1e3, 1e3) * 10 ** rnd.randrange(-30, 30)
        if kind == 5:
            return [value(depth + 1) for _ in range(rnd.randrange(4))]
        keys = rnd.sample(["b", "a", "10", "9", "2", "01", "-1", "4294967294", "4294967295", "1.5", ""], rnd.randrange(5))
        return {k: value(depth + 1) for k in keys}

    reports = []
    for i in range(400):
        field = rnd.choice(["count", "count", "sdi_used", "report_end", "engagement"])
        if field == "count":
            reports.append(rep(i, [{"classification": {"x": value(), "7": value(), "inbox": 1}}]))
        elif field == "engagement":
            reports.append(rep(i, [{"engagement": value(2)}]))
        elif field == "sdi_used":
            reports.append(rep(i, sdi_used=value()))
        else:
            reports.append(rep(i, report_end=value(3)))
    p = put(tmp_path / "generated.json", reports)
    loaded = load([p])
    assert len(loaded.skipped) > 200 and len(loaded.reports) > 20
    assert _engine(json.loads(web("--json", [p]))) == _engine(to_dict(loaded))


# ---- one deeply nested value does not cost the rest of the file ----

@pytest.mark.parametrize("depth", [33, 900, 1100, 50_000])
def test_deep_item_is_refused_and_the_rest_read(tmp_path, depth):
    deep = "[" * depth + "]" * depth
    text = "[" + json.dumps(rep(0)) + ", " + deep + ', {"a": ' + deep + "}, " + json.dumps(rep(1)) + "]"
    p = put(tmp_path / "a.json", text)
    loaded = load([p])
    assert [r.day.day for r in loaded.reports] == [1, 2]
    assert loaded.skipped == [(f"{p} report 2", "JSON nested too deeply"), (f"{p} report 3", "JSON nested too deeply")]
    check([p])


def test_deep_item_at_the_limit_is_read(tmp_path):
    # 32 levels inside a report is the most that is read; the header is level 2
    ok = rep(0, extra_info=None)
    text = json.dumps([ok]).replace('"extra_info": null', '"x": ' + "[" * 30 + "]" * 30)
    over = text.replace("[" * 30 + "]" * 30, "[" * 31 + "]" * 31)
    p, q = put(tmp_path / "ok.json", text), put(tmp_path / "over.json", over)
    loaded = load([p, q])
    assert len(loaded.reports) == 1 and loaded.skipped == [(str(q), "JSON nested too deeply")]
    check([p, q])


@pytest.mark.parametrize("text,reason", [
    # One document, not a list: nothing else in the file to read
    ("[" * 0 + '{"header": ' + "[" * 5000 + "]" * 5000 + "}", "JSON nested too deeply"),
    # Not JSON at all, whatever its depth: the file is refused, as the page refuses it
    ("[" + json.dumps(rep(0)) + ", " + "[" * 5000 + "]" * 4999 + "]", "not valid JSON, which section 5 requires"),
    ("[" + json.dumps(rep(0)) + ", " + "[" * 5000 + "oops" + "]" * 5000 + "]", "not valid JSON, which section 5 requires"),
    ("[" + json.dumps(rep(0)) + ", " + "[" * 5000 + "]" * 5000 + ",]", "not valid JSON, which section 5 requires"),
    ("[" + json.dumps(rep(0)) + ", " + "{" * 5000 + "}" * 5000 + "]", "not valid JSON, which section 5 requires"),
    ("[" + json.dumps(rep(0)) + ", " + "[" * 5000 + "]" * 5000 + '] "more"', "not valid JSON, which section 5 requires"),
])
def test_deep_file_that_cannot_be_split_is_refused_whole(tmp_path, text, reason):
    p = put(tmp_path / "a.json", text)
    loaded = load([p])
    assert not loaded.reports and [(w, r.split(":")[0]) for w, r in loaded.skipped] == [(str(p), reason)]
    check([p])


def test_deep_items_keep_their_place_among_other_values():
    deep = "[" * 3000 + "]" * 3000
    text = ' [ 1, "a ] [ \\" {", ' + deep + ", [], {}, " + json.dumps(rep(0)) + ', {"k": [' + deep + "]}, null ]\n"
    items = parse_items(text.encode())
    assert [str(i) if isinstance(i, ReportError) else i.day.day for i in items] == [
        "no header object (section 5.2.1)", "no header object (section 5.2.1)", "JSON nested too deeply",
        "no header object (section 5.2.1)", "no header object (section 5.2.1)", 1, "JSON nested too deeply",
        "no header object (section 5.2.1)"]


# ---- bucket strings: section 6 of -02, a count below the smallest bucket as "0-1000" ----

BUCKET_READ = "count is a bucket string (section 6); read as that range"


def test_bucket_string_is_read_as_the_range_it_names(tmp_path):
    body = [{"segment": ["a"], "classification": {"inbox": "0-1000", "unwanted": "0-1000"}, "engagement": {"positive": 3}},
            {"segment": ["b"], "classification": {"inbox": 5000, "unwanted": "0-100"}, "engagement": {"negative": "0-10"}}]
    p = put(tmp_path / "r.json", rep(0, body, sdi_used="Signer-Info,^"))
    loaded = load([p])
    assert loaded.skipped == []
    seg = loaded.reports[0].segments
    # The count is the upper bound, as for any bucket, and the lower bound is kept beside it
    assert seg[0].classification == {"inbox": 1000, "unwanted": 1000} and seg[0].engagement == {"positive": 3}
    assert seg[0].low == {"classification": {"inbox": 0, "unwanted": 0}, "engagement": {}}
    assert seg[1].classification == {"inbox": 5000, "unwanted": 100} and seg[1].engagement == {"negative": 10}
    assert seg[1].low == {"classification": {"unwanted": 0}, "engagement": {"negative": 0}}
    assert loaded.warnings == [(BUCKET_READ, '"0-1000" as 0 to 1000, "0-100" as 0 to 100, "0-10" as 0 to 10', str(p))]
    check([p])


def test_report_with_no_bucket_string_has_no_bucket_warning(tmp_path):
    p = put(tmp_path / "r.json", rep(0))
    assert not [w for w in load([p]).warnings if w[0] == BUCKET_READ]


@pytest.mark.parametrize("value", ["1000-0", "01-1000", "0-01", " 0-1000", "0 - 1000", "0-1000 ", "-1000", "0-",
                                   "1000", "0-1e3", "0-9007199254740992", "0-99999999999999999", "0-1000-2000", "a-b"])
def test_malformed_bucket_string_is_refused(tmp_path, value):
    p = put(tmp_path / "r.json", rep(0, [{"classification": {"inbox": value}}]))
    assert load([p]).skipped == [(str(p), f"body[0].classification.inbox is not a count (section 6): {json.dumps(value)}")]
    check([p])


def test_largest_bucket_bound_reads_the_same(tmp_path):
    p = put(tmp_path / "r.json", rep(0, [{"classification": {"inbox": "9007199254740990-9007199254740991"}}]))
    assert load([p]).reports[0].segments[0].classification == {"inbox": 2**53 - 1}
    check([p])
