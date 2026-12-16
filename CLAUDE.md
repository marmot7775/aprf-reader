# aprf-reader

A reader for APRF reports: the Python package and CLI in src, and the
same reader as one static page in web, live at aprf.dns-audit.com.

## Rules

The header and footer are the canonical copy from dns-audit's
docs/site-chrome.html. Change them there first, then copy them here;
tests/test_web_chrome.py holds the lists, and tools/check_chrome.py in
the dns-audit repo checks the three live sites.

Dropped or pasted reports are never sent anywhere. The page makes two
kinds of network call, and the CSP's connect-src names both hosts and
no other.

The first is the usage notes to dns-audit.com (one visit note when the
page opens, one note after each read). They never carry report
content, domains, or addresses.

The second is the setup check (Neil, 2026-12-16). It runs only when
the visitor presses Check the record: never on page load, on a drop,
on a paste, or for the sample. web/src/setup.js sends GETs from the
browser to https://cloudflare-dns.com/dns-query with a name and
type=TXT. The names are the typed signing domain's APRF record names
(section 4 of the draft) and, for a destination on another domain,
the name where that domain agrees (section 9). Nothing from a report
goes into a lookup, and no usage note is sent for a check. Where the
draft is silent the page says so instead of picking an answer.
