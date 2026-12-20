"""
Skip reasons, as the codes the usage note sends.

The page shows a person why a file was not read, in a sentence that names the
file and can quote the parse error. Neither can leave the browser, so the
note sends a code from a closed set instead. A code still has to say the one
thing worth knowing: whether the reader correctly declined a file (a nested
zip, an encrypted member, something over the size cap) or could not parse a
report it should have read. The second is how a bug in the reader shows up in
the log at all.

The mapping is by phrase, so it breaks quietly if a reason is reworded. The
guard below reads the reason literals straight out of aprf.js and fails if any
of them no longer classifies, which is the failure that would otherwise be
invisible until the log had been lying for a month.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

WEB = Path(__file__).resolve().parent.parent / "web"
APRF_JS = WEB / "src" / "aprf.js"

_DRIVER = (
    'let s = "";'
    'process.stdin.on("data", (d) => { s += d; })'
    '.on("end", () => {'
    '  const A = require(process.env.APRF_JS);'
    '  console.log(JSON.stringify(JSON.parse(s).map((r) => A.skipCode(r))));'
    "});"
)


def codes(reasons):
    """skipCode() for each reason, as the page itself would compute it."""
    out = subprocess.run(
        ["node", "-e", _DRIVER],
        input=json.dumps(reasons),
        capture_output=True,
        text=True,
        env={"APRF_JS": str(APRF_JS), "PATH": "/usr/bin:/bin:/usr/local/bin"},
        timeout=60,
    )
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


KNOWN = [
    ("a zip inside a zip is not read; unzip it first", "nested_archive"),
    ("encrypted in the zip", "encrypted"),
    ("larger than 10 MB", "too_large"),
    ("could not be unpacked from the zip", "unpack_failed"),
    ("3 messages with no report attached", "no_report_attached"),
    ("1 message with no report attached", "no_report_attached"),
    ("more than 2,000 report files in one zip", "zip_too_many"),
]


@pytest.mark.parametrize("reason,code", KNOWN)
def test_a_known_refusal_gets_its_own_code(reason, code):
    assert codes([reason]) == [code]


@pytest.mark.parametrize("reason", [
    "bad entry",
    "line 4: unexpected token </xml>",
    "not a report",
    "",
])
def test_anything_else_is_parse_failed(reason):
    """A parse failure, which is the code that may mean the reader is at fault."""
    assert codes([reason]) == ["parse_failed"]


def test_a_non_string_reason_does_not_throw():
    assert codes([None, 7]) == ["parse_failed", "parse_failed"]


def test_every_reason_literal_in_aprf_js_still_classifies():
    """The guard: a reworded reason must not silently become 'parse_failed'."""
    source = APRF_JS.read_text()
    literals = re.findall(r"skip: \[(?:label|name), '([^']+)'\]", source)
    assert literals, "no skip reason literals found; has the shape changed?"
    found = dict(zip(literals, codes(literals)))
    unclassified = [r for r, c in found.items() if c == "parse_failed"]
    assert not unclassified, (
        "these reasons in aprf.js no longer match a skip code, so the usage "
        "note will report them as parse failures: %r" % unclassified
    )


# Refusals that are not parse failures: a saved email with no report, an attachment over the
# size cap (its reason starts with the label), a broken archive, mail nested too deep, a file
# format the reader does not open, and a zip with no report files
NOT_PARSE_FAILURES = [
    ("no report attachment, which section 8 calls for", "no_report_attached"),
    ("sample.eml (r.json) is larger than 10 MB", "too_large"),
    ("mailbox message 4 (application/json) is larger than 10 MB", "too_large"),
    ("not a readable gzip file", "unpack_failed"),
    ("not a readable zip file", "unpack_failed"),
    ("parts nested more than 20 deep; a report email needs two or three", "too_deep"),
    ("an Outlook .msg file or another Microsoft compound file, which this reader does not open; "
     "save the message as .eml, or save the report attachment", "unsupported_format"),
    ("no report files in the zip", "no_report_attached"),
    ("larger than 256 MB unpacked, more than the page reads from a zip; unzip it, or the command line reads it", "too_large"),
]


@pytest.mark.parametrize("reason,code", NOT_PARSE_FAILURES)
def test_a_refusal_that_is_not_a_parse_failure_is_not_counted_as_one(reason, code):
    assert codes([reason]) == [code]


def test_every_constant_reason_in_aprf_js_is_classified_unless_it_is_about_the_report():
    """Reasons kept in constants are guarded too. Only JSON and report-format failures, which
    name a draft section or the JSON, may fall through to parse_failed."""
    source = APRF_JS.read_text()
    constants = re.findall(r"const [A-Z_]+ = '([^'+]+)'(?: \+\s*'([^']+)')?;", source)
    # A text that names a draft section is about the report, or is a warning, not a refusal
    reasons = [a + b for a, b in constants
               if re.search(r"zip|gzip|nested|deep|larger|Outlook|attach|message", a + b) and "section" not in a + b]
    assert reasons, "no reason constants found; has the shape changed?"
    found = dict(zip(reasons, codes(reasons)))
    allowed = {r for r in found if r == "JSON nested too deeply"}
    unclassified = [r for r, c in found.items() if c == "parse_failed" and r not in allowed]
    assert not unclassified, unclassified
