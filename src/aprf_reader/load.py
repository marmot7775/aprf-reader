"""Find report files, open them, and drop duplicates."""

from __future__ import annotations

import gzip
import hashlib
import io
import mailbox
import re
import shutil
import tempfile
import zipfile
import zlib
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from email import policy
from email.message import Message
from email.parser import BytesParser
from pathlib import Path

from .report import Report, ReportError, name_order, parse_items

SUFFIXES = (".json", ".json.gz", ".eml", ".mbox", ".zip")
# A zip of a year of daily reports for a few selectors is a few thousand files
MAX_ZIP_ENTRIES = 20_000
# A daily report is a few KB; this stops a stray huge file or gzip bomb
MAX_BYTES = 10 * 1024 * 1024
# A report email nests two or three parts deep. An email nested deeper than this is refused
# rather than walked, as the page refuses it (aprf.js MAX_MIME_DEPTH), and the same reason is
# given when Python's own email parser runs out of stack on one nested deeper still
MAX_MIME_DEPTH = 20
TOO_DEEP_MAIL = f"parts nested more than {MAX_MIME_DEPTH} deep; a report email needs two or three"


@dataclass
class Loaded:
    reports: list[Report] = field(default_factory=list)
    skipped: list[tuple[str, str]] = field(default_factory=list)  # (where, reason)
    # (warning, detail, where): read, but departs from the draft or meets a case it leaves open
    warnings: list[tuple[str, str, str]] = field(default_factory=list)
    # Files whose report bytes were already read, often the same report as .json and .eml
    copies: int = 0
    # By where it was skipped: (source, domain, selector, day) of a report whose header was read
    # and whose body was refused (ReportError.about)
    refused: dict[str, tuple] = field(default_factory=dict)


@dataclass(frozen=True)
class Mail:
    """How a report arrived by email, for the section 8 checks."""
    name: str  # attachment file name as sent
    ctype: str  # attachment Content-Type
    gz: bool
    subject: str
    msg_ctype: str  # Content-Type of the message that carries it

DUPLICATE_DAY = ("the same day came twice from one provider; the later copy replaced the earlier one, "
                 "as section 8.2 says. Later means read later: arrival order in a mailbox, name order for files")


def _files(paths: Iterable[Path]) -> list[Path]:
    """Every file named or found in a folder, in one global name order (README: files are read
    in name order), however the paths were given. name_order compares as the web page does."""
    found = []
    for p in paths:
        if p.is_dir():
            found += (f for f in p.rglob("*") if f.is_file() and (f.name.lower().endswith(SUFFIXES) or _is_mbox(f)))
        else:
            found.append(p)
    return sorted(found, key=lambda f: name_order(str(f)))


def _read(path: Path) -> bytes:
    """A file's bytes, no more than one past the limit, so a huge file or a device named like a
    report is refused as too large without being read whole."""
    with path.open("rb") as f:
        return f.read(MAX_BYTES + 1)


def _is_mbox(path: Path) -> bool:
    # Apple Mail exports a folder "Name.mbox" holding a file named just "mbox"
    return path.name.lower() == "mbox" or path.name.lower().endswith(".mbox")


def _gunzip(data: bytes) -> bytes:
    try:
        with gzip.GzipFile(fileobj=io.BytesIO(data)) as g:
            out = g.read(MAX_BYTES + 1)
    # OSError covers gzip.BadGzipFile. The reason is the reader's own, as the page gives it
    except (OSError, EOFError, zlib.error):
        raise ReportError("not a readable gzip file") from None
    if len(out) > MAX_BYTES:
        raise ReportError("larger than 10 MB unpacked")
    return out


def _email(data: bytes) -> Message:
    """One raw email, parsed. The parser recurses once per nested part, so a message built to
    nest thousands deep would end the whole run with a RecursionError; it is refused instead."""
    try:
        return BytesParser(policy=policy.default).parsebytes(data)
    except RecursionError:
        raise ReportError(TOO_DEEP_MAIL) from None


