# aprf-reader

Reads APRF inbox placement reports: inbox versus unwanted, day by day, per DKIM selector.

APRF is Aggregate Performance Reporting. The reader shows how much of the
mail you signed reached the inbox, how much was treated as unwanted, and how
recipients reacted. It points out the days worth a look, such as a jump in
unwanted mail.

Two ways to use it, with the same results:

- **On the web:** [aprf.dns-audit.com](https://aprf.dns-audit.com). Drop or
  paste your reports on the page.
- **On the command line:** `pipx install aprf-reader`.

**Status: 0.13, beta.** Reads reports in the format of draft-ietf-mailmaint-aprf-02.

## What APRF is

APRF is a format for a daily report from a mailbox provider about the mail you
signed with DKIM. It is an Internet-Draft, a work in progress on the standards
track:
[draft-ietf-mailmaint-aprf](https://datatracker.ietf.org/doc/draft-ietf-mailmaint-aprf/),
adopted by the Mail Maintenance (MAILMAINT) working group in October 2026. Reports
arrive by email as small JSON files, one per day per signing domain and selector.
Comcast sends them today in a beta for comcast.net mail.

A plain-language introduction: [What APRF inbox placement reports tell you, and
what they don't](https://dns-audit.com/articles/aprf).

## Use it

Python 3.11 or later, no other dependencies. Install with
[pipx](https://pipx.pypa.io/), which keeps command line tools in their own
environment, or with pip (`pip3` on some systems) inside a virtual environment.

```bash
pipx install aprf-reader
aprf-reader reports/                      # overview in the terminal
aprf-reader APRF.mbox                     # a mail folder exported as mbox
aprf-reader reports/ --markdown           # Markdown with daily tables
aprf-reader reports/ --html summary.html  # and a page you can open or share
aprf-reader reports/ --json               # the summary as data, for scripts
aprf-reader --imap imap.gmail.com --user you@gmail.com --folder APRF
aprf-reader reports/ --check              # only what is new, for a daily run
```

In a terminal you get an overview: for each stream, each count's latest value,
its daily range, and a trend line with a gap for each day with no report, then
the changes worth a look. A count the latest report does not carry is shown
with the day it was last reported. Piped, or written to a file with `--md PATH`,
the output is Markdown with the full daily tables. `--json` prints the summary
as data; with `--md PATH` as well, the JSON is printed and the Markdown is
still written to the file, and the same goes for `--markdown`. `--json` and
`--markdown` both print, so give one. `--since`, `--folder`, `--all-mail` and
`--user` go with `--imap`, and are refused without it.
Where standard output is not UTF-8, as when output is piped on Windows, a
character it cannot hold is written as an escape such as `\u30e1`, and the
terminal overview draws its marks in plain ASCII.

Point it at report files (`.json`, `.json.gz`), saved report emails (`.eml`),
mailbox exports (`.mbox`), `.zip` files of any of those, or folders of them. A
mailbox export inside a zip is read too: Google Takeout's
`Takeout/Mail/<label>.mbox`, or Apple Mail's `Name.mbox/mbox` zipped with
Compress. A zip inside a zip is not; unzip it first. An Outlook `.msg` file is
not read either: save the message as `.eml`, or save the report attachment. `-` reads one pasted report or report email from stdin. The easiest way to collect reports
is a mail filter that moves them into one folder, then an export of that folder:
Gmail through [Google Takeout](https://takeout.google.com/) (pick Mail and the
label), Thunderbird with the ImportExportTools NG add-on, or Apple Mail's
Mailbox > Export Mailbox. Comcast's reports come from
`aprf-noreply@alerts.xfinity.com` with subjects starting `APRF:`. Folders are searched recursively.

Or skip the export and read the folder straight from your mailbox over IMAP:

```bash
aprf-reader --imap imap.gmail.com --user you@gmail.com --folder APRF --since 2026-10-01
```

It opens the folder read-only and fetches with `BODY.PEEK`, so nothing is
marked read, moved or deleted. It reads messages whose subject contains
`APRF:`; `--all-mail` reads every message in the folder. The password comes
from the `APRF_IMAP_PASSWORD` environment variable, or it asks. Gmail and
Outlook.com need an app password, not your account password, and a Gmail
label is read as a folder of the same name. The connection uses TLS on port
993 and checks the server's certificate; give another port as `--imap host:port`. Files it skips are listed
on stderr and at the end of the summary, each with a reason.

Each stream (provider, signing domain, selector) gets a table with one row per
day and segment, a trend line per count, and a row for each day with no report.
A change worth a look is a day when unwanted mail or negative reactions at
least doubled, or inbox mail fell by half, against the report before, and the
count moved by at least two of its steps. The step is the largest number every
count of that kind in the stream is a multiple of, worked out apart for
placement counts and for engagement counts, since section 7 buckets engagement
"similar to" placement, not with the same size: 100 for Comcast, 1 for a
provider that sends exact counts, 10,000 for one that uses buckets of 10k. A
move of one step is left out as rounding. In a stream with a count given as a
range, the least move stays two steps or 200, whichever is smaller, as it has
been, while the working group settles the form of the lowest bucket. A slow climb never doubles overnight, so
the last 7 days are also held against the 7 before: the reader speaks up when
the median day of unwanted mail or negative reactions is half again as high,
or the median day of inbox mail a third lower, and moved by the same least
amount. Each week needs four days that carry the count, and the median of an
even number of days is the lower middle one. With one report, or no inbox, unwanted or
negative count on two reports in a row, nothing was compared, and the reader
says so rather than calling the stream steady.
A count given as a range, such as `0-1000` (see
[Checking against the draft](#checking-against-the-draft)), can stand for
anything in it, so a change is called only when the whole range supports it:
`0-1000` followed by 2,300 is a rise, and no unwanted mail one day and
`0-1000` the next is not. Two days count as compared only when the range
settles it one way or the other. The same range twice in a row settles it
when no two counts inside it are a change apart, as in `0-100` where the
least move is 200. It settles nothing when two are, as in `0-1000`, so a
stream of only those is not called steady. A week with such days has a median
day that is a range as well, from the middle of the days' lows to the middle
of their highs.
Where a stream has both an inbox and an unwanted count, the reader adds the
unwanted share: unwanted as a part of inbox plus unwanted, per segment and day
in the tables, and per day as a trend. A day when a segment carries one of the
two and not the other has no share for the day, since that segment's other
count is unknown, not zero; a day with no mail at all has none either, and
the reader says which. A bucketed count is its bucket's upper
bound, so the share is a range: every share the counts allow, the low end
rounded down and the high end up. In steps of 100, inbox 10,000 and unwanted
500 stand for 9,901 to 10,000 and 401 to 500, so the share is 3.8 to 4.9%. A
small sender's range is wide, because the buckets hide more of a small count.
Exact counts give one figure. The bucket size is taken to be the stream's
placement step, as above; that is the real size or a multiple of it, so the range is
never too narrow, unless a provider uses larger buckets for larger counts. A
count of 0 is read as none. A count given as a range is taken at its word,
whatever the step: inbox `0-100` beside unwanted `0-100` is a share of 0.0 to
100.0%, since such a report does not say where the mail went. Other
placement counts, such as a provider's own
`promotional`, are left out of the share, and engagement counts get none:
they count actions taken that day on mail from any day. `--json` carries the
share per day as `unwanted_share`, with `low` and `high` in percent, the
placement step as `step` and the engagement step as `engagement_step`. When
nothing changed, the all-clear names only the counts two reports in a row
settled (`compared` in `--json`), and the others with the reason they were not
compared. A placement count and an engagement count with the same name get
their part in the column title, as `negative (placement)`, and only section
7's negative reactions are watched for a rise. Each segment in `--json` has a `low` beside its counts: the
lower bound of each count its report gave as a range, under the same names.

### A daily check

`--check` prints only what is new, one line each, and nothing when there is
nothing, so a daily run from cron sends mail only when there is something to
read:

```bash
0 9 * * * APRF_IMAP_PASSWORD=... aprf-reader --imap imap.gmail.com --user you@gmail.com --folder APRF --check --seen ~/.aprf-seen
```

It reports four things from the last 3 days (`--within DAYS` for more or
fewer): a change worth a look, a week that ran higher or lower than the week
before, a report that came and was skipped, and a run of days with no report.
A skipped report whose header could be read is dated by its day and is not
called missing; a file it could not read at all, such as one that is not
valid JSON, is a line on every run. Mail with no report in it is not news.
The exit status is 3 when it printed anything, 0 when it did not, 2 when it
could not read or write something, and 1 when it found no report to read at
all (after any lines for reports it skipped).

A provider sends the report for a day on the day after, so a day counts as
missed once it is two days old. A provider also sends nothing for a day with
no mail, so a missing report is a question, not a fault; `--ignore-gaps`
leaves those lines out. A run of missing days is one line, dated by its first
day, however long it gets: "no report from" that day, and the last report
before it. Once a later report comes, the run is a hole in the middle, and its
line says so once more: "no report for" the days, and the reports either
side.

Without `--seen`, a finding is printed on each run while it is inside the
window. `--seen FILE` keeps the lines already printed in that file and does
not print them again. The week-on-week line names the last report's day, so
it comes back each day the week still runs higher or lower. `--check` does
not go with `--json` or `--markdown`; `--md PATH` and `--html PATH` still
write their files beside it.

A change in the report's `version` field is called out, since the draft uses it
to mark a change in what a category counts. A version that goes missing, or
first appears, is noted as that and not as a change.

## What it does

- Read report files (`.json`, `.json.gz`, `.eml`, `.mbox` and `.zip`), a folder of them, or a
  mailbox folder over IMAP, and skip
  duplicates and files it cannot read, with a reason for each.
- Summarise placement per signing domain and selector: inbox, unwanted and
  recipient reactions, by day and as a trend.
- Treat the counts as what the draft lets them be: often rounded into
  buckets whose size each provider picks (Comcast's are steps of 100), so
  they are a signal, not exact rates.
- Give the unwanted share, unwanted as a part of inbox plus unwanted, as the
  range those buckets allow, and as one figure when the counts are exact.
- Read a small sender's report for what it says. A count under the provider's
  smallest bucket comes as a range, and the reader keeps it one: in the
  tables, in the unwanted share, and in what it calls a change.
- Write a Markdown summary and a single self-contained HTML page you can open
  or share. The command line tool sends nothing anywhere; with `--imap` it
  only talks to the mail server you name.
- Check a domain's APRF record, on the web page only. Check your record looks
  up the record a provider would find for a signing domain, and for one DKIM
  selector when you give it: which record wins (section 4.2), whether a
  provider must ignore it (4.1), an sdi part out of form (4.3), and whether a
  destination on another domain has agreed to the reports (9). Where the draft
  leaves the answer open, it says so. `web/src/setup.js` holds the rules.
- Follow the draft as it changes. The report format lives in one module
  (`src/aprf_reader/report.py`), so a new draft revision is a small update.
- Check each report against the draft and skip, with the reason, any it
  cannot trust. One bad report in a file does not cost the rest of the file.

## Checking against the draft

Every report is checked against draft-ietf-mailmaint-aprf-02, and every
message names the section, so a list of them can go straight into a review of
the draft. On the web page, Copy for a draft review copies them as text.

**Skipped**, because the report cannot be trusted:

| Problem | Section |
|---|---|
| Not valid JSON, or not UTF-8 (UTF-16 and UTF-32 are refused, as RFC 8259 says) | 5 |
| JSON nested more than 32 levels deep | 5 |
| No header object; `dkim_domain` or `dkim_selector` missing or empty; `report_start` or `report_end` missing or not epoch seconds; `source` or `version` a list, an object or true (a missing `source` or `version` is read, with a warning) | 5.2.1 |
| Not one UTC day from 00:00:00 to 23:59:59, or ending before it starts | 5.1 |
| Body not a list of segments; a segment not an object | 5.2.2 |
| A placement or engagement count that is not a whole number or a bucket string such as `0-1000` | 6, 7 |
| A saved email with no report attached | 8 |
| An email whose parts nest more than 20 deep (a report email needs two or three) | 8 |

**Warnings**, where the report is still read:

| Warning | Section |
|---|---|
| `sdi_used` is not N/A, N/F, or the `sdi` value as published in DNS, or is missing | 5.2.1 |
| `source` or `version` missing or null (a missing `source` shows as `unknown`) | 5.2.1 |
| Attachment name or subject not `<yyyymmdd>_<DKIM domain>_<DKIM selector>_<source>` | 8 |
| Message not `multipart/mixed` (or `multipart/report`, which -01 named); attachment not `application/json` (or `application/gzip` for `.json.gz`) | 8, 8.1 |
| One attachment holding several reports | 8 |
| `contact_info` or `extra_info` not text or a number (ignored) | 5.2.1 |
| A placement key other than the four section 6 names, or an engagement key other than positive, neutral and negative | 6, 5.2.2 |
| A name or subject that writes `/` or `*` some other way, as a file name must | 8 is silent |
| A name or subject with `!` or nothing in place of the selector, as a note in -01 proposed and -02 dropped | 8 |
| A name or subject that stands in for the whole of a rolled-up domain | 8 is silent |
| A segment with more than four parts | 4.3 |
| A segment with an empty part, which makes the SDI invalid | 4.3.1 |
| The same segment more than once in one report, such as two flat stanzas (their counts are summed) | 5.3 |
| Segments in the body under an `sdi_used` of N/A or N/F, or a flat body under a named SDI | 5.2.1, 5.3 |
| A count given as a bucket string such as `0-1000` (read as that range, 0 to 1,000) | 6 |
| The same day twice from one provider | 8.2 |

The `sdi` value is a header field name, a comma and one separator, which
section 4.3 says MUST be a printable ASCII character other than `;`, `=` and
`,`. A value in that form is shown whole, hyphen separator included.

Section 6 of -02 says a provider that saw less than its smallest bucket
SHOULD send a string naming that bucket, such as `"inbox": "0-1000"`. The
reader keeps both ends. Tables show `0 to 1,000`, and the unwanted share is
worked out from 0 as well as from 1,000. A trend is drawn at 1,000, the top of
the range, as section 6 suggests for any bucket; the terminal overview and the
page's charts give the whole range beside it. A stream with such a count says
so in a note, with how many of its days have one. The warning stays: the draft
gives one example and no grammar, and the working group is still deciding
between strings, a fixed number and other forms, so this may change. Only the
example's form is read: two whole numbers, the lower first, one hyphen between.

Comcast's beta sends `sdi_used` as ` - N/A - Beta - Not in use` and a source
of `Comcast/Xfinity`, so its reports carry the `sdi_used` warning, and a
correct file name for them cannot follow section 8 exactly. A file that
repeats a report already read, such as the same report as `.json` and as
`.eml`, is counted once and summed up in one line.

Section 8 of -01 ended with a note: "I'd like to suggest that if the discovery
was based on a wildcard record that the <DKIM Selector> above be an "!", or we
just omit it completely (and have two underscores in a row)." -02 dropped the
note, so a name or subject with `!` or an empty selector field no longer
follows section 8. The reader still reads such a report, whatever selector its
header gives, with a warning that names the form and gives the name section 8
asks for: a provider that followed -01 may still send it. For a rolled-up
domain (header `*.example.org`) the draft proposes nothing: a name that writes
`!`, nothing or `*` in place of the whole domain is read, with a warning that
says so, since the name then no longer says which domain the report is for.
Reports still match each other by their header fields, never by the name, so
two spellings of the same report are treated as the same day.

## How it decides

- **The same day twice, from the same provider:** the later copy replaces the
  earlier one, as section 8.2 says, even when it repeats a copy read before it
  (A, then a changed B, then A again keeps A), with a warning that says whether the
  replaced copy had a different `version` or different counts. `version`
  marks a difference, not an order, so later means read later: arrival order
  for a mailbox or mbox, and for files, name order and then position in the
  file.
- **The same day from two providers:** both are kept, as separate streams.
- **Names:** signing domains and selectors compare without case, and an
  international domain matches its `xn--` form, so `bücher.example` and
  `xn--bcher-kva.example` are one stream. `ß` and the Greek final sigma are
  letters of their own, as in IDNA 2008 and in browsers, so `straße.example`
  (`xn--strae-oqa.example`) and `strasse.example` are two streams. A stream is headed with the domain
  and selector as its first report writes them, and the `xn--` form follows in
  brackets when it differs; `--json` gives it as `domain_key`.
- **The reporting window:** section 5.1 says a report MUST cover one UTC day,
  from 00:00:00 to 23:59:59. A report that covers more, or is shifted off the
  day boundary, is skipped with a reason that names section 5.1.
- **Files:** read in name order, by full path, whether given one by one or found in a folder,
  so the page and the command line keep the same copy of a repeated day.
- **A count a report does not carry** (classification or engagement left out, or a body with no
  segments) is missing, not zero: the table leaves it blank, a body with no segments gets a
  `no counts` row, and the trend, range and changes skip the day. The same goes for a day when
  one segment leaves out a count it carries on other days: the table shows what each segment
  sent, and the day's sum, which would count that segment as zero, is not compared with a
  full one.
- **A missing `source` or `version`:** the report is still read, with a
  warning that names the field; a missing `source` shows as `unknown`.
- **Counts:** whole numbers only. `100.0` reads as 100; `"100"` and negative
  numbers are refused. The one string read is a bucket string, such as
  `"0-1000"`, which is a range and is kept as one.

## How the web page is built

`web/src/aprf.js` is a JavaScript port of the Python reader. One limit is the
page's own: a browser holds a file in memory, so one message of more than
256 MB in a mailbox export, a mailbox of more than 256 MB inside a zip, or a
file too large for the browser to open at all, is skipped there with a reason
that points to the command line, which reads a
mailbox of any size one message at a time.
`tests/test_web_parity.py` runs both on the same files (JSON, gzip, saved
emails, forwarded emails, mailbox exports, duplicates and hostile text) and
requires the same JSON, Markdown and HTML output, so the page and the command
line cannot drift apart. The page's own tests are in `web/test/*.test.js`: run
them with `node --test "web/test/*.test.js"`, or with `pytest`, which runs them
too. They cover the reader as the page uses it and, through a small stand-in
for the browser, what the page shows after a read. `node web/build.js` inlines everything into one
`web/dist/index.html` whose Content Security Policy allows two destinations: the
usage notes to dns-audit.com (one when the page opens, one after each read, one
after each record check, which says how the check ended and never the domain), and
the setup check's DNS lookups at cloudflare-dns.com, which run only from its
button. It also works saved to disk. A merge to main that passes the
tests deploys it to Cloudflare.

## Related

- [dns-audit.com](https://dns-audit.com) checks a domain for an APRF record and
  where its reports would go.

## License

MIT
