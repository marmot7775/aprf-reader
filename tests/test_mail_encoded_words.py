"""A subject or attachment name sent as an RFC 2047 encoded word is checked against
section 8 after decoding, by the command line and by the page alike."""

import json
import shutil
from email.message import EmailMessage

import pytest

from aprf_reader.load import load
from test_web_parity import same

NODE = shutil.which("node")
DAY = 86400


def rep(source: str = "Prov", domain: str = "example.com") -> dict:
    start = 1790812800  # 2026-10-01
    return {"header": {"version": 1, "source": source, "dkim_domain": domain, "dkim_selector": "s1",
                       "report_start": start, "report_end": start + DAY - 1, "sdi_used": "N/A"},
            "body": [{"classification": {"inbox": 100}}]}


def mail(report: dict, base: str) -> EmailMessage:
    msg = EmailMessage()
    msg["From"] = "aprf-noreply@example.net"
    msg["Subject"] = "APRF: " + base
    msg.set_content("Report attached.")
    msg.add_attachment(json.dumps(report).encode(), maintype="application", subtype="json", filename=base + ".json")
    msg.set_type("multipart/report")
    return msg


def section_8(tmp_path, raw: bytes) -> list[str]:
    p = tmp_path / "a.eml"
    p.write_bytes(raw)
    if NODE:
        same([p])
    loaded = load([p])
    assert len(loaded.reports) == 1
    return [w for w, _, _ in loaded.warnings if "section 8" in w]


@pytest.mark.parametrize("source,domain,base", [
    ("Müller Mail", "example.com", "20261001_example.com_s1_MüllerMail"),
    ("Prov", "bücher.example", "20261001_bücher.example_s1_Prov"),
])
def test_non_ascii_name_and_subject_follow_section_8(tmp_path, source, domain, base):
    raw = mail(rep(source, domain), base).as_bytes()
    assert b"=?utf-8?" in raw  # the subject went out as an encoded word
    assert section_8(tmp_path, raw) == []


def test_ascii_name_sent_as_a_base64_word_follows_section_8(tmp_path):
    raw = mail(rep(), "20261001_example.com_s1_Prov").as_bytes()
    plain = b'filename="20261001_example.com_s1_Prov.json"'
    assert plain in raw
    raw = raw.replace(plain, b'filename="=?utf-8?B?MjAyNjEwMDFfZXhhbXBsZS5jb21fczFfUHJvdi5qc29u?="')
    assert section_8(tmp_path, raw) == []


def test_subject_split_into_two_words_and_latin_1(tmp_path):
    raw = mail(rep("Müller Mail"), "x").as_bytes()
    raw = raw.replace(b"Subject: APRF: x", b"Subject: APRF: =?iso-8859-1?Q?20261001=5Fexample.com=5Fs1=5FM=FCller?=\n =?US-ASCII?q?Mail?=")
    assert b"=?iso-8859-1?" in raw
    assert [w.split(":")[0] for w in section_8(tmp_path, raw)] == ["attachment name does not follow section 8"]


def test_a_wrong_encoded_subject_still_warns_with_the_decoded_text(tmp_path):
    p = tmp_path / "a.eml"
    p.write_bytes(mail(rep("Müller Mail"), "20261002_example.com_s1_MüllerMail").as_bytes())
    if NODE:
        same([p])
    details = [d for w, d, _ in load([p]).warnings if w.startswith("subject does not follow")]
    assert details == ["APRF: 20261002_example.com_s1_MüllerMail; expected APRF: 20261001_example.com_s1_MüllerMail"]


def test_subject_sent_as_raw_utf_8_bytes_is_read_the_same(tmp_path):
    raw = mail(rep("Müller Mail"), "x").as_bytes()
    raw = raw.replace(b"Subject: APRF: x", "Subject: APRF: 20261001_example.com_s1_MüllerMail".encode())
    assert [w.split(":")[0] for w in section_8(tmp_path, raw)] == ["attachment name does not follow section 8"]


@pytest.mark.parametrize("subject", [
    b"=?utf-8?q?APRF=3A_20261001=5Fexample=2Ecom=5Fs1=5FProv?=",
    b"APRF: =?utf-8?b?MjAyNjEwMDFfZXhhbXBsZS5jb21fczFfUHJvdg==?=",
    b"APRF: =?UTF-8?Q?20261001=5Fexample.com?= =?UTF-8?Q?=5Fs1=5FProv?=",
    # Not an encoded word: left as it is, and a mismatch
    b"APRF: =?utf-8?x?abc?=",
    b"APRF: =?utf-8?q?unfinished",
])
def test_encoded_subjects_read_the_same(tmp_path, subject):
    raw = mail(rep(), "20261001_example.com_s1_Prov").as_bytes()
    raw = raw.replace(b"Subject: APRF: 20261001_example.com_s1_Prov", b"Subject: " + subject)
    expected = [] if b"?x?" not in subject and b"unfinished" not in subject else ["subject does not follow section 8"]
    assert [w.split(":")[0] for w in section_8(tmp_path, raw)] == expected


def test_name_sent_as_raw_utf_8_bytes_is_read_the_same(tmp_path):
    raw = mail(rep("Müller Mail"), "x").as_bytes()
    assert b'filename="x.json"' in raw
    raw = raw.replace(b'filename="x.json"', 'filename="20261001_example.com_s1_MüllerMail.json"'.encode())
    assert [w.split(":")[0] for w in section_8(tmp_path, raw)] == ["subject does not follow section 8"]
