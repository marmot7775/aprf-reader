"""Files that hold reports, or look as if they might: a mailbox export inside a zip (Google
Takeout, Apple Mail), a zip with no report files, and an Outlook .msg file. Each case runs
the page's reader too and requires the same output, as test_web_parity.py does."""

import json
import mailbox
import zipfile

from aprf_reader.cli import main
from aprf_reader.load import load
from test_web_parity import email, report, same

raw = lambda day, **kw: json.dumps(report(day, **kw)).encode()


def mbox_bytes(tmp_path, days, junk=False) -> bytes:
    path = tmp_path / "box.tmp"
    path.unlink(missing_ok=True)
    box = mailbox.mbox(path)
    for day in days:
        box.add(email(raw(day), "json", f"{day}.json"))
    if junk:
        msg = email(b"hello", "pdf", "invoice.pdf")
        box.add(msg)
    box.close()
    return path.read_bytes()


def test_a_google_takeout_zip_is_read(tmp_path):
    z = tmp_path / "takeout-20261218T000000Z-001.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("Takeout/Mail/APRF.mbox", mbox_bytes(tmp_path, [0, 1, 2], junk=True), compress_type=zipfile.ZIP_DEFLATED)
    same([z])
    loaded = load([z])
    assert sorted(r.day.day for r in loaded.reports) == [1, 2, 3]
    assert loaded.skipped == [(f"{z}/Takeout/Mail/APRF.mbox", "1 message with no report attached")]
    assert loaded.warnings and loaded.warnings[0][2] == f"{z}/Takeout/Mail/APRF.mbox message 1 (0.json)"


def test_a_zipped_apple_mail_export_is_read(tmp_path):
    # Compress on an exported APRF.mbox folder: a file named just mbox, beside Apple's own files
    z = tmp_path / "applemail.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("APRF.mbox/mbox", mbox_bytes(tmp_path, [4]))
        f.writestr("APRF.mbox/Info.plist", b"<plist/>")
        f.writestr("APRF.mbox/table_of_contents", b"\x00\x01")
    same([z])
    loaded = load([z])
    assert [r.day.day for r in loaded.reports] == [5] and loaded.skipped == []
    assert main([str(z), "--json"]) == 0


def test_a_zip_with_no_report_files_says_so(tmp_path, capsys):
    z = tmp_path / "photos.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("a.jpg", b"\xff\xd8")
    same([z])
    assert load([z]).skipped == [(str(z), "no report files in the zip")]
    assert main([str(z)]) == 1
    assert "no report files in the zip" in capsys.readouterr().err


def test_a_zip_inside_a_zip_is_still_not_read(tmp_path):
    z = tmp_path / "outer.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("inner.zip", b"PK nested")
    same([z])
    assert load([z]).skipped == [(f"{z}/inner.zip", "a zip inside a zip is not read; unzip it first")]


OLE = bytes.fromhex("d0cf11e0a1b11ae1") + b"\x00" * 504
MSG_REASON = ("an Outlook .msg file or another Microsoft compound file, which this reader does not open; "
              "save the message as .eml, or save the report attachment")


def test_an_outlook_msg_file_is_named_for_what_it_is(tmp_path):
    p = tmp_path / "APRF 20261001_example.com_s1_ComcastXfinity.msg"
    p.write_bytes(OLE)
    same([p])
    loaded = load([p])
    assert loaded.skipped == [(str(p), MSG_REASON)]
    assert "section 5" not in loaded.skipped[0][1]
    # The same bytes under another name, and inside a zip
    q = tmp_path / "report.json"
    q.write_bytes(OLE)
    z = tmp_path / "r.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("r.json", OLE)
    same([q, z])
    assert [r for _, r in load([q, z]).skipped] == [MSG_REASON, MSG_REASON]
