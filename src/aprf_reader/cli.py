"""Command line entry point: aprf-reader <paths...>"""

from __future__ import annotations

import argparse
import getpass
import imaplib
import json
import os
import shutil
import sys
from datetime import date
from pathlib import Path

from . import __version__
from .imap import ImapError, fetch
from .load import load
from .render import MARKS, clean, to_html, to_markdown, to_terminal
from .summary import to_dict


def _unwritable(path: Path) -> str | None:
    """Why a file cannot be written at path, checked before any reading starts, so a typo in
    an output path does not cost a long IMAP fetch. None when it looks writable."""
    if path.is_dir():
        return "is a folder"
    folder = path.parent
    if not folder.is_dir():
        return f"no such folder {folder}"
    if not os.access(folder, os.W_OK):
        return f"no permission to write in {folder}"
    return None


def _holds(encoding: str, text: str) -> bool:
    """Whether a stream with this encoding can write text."""
    try:
        text.encode(encoding)
    except (UnicodeError, LookupError):
        return False
    return True


def _write(path: Path, text: str) -> str | None:
    """Write text to path; the reason it failed, or None."""
    try:
        # A lone surrogate from a file name or mail header cannot be UTF-8; write it as \udXXX
        path.write_text(text, encoding="utf-8", errors="backslashreplace")
    except OSError as e:
        return e.strerror or str(e)
    return None


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="aprf-reader", description="Summarise APRF placement reports.")
    p.add_argument("paths", nargs="*", type=Path,
                   help="report files (.json, .json.gz, .eml, .mbox, .zip) or folders; - reads a pasted report or email from stdin")
    p.add_argument("--md", type=Path, help="write the summary as Markdown here instead of printing it")
    p.add_argument("--html", type=Path, help="also write a self-contained HTML page here")
    p.add_argument("--markdown", action="store_true", help="print Markdown with daily tables, even in a terminal")
    p.add_argument("--json", action="store_true", help="print the summary as JSON (with --md PATH, the Markdown is still written there)")
    imap = p.add_argument_group("reading a mailbox over IMAP (read-only: nothing is marked read, moved or deleted)")
    imap.add_argument("--imap", metavar="HOST[:PORT]", help="IMAP server, such as imap.gmail.com; TLS on port 993 unless given")
    imap.add_argument("--user", help="IMAP login name; the password is read from APRF_IMAP_PASSWORD or asked for")
    imap.add_argument("--folder", default="INBOX", help="folder to read (default INBOX)")
    imap.add_argument("--since", type=date.fromisoformat, metavar="YYYY-MM-DD", help="only mail received on or after this day")
    imap.add_argument("--all-mail", action="store_true", help='read every message in the folder, not only subjects with "APRF:"')
    p.add_argument("--version", action="version", version=f"aprf-reader {__version__}")
    args = p.parse_args(argv)
    if not args.paths and not args.imap:
        p.error("give report files or folders, or --imap")
    if args.imap and not args.user:
        p.error("--imap needs --user")
    if args.json and args.markdown:
        p.error("--json and --markdown both print the summary; give one (--md PATH writes Markdown to a file)")

    paths = [x for x in args.paths if str(x) != "-"]
    for path in paths:
        if not path.exists():
            p.error(f"no such file or folder: {path}")
    for out in (args.md, args.html):
        if out is not None and (why := _unwritable(out)):
            print(f"aprf-reader: cannot write {clean(str(out))}: {clean(why)}", file=sys.stderr)
            return 2
    pasted = sys.stdin.buffer.read() if len(paths) < len(args.paths) else None
    messages = []
    if args.imap:
        host, _, port = args.imap.partition(":")
        if port and not port.isdigit():
            p.error(f"--imap port is not a number: {port}")
        password = os.environ.get("APRF_IMAP_PASSWORD")
        if not password:
            if pasted is not None:
                p.error("stdin is the pasted report, so the password must come from APRF_IMAP_PASSWORD")
            try:
                password = getpass.getpass(f"IMAP password for {args.user}: ")
            except (EOFError, KeyboardInterrupt):
                print(file=sys.stderr)
                p.error("no password: set APRF_IMAP_PASSWORD or run it in a terminal")
        try:
            # Fetched in full before reading, so a dropped connection leaves no half summary
            messages = list(fetch(host, args.user, password, args.folder, int(port or 993), args.since, args.all_mail))
        # imaplib.IMAP4.error and UnicodeError are a backstop; fetch() turns what it can into ImapError
        except (ImapError, imaplib.IMAP4.error, OSError, UnicodeError) as e:
            print(f"aprf-reader: {args.imap}: {clean(str(e))}", file=sys.stderr)
            return 2
        print(f"read {len(messages)} message{'s' if len(messages) != 1 else ''} from {args.folder} on {host}", file=sys.stderr)
    loaded = load(paths, pasted, messages, f"imap://{args.imap}/{args.folder}" if args.imap else "mailbox")
    for where, reason in loaded.skipped:
        print(f"skipped {clean(where)}: {clean(reason)}", file=sys.stderr)
    if not loaded.reports:
        print("no APRF reports found", file=sys.stderr)
        return 1

    # What the output stream can hold: UTF-8 in most terminals, a code page when piped on Windows
    encoding = getattr(sys.stdout, "encoding", None) or "utf-8"
    if not _holds(encoding, ""):
        encoding = "utf-8"
    # Two outputs: --md PATH always gets Markdown, and --json always prints JSON, also beside
    # --md. With --md alone nothing is printed.
    text = None
    if args.json:
        text = json.dumps(to_dict(loaded), indent=2) + "\n"
    elif args.md:
        pass
    elif args.markdown or not sys.stdout.isatty():
        text = to_markdown(loaded)  # pipes get Markdown, which other tools read
    else:
        color = "NO_COLOR" not in os.environ and os.environ.get("TERM") != "dumb"
        text = to_terminal(loaded, color=color, width=shutil.get_terminal_size().columns,
                           plain=not _holds(encoding, MARKS))
    failed = 0
    if args.md and (why := _write(args.md, to_markdown(loaded))):
        print(f"aprf-reader: cannot write {clean(str(args.md))}: {clean(why)}", file=sys.stderr)
        failed = 2
    if text is not None:
        # What the stream cannot hold is written as an escape, not a traceback: a lone surrogate
        # from a file name or mail header (\udXXX), or provider text outside the code page
        sys.stdout.write(text.encode(encoding, "backslashreplace").decode(encoding))
    if args.html and (why := _write(args.html, to_html(loaded))):
        print(f"aprf-reader: cannot write {clean(str(args.html))}: {clean(why)}", file=sys.stderr)
        failed = 2
    return failed


if __name__ == "__main__":
    sys.exit(main())