def _leaves(m: Message, owner: Message, depth: int = 0) -> Iterator[tuple[Message, Message]]:
    """Each non-multipart part with the email it belongs to; an attached email owns its own parts."""
    if depth > MAX_MIME_DEPTH:
        raise ReportError(TOO_DEEP_MAIL)
    if m.get_content_type() == "message/rfc822":
        for inner in m.get_payload():
            yield from _leaves(inner, inner, depth + 1)
    elif m.is_multipart():
        for p in m.get_payload():
            yield from _leaves(p, owner, depth + 1)
    else:
        yield m, owner


def _attachments(msg: Message, label: str) -> Iterator[tuple[str, bytes, Mail]]:
    """Yield (label, report JSON bytes, how it arrived) for each report attached to one email."""
    for part, owner in _leaves(msg, msg):
        name = part.get_filename() or ""
        fname = name.lower()
        ctype = part.get_content_type()
        data = part.get_payload(decode=True) or b""
        where = f"{label} ({fname or ctype})"
        if len(data) > MAX_BYTES:
            raise ReportError(f"{where} is larger than 10 MB")
        mail = lambda gz: Mail(name, ctype, gz, " ".join(str(owner.get("subject", "")).split()), owner.get_content_type())
        if fname.endswith(".gz") or ctype in ("application/gzip", "application/x-gzip") or data[:2] == b"\x1f\x8b":
            yield where, _gunzip(data), mail(True)
        # By name or type, or an attachment of unhelpful type that is a JSON array or object
        elif fname.endswith(".json") or ctype == "application/json" or (
                part.get_content_disposition() == "attachment" and data.lstrip()[:1] in (b"[", b"{")):
            yield where, data, mail(False)


# Every Outlook .msg file is an OLE compound file, which starts with these eight bytes. Dragging a
# message out of Outlook for Windows gives one; it is not JSON, so the draft has nothing to do
# with why it is refused.
OLE = bytes.fromhex("d0cf11e0a1b11ae1")
OUTLOOK_MSG = ("an Outlook .msg file or another Microsoft compound file, which this reader does not open; "
               "save the message as .eml, or save the report attachment")


def _payloads(label: str, data: bytes) -> Iterator[tuple[str, bytes, Mail | None]]:
    """Yield (label, report JSON bytes, how it arrived) for each report in one file's bytes."""
    if len(data) > MAX_BYTES:
        raise ReportError("larger than 10 MB")
    if data[:8] == OLE:
        raise ReportError(OUTLOOK_MSG)
    if label.lower().endswith(".eml"):
        found = list(_attachments(_email(data), label))
        if not found:
            raise ReportError("no report attachment, which section 8 calls for")
        yield from found
    elif data[:2] == b"\x1f\x8b":
        yield label, _gunzip(data), None
    else:
        yield label, data, None


ZIP_METHOD = ("packed in the zip with a method this reader does not unpack, such as bzip2 or LZMA; "
              "zip it again the standard way")
NESTED_ZIP = "a zip inside a zip is not read; unzip it first"
EMPTY_ZIP = "no report files in the zip"


def _zip(path: Path, out: Loaded) -> Iterator[tuple[str, bytes | None, Path | None]]:
    """Yield (label, bytes, None) for each report file in a zip, in name order, and (label,
    None, a temporary copy) for a mailbox export in it, such as Google Takeout's Mail/<label>.mbox
    or Apple Mail's Name.mbox/mbox, which can be large and is read one message at a time. The
    copy is there until the next member is asked for. A bad member is skipped, not fatal."""
    try:
        z = zipfile.ZipFile(path)
    except zipfile.BadZipFile:
        raise ReportError("not a readable zip file") from None
    with z:
        # __MACOSX holds Finder metadata copies named like the real files
        members = sorted((i for i in z.infolist() if not i.is_dir() and not i.filename.startswith("__MACOSX/")
                          and (i.filename.lower().endswith(SUFFIXES) or _is_mbox(Path(i.filename)))),
                         key=lambda i: name_order(i.filename))
        if len(members) > MAX_ZIP_ENTRIES:
            raise ReportError(f"more than {MAX_ZIP_ENTRIES:,} report files in one zip")
        if not members:
            raise ReportError(EMPTY_ZIP)
        for i in members:
            label = f"{path}/{i.filename}"
            name = i.filename.lower()
            box = _is_mbox(Path(i.filename))
            if name.endswith(".zip"):
                out.skipped.append((label, NESTED_ZIP))
            elif i.flag_bits & 1:
                out.skipped.append((label, "encrypted in the zip"))
            elif i.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                # zipfile can unpack bzip2 and LZMA too, but a browser cannot, and both read the same
                out.skipped.append((label, ZIP_METHOD))
            elif box:
                with tempfile.TemporaryDirectory() as tmp:
                    copy = Path(tmp) / "mbox"
                    try:
                        with z.open(i) as f, copy.open("wb") as to:
                            shutil.copyfileobj(f, to)
                    except (zipfile.BadZipFile, NotImplementedError, zlib.error, EOFError, OSError):
                        out.skipped.append((label, "could not be unpacked from the zip"))
                        continue
                    yield label, None, copy
            elif i.file_size > MAX_BYTES:
                out.skipped.append((label, "larger than 10 MB"))
            else:
                try:
                    with z.open(i) as f:
                        data = f.read(MAX_BYTES + 1)
                except (zipfile.BadZipFile, NotImplementedError, zlib.error, EOFError, OSError):
                    out.skipped.append((label, "could not be unpacked from the zip"))
                    continue
                yield label, data, None


