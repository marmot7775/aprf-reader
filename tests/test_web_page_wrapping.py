"""Report text on the page may be one long word with no space or hyphen (a provider name, a
count name). It has to break inside its card, or the whole page scrolls sideways on a phone.
This holds the style rules in place; the widths were measured in Chromium at 320 and 1280 px."""

import re
from pathlib import Path

import pytest

PAGE = (Path(__file__).resolve().parent.parent / "web/ui/page.html").read_text(encoding="utf-8")


def rule(selector: str) -> str:
    found = re.findall(r"(?m)^" + re.escape(selector) + r" \{([^}]*)\}", PAGE)
    assert len(found) == 1, f"expected one rule for {selector}, found {len(found)}"
    return found[0]


# Each of these takes text straight from a report
@pytest.mark.parametrize("selector", [".stream-head h3", ".stream-head .meta", ".chart .name"])
def test_report_text_breaks_inside_its_box(selector):
    assert "overflow-wrap: anywhere" in rule(selector)


def test_a_flex_item_holding_report_text_may_shrink():
    # A flex item is as wide as its longest word unless min-width says otherwise
    assert "min-width: 0" in rule(".stream-head .meta span")
