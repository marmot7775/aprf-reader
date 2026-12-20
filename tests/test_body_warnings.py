"""Warnings for a report body the draft rules out, or that contradicts its own header:
the same segment twice (section 5.3), a segment with an empty part (section 4.3.1), and
sdi_used that disagrees with the body (sections 5.2.1 and 5.3). Each case runs the page's
reader too and requires the same output."""

from aprf_reader.render import to_markdown
from aprf_reader.summary import to_dict
from test_summary_counts import read, rep

DUPLICATE = "the same segment appears more than once in one report (section 5.3); their counts were summed"
EMPTY_PART = "segment has an empty part, which section 4.3.1 says makes the SDI invalid; read as given"
SEGMENTS_NO_SDI = "segments in the body, though sdi_used says no SDI was used (sections 5.2.1 and 5.3); read as given"
FLAT_WITH_SDI = "sdi_used names an SDI, but the body is not split into segments (sections 5.2.1 and 5.3); read as given"


def warnings(tmp_path, reports) -> dict[str, str]:
    return {w["warning"]: w["detail"] for w in to_dict(read(tmp_path, reports))["warnings"]}


def with_sdi(day, body, sdi):
    r = rep(day, body)
    r["header"]["sdi_used"] = sdi
    return r


def test_two_flat_stanzas_in_one_report_are_a_warning(tmp_path):
    one = {"classification": {"inbox": 1000, "unwanted": 100}}
    w = warnings(tmp_path, [rep(0, [one, one])])
    assert w[DUPLICATE] == "all mail"
    # Both rows still show, as the report gives them
    assert to_markdown(read(tmp_path, [rep(0, [one, one])])).count("| 2026-10-01 | all mail |") == 2


def test_the_same_named_segment_twice_is_a_warning(tmp_path):
    seg = lambda path: {"segment": path, "classification": {"inbox": 1000}}
    w = warnings(tmp_path, [with_sdi(0, [seg(["A", "B"]), seg(["C"]), seg(["A", "B"])], "Signer-Info,^")])
    assert w[DUPLICATE] == "A / B"
    # A string segment and a one-item list are the same segment
    w = warnings(tmp_path, [with_sdi(0, [seg("A"), seg(["A"])], "Signer-Info,^")])
    assert w[DUPLICATE] == "A"
    # Different segments are not
    assert DUPLICATE not in warnings(tmp_path, [with_sdi(0, [seg(["A"]), seg(["B"])], "Signer-Info,^")])


def test_a_segment_with_an_empty_part_is_a_warning(tmp_path):
    body = [{"segment": ["A", "", "C"], "classification": {"inbox": 1000}}, {"segment": ["B"], "classification": {"inbox": 10}}]
    w = warnings(tmp_path, [with_sdi(0, body, "Signer-Info,^")])
    assert w[EMPTY_PART] == "body[0]"


def test_segments_under_no_sdi_are_a_warning(tmp_path):
    body = [{"segment": ["A"], "classification": {"inbox": 1000}}, {"segment": ["B"], "classification": {"inbox": 500}}]
    for sdi in ("N/A", "N/F"):
        assert SEGMENTS_NO_SDI in warnings(tmp_path, [with_sdi(0, body, sdi)]), sdi
    assert SEGMENTS_NO_SDI not in warnings(tmp_path, [with_sdi(0, body, "Signer-Info,^")])


def test_a_flat_body_under_a_named_sdi_is_a_warning(tmp_path):
    w = warnings(tmp_path, [with_sdi(0, [{"classification": {"inbox": 1000}}], "Signer-Info,^")])
    assert FLAT_WITH_SDI in w
    # A flat body under N/A, or Comcast's beta value, is what section 5.3 describes
    assert FLAT_WITH_SDI not in warnings(tmp_path, [with_sdi(0, [{"classification": {"inbox": 1000}}], " - N/A - Beta - Not in use")])
    assert SEGMENTS_NO_SDI not in warnings(tmp_path, [with_sdi(0, [{"classification": {"inbox": 1000}}], "N/A")])
    # A body with no segments says nothing either way
    assert FLAT_WITH_SDI not in warnings(tmp_path, [with_sdi(0, [], "Signer-Info,^")])