def _mbox_message(f) -> Message | ReportError:
    """mailbox calls this while it iterates, so a refusal is returned, not raised: raised, it
    would end the walk through the whole mailbox at that message."""
    try:
        return _email(f.read())
    except ReportError as e:
        return e


NO_MESSAGES = "no messages found; a mailbox export starts each message with a From line"


def _mbox(path: Path, out: Loaded, name: str | None = None) -> Iterator[tuple[str, bytes, Mail | None]]:
    """Yield reports from a mailbox export; one skip line for all mail with none attached. name
    is what to call it, when path is a copy (a mailbox taken out of a zip)."""
    name = name or str(path)
    box = mailbox.mbox(path, factory=_mbox_message, create=False)
    without = count = 0
    try:
        for count, msg in enumerate(box, 1):
            label = f"{name} message {count}"
            try:
                if isinstance(msg, ReportError):
                    raise msg
                found = list(_attachments(msg, label))
            # OSError covers gzip.BadGzipFile; one bad message must not end the mailbox
            except (OSError, EOFError, zlib.error, ReportError) as e:
                out.skipped.append((label, str(e)))
                continue
            without += not found
            yield from found
    finally:
        box.close()
    if not count:
        # No line starts "From ": often one saved email named .mbox, which is read as that email
        found = []
        if path.stat().st_size <= MAX_BYTES:
            found = list(_attachments(_email(path.read_bytes()), name))
        if not found:
            out.skipped.append((name, NO_MESSAGES))
        yield from found
    if without:
        out.skipped.append((name, f"{without} message{'s' if without != 1 else ''} with no report attached"))


def _differs(kept: Report, dropped: Report) -> str:
    if kept.version != dropped.version:
        return f", version {kept.version or 'none'} kept, version {dropped.version or 'none'} dropped"
    return ", with different counts" if kept.segments != dropped.segments else ", same counts"


# A note that ended section 8 of -01 proposed "!" or an empty field in place of the selector
# when the destination was found through a wildcard record. -02 dropped the note, so a name
# written that way no longer follows section 8. It is still read, with a warning that says
# where the form came from, since a provider that followed -01 may still send it.
SELECTOR_STANDINS = ("!", "")
SELECTOR_STANDIN = ("writes \"!\" or nothing in place of the selector; a note in -01 proposed that "
                    "and -02 dropped it, so section 8 gives the selector itself")
# The draft proposes nothing for a rolled-up domain (header "*.example.org"). The same
# stand-ins and "*" in place of the whole domain are read with a warning: the name then no
# longer says which domain the report is for.
DOMAIN_STANDINS = ("!", "", "*")
DOMAIN_STANDIN = ("stands in for the whole rolled-up domain; section 8 does not say how to name a "
                  "report for one")


