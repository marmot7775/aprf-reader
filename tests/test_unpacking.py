"""Gzip files, zip members and mailbox exports: the command line and the page read
the same ones and give the same reason for the ones they skip."""

import gzip
import json
import shutil
import zipfile
from pathlib import Path

import pytest

from aprf_reader.load import load
from test_web_parity import email, report, same

NODE = shutil.which("node")
BAD_GZIP = "not a readable gzip file"

RAW = json.dumps(report(0)).encode()


def read(paths: list[Path]):
    if NODE:
        same(paths)
    return load(paths)


def put(tmp_path: Path, name: str, data: bytes) -> Path:
    (tmp_path / name).write_bytes(data)
    return tmp_path / name


# ---- gzip ----

@pytest.mark.parametrize("name,data", [
    ("members.json.gz", gzip.compress(RAW[:150]) + gzip.compress(RAW[150:])),
    ("padded.json.gz", gzip.compress(RAW) + bytes(8)),
    ("members_padded.json.gz", gzip.compress(RAW[:150]) + bytes(3) + gzip.compress(RAW[150:]) + bytes(5)),
    ("stored.json.gz", gzip.compress(RAW, compresslevel=0)),
    ("named.json.gz", b"\x1f\x8b\x08\x1c" + bytes(6) + b"\x02\x00xy" + b"r.json\x00" + b"a comment\x00" + gzip.compress(RAW)[10:]),
    ("big.json.gz", gzip.compress(b"[" + b",".join([RAW] * 400) + b"]")),
])
def test_gzip_files_both_read(tmp_path, name, data):
    loaded = read([put(tmp_path, name, data)])
    assert len(loaded.reports) == 1 and loaded.skipped == []


@pytest.mark.parametrize("name,data", [
    ("cut.json.gz", gzip.compress(RAW)[:-6]),
    ("cut_short.json.gz", gzip.compress(RAW)[:40]),
    ("junk.json.gz", gzip.compress(RAW) + b"junk"),
    ("crc.json.gz", gzip.compress(RAW)[:-8] + b"\x00\x00\x00\x00" + gzip.compress(RAW)[-4:]),
    ("header.json.gz", b"\x1f\x8b\x08"),
    ("method.json.gz", b"\x1f\x8b\x07" + gzip.compress(RAW)[3:]),
])
def test_damaged_gzip_gets_the_readers_own_reason(tmp_path, name, data):
    p = put(tmp_path, name, data)
    loaded = read([p])
    assert loaded.reports == [] and loaded.skipped == [(str(p), BAD_GZIP)]


def test_damaged_gzip_in_an_email_and_a_mailbox(tmp_path):
    import mailbox
    bad = gzip.compress(RAW) + b"junk"
    eml = put(tmp_path, "a.eml", email(bad, "gzip", "r.json.gz").as_bytes())
    box = mailbox.mbox(tmp_path / "b.mbox")
    box.add(email(bad, "gzip", "r.json.gz"))
    box.add(email(gzip.compress(RAW[:150]) + gzip.compress(RAW[150:]), "gzip", "ok.json.gz"))
    box.close()
    loaded = read([eml, tmp_path / "b.mbox"])
    assert len(loaded.reports) == 1
    assert [r for _, r in loaded.skipped] == [BAD_GZIP, BAD_GZIP]


def test_gzip_over_the_size_limit_is_refused_by_both(tmp_path):
    p = put(tmp_path, "bomb.json.gz", gzip.compress(b" " * (6 * 1024 * 1024)) * 2)
    loaded = read([p])
    assert loaded.skipped == [(str(p), "larger than 10 MB unpacked")]


