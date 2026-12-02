"""How names are compared and ordered: every sort is in the page's order, and international
domain names group the same way in both readers. Each case also runs the page's reader and
requires the same output, as test_web_parity.py does."""

import json
import shutil
import zipfile
from pathlib import Path

import pytest

from aprf_reader.load import load
from aprf_reader.summary import streams
from test_web_parity import same, web

DAY = 86400
NODE = shutil.which("node")
needs_node = pytest.mark.skipif(NODE is None, reason="node is not installed")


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


# ---- every sort is in the page's order, one UTF-16 code unit at a time ----

# U+FF21 sorts after U+1F600 by UTF-16 code unit and before it by code point
WIDE, ASTRAL = "Ａ", "\U0001f600"


def test_zip_members_are_read_in_the_pages_order(tmp_path):
    z = tmp_path / "ord.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr(f"{WIDE}.json", json.dumps(rep(0, [{"classification": {"inbox": 111}}])))
        f.writestr(f"{ASTRAL}.json", json.dumps(rep(0, [{"classification": {"inbox": 222}}])))
    (r,) = load([z]).reports
    # The astral name is read first, so the full-width one is the later copy and is kept
    assert r.segments[0].classification == {"inbox": 111}
    check([z])


def test_columns_warnings_notes_and_streams_are_in_the_pages_order(tmp_path):
    counts = {"inbox": 1, WIDE: 2, ASTRAL: 3}
    p = put(tmp_path / "r.json", [
        rep(0, [{"classification": counts, "engagement": dict(counts, positive=1)}], extra_info=WIDE),
        rep(1, [{"classification": counts}], extra_info=ASTRAL),
        rep(0, source=WIDE, sdi_used="H,^"), rep(1, source=WIDE, sdi_used=WIDE),
        rep(2, source=WIDE, sdi_used=ASTRAL), rep(0, source=ASTRAL)])
    loaded = load([p])
    ss = streams(loaded.reports)
    assert [s.source for s in ss] == ["P", ASTRAL, WIDE]
    assert [k for _, k in ss[0].columns] == ["inbox", ASTRAL, WIDE, "positive", "inbox", ASTRAL, WIDE]
    assert ss[0].notes == [f"Provider note: {ASTRAL}", f"Provider note: {WIDE}"]
    assert ss[2].notes == [f"SDI used: H,^, {ASTRAL}, {WIDE}"]
    keys = [w.split('"')[1] for w, _, _ in loaded.warnings if " key " in w]
    assert keys[:4] == [ASTRAL, WIDE, "inbox", ASTRAL]
    check([p])


# ---- international names: one rule in both readers, and ß is not ss ----

NAME_KEYS = [
    ("bücher.example", "xn--bcher-kva.example"),
    ("BÜCHER.example", "xn--bcher-kva.example"),
    # ß and final sigma are letters of their own (IDNA 2008, UTS 46 as browsers apply it)
    ("straße.example", "xn--strae-oqa.example"),
    ("strasse.example", "strasse.example"),
    ("ς", "xn--3xa"),
    ("σ", "xn--4xa"),
    # A capital sigma is a small sigma wherever it stands
    ("ΟΔΟΣ.example", "xn--" + "οδοσ".encode("punycode").decode() + ".example"),
    # An empty label or one over 63 letters is converted like any other
    ("bücher..example", "xn--bcher-kva..example"),
    (".ö", ".xn--nda"),
    ("ö.", "xn--nda."),
    ("ü" * 70 + ".example", "xn--" + ("ü" * 70).encode("punycode").decode() + ".example"),
    # Full-width letters are the plain ones
    ("ｂücher.example", "xn--bcher-kva.example"),
    ("例え.テスト", "xn--r8jz45g.xn--zckzah"),
    ("пример.example", "xn--e1afmkfd.example"),
    # A label that is already ASCII is left alone, whatever it looks like
    ("xn--zz.bücher.1", "xn--zz.xn--bcher-kva.1"),
    # Not only letters, digits, dots and hyphens: left as written
    ("bü_cher.example", "bü_cher.example"),
    ("bü cher.example", "bü cher.example"),
]


@pytest.mark.parametrize("name,key", NAME_KEYS)
def test_name_key(name, key):
    from aprf_reader.report import name_key
    assert name_key(name) == key


def test_sharp_s_and_ss_are_two_streams(tmp_path):
    a = put(tmp_path / "a.json", rep(0, [{"classification": {"inbox": 100}}], dkim_domain="straße.example"))
    b = put(tmp_path / "b.json", rep(0, [{"classification": {"inbox": 900}}], dkim_domain="strasse.example"))
    c = put(tmp_path / "c.json", rep(1, dkim_domain="xn--strae-oqa.example"))
    loaded = load([a, b, c])
    assert len(loaded.reports) == 3 and not loaded.warnings
    assert [(s.domain_key, len(s.by_day)) for s in streams(loaded.reports)] == [
        ("strasse.example", 1), ("xn--strae-oqa.example", 2)]
    check([a, b, c])


@needs_node
def test_name_keys_the_same_on_the_page(tmp_path):
    paths = [put(tmp_path / f"{i:02}.json", rep(0, dkim_domain=name, source=f"P{i:02}"))
             for i, (name, _) in enumerate(NAME_KEYS)]
    assert [s["domain_key"] for s in json.loads(web("--json", paths))["streams"]] == [k for _, k in NAME_KEYS]
    same(paths)


@needs_node
def test_generated_names_group_the_same_on_the_page(tmp_path):
    """Labels drawn at random, with a fixed seed, from letters and digits of several scripts:
    both readers must give the same domain_key."""
    import random
    rnd = random.Random(20261116)
    pools = ["abcxyz019-", "äöüßéñçøå", "αβγσςΣΩ", "абвгдЖЯ", "日本語例え", "가나다", "ｱｲｳＡＢ１２", "\U00010400\U0001d7d8\U00020000", "אבגد"]
    names = []
    for _ in range(300):
        labels = ["".join(rnd.choice(rnd.choice(pools)) for _ in range(rnd.randrange(1, 9))) for _ in range(rnd.randrange(1, 4))]
        names.append(".".join(labels))
    p = put(tmp_path / "g.json", [rep(0, dkim_domain=n, source=f"P{i:03}") for i, n in enumerate(names)])
    same([p])
