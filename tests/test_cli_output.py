"""What the command line prints and writes: which output goes where, and what happens when
standard output cannot hold the text."""

import io
import json
import os
import sys
from pathlib import Path

import pytest

from aprf_reader.cli import main

DAY = 86400


def rep(day: int, body=None, **header) -> dict:
    start = 1790812800 + day * DAY  # 2026-10-01
    h = {"version": 1, "source": "P", "dkim_domain": "example.com", "dkim_selector": "s1",
         "report_start": start, "report_end": start + DAY - 1, "sdi_used": "N/A", **header}
    return {"header": h, "body": [{"classification": {"inbox": 1000}}] if body is None else body}


def put(path: Path, obj) -> Path:
    path.write_text(json.dumps(obj), encoding="utf-8")
    return path


# ---- --json prints JSON and --md PATH writes Markdown, together or apart ----

def test_json_with_md_prints_json_and_writes_markdown(tmp_path, capsys):
    p = put(tmp_path / "r.json", rep(0))
    out = tmp_path / "out.md"
    assert main([str(p), "--json", "--md", str(out)]) == 0
    assert json.loads(capsys.readouterr().out)["reports"] == 1
    assert out.read_text(encoding="utf-8").startswith("# APRF placement summary")


def test_md_alone_prints_nothing(tmp_path, capsys):
    p = put(tmp_path / "r.json", rep(0))
    assert main([str(p), "--md", str(tmp_path / "out.md")]) == 0
    assert capsys.readouterr().out == ""
    assert (tmp_path / "out.md").read_text(encoding="utf-8").startswith("# APRF placement summary")


def test_json_with_markdown_is_refused(tmp_path, capsys):
    p = put(tmp_path / "r.json", rep(0))
    with pytest.raises(SystemExit) as e:
        main([str(p), "--json", "--markdown"])
    assert e.value.code == 2 and "--json and --markdown both print the summary" in capsys.readouterr().err


# ---- standard output that is not UTF-8 ----

class Stream(io.TextIOWrapper):
    """Standard output with an encoding of its own, as a terminal or as a pipe."""
    tty = False

    def isatty(self):
        return self.tty


def run(monkeypatch, args: list[str], encoding: str, tty: bool = False) -> tuple[int, str]:
    raw = io.BytesIO()
    out = Stream(raw, encoding=encoding, errors="strict", newline="\n")
    out.tty = tty
    monkeypatch.setattr(sys, "stdout", out)
    monkeypatch.setenv("NO_COLOR", "1")
    code = main(args)
    out.flush()
    return code, raw.getvalue().decode(encoding)


@pytest.mark.parametrize("encoding", ["latin-1", "ascii", "cp1252", "utf-8"])
def test_piped_output_in_another_encoding_is_written_with_escapes(tmp_path, monkeypatch, encoding):
    p = put(tmp_path / "cjk.json", rep(0, [{"segment": ["東京"], "classification": {"inbox": 1}}],
                                       source="メール会社", dkim_domain="bücher.example", sdi_used="Hdr,^"))
    code, text = run(monkeypatch, [str(p)], encoding)
    assert code == 0 and text.startswith("# APRF placement summary")
    assert ("メール会社" if encoding == "utf-8" else "\\u30e1\\u30fc\\u30eb\\u4f1a\\u793e") in text
    # What the stream can hold is written as it is
    assert ("bücher.example" if encoding != "ascii" else "b\\xfccher.example") in text


@pytest.mark.parametrize("encoding", ["ascii", "latin-1"])
def test_terminal_view_draws_in_ascii_when_the_terminal_cannot_show_its_marks(tmp_path, monkeypatch, encoding):
    days = [rep(i, [{"classification": {"inbox": 100 * (i + 1), "unwanted": 0}}]) for i in range(8)]
    p, q = put(tmp_path / "a.json", days), put(tmp_path / "b.json", rep(0, dkim_selector="s2"))
    code, text = run(monkeypatch, [str(p), str(q)], encoding, tty=True)
    assert code == 0 and text.isascii() and "\\" not in text
    assert "P - Oct 1 to Oct 8, 2026 - 8 reports" in text
    assert "_.:-=+*#" in text and "  ok No big day-to-day moves" in text
    assert "  - One report day so far, so nothing to compare." in text


def test_terminal_view_keeps_its_marks_in_utf_8(tmp_path, monkeypatch):
    days = [rep(i, [{"classification": {"inbox": 100 * (i + 1), "unwanted": 0}}]) for i in range(8)]
    p = put(tmp_path / "a.json", days)
    code, text = run(monkeypatch, [str(p)], "utf-8", tty=True)
    assert code == 0 and "▁▂▃▄▅▆▇█" in text and "✓" in text and " · " in text


def test_lone_surrogate_in_a_file_name_is_still_written_as_an_escape(tmp_path, monkeypatch):
    # A name the file system gave back with a byte that is not UTF-8 reads as a lone surrogate
    p = Path(os.fsdecode(os.fsencode(tmp_path) + b"/a\x80.json"))
    try:
        put(p, rep(0, sdi_used="bad"))
    except OSError:
        pytest.skip("this file system does not take such a name")
    code, text = run(monkeypatch, [str(p)], "utf-8")
    assert code == 0 and "a\\udc80.json" in text
