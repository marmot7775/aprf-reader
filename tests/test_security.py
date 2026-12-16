"""Files from strangers: limits that keep a crafted report or email from crashing or misleading
either reader. Each case runs through the command line and, where node is installed, the page."""

import json
import shutil
import subprocess
import sys

import pytest

from aprf_reader import load as load_mod
from aprf_reader.load import MAX_MIME_DEPTH, TOO_DEEP_MAIL, load
from aprf_reader.render import to_markdown

from test_web_parity import ROOT, report, same

NODE = shutil.which("node")
web_too = pytest.mark.skipif(NODE is None, reason="node is not installed")


def nested(depth: int, kind: str = "multipart") -> bytes:
    """An email whose report attachment sits depth parts down."""
    leaf = ('Content-Type: application/json\r\nContent-Disposition: attachment; filename="r.json"\r\n\r\n'
            + json.dumps([report(0)]) + "\r\n")
    if kind == "rfc822":
        body = leaf
        for _ in range(depth):
            body = "Content-Type: message/rfc822\r\n\r\nSubject: inner\r\n" + body
        return ("From: a@example.net\r\nSubject: APRF: test\r\n" + body).encode()
    head = ["From: a@example.net\r\nSubject: APRF: test\r\nMIME-Version: 1.0\r\n"]
    for i in range(depth):
        head.append(f'Content-Type: multipart/mixed; boundary="b{i}"\r\n\r\n--b{i}\r\n')
    tail = "".join(f"--b{i}--\r\n" for i in reversed(range(depth)))
    return ("".join(head) + leaf + tail).encode()


def test_an_email_at_the_depth_limit_is_read(tmp_path):
    p = tmp_path / "ok.eml"
    p.write_bytes(nested(MAX_MIME_DEPTH))
    loaded = load([p])
    assert len(loaded.reports) == 1 and loaded.skipped == []


@pytest.mark.parametrize("depth", [MAX_MIME_DEPTH + 1, 400, 3000])
@pytest.mark.parametrize("kind", ["multipart", "rfc822"])
def test_an_email_nested_too_deeply_is_skipped_not_a_crash(tmp_path, depth, kind):
    # 3000 is past Python's own recursion limit inside the email parser
    p = tmp_path / "deep.eml"
    p.write_bytes(nested(depth, kind))
    loaded = load([p])
    assert loaded.reports == []
    assert loaded.skipped == [(str(p), TOO_DEEP_MAIL)]


def test_one_deep_message_does_not_end_a_mailbox(tmp_path):
    box = tmp_path / "box.mbox"
    sep = b"From a@example.net Mon Jan  1 00:00:00 2026\n"
    box.write_bytes(sep + nested(3000) + b"\n" + sep + nested(2))
    loaded = load([box])
    assert len(loaded.reports) == 1
    assert (f"{box} message 1", TOO_DEEP_MAIL) in loaded.skipped


def test_a_deep_paste_is_skipped(tmp_path):
    loaded = load([], pasted=nested(3000))
    assert loaded.skipped == [("pasted.eml", TOO_DEEP_MAIL)]


@web_too
@pytest.mark.parametrize("depth", [MAX_MIME_DEPTH, MAX_MIME_DEPTH + 1, 400])
def test_the_page_draws_the_depth_line_where_the_command_line_does(tmp_path, depth):
    p = tmp_path / f"d{depth}.eml"
    p.write_bytes(nested(depth))
    same([p])


def control_report(tmp_path):
    r = report(0)
    r["header"]["source"] = "Evil\x1b]0;title\x07\x1b[2J\x9bX"
    p = tmp_path / "esc.json"
    p.write_text(json.dumps([r]))
    return p


def test_markdown_writes_control_characters_as_escapes(tmp_path):
    md = to_markdown(load([control_report(tmp_path)]))
    assert "\x1b" not in md and "\x07" not in md and "\x9b" not in md
    assert "Evil\\x1b]0;title\\x07\\x1b[2J\\x9bX" in md


@web_too
def test_the_page_markdown_escapes_control_characters_the_same_way(tmp_path):
    same([control_report(tmp_path)])


def test_piped_output_carries_no_escape_sequence(tmp_path):
    # Not a terminal, so the command line prints Markdown
    out = subprocess.run([sys.executable, "-m", "aprf_reader.cli", str(control_report(tmp_path))],
                         capture_output=True, cwd=ROOT, env={"PYTHONPATH": str(ROOT / "src")}).stdout
    assert b"\x1b" not in out and b"Evil\\x1b" in out


def test_a_file_is_read_no_further_than_one_byte_past_the_limit(tmp_path, monkeypatch):
    monkeypatch.setattr(load_mod, "MAX_BYTES", 10)
    p = tmp_path / "big.json"
    p.write_bytes(b"x" * 1000)
    assert load_mod._read(p) == b"x" * 11
    assert load([p]).skipped == [(str(p), "larger than 10 MB")]


def test_stdin_is_read_no_further_than_one_byte_past_the_limit():
    big = b"[" + b" " * (load_mod.MAX_BYTES + 100) + b"]"
    r = subprocess.run([sys.executable, "-m", "aprf_reader.cli", "-"], input=big, capture_output=True,
                       cwd=ROOT, env={"PYTHONPATH": str(ROOT / "src")})
    assert b"skipped pasted.json: larger than 10 MB" in r.stderr


@web_too
def test_the_host_sends_the_security_headers(tmp_path):
    subprocess.run([NODE, str(ROOT / "web/build.js")], check=True, capture_output=True)
    headers = (ROOT / "web/dist/_headers").read_text()
    for want in ("frame-ancestors 'none'", "X-Content-Type-Options: nosniff", "Strict-Transport-Security: max-age="):
        assert want in headers