def _names(r: Report) -> tuple[str, list[str], list[str]]:
    """Section 8 bases for a report. First the one the section gives: the ending date, then
    domain, selector and source with spaces removed. Then the bases with a -01 stand-in for
    the selector, and the bases that stand in for the whole of a rolled-up domain."""
    sels = list(dict.fromkeys((r.dkim_selector, *SELECTOR_STANDINS)))
    src = r.source.replace(" ", "")
    bases = lambda doms: [f"{r.day:%Y%m%d}_{d}_{s}_{src}" for d in doms for s in sels]
    own, *standins = bases([r.dkim_domain])
    return own, standins, bases(DOMAIN_STANDINS) if r.dkim_domain.startswith("*.") else []


# Characters a file name cannot hold on common systems; "Comcast/Xfinity" and a "*" roll-up
# selector both carry one, and section 8 only says to remove spaces
UNSAFE = '/\\:*?"<>|'
NAME_UNSAFE = ("attachment name stands in for a character a file name cannot hold, such as / or *; "
               "section 8 does not say how to write those")
SUBJECT_UNSAFE = ("subject stands in for / or * as a file name must, though section 8 gives the source "
                  "and selector as they are")


def _loose(expected: str, actual: str) -> bool:
    """Equal, ignoring case, if each file-name-unsafe character in expected may be any character."""
    pattern = "".join("." if c in UNSAFE else re.escape(c) for c in expected.lower())
    return re.fullmatch(pattern, actual.lower()) is not None


# Section 8 of -02 says the message MUST be multipart/mixed; -01 said multipart/report, which
# providers still send, so both are read without a warning
MESSAGE_TYPES = ("multipart/mixed", "multipart/report")


def _mail_warnings(mail: Mail, items: list) -> list[tuple[str, str]]:
    out = []
    if mail.msg_ctype not in MESSAGE_TYPES:
        out.append(("message Content-Type is not multipart/mixed (section 8)", mail.msg_ctype))
    want = "application/gzip" if mail.gz else "application/json"
    if mail.ctype != want:
        out.append(("attachment Content-Type is not application/json, or application/gzip when "
                    "compressed (sections 8 and 8.1)", mail.ctype))
    if len(items) > 1:
        out.append(("one attachment holds several reports; the section 8 name and subject fit one", f"{len(items)} reports"))
    elif isinstance(items[0], Report):
        base, standins, rolled = _names(items[0])
        bases, ext = [base, *standins], (".json.gz" if mail.gz else ".json")
        file = base + ext
        if mail.name.lower() == file.lower():
            pass
        elif any(mail.name.lower() == (b + ext).lower() for b in standins):
            out.append((f"attachment name {SELECTOR_STANDIN}", f"{mail.name}; section 8 gives {file}"))
        elif any(mail.name.lower() == (b + ext).lower() for b in rolled):
            out.append((f"attachment name {DOMAIN_STANDIN}", f"{mail.name}; section 8 gives {file}"))
        elif any(_loose(b + ext, mail.name) for b in bases + rolled):
            out.append((NAME_UNSAFE, f"{mail.name}; section 8 gives {file}"))
        else:
            out.append(("attachment name does not follow section 8: <yyyymmdd>_<DKIM domain>_<DKIM selector>_<source>.json",
                        f"{mail.name or '(none)'}; expected {file}"))
        if mail.subject.lower() == f"APRF: {base}".lower():
            pass
        elif any(mail.subject.lower() == f"APRF: {b}".lower() for b in standins):
            out.append((f"subject {SELECTOR_STANDIN}", f"{mail.subject}; section 8 gives APRF: {base}"))
        elif any(mail.subject.lower() == f"APRF: {b}".lower() for b in rolled):
            out.append((f"subject {DOMAIN_STANDIN}", f"{mail.subject}; section 8 gives APRF: {base}"))
        elif any(_loose(f"APRF: {b}", mail.subject) for b in bases + rolled):
            out.append((SUBJECT_UNSAFE, f"{mail.subject}; section 8 gives APRF: {base}"))
        else:
            out.append(("subject does not follow section 8: APRF: <yyyymmdd>_<DKIM domain>_<DKIM selector>_<source>",
                        f"{mail.subject or '(none)'}; expected APRF: {base}"))
    return out


def pasted_name(data: bytes) -> str:
    """A name for pasted text, so it is read like a file: a report's JSON, or a whole
    email such as Gmail's Show original, attachment and all."""
    head = data.lstrip()[:1]
    if head in (b"[", b"{"):
        return "pasted.json"
    return "pasted.json.gz" if data[:2] == b"\x1f\x8b" else "pasted.eml"