def test_generated_gzip_files_read_the_same(tmp_path):
    """Reports packed at every level and strategy, then cut short, padded or with one byte
    changed, with a fixed seed: each file is read by both readers or refused by both."""
    import random
    import zlib
    rnd = random.Random(20261116)
    paths, good = [], 0
    for i in range(120):
        raw = json.dumps([report(i, inbox=rnd.randrange(10**6))] * rnd.choice([1, 1, 3, 40])).encode()
        c = zlib.compressobj(rnd.randrange(10), zlib.DEFLATED, 31, 9, rnd.choice([zlib.Z_DEFAULT_STRATEGY, zlib.Z_FIXED, zlib.Z_HUFFMAN_ONLY, zlib.Z_RLE]))
        data = bytearray(c.compress(raw) + c.flush())
        kind = rnd.randrange(6)
        if kind == 1:
            data[rnd.randrange(len(data))] ^= 1 << rnd.randrange(8)
        elif kind == 2:
            del data[rnd.randrange(len(data)):]
        elif kind == 3:
            data += bytes(rnd.randrange(1, 9)) + rnd.choice([b"", b"x", gzip.compress(b" ")])
        elif kind == 4:
            cut = rnd.randrange(1, len(raw))
            data = bytearray(gzip.compress(raw[:cut], rnd.randrange(10)) + gzip.compress(raw[cut:]))
        paths.append(put(tmp_path, f"g{i:03}.json.gz", bytes(data)))
    loaded = read(paths)
    reasons = {r for _, r in loaded.skipped}
    assert len(loaded.reports) > 40 and BAD_GZIP in reasons


# ---- zip ----

ZIP_METHOD = "packed in the zip with a method this reader does not unpack, such as bzip2 or LZMA; zip it again the standard way"


def test_zip_members_packed_with_bzip2_or_lzma_are_skipped_by_both(tmp_path):
    z = tmp_path / "packed.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("a.json", RAW, compress_type=zipfile.ZIP_DEFLATED)
        f.writestr("b.json", json.dumps(report(1)).encode(), compress_type=zipfile.ZIP_BZIP2)
        f.writestr("c.json", json.dumps(report(2)).encode(), compress_type=zipfile.ZIP_LZMA)
        f.writestr("d.json", json.dumps(report(3)).encode(), compress_type=zipfile.ZIP_STORED)
    loaded = read([z])
    assert len(loaded.reports) == 2
    assert loaded.skipped == [(f"{z}/b.json", ZIP_METHOD), (f"{z}/c.json", ZIP_METHOD)]


# ---- mailbox ----

def test_mailbox_with_crlf_lines_and_a_bare_carriage_return(tmp_path):
    one = email(RAW, "json", "r.json").as_bytes().replace(b"\n", b"\r\n")
    two = email(json.dumps(report(1)).encode(), "json", "r2.json").as_bytes()
    # "\rFrom " is not the start of a line, so it does not open a message
    data = b"From a@example.net Thu Oct  1 00:00:00 2026\r\n" + one + b"\r\nnote\rFrom here on\r\n\r\n" \
        + b"From b@example.net Fri Oct  2 00:00:00 2026\n" + two + b"\n"
    loaded = read([put(tmp_path, "crlf.mbox", data)])
    assert len(loaded.reports) == 2 and loaded.skipped == []


NO_MESSAGES = "no messages found; a mailbox export starts each message with a From line"


@pytest.mark.parametrize("data", [b"this is not a mailbox\n", b"", RAW])
def test_a_mailbox_with_no_messages_gets_a_line(tmp_path, data):
    box = put(tmp_path, "x.mbox", data)
    good = put(tmp_path, "a.json", json.dumps(report(4)).encode())
    loaded = read([box, good])
    assert len(loaded.reports) == 1 and loaded.skipped == [(str(box), NO_MESSAGES)]
    assert read([box]).skipped == [(str(box), NO_MESSAGES)]


def test_one_saved_email_named_mbox_is_read_as_that_email(tmp_path):
    box = put(tmp_path, "saved.mbox", email(RAW, "json", "r.json").as_bytes())
    loaded = read([box])
    assert len(loaded.reports) == 1 and loaded.skipped == []
    assert loaded.warnings[0][2] == f"{box} (r.json)"


def test_one_saved_email_named_mbox_with_a_damaged_attachment_is_skipped_with_its_reason(tmp_path):
    box = put(tmp_path, "saved.mbox", email(gzip.compress(RAW)[:-6], "gzip", "r.json.gz").as_bytes())
    assert read([box]).skipped == [(str(box), BAD_GZIP)]
