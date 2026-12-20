"""Options that do nothing in the combination given are refused, not ignored."""

import json

import pytest

from aprf_reader.cli import main
from test_summary_counts import rep


@pytest.fixture
def report(tmp_path):
    p = tmp_path / "r.json"
    p.write_text(json.dumps([rep(0, [{"classification": {"inbox": 100}}])]))
    return p


@pytest.mark.parametrize("args", [["--since", "2026-10-08"], ["--folder", "APRF"], ["--all-mail"], ["--user", "you@example.com"]])
def test_imap_options_without_imap_are_refused(report, capsys, args):
    with pytest.raises(SystemExit) as e:
        main([str(report), *args])
    assert e.value.code == 2
    assert "--since, --folder, --all-mail and --user go with --imap" in capsys.readouterr().err


def test_markdown_with_md_prints_the_markdown_too(report, tmp_path, capsys):
    out = tmp_path / "out.md"
    assert main([str(report), "--md", str(out), "--markdown"]) == 0
    printed = capsys.readouterr().out
    assert printed.startswith("# APRF placement summary") and printed == out.read_text()
    # --md alone still prints nothing
    assert main([str(report), "--md", str(out)]) == 0
    assert capsys.readouterr().out == ""