def _message(label: str, data: bytes | None) -> list[tuple[str, bytes, Mail]]:
    """Reports in one raw email fetched from a mailbox; mail with none is counted, not skipped.
    None is a message too large to have been downloaded."""
    if data is None or len(data) > MAX_BYTES:
        raise ReportError("larger than 10 MB")
    return list(_attachments(_email(data), label))


def load(paths: Iterable[Path], pasted: bytes | None = None,
         messages: Iterable[tuple[str, bytes | None]] = (), source: str = "mailbox") -> Loaded:
    out = Loaded()
    seen_keys: dict[tuple, tuple[str, Report]] = {}

    parsed: dict[str, list | ReportError] = {}

    def current(items: list) -> bool:
        """Whether reading these reports again would change nothing: for each day they hold,
        the copy kept is still the last one they give for that day."""
        last = {r.key: r for r in items if isinstance(r, Report)}
        return all(k in seen_keys and seen_keys[k][1] is r for k, r in last.items())

    def add(where: str, data: bytes, mail: Mail | None) -> None:
        digest = hashlib.sha256(data).hexdigest()
        seen = digest in parsed
        if not seen:
            try:
                parsed[digest] = parse_items(data)
            except ReportError as e:
                parsed[digest] = e
        items = parsed[digest]
        # A file read before is a copy only while what it holds is what is kept. After a changed
        # copy of the same day (A, then B, then A again), A is the later copy and replaces B.
        copy = seen and (isinstance(items, ReportError) or current(items))
        # An email is checked even when its report was already read from another file
        if mail is not None and not isinstance(items, ReportError):
            out.warnings += [(w, d, where) for w, d in _mail_warnings(mail, items)]
        if copy:
            out.copies += 1
            return
        if isinstance(items, ReportError):
            out.skipped.append((where, str(items)))
            if items.about:
                out.refused[where] = items.about
            return
        for i, r in enumerate(items, 1):
            label = f"{where} report {i}" if len(items) > 1 else where
            if isinstance(r, ReportError):
                out.skipped.append((label, str(r)))
                if r.about:
                    out.refused[label] = r.about
                continue
            out.warnings += [(w, d, label) for w, d in r.warnings]
            # Section 8.2: a later report for the same name and day overwrites the earlier.
            # version marks a difference, not an order, so read order decides.
            if r.key in seen_keys:
                first_label, first = seen_keys[r.key]
                out.warnings.append((DUPLICATE_DAY, f"{first_label} replaced{_differs(r, first)}", label))
                out.reports[out.reports.index(first)] = r
            else:
                out.reports.append(r)
            seen_keys[r.key] = (label, r)

    for path in _files(paths):
        try:
            if path.name.lower().endswith(".zip"):
                for label, data, copy in _zip(path, out):
                    try:
                        for where, d, mail in (_mbox(copy, out, label) if copy else list(_payloads(label, data))):
                            add(where, d, mail)
                    except (OSError, EOFError, zlib.error, ReportError) as e:
                        out.skipped.append((label, str(e)))
                continue
            # An mbox can be large, so it is read one message at a time
            payloads = _mbox(path, out) if _is_mbox(path) else list(_payloads(str(path), _read(path)))
            for where, data, mail in payloads:
                add(where, data, mail)
        except (OSError, EOFError, zlib.error, ReportError) as e:
            out.skipped.append((str(path), str(e)))
    # Raw emails from IMAP, read like an mbox: one line for all mail with no report
    without = 0
    for label, data in messages:
        try:
            found = _message(label, data)
        except (OSError, EOFError, zlib.error, ReportError) as e:
            out.skipped.append((label, str(e)))
            continue
        without += not found
        for where, d, mail in found:
            add(where, d, mail)
    if without:
        out.skipped.append((source, f"{without} message{'s' if without != 1 else ''} with no report attached"))
    if pasted is not None:
        name = pasted_name(pasted)
        try:
            for where, data, mail in list(_payloads(name, pasted)):
                add(where, data, mail)
        except (OSError, EOFError, zlib.error, ReportError) as e:
            out.skipped.append((name, str(e)))
    return out
