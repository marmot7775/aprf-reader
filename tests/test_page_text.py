"""What the page, README and the built page's description say about APRF and about the
reader's own rules, and the page's inputs on a phone."""

import re
from pathlib import Path

ROOT = Path(__file__).parent.parent
PAGE = (ROOT / "web/ui/page.html").read_text()
README = (ROOT / "README.md").read_text()
BUILD = (ROOT / "web/build.js").read_text()


def test_aprf_is_called_an_internet_draft_not_a_standard():
    # Proposed Standard and Draft Standard are RFC maturity levels (RFC 2026); APRF is a draft
    for text in (PAGE, README, BUILD):
        assert not re.search(r"(proposed|draft) standard", text, re.IGNORECASE)
    assert "Internet-Draft" in README and "Internet-Draft" in PAGE


def test_inputs_are_at_least_16px_so_ios_does_not_zoom_on_focus():
    for rule in (".paste textarea", ".setup input"):
        sizes = [m for m in re.findall(re.escape(rule) + r" \{([^}]*)\}", PAGE) if "font-size" in m]
        assert sizes and all("font-size: max(16px, var(--font-sm))" in css for css in sizes), rule
    # Zoom stays allowed for people who need it
    assert "maximum-scale" not in PAGE and "user-scalable" not in PAGE


def test_the_least_move_is_described_as_the_reader_works_it_out():
    # One step is rounding whatever the step; the 200 cap stays only beside a range
    for text in (README, PAGE):
        flat = " ".join(text.split())
        assert "or by 200, whichever is smaller" not in flat
        assert "two of its steps" in flat
