"""What the command line prints and writes: which output goes where, and what happens when
standard output cannot hold the text."""

import io
import json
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
