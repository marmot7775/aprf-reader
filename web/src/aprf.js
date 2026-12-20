// aprf.js: the report format, file reading, and the summary, for the browser.
// A port of src/aprf_reader (report.py, load.py, summary.py, render.py).
// tests/test_web_parity.py runs both on the same files and requires the same
// JSON and Markdown, so the page and the command line cannot drift apart.
'use strict';
(function (root) {
  const DRAFT = 'draft-ietf-mailmaint-aprf-02';
  const PLACEMENT_NAMES = ['inbox', 'unwanted'];
  const ENGAGEMENT_NAMES = ['positive', 'neutral', 'negative'];
  // sdi_used values that mean no SDI was applied (section 5.2.1), compared on
  // the first word without case or trailing punctuation
  const NO_SDI = ['', 'N/A', 'N/F'];
  const usesSdi = (v) => !NO_SDI.includes(v.split(' ')[0].replace(/[;,.]+$/, '').toUpperCase());
  // JavaScript numbers are exact only up to here
  const MAX_COUNT = Number.MAX_SAFE_INTEGER;
  // Counts where a jump up is bad news, or a drop is, by part and name (summary.py CHANGES):
  // section 6's inbox and unwanted placement, and section 7's negative reactions. No prototype,
  // so a count named constructor or toString is not found here as if it were one of these.
  const CHANGES = Object.assign(Object.create(null), { 'classification unwanted': 'rise', 'engagement negative': 'rise', 'classification inbox': 'fall' });
  // A move must be more than one of the part's steps, since a move of one bucket is rounding.
  // Section 6 leaves bucketing and bucket size to each provider. The least move for a part whose
  // counts are all zero, which has no step, and the most it can be for a part with a count given
  // as a range, whose form the working group is still deciding (summary.py MIN_MOVE):
  const MIN_MOVE = 200;
  // What a column's part is called in its title when a placement and an engagement count share a name
  const PART_TITLES = { classification: 'placement', engagement: 'engagement' };
  // "inbox or unwanted", "inbox, unwanted, or negative" (summary.py _either), and the same with and
  const either = (xs) => (xs.length < 3 ? xs.join(' or ') : xs.slice(0, -1).join(', ') + ', or ' + xs[xs.length - 1]);
  const both = (xs) => (xs.length < 3 ? xs.join(' and ') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]);
  // The last WEEK days against the WEEK before; each needs WEEK_DAYS days that carry the count
  const WEEK = 7;
  const WEEK_DAYS = 4;
  // How far apart two counts must be to be a change, the greater as [times, over] the lesser:
  // twice from one day to the next, half again from one week's median day to the next week's
  const DAY_MOVE = [2, 1];
  const WEEK_MOVE = [3, 2];
  // Why a stream with no changes was not checked for any (summary.py Stream.not_compared)
  const ONE_REPORT = 'One report day so far, so nothing to compare.';
  const NOTHING_COMPARED = 'Nothing to compare: no two reports in a row carry an inbox, unwanted or negative count.';
  const RANGE_TOO_WIDE = 'Nothing to compare: where two reports in a row carry an inbox, unwanted or negative count, a range is too wide to show a move or to rule one out.';
  const SUFFIXES = ['.json', '.json.gz', '.eml', '.mbox', '.zip'];
  // A zip of a year of daily reports for a few selectors is a few thousand files
  const MAX_ZIP_ENTRIES = 20000;
  // A daily report is a few KB; this stops a stray huge file or gzip bomb
  const MAX_BYTES = 10 * 1024 * 1024;
  const DAY_MS = 86400000;
  const NO_COUNTS = 'These reports carry no counts.';
  // The row for a report day whose body has no segments
  const NO_COUNTS_ROW = 'no counts';
  const CAVEAT = "Providers may round counts into buckets of a size they choose (Comcast's are steps of 100). " +
    "A bucketed count is the bucket's upper bound: a ceiling, not an exact figure. " +
    'So the unwanted share, unwanted as a part of inbox plus unwanted, is given as a range: ' +
    'every share the buckets allow. ' +
    'Placement counts mail received that day; engagement counts actions taken that day on mail ' +
    'from any day, so dividing an engagement count by a placement count gives a ratio nobody measured.';
  // The column worked out from two placement counts (summary.py SHARE)
  const SHARE = 'unwanted share';
  // A share as text: "4.8%" when it is known, "3.9 to 4.8%" when buckets leave a range.
  // A share is [low, high] in tenths of a percent, or null.
  const tenths = (t) => Math.floor(t / 10) + '.' + (t % 10);
  function shareText(share) {
    if (share === null) return '';
    const [lo, hi] = share;
    if (lo === hi) return (lo % 10 === 0 ? String(lo / 10) : tenths(lo)) + '%';
    return tenths(lo) + ' to ' + tenths(hi) + '%';
  }

  // A count as its report gives it: "1,000", or "0 to 1,000" for one given as a range
  // (summary.py count_text). low is null for a count the report gives as a number.
  const fmt = (n) => n.toLocaleString('en-US');
  const countText = (n, low) => (low === null || low === undefined || low === n ? fmt(n) : fmt(low) + ' to ' + fmt(n));
  // A day's [low, high] inside a sentence: "1,000", or "between 0 and 1,000" for a day with a
  // count given as a range. "from 0 to 1,000 on Monday to 2,300" would read as two moves.
  const spanText = ([low, high]) => (low === high ? fmt(high) : 'between ' + fmt(low) + ' and ' + fmt(high));
  // A week's median day as [low, high]: the middle of its days' lows and the middle of their
  // highs, the lower middle of an even number (summary.py _median)
  const median = (days) => [0, 1].map((end) => days.map((v) => v[end]).sort((a, b) => a - b)[(days.length - 1) >> 1]);

  class ReportError extends Error {}
  // A report nests about four levels deep. Deeper than this is refused (report.py MAX_DEPTH), so a
  // hostile value cannot exhaust the stack, and the rest of the file is still read.
  const MAX_DEPTH = 32;
  const TOO_DEEP = 'JSON nested too deeply';
  function tooDeep(doc) {
    const stack = [[doc, 1]];
    while (stack.length) {
      const [v, depth] = stack.pop();
      if (v !== null && typeof v === 'object') {
        if (depth > MAX_DEPTH) return true;
        for (const c of Array.isArray(v) ? v : Object.values(v)) stack.push([c, depth + 1]);
      }
    }
    return false;
  }
  // Placement names section 6 gives as examples; engagement names section 5.2.2 lists
  const NAMED_CLASSIFICATION = ['inbox', 'unwanted', 'forwarded', 'promotional'];
  // sdi as published in DNS (section 4): a header field name, a comma, one separator character.
  // Section 4.3: the separator MUST be a printable ASCII character and MUST NOT be any of ";=,".
  // The field name may hold ";" itself.
  const SDI_FORMAT = /^[!-9;-~]+,[!-+\--:<>-~]$/;
  // Section 4.3: "There MUST be a limit of four parts within the header."
  const MAX_SEGMENT_PARTS = 4;
  const ONE_DAY = 'not one UTC day from 00:00:00 to 23:59:59, which draft section 5.1 requires';

  // ---- report.py ----

  const isInt = (n) => typeof n === 'number' && Number.isInteger(n);
  // Header text as report.py writes it: a string as is, a whole number without a point (1.0 is
  // "1"), another plain number as both languages print it; null for a list, an object, true,
  // and a number the two would print differently
  function text(v) {
    if (typeof v === 'string') return v;
    if (typeof v !== 'number' || !isFinite(v)) return null;
    if (Number.isInteger(v)) return Math.abs(v) <= MAX_COUNT ? String(v) : null;
    return Math.abs(v) >= 1e-4 && Math.abs(v) < 1e15 ? String(v) : null;
  }
  // "" when absent or null, an error when present as a list, object or true
  function headerText(h, name) {
    if (h[name] === null || h[name] === undefined) return '';
    const t = text(h[name]);
    if (t === null) throw new ReportError('header.' + name + ' is not text or a number (section 5.2.1)');
    return t;
  }

  function dayOf(epoch) {
    const d = new Date(epoch * 1000);
    const y = d.getUTCFullYear();
    // Python's date stops at year 9999; match it so both refuse the same files
    if (isNaN(y) || y < 1 || y > 9999) throw new ReportError('header.report_end is out of range (section 5.2.1): ' + epoch);
    return d.toISOString().slice(0, 10);
  }

  // Section 6 of -02: when a provider saw less than its smallest bucket, the count "SHOULD contain a
  // string that demonstrates that lowest bucket", as "inbox": "0-1000". Such a count is read as the
  // range it names, with a warning: the upper bound is the count, as section 6 suggests for any
  // bucket, and the lower bound is kept beside it (a segment's low), so nothing downstream takes
  // the upper bound for a number the provider counted.
  // The list is still settling the form (all strings, a fixed 100, or 1), so the whole rule lives in
  // BUCKET and bucket here and in report.py BUCKET and _bucket.
  const BUCKET = /^(0|[1-9][0-9]{0,15})-(0|[1-9][0-9]{0,15})$/;
  const BUCKET_READ = 'count is a bucket string (section 6); read as that range';
  // [lower bound, upper bound] of a bucket string such as "0-1000"; null for anything else
  function bucket(v) {
    const m = typeof v === 'string' ? BUCKET.exec(v) : null;
    // BigInt, so a bound past 2**53 compares exactly, as Python's int does
    if (m === null || BigInt(m[1]) > BigInt(m[2])) return null;
    return [Number(m[1]), Number(m[2])];
  }

  // [counts by name, the lower bound of each count given as a bucket string]. A bucket string
  // also goes into buckets, as shown, with the bounds it is read as.
  function counts(value, where, section, buckets) {
    // No prototype, so a count named constructor or __proto__ is a count like any other
    const out = Object.create(null); const low = Object.create(null);
    if (value === null || value === undefined) return [out, low];
    if (typeof value !== 'object' || Array.isArray(value)) throw new ReportError(where + ' is not an object (' + section + ')');
    for (const [name, n] of Object.entries(value)) {
      const bounds = isInt(n) ? null : bucket(n);
      const k = bounds === null ? n : bounds[1];
      if (!isInt(k) || k < 0 || k > MAX_COUNT) {
        throw new ReportError(where + '.' + name + ' is not a count (' + section + '): ' + JSON.stringify(n));
      }
      // -0 is zero: Python has no negative zero, and toLocaleString would print "-0"
      out[name] = k === 0 ? 0 : k;
      if (bounds === null) continue;
      low[name] = bounds[0];
      if (!buckets.has(JSON.stringify(n))) buckets.set(JSON.stringify(n), bounds);
    }
    return [out, low];
  }

  function segment(item, i, buckets) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ReportError('body[' + i + '] is not an object (section 5.2.2)');
    const seg = item.segment;
    let path;
    // Section 5.2.2 says a list of strings; a lone string is read as one item, with a warning
    if (seg === null || seg === undefined) path = [];
    else if (typeof seg === 'string') path = [seg];
    else if (Array.isArray(seg) && seg.every((s) => typeof s === 'string')) path = seg.slice();
    else throw new ReportError('body[' + i + '].segment is not a string or list of strings (section 5.2.2)');
    const [classification, placementLow] = counts(item.classification, 'body[' + i + '].classification', 'section 6', buckets);
    const [engagement, engagementLow] = counts(item.engagement, 'body[' + i + '].engagement', 'section 7', buckets);
    // low: under each of the two names, by count name, the lower bound of each count the report
    // gives as a bucket string; the count itself is the string's upper bound (report.py Segment)
    return { path, classification, engagement, low: { classification: placementLow, engagement: engagementLow } };
  }

  function report(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !obj.header || typeof obj.header !== 'object' || Array.isArray(obj.header)) {
      throw new ReportError('no header object (section 5.2.1)');
    }
    const h = obj.header;
    for (const name of ['dkim_domain', 'dkim_selector']) {
      if (typeof h[name] !== 'string' || !h[name]) throw new ReportError('header.' + name + ' is missing (section 5.2.1)');
    }
    for (const name of ['report_start', 'report_end']) {
      const v = h[name];
      if (!isInt(v)) throw new ReportError('header.' + name + ' is not an epoch time (section 5.2.1)');
      // Seconds past 1e11 are beyond the year 5138; up to 1e14 that is milliseconds
      if (Math.abs(v) >= 1e11 && Math.abs(v) < 1e14) throw new ReportError('header.' + name + ' looks like milliseconds, not epoch seconds (section 5.2.1): ' + v);
    }
    if (h.report_end < h.report_start) throw new ReportError('header.report_end is before report_start (section 5.1)');
    const day = dayOf(h.report_end);
    if (h.report_start % 86400 !== 0 || h.report_end !== h.report_start + 86399) throw new ReportError(ONE_DAY);
    const body = obj.body === undefined ? [] : obj.body;
    if (!Array.isArray(body)) throw new ReportError('body is not a list of segments (section 5.2.2)');
    const buckets = new Map();
    const segments = body.map((s, i) => segment(s, i, buckets));
    const source = headerText(h, 'source');
    const version = headerText(h, 'version');
    const sdi = text(h.sdi_used) || '';
    return {
      source: source || 'unknown',
      dkim_domain: h.dkim_domain,
      dkim_selector: h.dkim_selector,
      // + 0 turns -0 into 0, as Python reads it
      report_start: h.report_start + 0,
      report_end: h.report_end + 0,
      version,
      // Comcast's beta sends " - N/A - Beta - Not in use"; a well-formed value is kept whole,
      // since its separator may be a hyphen
      sdi_used: SDI_FORMAT.test(sdi) ? sdi : sdi.replace(/^[ -]+|[ -]+$/g, ''),
      contact_info: text(h.contact_info) || '',
      extra_info: text(h.extra_info) || '',
      segments,
      warnings: reportWarnings(h, segments).concat(
        buckets.size ? [[BUCKET_READ, [...buckets].map(([shown, [low, high]]) => shown + ' as ' + low + ' to ' + high).join(', ')]] : [],
        body.flatMap((s, i) => (s && typeof s === 'object' && typeof s.segment === 'string'
        ? [['segment is a string; section 5.2.2 says a list of strings. Read as a one-item list', 'body[' + i + ']']] : [])),
      segments.flatMap((g, i) => (g.path.length > MAX_SEGMENT_PARTS
        ? [['segment has ' + g.path.length + ' parts; section 4.3 allows four. Read as given', 'body[' + i + ']']] : []))),
      // Section 8: the report's date is its ending date, in UTC
      day,
    };
  }

  // One label as Punycode (RFC 3492 section 6.3), as Python's punycode codec writes it
  function punycode(label) {
    const cps = [...label].map((c) => c.codePointAt(0));
    let out = cps.filter((c) => c < 128).map((c) => String.fromCharCode(c)).join('');
    const basic = out.length;
    if (basic) out += '-';
    const digit = (d) => String.fromCharCode(d < 26 ? 97 + d : 22 + d);
    let n = 128; let delta = 0; let bias = 72;
    for (let h = basic; h < cps.length; delta++, n++) {
      const m = cps.reduce((least, c) => (c >= n && c < least ? c : least), Infinity);
      delta += (m - n) * (h + 1);
      n = m;
      for (const c of cps) {
        if (c < n) delta++;
        if (c !== n) continue;
        let q = delta;
        for (let k = 36; ; k += 36) {
          const t = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
          if (q < t) break;
          out += digit(t + ((q - t) % (36 - t)));
          q = Math.floor((q - t) / (36 - t));
        }
        out += digit(q);
        // Bias adaptation (section 6.1)
        delta = Math.floor(delta / (h === basic ? 700 : 2));
        delta += Math.floor(delta / (h + 1));
        let k = 0;
        for (; delta > 455; k += 36) delta = Math.floor(delta / 35);
        bias = k + Math.floor((36 * delta) / (delta + 38));
        delta = 0;
        h++;
      }
    }
    return out;
  }
  // DNS names compare without case, and bücher.example is xn--bcher-kva.example.
  // The same rule as report.py name_key, step for step: only names of letters, digits, dots
  // and hyphens are converted; each character in lower case, NFKC, then every label that is
  // not ASCII as xn-- and its Punycode. ß and final sigma stay letters of their own. The
  // browser's URL parser is not used: it reads some names as IPv4 and refuses others.
  const PLAIN_NAME = /^[\p{L}\p{N}.-]+$/u;
  const isAscii = (t) => /^[\x00-\x7f]*$/.test(t);
  function nameKey(domain) {
    const d = domain.toLowerCase();
    if (isAscii(d) || !PLAIN_NAME.test(d)) return d;
    let n = domain;
    // Twice, since NFKC can bring back a capital (a script H becomes H); character by
    // character, so a capital sigma is a small sigma wherever it stands
    for (let i = 0; i < 2; i++) n = [...n].map((c) => c.toLowerCase()).join('').normalize('NFKC');
    if (!PLAIN_NAME.test(n)) return d;
    return n.split('.').map((label) => (isAscii(label) ? label : 'xn--' + punycode(label))).join('.');
  }
  const streamKey = (r) => [r.source, nameKey(r.dkim_domain), r.dkim_selector.toLowerCase()];
  // Section 5.2.1 requires source and version; a report without one is still read, with a warning
  const MISSING_HEADER = {
    source: 'header.source is missing (section 5.2.1); read, with the provider shown as unknown',
    version: 'header.version is missing (section 5.2.1); read',
  };
  function reportWarnings(h, segments) {
    const out = [];
    for (const name of ['source', 'version']) {
      if (h[name] === null || h[name] === undefined) out.push([MISSING_HEADER[name], '']);
    }
    if (!('sdi_used' in h)) out.push(['no sdi_used field; section 5.2.1 requires N/A when no SDI is used', '']);
    else {
      const raw = h.sdi_used;
      if (!(raw === 'N/A' || raw === 'N/F' || (typeof raw === 'string' && SDI_FORMAT.test(raw)))) {
        out.push(['sdi_used is not N/A, N/F, or the sdi value as published in DNS (section 5.2.1)', JSON.stringify(raw)]);
      }
    }
    for (const name of ['contact_info', 'extra_info']) {
      if (h[name] !== null && h[name] !== undefined && text(h[name]) === null) out.push(['header.' + name + ' is not text or a number (section 5.2.1); ignored', '']);
    }
    const keys = (attr) => [...new Set(segments.flatMap((g) => Object.keys(g[attr])))].sort(cmp);
    for (const k of keys('classification')) {
      if (!NAMED_CLASSIFICATION.includes(k)) out.push(['classification key ' + JSON.stringify(k) + ' is not one section 6 names (inbox, unwanted, forwarded, promotional); read as given', '']);
    }
    for (const k of keys('engagement')) {
      if (!ENGAGEMENT_NAMES.includes(k)) out.push(['engagement key ' + JSON.stringify(k) + ' is not positive, neutral or negative (section 5.2.2); read as given', '']);
    }
    return out.concat(bodyWarnings(h, segments));
  }

  // The body against the draft and against its own header (report.py _body_warnings): the same
  // segment twice (section 5.3), an empty part (4.3.1), and sdi_used that disagrees with the
  // body (5.2.1 and 5.3)
  const DUPLICATE_SEGMENT = 'the same segment appears more than once in one report (section 5.3); their counts were summed';
  const EMPTY_PART = 'segment has an empty part, which section 4.3.1 says makes the SDI invalid; read as given';
  const SEGMENTS_NO_SDI = 'segments in the body, though sdi_used says no SDI was used (sections 5.2.1 and 5.3); read as given';
  const FLAT_WITH_SDI = 'sdi_used names an SDI, but the body is not split into segments (sections 5.2.1 and 5.3); read as given';
  // A segment as the tables write it: its parts with " / ", or "all mail" for a flat one
  const segmentName = (path) => path.map((p) => p || '(blank)').join(' / ') || 'all mail';
  function bodyWarnings(h, segments) {
    const out = [];
    const seen = new Set();
    for (const g of segments) {
      const k = JSON.stringify(g.path);
      if (seen.has(k)) { out.push([DUPLICATE_SEGMENT, segmentName(g.path)]); break; }
      seen.add(k);
    }
    segments.forEach((g, i) => { if (g.path.includes('')) out.push([EMPTY_PART, 'body[' + i + ']']); });
    if ('sdi_used' in h && segments.length) {
      // Only a well-formed value names an SDI; any other has its own warning
      const named = typeof h.sdi_used === 'string' && SDI_FORMAT.test(h.sdi_used);
      const split = segments.some((g) => g.path.length);
      if (split && !named) out.push([SEGMENTS_NO_SDI, '']);
      else if (named && !split) out.push([FLAT_WITH_SDI, '']);
    }
    return out;
  }

  const keyOf = (r) => JSON.stringify(streamKey(r).concat([r.day]));

  // A backslash escape in JSON text. A \uD800 to \uDFFF escape that is not half of a pair is a
  // lone surrogate: valid JSON, but no character. Both readers read it as U+FFFD (report.py
  // _no_lone_surrogates), so sorting and output agree. Each backslash takes the character after
  // it, so an escaped backslash is never read as the start of an escape.
  const ESCAPE = /\\(?:u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|(u[dD][89a-fA-F][0-9a-fA-F]{2})|[\s\S])/g;
  const noLoneSurrogates = (t) => (/\\u[dD][89a-fA-F]/.test(t) ? t.replace(ESCAPE, (m, lone) => (lone ? '\\ufffd' : m)) : t);

  // Each report in a document, or the reason it cannot be read, so one bad
  // report does not cost the rest of the file
  function parseItems(bytes) {
    let doc;
    try {
      doc = JSON.parse(noLoneSurrogates(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    } catch (e) {
      throw new ReportError(e instanceof RangeError ? TOO_DEEP : 'not valid JSON, which section 5 requires: ' + e.message);
    }
    const items = Array.isArray(doc) ? doc : [doc];
    if (!items.length) throw new ReportError('empty list');
    return items.map((o) => {
      if (tooDeep(o)) return new ReportError(TOO_DEEP);
      try { return report(o); } catch (e) {
        if (e instanceof ReportError) return e;
        // The stack ran out on a deeply nested value: this report is refused, the rest of the file is not
        if (e instanceof RangeError) return new ReportError(TOO_DEEP);
        throw e;
      }
    });
  }

  function parse(bytes) {
    const items = parseItems(bytes);
    for (const r of items) if (r instanceof ReportError) throw r;
    return items;
  }

  // ---- load.py ----

  // Bytes to a string with one char per byte, so MIME parsing never mangles binary
  function latin1(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    return s;
  }
  function bytesOf(s) {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
    return out;
  }
  const isGzip = (b) => b.length > 1 && b[0] === 0x1f && b[1] === 0x8b;

  const BAD_GZIP = 'not a readable gzip file';
  const TOO_BIG_UNPACKED = 'larger than 10 MB unpacked';
  const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CODE_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  // A canonical Huffman code from its code lengths: how many codes of each length, and the
  // symbols in code order. A code that uses more than its bits allow is refused, and so is
  // one that leaves some unused, as zlib refuses it: only a lone one-bit code may be
  // incomplete, and never the code for the code lengths (codes true).
  function huffman(lengths, codes) {
    const count = new Uint16Array(16);
    for (const l of lengths) count[l]++;
    const offs = new Uint16Array(16);
    let left = 1;
    let longest = 0;
    for (let len = 1; len <= 15; len++) {
      left = left * 2 - count[len];
      if (left < 0) throw new ReportError(BAD_GZIP);
      if (count[len]) longest = len;
      if (len < 15) offs[len + 1] = offs[len] + count[len];
    }
    if (left > 0 && longest && (codes || longest !== 1)) throw new ReportError(BAD_GZIP);
    const symbol = new Uint16Array(lengths.length);
    lengths.forEach((l, sym) => { if (l) symbol[offs[l]++] = sym; });
    return { count, symbol };
  }
  let FIXED = null;
  // One deflate stream (RFC 1951) starting at b[at]: { data, end }, end being the byte after
  // it. The browser's DecompressionStream does not say where a stream ends and refuses any
  // byte after it, so it cannot read a gzip file of several members or one padded with
  // zeros, both of which Python reads. room is how many bytes it may unpack.
  function inflate(b, at, room) {
    const bad = () => new ReportError(BAD_GZIP);
    let out = new Uint8Array(Math.min(room, Math.max(4096, (b.length - at) * 4)));
    let n = 0;
    const put = (byte) => {
      if (n >= room) throw new ReportError(TOO_BIG_UNPACKED);
      if (n === out.length) { const more = new Uint8Array(Math.min(room, out.length * 2)); more.set(out); out = more; }
      out[n++] = byte;
    };
    let buf = 0;
    let have = 0;
    const bits = (need) => {
      while (have < need) {
        if (at >= b.length) throw bad();
        buf |= b[at++] << have;
        have += 8;
      }
      const v = buf & ((1 << need) - 1);
      buf >>>= need;
      have -= need;
      return v;
    };
    const decode = (h) => {
      let code = 0; let first = 0; let index = 0;
      for (let len = 1; len <= 15; len++) {
        code |= bits(1);
        const count = h.count[len];
        if (code - count < first) return h.symbol[index + (code - first)];
        index += count;
        first = (first + count) << 1;
        code <<= 1;
      }
      throw bad();
    };
    for (let last = 0; !last;) {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        // Stored: the rest of this byte is skipped, then a length and its complement
        buf = 0; have = 0;
        if (at + 4 > b.length) throw bad();
        const len = b[at] | (b[at + 1] << 8);
        if ((len ^ 0xffff) !== (b[at + 2] | (b[at + 3] << 8)) || at + 4 + len > b.length) throw bad();
        at += 4;
        for (let i = 0; i < len; i++) put(b[at++]);
        continue;
      }
      if (type === 3) throw bad();
      let lit; let dist;
      if (type === 1) {
        if (!FIXED) {
          const l = new Uint8Array(288).fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280);
          // 32 distance codes fill the five bits; the last two are never valid (ds > 29 below)
          FIXED = [huffman(l), huffman(new Uint8Array(32).fill(5))];
        }
        [lit, dist] = FIXED;
      } else {
        const nlen = bits(5) + 257; const ndist = bits(5) + 1; const ncode = bits(4) + 4;
        if (nlen > 286 || ndist > 30) throw bad();
        const cl = new Uint8Array(19);
        for (let i = 0; i < ncode; i++) cl[CODE_ORDER[i]] = bits(3);
        const clh = huffman(cl, true);
        const lens = new Uint8Array(nlen + ndist);
        for (let i = 0; i < lens.length;) {
          const sym = decode(clh);
          if (sym < 16) { lens[i++] = sym; continue; }
          if (sym === 16 && !i) throw bad();
          const prev = sym === 16 ? lens[i - 1] : 0;
          let rep = sym === 16 ? 3 + bits(2) : sym === 17 ? 3 + bits(3) : 11 + bits(7);
          if (i + rep > lens.length) throw bad();
          while (rep--) lens[i++] = prev;
        }
        if (!lens[256]) throw bad();
        lit = huffman(lens.subarray(0, nlen));
        dist = huffman(lens.subarray(nlen));
      }
      for (;;) {
        const sym = decode(lit);
        if (sym < 256) { put(sym); continue; }
        if (sym === 256) break;
        if (sym > 285) throw bad();
        const len = LEN_BASE[sym - 257] + bits(LEN_EXTRA[sym - 257]);
        const ds = decode(dist);
        if (ds > 29) throw bad();
        const back = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
        if (back > n) throw bad();
        for (let i = 0; i < len; i++) put(out[n - back]);
      }
    }
    return { data: out.subarray(0, n), end: at };
  }

  // A gzip file as Python's gzip module reads it (RFC 1952): one member after another, each
  // with its checksum and length checked, and zero bytes after a member skipped as padding
  function gunzipMembers(b) {
    const bad = () => new ReportError(BAD_GZIP);
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const parts = [];
    let size = 0;
    for (let at = 0; at < b.length;) {
      if (at + 10 > b.length || b[at] !== 0x1f || b[at + 1] !== 0x8b || b[at + 2] !== 8) throw bad();
      const flags = b[at + 3];
      at += 10;
      // Extra field, file name, comment, header checksum
      if (flags & 4) { if (at + 2 > b.length) throw bad(); at += 2 + view.getUint16(at, true); }
      for (const flag of [8, 16]) if (flags & flag) { at = b.indexOf(0, at) + 1; if (!at) throw bad(); }
      if (flags & 2) at += 2;
      const member = inflate(b, at, MAX_BYTES - size);
      at = member.end;
      if (at + 8 > b.length || view.getUint32(at, true) !== crc32(member.data) || view.getUint32(at + 4, true) !== member.data.length) throw bad();
      at += 8;
      parts.push(member.data);
      size += member.data.length;
      while (at < b.length && b[at] === 0) at++;
    }
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(size);
    let to = 0;
    for (const p of parts) { out.set(p, to); to += p.length; }
    return out;
  }

  // Without a format, a gzip file; with 'deflate-raw', one zip member
  async function gunzip(bytes, format, room) {
    if (!format) return gunzipMembers(bytes);
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format)).getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > (room || MAX_BYTES)) throw new ReportError(TOO_BIG_UNPACKED);
        chunks.push(value);
      }
    } catch (e) {
      reader.cancel().catch(() => {});
      throw e instanceof ReportError ? e : new ReportError(BAD_GZIP);
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
  }

  // Header parameters. RFC 2231: name*=charset'lang'%XX is percent-encoded, and a long value
  // may be split into name*0, name*1 (each "name*N*" when encoded), joined in numeric order.
  function params(value) {
    const out = Object.create(null);
    const parts = Object.create(null);
    const re = /;\s*([\w.*-]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;\s]*)/g;
    let m;
    while ((m = re.exec(value))) {
      let v = m[2];
      if (v.startsWith('"')) v = v.slice(1, -1).replace(/\\(.)/g, '$1');
      const k = m[1].toLowerCase();
      const cont = /^(.+?)\*(\d+)(\*?)$/.exec(k);
      if (cont) {
        (parts[cont[1]] = parts[cont[1]] || []).push({ n: Number(cont[2]), v, encoded: cont[3] === '*' });
        continue;
      }
      if (k.endsWith('*')) {
        const name = k.slice(0, -1);
        try { v = decodeURIComponent(v.replace(/^[^']*'[^']*'/, '')); } catch (e) { /* keep raw */ }
        out[name] = v;
      } else out[k] = v;
    }
    for (const [name, list] of Object.entries(parts)) {
      if (name in out) continue;
      list.sort((x, y) => x.n - y.n);
      // Encoded pieces are decoded together, so a character split across pieces survives
      let joined = '';
      let pending = '';
      const flush = () => {
        try { joined += decodeURIComponent(pending); } catch (e) { joined += pending; }
        pending = '';
      };
      list.forEach((p, i) => {
        if (p.encoded) pending += i === 0 ? p.v.replace(/^[^']*'[^']*'/, '') : p.v;
        else { flush(); joined += p.v; }
      });
      flush();
      out[name] = joined;
    }
    return out;
  }

  // Header text as Python's email package gives it, in two steps. First, bytes past ASCII
  // sent as they are (a header line is one char per byte here) are read as UTF-8.
  const rawUtf8 = (s) => (/[\x80-\xff]/.test(s) ? new TextDecoder().decode(bytesOf(s)) : s);
  // Then RFC 2047 encoded words (=?charset?B or Q?text?=) are decoded, with the space between
  // two words in a row dropped. A provider name or signing domain outside ASCII has to travel
  // as one, and some mailers encode every attachment name.
  const ENCODED_WORD = '=\\?[^?\\s]+\\?[bBqQ]\\?[^?\\s]*\\?=';
  const BETWEEN_WORDS = new RegExp('(' + ENCODED_WORD + ')\\s+(?=' + ENCODED_WORD + ')', 'g');
  function headerWords(s) {
    if (!s.includes('=?')) return s;
    return s.replace(BETWEEN_WORDS, '$1').replace(/=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g, (all, charset, how, text) => {
      try {
        const raw = how === 'b' || how === 'B' ? atob(text) : decodeQP(text.replace(/_/g, ' '));
        return new TextDecoder(charset.split('*')[0]).decode(bytesOf(raw));
      } catch (e) { return all; }
    });
  }

  function decodeQP(s) {
    return s.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  }

  // A report email nests two or three parts deep. One nested deeper than this is refused, not
  // walked part by part (load.py MAX_MIME_DEPTH), so a crafted message cannot hide a report
  // past the limit or make the page recurse without end.
  const MAX_MIME_DEPTH = 20;
  const TOO_DEEP_MAIL = 'parts nested more than ' + MAX_MIME_DEPTH + ' deep; a report email needs two or three';

  // One email (as a latin1 string) to its leaf parts, descending into attached emails
  function mimeParts(raw, out, depth, owner) {
    if (depth > MAX_MIME_DEPTH) throw new ReportError(TOO_DEEP_MAIL);
    const split = /\r?\n\r?\n/.exec(raw);
    const head = split ? raw.slice(0, split.index) : raw;
    const body = split ? raw.slice(split.index + split[0].length) : '';
    const fields = {};
    for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
      const c = line.indexOf(':');
      if (c > 0) {
        const name = line.slice(0, c).trim().toLowerCase();
        if (!(name in fields)) fields[name] = line.slice(c + 1).trim();
      }
    }
    const ctypeField = fields['content-type'] || 'text/plain';
    const ctype = ctypeField.split(';')[0].trim().toLowerCase() || 'text/plain';
    if (!owner) owner = { subject: headerWords(rawUtf8(fields.subject || '')).split(/\s+/).filter(Boolean).join(' '), ctype };
    const cp = params(ctypeField);
    if (ctype.startsWith('multipart/') && cp.boundary) {
      const esc = cp.boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp('(?:^|\\r?\\n)--' + esc + '(--)?[ \\t]*(?:\\r?\\n|$)', 'g');
      const marks = [];
      let m;
      while ((m = re.exec(body))) {
        marks.push({ start: m.index, end: m.index + m[0].length, close: !!m[1] });
        if (m[1]) break;
        if (m[0].length === 0) re.lastIndex++;
      }
      // Text before the first delimiter is the preamble; after the closing one, the epilogue
      for (let i = 0; i < marks.length; i++) {
        if (marks[i].close) break;
        // No closing delimiter: the last part runs to the end, as Python reads it
        mimeParts(body.slice(marks[i].end, i + 1 < marks.length ? marks[i + 1].start : body.length), out, depth + 1, owner);
      }
      return out;
    }
    if (ctype === 'message/rfc822') return mimeParts(body, out, depth + 1, null);
    const disp = fields['content-disposition'] || '';
    const dp = params(rawUtf8(disp));
    const enc = (fields['content-transfer-encoding'] || '').trim().toLowerCase();
    let data;
    if (enc === 'base64') {
      try { data = bytesOf(atob(body.replace(/[^A-Za-z0-9+/=]/g, '').replace(/=+(?=[^=])/g, ''))); } catch (e) { data = new Uint8Array(0); }
    } else if (enc === 'quoted-printable') data = bytesOf(decodeQP(body));
    else data = bytesOf(body);
    const name = headerWords(dp.filename || params(rawUtf8(ctypeField)).name || '');
    out.push({
      name,
      filename: name.toLowerCase(),
      ctype,
      owner,
      attachment: disp.split(';')[0].trim().toLowerCase() === 'attachment',
      data,
    });
    return out;
  }

  // Yield [label, report JSON bytes] for each report attached to one email
  async function attachments(raw, label) {
    const found = [];
    for (const p of mimeParts(raw, [], 0, null)) {
      const where = label + ' (' + (p.filename || p.ctype) + ')';
      if (p.data.length > MAX_BYTES) throw new ReportError(where + ' is larger than 10 MB');
      const mail = (gz) => ({ name: p.name, ctype: p.ctype, gz, subject: p.owner.subject, msgCtype: p.owner.ctype });
      if (p.filename.endsWith('.gz') || p.ctype === 'application/gzip' || p.ctype === 'application/x-gzip' || isGzip(p.data)) {
        found.push([where, await gunzip(p.data), mail(true)]);
      } else if (p.filename.endsWith('.json') || p.ctype === 'application/json' || (p.attachment && /^\s*[[{]/.test(latin1(p.data.subarray(0, 64))))) {
        // By name or type, or an attachment of unhelpful type that is a JSON array or object
        found.push([where, p.data, mail(false)]);
      }
    }
    return found;
  }

  // ---- zip, as Python's zipfile reads it ----

  let CRC_TABLE = null;
  function crc32(b) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
    }
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // The central directory: [{ name, flags, method, crc, csize, usize, offset }]
  function zipEntries(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let end = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
    if (end < 0) throw new ReportError('not a readable zip file');
    const count = v.getUint16(end + 10, true);
    let at = v.getUint32(end + 16, true);
    const out = [];
    for (let k = 0; k < count; k++) {
      if (at + 46 > b.length || v.getUint32(at, true) !== 0x02014b50) throw new ReportError('not a readable zip file');
      const flags = v.getUint16(at + 8, true);
      const nlen = v.getUint16(at + 28, true);
      const raw = b.subarray(at + 46, at + 46 + nlen);
      // shortcut: names without the UTF-8 flag are read as Latin-1, where zipfile uses cp437; both agree on ASCII
      const name = flags & 0x800 ? new TextDecoder().decode(raw) : latin1(raw);
      out.push({ name, flags, method: v.getUint16(at + 10, true), crc: v.getUint32(at + 16, true), csize: v.getUint32(at + 20, true), usize: v.getUint32(at + 24, true), offset: v.getUint32(at + 42, true) });
      at += 46 + nlen + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
    }
    return out;
  }

  // room is how many bytes it may unpack: MAX_BYTES for a report file, more for a mailbox
  async function unzipEntry(b, e, room) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (e.offset + 30 > b.length || v.getUint32(e.offset, true) !== 0x04034b50) throw new ReportError('bad entry');
    const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
    const comp = b.subarray(start, start + e.csize);
    if (comp.length !== e.csize) throw new ReportError('bad entry');
    let data;
    if (e.method === 0) data = comp;
    else if (e.method === 8) data = await gunzip(comp, 'deflate-raw', room);
    else throw new ReportError('bad entry');
    if (data.length !== e.usize || crc32(data) !== e.crc) throw new ReportError('bad entry');
    return data;
  }

  // Each report file in a zip, in name order, as { skip: [label, reason] }, the result of
  // use(label, bytes), or { mbox: [label, bytes] } for a mailbox export in it, such as Google
  // Takeout's Mail/<label>.mbox or Apple Mail's Name.mbox/mbox (load.py _zip). Members unpack in
  // parallel, and a bad one is skipped, not fatal.
  const NESTED_ZIP = 'a zip inside a zip is not read; unzip it first';
  const EMPTY_ZIP = 'no report files in the zip';
  const ZIPPED_MBOX_TOO_LARGE = 'larger than 256 MB unpacked, more than the page reads from a zip; unzip it, or the command line reads it';
  async function zipFiles(name, bytes, use) {
    // __MACOSX holds Finder metadata copies named like the real files
    const members = zipEntries(bytes).filter((e) => !e.name.endsWith('/') && !e.name.startsWith('__MACOSX/') && wanted(e.name))
      .sort((a, b) => cmp(a.name, b.name));
    if (members.length > MAX_ZIP_ENTRIES) throw new ReportError('more than ' + fmt(MAX_ZIP_ENTRIES) + ' report files in one zip');
    if (!members.length) throw new ReportError(EMPTY_ZIP);
    return Promise.all(members.map(async (e) => {
      const label = name + '/' + e.name;
      const box = isMbox(e.name);
      if (e.name.toLowerCase().endsWith('.zip')) return { skip: [label, NESTED_ZIP] };
      if (e.flags & 1) return { skip: [label, 'encrypted in the zip'] };
      // Stored and deflate only: a browser has no bzip2 or LZMA, and load.py skips them to match
      if (e.method !== 0 && e.method !== 8) return { skip: [label, 'packed in the zip with a method this reader does not unpack, such as bzip2 or LZMA; zip it again the standard way'] };
      if (box && e.usize > MAX_MESSAGE) return { skip: [label, ZIPPED_MBOX_TOO_LARGE] };
      if (!box && e.usize > MAX_BYTES) return { skip: [label, 'larger than 10 MB'] };
      let data;
      try { data = await unzipEntry(bytes, e, box ? MAX_MESSAGE : MAX_BYTES); } catch (err) {
        if (!(err instanceof ReportError)) throw err;
        return { skip: [label, 'could not be unpacked from the zip'] };
      }
      return box ? { mbox: [label, data] } : use(label, data);
    }));
  }

  // Apple Mail exports a folder "Name.mbox" holding a file named just "mbox"
  const baseName = (name) => name.split('/').pop().toLowerCase();
  const isMbox = (name) => baseName(name) === 'mbox' || baseName(name).endsWith('.mbox');
  const wanted = (name) => SUFFIXES.some((s) => baseName(name).endsWith(s)) || isMbox(name);

  // Like Python's mailbox.mbox: every line starting "From " opens a message. The mailbox is
  // split on its bytes and each message is returned as a view of them, so a mailbox is never
  // one string: a string holds about 512 MB at most, and a whole mailbox export can be larger.
  const FROM = [0x46, 0x72, 0x6f, 0x6d, 0x20];
  function mboxMessages(b) {
    const starts = [];
    for (let i = 0; i >= 0 && i < b.length; i = b.indexOf(10, i) + 1 || -1) {
      if (FROM.every((c, j) => b[i + j] === c)) starts.push(i);
    }
    return starts.map((at, i) => {
      const end = i + 1 < starts.length ? starts[i + 1] : b.length;
      const nl = b.indexOf(10, at);
      return b.subarray(nl < 0 || nl >= end ? end : nl + 1, end);
    });
  }
  const NO_MESSAGES = 'no messages found; a mailbox export starts each message with a From line';
  // One message is read as a string, so it has to fit in one with room to spare
  const MAX_MESSAGE = 256 * 1024 * 1024;
  const MESSAGE_TOO_LARGE = 'larger than 256 MB, more than the page reads in one message; the command line reads it';
  // A file the browser could not hand over at all (ui/app.js readAll): bytes is null
  const FILE_TOO_LARGE = 'too large for the browser to read; the command line reads it, or export a smaller mailbox';

  // Counts, and the lower bounds of those given as a range, compared without regard to key
  // order, as Python compares dicts
  const canon = (segs) => JSON.stringify(segs.map((g) => [g.path,
    ...[g.classification, g.engagement, g.low.classification, g.low.engagement].map((o) => Object.keys(o).sort().map((k) => [k, o[k]]))]));
  function differs(kept, dropped) {
    if (kept.version !== dropped.version) return ', version ' + (kept.version || 'none') + ' kept, version ' + (dropped.version || 'none') + ' dropped';
    return canon(kept.segments) !== canon(dropped.segments) ? ', with different counts' : ', same counts';
  }

  const DUPLICATE_DAY = 'the same day came twice from one provider; the later copy replaced the earlier one, ' +
    'as section 8.2 says. Later means read later: arrival order in a mailbox, name order for files';
  // Characters a file name cannot hold on common systems; "Comcast/Xfinity" and a "*" roll-up
  // selector both carry one, and section 8 only says to remove spaces
  const UNSAFE = '/\\:*?"<>|';
  const NAME_UNSAFE = 'attachment name stands in for a character a file name cannot hold, such as / or *; ' +
    'section 8 does not say how to write those';
  const SUBJECT_UNSAFE = 'subject stands in for / or * as a file name must, though section 8 gives the source ' +
    'and selector as they are';
  // Python lowercases the same way (str.lower)
  const fold = (t) => t.toLowerCase();
  function loose(expected, actual) {
    const pattern = [...fold(expected)].map((c) => (UNSAFE.includes(c) ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
    return new RegExp('^' + pattern + '$', 'su').test(fold(actual));
  }
  // Section 8: the ending date, then domain, selector and source with spaces removed
  // Section 8 of -02 says the message MUST be multipart/mixed; -01 said multipart/report, which
  // providers still send, so both are read without a warning
  const MESSAGE_TYPES = ['multipart/mixed', 'multipart/report'];
  // A note that ended section 8 of -01 proposed "!" or an empty field in place of the selector
  // when the destination was found through a wildcard record. -02 dropped the note, so a name
  // written that way no longer follows section 8. It is still read, with a warning that says
  // where the form came from, since a provider that followed -01 may still send it.
  const SELECTOR_STANDINS = ['!', ''];
  const SELECTOR_STANDIN = 'writes "!" or nothing in place of the selector; a note in -01 proposed that ' +
    'and -02 dropped it, so section 8 gives the selector itself';
  // The draft proposes nothing for a rolled-up domain (header "*.example.org"). The same
  // stand-ins and "*" in place of the whole domain are read with a warning: the name then no
  // longer says which domain the report is for.
  const DOMAIN_STANDINS = ['!', '', '*'];
  const DOMAIN_STANDIN = 'stands in for the whole rolled-up domain; section 8 does not say how to name a ' +
    'report for one';
  // Section 8 bases for a report: the one the section gives, then the bases with a -01 stand-in
  // for the selector, then the bases that stand in for the whole of a rolled-up domain
  function reportNames(r) {
    const sels = [...new Set([r.dkim_selector].concat(SELECTOR_STANDINS))];
    const src = r.source.replace(/ /g, '');
    const bases = (doms) => doms.flatMap((d) => sels.map((s) => r.day.replace(/-/g, '') + '_' + d + '_' + s + '_' + src));
    const [own, ...standins] = bases([r.dkim_domain]);
    return [own, standins, r.dkim_domain.startsWith('*.') ? bases(DOMAIN_STANDINS) : []];
  }

  function mailWarnings(mail, items) {
    const out = [];
    if (!MESSAGE_TYPES.includes(mail.msgCtype)) out.push(['message Content-Type is not multipart/mixed (section 8)', mail.msgCtype]);
    const want = mail.gz ? 'application/gzip' : 'application/json';
    if (mail.ctype !== want) out.push(['attachment Content-Type is not application/json, or application/gzip when compressed (sections 8 and 8.1)', mail.ctype]);
    if (items.length > 1) out.push(['one attachment holds several reports; the section 8 name and subject fit one', items.length + ' reports']);
    else if (!(items[0] instanceof ReportError)) {
      const [base, standins, rolled] = reportNames(items[0]);
      const bases = [base].concat(standins);
      const ext = mail.gz ? '.json.gz' : '.json';
      const file = base + ext;
      if (fold(mail.name) === fold(file)) { /* matches */ } else if (standins.some((b) => fold(mail.name) === fold(b + ext))) out.push(['attachment name ' + SELECTOR_STANDIN, mail.name + '; section 8 gives ' + file]);
      else if (rolled.some((b) => fold(mail.name) === fold(b + ext))) out.push(['attachment name ' + DOMAIN_STANDIN, mail.name + '; section 8 gives ' + file]);
      else if (bases.concat(rolled).some((b) => loose(b + ext, mail.name))) out.push([NAME_UNSAFE, mail.name + '; section 8 gives ' + file]);
      else out.push(['attachment name does not follow section 8: <yyyymmdd>_<DKIM domain>_<DKIM selector>_<source>.json', (mail.name || '(none)') + '; expected ' + file]);
      const subj = 'APRF: ' + base;
      if (fold(mail.subject) === fold(subj)) { /* matches */ } else if (standins.some((b) => fold(mail.subject) === fold('APRF: ' + b))) out.push(['subject ' + SELECTOR_STANDIN, mail.subject + '; section 8 gives ' + subj]);
      else if (rolled.some((b) => fold(mail.subject) === fold('APRF: ' + b))) out.push(['subject ' + DOMAIN_STANDIN, mail.subject + '; section 8 gives ' + subj]);
      else if (bases.concat(rolled).some((b) => loose('APRF: ' + b, mail.subject))) out.push([SUBJECT_UNSAFE, mail.subject + '; section 8 gives ' + subj]);
      else out.push(['subject does not follow section 8: APRF: <yyyymmdd>_<DKIM domain>_<DKIM selector>_<source>', (mail.subject || '(none)') + '; expected ' + subj]);
    }
    return out;
  }

  async function sha256(bytes) {
    const subtle = (root.crypto && root.crypto.subtle) || require('crypto').webcrypto.subtle;
    return latin1(new Uint8Array(await subtle.digest('SHA-256', bytes)));
  }

  // Files are read in name order: by full path, one UTF-16 code unit at a time (what < compares),
  // which load.py name_order matches. Pass the files to load() through this.
  const sortFiles = (files) => files.slice().sort((a, b) => cmp(a.name, b.name));

  // Every Outlook .msg file is an OLE compound file, which starts with these eight bytes; it is not
  // JSON, so the draft has nothing to do with why it is refused (load.py OUTLOOK_MSG)
  const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  const OUTLOOK_MSG = 'an Outlook .msg file or another Microsoft compound file, which this reader does not open; ' +
    'save the message as .eml, or save the report attachment';

  // files: [{ name, bytes }] in the order to read them. Returns { reports, skipped }.
  async function load(files) {
    // warnings: [warning, detail, where]; copies: files whose report bytes were already read
    const out = { reports: [], skipped: [], warnings: [], copies: 0 };
    const parsed = new Map();
    const seenKeys = new Map();

    // Whether reading these reports again would change nothing: for each day they hold, the
    // copy kept is still the last one they give for that day (load.py current)
    function current(items) {
      const last = new Map();
      for (const r of items) if (!(r instanceof ReportError)) last.set(keyOf(r), r);
      return [...last].every(([k, r]) => seenKeys.has(k) && seenKeys.get(k)[1] === r);
    }

    function add(where, data, mail, digest) {
      const seen = parsed.has(digest);
      if (!seen) {
        try { parsed.set(digest, parseItems(data)); } catch (e) {
          if (!(e instanceof ReportError)) throw e;
          parsed.set(digest, e);
        }
      }
      const items = parsed.get(digest);
      // A file read before is a copy only while what it holds is what is kept. After a changed
      // copy of the same day (A, then B, then A again), A is the later copy and replaces B.
      const copy = seen && (items instanceof ReportError || current(items));
      // An email is checked even when its report was already read from another file
      if (mail && !(items instanceof ReportError)) for (const [w, d] of mailWarnings(mail, items)) out.warnings.push([w, d, where]);
      if (copy) { out.copies++; return; }
      if (items instanceof ReportError) { out.skipped.push([where, items.message]); return; }
      items.forEach((r, i) => {
        const label = items.length > 1 ? where + ' report ' + (i + 1) : where;
        if (r instanceof ReportError) { out.skipped.push([label, r.message]); return; }
        for (const [w, d] of r.warnings) out.warnings.push([w, d, label]);
        // Section 8.2: a later report for the same name and day overwrites the earlier.
        // version marks a difference, not an order, so read order decides.
        const k = keyOf(r);
        if (seenKeys.has(k)) {
          const [firstLabel, first] = seenKeys.get(k);
          out.warnings.push([DUPLICATE_DAY, firstLabel + ' replaced' + differs(r, first), label]);
          out.reports[out.reports.indexOf(first)] = r;
        } else out.reports.push(r);
        seenKeys.set(k, [label, r]);
      });
    }

    // [label, report JSON bytes, how it arrived] for each report in one file's bytes
    async function payloadsOf(name, bytes) {
      if (bytes.length > MAX_BYTES) throw new ReportError('larger than 10 MB');
      if (OLE.every((c, i) => bytes[i] === c)) throw new ReportError(OUTLOOK_MSG);
      if (name.toLowerCase().endsWith('.eml')) {
        const found = await attachments(latin1(bytes), name);
        if (!found.length) throw new ReportError('no report attachment, which section 8 calls for');
        return found;
      }
      return isGzip(bytes) ? [[name, await gunzip(bytes), null]] : [[name, bytes, null]];
    }

    // Unpacking and hashing are independent per file, so they run in parallel; the results
    // are then applied in file order, so the summary never depends on which finished first
    async function prepare(label, bytes) {
      try {
        const payloads = await payloadsOf(label, bytes);
        return { label, payloads: await Promise.all(payloads.map(async ([w, d, m]) => [w, d, m, await sha256(d)])) };
      } catch (e) {
        if (!(e instanceof ReportError)) throw e;
        return { skip: [label, e.message] };
      }
    }
    const apply = (r) => {
      if (r.skip) out.skipped.push(r.skip);
      else for (const [w, d, m, digest] of r.payloads) add(w, d, m, digest);
    };
    const ready = await Promise.all(files.map(async ({ name, bytes }) => {
      if (!bytes) return { skip: [name, FILE_TOO_LARGE] };
      if (isMbox(name)) return null;
      if (!baseName(name).endsWith('.zip')) return prepare(name, bytes);
      try { return { zip: await zipFiles(name, bytes, prepare) }; } catch (e) {
        if (!(e instanceof ReportError)) throw e;
        return { skip: [name, e.message] };
      }
    }));

    // A mailbox export, read one message at a time, with one skip line for all mail with no
    // report attached; only its attachments are size-checked, since an mbox can be large
    async function readMbox(name, bytes) {
      let without = 0;
      const msgs = mboxMessages(bytes);
      if (!msgs.length) {
        // No line starts "From ": often one saved email named .mbox, which is read as that email
        const found = bytes.length > MAX_BYTES ? [] : await attachments(latin1(bytes), name);
        if (!found.length) out.skipped.push([name, NO_MESSAGES]);
        for (const [w, d, m] of found) add(w, d, m, await sha256(d));
        return;
      }
      for (let i = 0; i < msgs.length; i++) {
        const label = name + ' message ' + (i + 1);
        if (msgs[i].length > MAX_MESSAGE) {
          out.skipped.push([label, MESSAGE_TOO_LARGE]);
          continue;
        }
        let found;
        try { found = await attachments(latin1(msgs[i]), label); } catch (e) {
          if (!(e instanceof ReportError)) throw e;
          out.skipped.push([label, e.message]);
          continue;
        }
        if (!found.length) without++;
        for (const [w, d, m] of found) add(w, d, m, await sha256(d));
      }
      if (without) out.skipped.push([name, without + ' message' + (without === 1 ? '' : 's') + ' with no report attached']);
    }
    const readSafely = async (name, bytes) => {
      try { await readMbox(name, bytes); } catch (e) {
        if (!(e instanceof ReportError)) throw e;
        out.skipped.push([name, e.message]);
      }
    };

    for (let fi = 0; fi < files.length; fi++) {
      const { name, bytes } = files[fi];
      const r = ready[fi];
      if (r && r.zip) {
        for (const member of r.zip) { if (member.mbox) await readSafely(...member.mbox); else apply(member); }
      } else if (r) apply(r);
      else await readSafely(name, bytes);
    }
    return out;
  }

  // A name for pasted text, so it is read like a file: a report's JSON, or a whole
  // email such as Gmail's Show original, attachment and all (load.py pasted_name)
  function pastedName(bytes) {
    let i = 0;
    while (i < bytes.length && [9, 10, 13, 32].includes(bytes[i])) i++;
    if (bytes[i] === 0x5b || bytes[i] === 0x7b) return 'pasted.json';
    return isGzip(bytes) ? 'pasted.json.gz' : 'pasted.eml';
  }

  // ---- summary.py ----

  const ms = (day) => Date.parse(day + 'T00:00:00Z');
  const addDays = (day, n) => new Date(ms(day) + n * DAY_MS).toISOString().slice(0, 10);
  const between = (a, b) => Math.round((ms(b) - ms(a)) / DAY_MS);
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  function names(byDay, attr, order) {
    const seen = new Set();
    for (const r of byDay.values()) for (const s of r.segments) for (const k of Object.keys(s[attr])) seen.add(k);
    return order.filter((k) => seen.has(k)).concat([...seen].filter((k) => !order.includes(k)).sort(cmp));
  }

  const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };

  // domain and selector as the stream's first report writes them; domainKey is the form it is
  // grouped by (summary.py Stream)
  function stream(source, domainKey, byDay) {
    const days = [...byDay.keys()].sort(cmp);
    const head = byDay.get(days[0]);
    const s = { source, domain: head.dkim_domain, domainKey, selector: head.dkim_selector, byDay, days, first: days[0], last: days[days.length - 1] };
    // The domain as written, with the form it is grouped by when that looks different
    s.heading = s.domain.toLowerCase() === domainKey ? s.domain : s.domain + ' (' + domainKey + ')';
    s.missing = between(s.first, s.last) + 1 - days.length;
    s.columns = names(byDay, 'classification', PLACEMENT_NAMES).map((k) => ['classification', k])
      .concat(names(byDay, 'engagement', ENGAGEMENT_NAMES).map((k) => ['engagement', k]));
    // A title per column: its name, and its part when a placement and an engagement count share
    // the name, as "negative (placement)" (summary.py Stream.titles)
    s.titles = s.columns.map(([a, k]) => (s.columns.filter((c) => c[1] === k).length > 1 ? k + ' (' + PART_TITLES[a] + ')' : k));

    // One row per segment per report day; one row per run of days with no report. Beside each
    // value, low is the lower bound of a count the report gives as a range, else null.
    const own = (counts, k) => (Object.hasOwn(counts, k) ? counts[k] : null);
    s.rows = [];
    let prev = null;
    for (const d of days) {
      if (prev !== null && between(prev, d) > 1) s.rows.push({ day: addDays(prev, 1), until: addDays(d, -1), segment: null, values: [], low: [] });
      const segments = byDay.get(d).segments;
      // A report with no segments is a day the provider reported, with nothing to count
      if (!segments.length) s.rows.push({ day: d, until: d, segment: NO_COUNTS_ROW, values: s.columns.map(() => null), low: s.columns.map(() => null) });
      for (const seg of segments) {
        s.rows.push({ day: d, until: d, segment: segmentName(seg.path),
          values: s.columns.map(([a, k]) => own(seg[a], k)), low: s.columns.map(([a, k]) => own(seg.low[a], k)) });
      }
      prev = d;
    }

    // dayValues is [day offset from first, each segment's count] for each report day, a count
    // as [count, the lower bound its report gives or null]; null for a day whose segments do not
    // carry the count, which is missing, not zero. So is a day when a segment leaves out a count
    // it carries on another day: the sum of the rest is not the day's count. A segment that never
    // carries the count, or is not in the day's report, does not do that.
    // series is [day offset, [low, high]]: the sum across segments as the report gives it, low
    // below high only when a count came as a range.
    const valuesOf = [];
    const dayValues = (col) => {
      if (valuesOf[col]) return valuesOf[col];
      const [a, k] = s.columns[col];
      const has = (seg) => Object.hasOwn(seg[a], k);
      const carriers = new Set();
      for (const r of byDay.values()) for (const seg of r.segments) if (has(seg)) carriers.add(JSON.stringify(seg.path));
      return (valuesOf[col] = days.map((d) => {
        const segs = byDay.get(d).segments;
        const have = segs.filter(has).map((seg) => [seg[a][k], own(seg.low[a], k)]);
        const partial = segs.some((seg) => !has(seg) && carriers.has(JSON.stringify(seg.path)));
        return [between(s.first, d), have.length && !partial ? have : null];
      }));
    };
    const seriesOf = [];
    const series = (col) => seriesOf[col] || (seriesOf[col] = dayValues(col).map(([x, have]) => [x, have === null ? null
      : [have.reduce((t, [v, low]) => t + (low === null ? v : low), 0), have.reduce((t, [v]) => t + v, 0)]]));
    // The series without its missing days, each day at its high: the figure the provider sent,
    // or the top of a range. A skipped day leaves a gap in the line.
    s.trend = (col) => series(col).filter((p) => p[1] !== null).map(([x, v]) => [x, v[1]]);
    // The low of each day of trend that came as a range, by day offset (summary.py Stream.lows)
    s.lows = (col) => new Map(series(col).filter(([, v]) => v !== null && v[0] !== v[1]).map(([x, v]) => [x, v[0]]));
    // The whole series, missing days as null, for a view that tells "no count" from "no report"
    s.series = series;

    // The step every count of one part is a multiple of: 100 for Comcast's buckets, 1 for exact
    // counts, 0 when every count is zero. Placement and engagement each have their own, since
    // section 7 buckets engagement "similar to" placement, not with the same size (summary.py
    // Stream.step). A move of one step is rounding, so a change is two of its part's steps.
    const stepOf = (a) => { let t = 0; for (const r of byDay.values()) for (const g of r.segments) for (const v of Object.values(g[a])) t = gcd(t, v); return t; };
    const step = stepOf('classification');
    s.step = step;
    s.engagementStep = stepOf('engagement');
    const minMove = (a) => {
      const t = a === 'classification' ? step : s.engagementStep;
      if (!t) return MIN_MOVE;
      const ranged = [...byDay.values()].some((r) => r.segments.some((g) => Object.keys(g.low[a]).length));
      return ranged ? Math.min(MIN_MOVE, 2 * t) : 2 * t;
    };

    // [least, most] a count can stand for (summary.py Stream.bounds). A count given as a range
    // states its least: low. Any other bucketed count is its bucket's upper bound (section 6),
    // so 700 in steps of 100 is 601 to 700, and 0 is 0.
    const least = (v) => (step <= 1 || !v ? v : v - step + 1);
    s.bounds = (v, low) => [low === null || low === undefined ? least(v) : low, v];
    // The unwanted share (summary.py Stream.share): unwanted as a part of inbox plus unwanted,
    // as [low, high] in tenths of a percent, every share the counts allow. Each list is one
    // count per segment as its bounds. BigInt, since 1000 times a count can pass 2^53.
    const at = {};
    s.columns.forEach(([a, k], i) => { if (a === 'classification') at[k] = i; });
    s.shareCols = Object.hasOwn(at, 'inbox') && Object.hasOwn(at, 'unwanted') ? [at.inbox, at.unwanted] : null;
    // Where the share column goes: after the placement counts, before engagement
    s.shareAt = s.columns.filter(([a]) => a === 'classification').length;
    const big = (list, end) => list.reduce((t, v) => t + BigInt(v[end]), 0n);
    s.share = (unwanted, inbox) => {
      const ul = big(unwanted, 0); const il = big(inbox, 0);
      const u = big(unwanted, 1); const i = big(inbox, 1);
      if (u + i === 0n) return null;
      if (ul === u && il === i) {
        // Exact counts: one figure, rounded to the nearest tenth
        const t = Number((2000n * u + u + i) / (2n * (u + i)));
        return [t, t];
      }
      // The least share is the least unwanted against the most inbox, and the greatest the
      // reverse. A count given as a range can stand for no mail at all, so the two ends where
      // that would divide by zero are said outright: with no inbox mail the share is all of
      // it, and with no unwanted mail none of it.
      return [i ? Number((1000n * ul) / (ul + i)) : 1000, u ? Number((1000n * u + u + il - 1n) / (u + il)) : 0];
    };
    // One segment's share on one day; null when the row lacks either count
    s.rowShare = (row) => {
      if (!s.shareCols || !row.values.length) return null;
      const [i, u] = s.shareCols.map((c) => (row.values[c] === null ? null : s.bounds(row.values[c], row.low[c])));
      return i === null || u === null ? null : s.share([u], [i]);
    };
    // [day offset, [inbox, unwanted] as each segment's bounds] for each report day; null for a
    // day without a whole inbox count or a whole unwanted count, and for a day when a segment
    // carries one of the two and not the other: its other count is unknown, not zero
    // (summary.py Stream._share_counts). shareSeries is each day's share from them.
    let shareCounts = [];
    if (s.shareCols) {
      const [inbox, unwanted] = s.shareCols.map(dayValues);
      const each = (counts) => counts.map(([v, low]) => s.bounds(v, low));
      shareCounts = inbox.map(([x, i], n) => {
        const lopsided = byDay.get(days[n]).segments.some((g) => Object.hasOwn(g.classification, 'inbox') !== Object.hasOwn(g.classification, 'unwanted'));
        return [x, i === null || unwanted[n][1] === null || lopsided ? null : [each(i), each(unwanted[n][1])]];
      });
    }
    s.shareSeries = shareCounts.map(([x, c]) => [x, c === null ? null : s.share(c[1], c[0])]);
    s.shareTrend = s.shareSeries.filter((p) => p[1] !== null);
    // No share only because every day that carries both counts has none of either: no mail
    s.shareNoMail = !s.shareTrend.length && shareCounts.some(([, c]) => c !== null);

    // Whether a count moved the way its rule watches for, up for 'rise' and down for 'fall',
    // from old to now, each a [low, high] (summary.py Stream._moved): the greater at least
    // times/over the lesser, and minMove more, since a move of one bucket is rounding. A count
    // given as a range can stand for anything in it, so this is true only when the two are that
    // far apart at their nearest ends, false when they are not even at their farthest, and null
    // when a range leaves it open. Two plain counts never leave it open.
    const moved = (rule, old, now, [times, over], least) => {
      const [lesser, greater] = rule === 'rise' ? [old, now] : [now, old];
      const apart = (low, most) => over * most >= times * low && most - low >= least;
      if (apart(lesser[1], greater[0])) return true;
      return apart(lesser[0], greater[1]) ? null : false;
    };

    // [column, rule, the part's least move] for each column a change rule watches
    const watched = s.columns.map(([a, k], col) => [col, CHANGES[a + ' ' + k], minMove(a)]).filter(([, rule]) => rule);
    // For each watched column: true when two reports in a row settle whether it moved, false
    // when two in a row carry it but a range leaves every pair open, null when no two reports
    // in a row carry it (summary.py Stream._settled)
    const settled = watched.map(([col, rule, least]) => {
      const pts = series(col);
      let v = null;
      for (let i = 1; i < pts.length; i++) {
        const old = pts[i - 1][1]; const now = pts[i][1];
        if (old === null || now === null) continue;
        if (moved(rule, old, now, DAY_MOVE, least) !== null) return [col, true];
        v = false;
      }
      return [col, v];
    });
    // Why no day could be held against the one before, or null when one was. Two days are
    // compared only when their counts settle whether there was a move (summary.py
    // Stream.not_compared).
    const states = settled.map(([, v]) => v);
    s.notCompared = days.length < 2 ? ONE_REPORT : states.includes(true) ? null : states.includes(false) ? RANGE_TOO_WIDE : NOTHING_COMPARED;
    // The watched counts that were compared, and the all-clear line that names only those,
    // with the others and why they were not (summary.py Stream.compared, Stream.all_clear)
    const titled = (want) => settled.filter(([, v]) => v === want).map(([col]) => s.titles[col]);
    s.compared = titled(true);
    const wide = titled(false); const unpaired = titled(null);
    s.allClear = 'No big day-to-day moves in ' + either(s.compared) + ' counts.' +
      (wide.length ? ' Not compared: ' + both(wide) + ', where a range is too wide to show a move or to rule one out.' : '') +
      (unpaired.length ? ' Not compared: ' + both(unpaired) + ', which no two reports in a row carry.' : '');

    // Day-to-day moves big enough to look at, between one report day and the next
    const changes = [];
    watched.forEach(([col, rule, least]) => {
      const k = s.titles[col];
      const pts = series(col);
      for (let i = 1; i < pts.length; i++) {
        const [x0, old] = pts[i - 1];
        const [x1, now] = pts[i];
        // Nothing is computed across a day that does not carry the count
        if (old === null || now === null || !moved(rule, old, now, DAY_MOVE, least)) continue;
        const verb = rule === 'rise' ? 'rose' : 'fell';
        // from and to are text, for a view that writes its own sentence: a day as spanText gives it
        const from = spanText(old); const to = spanText(now);
        changes.push({ text: k + ' ' + verb + ' from ' + from + ' on ' + addDays(s.first, x0) + ' to ' + to + ' on ' + addDays(s.first, x1) + '.', day: addDays(s.first, x1), prev: addDays(s.first, x0), from, to, name: k, verb, col });
      }
    });
    s.changeList = changes.sort((a, b) => cmp(a.day, b.day));
    s.changes = s.changeList.map((c) => c.text);

    // The latest week against the week before, for a move too slow to show day to day
    // (summary.py Stream.weeks). The median day stands for a week; of an even number of days
    // it is the lower middle one.
    s.weekList = [];
    const end = between(s.first, s.last);
    watched.forEach(([col, rule, least]) => {
      const k = s.titles[col];
      const pts = series(col).filter((p) => p[1] !== null);
      const window = (from, to) => pts.filter(([x]) => from < x && x <= to).map((p) => p[1]);
      const late = window(end - WEEK, end);
      const early = window(end - 2 * WEEK, end - WEEK);
      if (Math.min(late.length, early.length) < WEEK_DAYS) return;
      const now = median(late);
      const old = median(early);
      if (!moved(rule, old, now, WEEK_MOVE, least)) return;
      const way = rule === 'rise' ? 'higher' : 'lower';
      const from = spanText(old); const to = spanText(now);
      s.weekList.push({ text: k + ' ran ' + way + ' over the ' + WEEK + ' days to ' + s.last + ' than the ' + WEEK + ' days before: the median day was ' + to + ', against ' + from + '.', name: k, way, from, to, day: s.last });
    });
    s.weeks = s.weekList.map((c) => c.text);

    const notes = [];
    // pv is the day before's version; stated is the last version a report gave. A missing
    // version has its own warning and is not the provider marking a change (section 5.2.1).
    let pv = null;
    let stated = '';
    for (const d of days) {
      const r = byDay.get(d);
      if (pv !== null && r.version !== pv) {
        if (!r.version) notes.push('Report version is missing on ' + d + '.');
        else if (!stated) notes.push('Reports carry a version from ' + d + ': ' + r.version + '.');
        else if (r.version !== stated) notes.push('Report version changed from ' + stated + ' to ' + r.version + ' on ' + d + ': the provider may have changed what a category counts.');
      }
      pv = r.version;
      stated = r.version || stated;
    }
    // "TBD" is the draft samples' placeholder
    const extra = [...new Set(days.map((d) => byDay.get(d).extra_info))].filter((t) => t !== '' && t !== 'TBD').sort(cmp);
    for (const t of extra) notes.push('Provider note: ' + t);
    const sdi = [...new Set(days.map((d) => byDay.get(d).sdi_used))].filter(usesSdi).sort(cmp);
    if (sdi.length) notes.push('SDI used: ' + sdi.join(', '));
    // [day, low, high] of each count a report gives as a range, by day, then segment, then
    // column (summary.py Stream.ranged)
    s.ranged = days.flatMap((d) => byDay.get(d).segments.flatMap((seg) => s.columns
      .filter(([a, k]) => Object.hasOwn(seg.low[a], k)).map(([a, k]) => [d, seg.low[a][k], seg[a][k]])));
    if (s.ranged.length) {
      const [, low, high] = s.ranged[0];
      const on = new Set(s.ranged.map(([d]) => d)).size;
      notes.push('A count came as a range, such as ' + fmt(low) + ' to ' + fmt(high) + ', on ' + on + ' of ' + days.length + ' report day' + (days.length === 1 ? '' : 's') +
        ": a volume under the provider's smallest bucket (section 6). Trends are drawn at the top of the range, and a change is called only when the whole range supports it.");
    }
    s.notes = notes;
    return s;
  }

  function streams(reports) {
    const groups = new Map();
    for (const r of reports) {
      const k = JSON.stringify(streamKey(r));
      if (!groups.has(k)) groups.set(k, new Map());
      groups.get(k).set(r.day, r);
    }
    return [...groups.keys()].sort((a, b) => {
      const x = JSON.parse(a); const y = JSON.parse(b);
      return cmp(x[0], y[0]) || cmp(x[1], y[1]) || cmp(x[2], y[2]);
    }).map((k) => { const [src, dom] = JSON.parse(k); return stream(src, dom, groups.get(k)); });
  }

  // [warning, times, first where, first detail], in the order first seen
  function grouped(warnings) {
    const out = new Map();
    for (const [w, d, where] of warnings) {
      if (out.has(w)) out.get(w)[1]++;
      else out.set(w, [w, 1, where, d]);
    }
    return [...out.values()];
  }
  const copiesLine = (k) => k + ' file' + (k !== 1 ? 's' : '') + ' repeated a report already read, such as the same report saved as .json and as .eml, and counted once.';
  const WARNINGS_NOTE = 'Read anyway. Each names the draft section it departs from, or the case the draft leaves open.';
  const warningText = ([w, times, where, detail]) => w + '. ' + times + ' time' + (times === 1 ? '' : 's') + ', first in ' + where + (detail ? ': ' + detail : '');

  function toDict(loaded) {
    return {
      reports: loaded.reports.length,
      streams: streams(loaded.reports).map((s) => ({
        source: s.source, domain: s.domain, domain_key: s.domainKey, selector: s.selector,
        first: s.first, last: s.last, missing_days: s.missing,
        columns: s.titles,
        days: s.days.map((d) => {
          const r = s.byDay.get(d);
          return { day: d, version: r.version, segments: r.segments.map((g) => ({ segment: g.path, classification: g.classification, engagement: g.engagement, low: g.low })) };
        }),
        step: s.step, engagement_step: s.engagementStep,
        unwanted_share: s.shareTrend.map(([x, [lo, hi]]) => ({ day: addDays(s.first, x), low: lo / 10, high: hi / 10 })),
        changes: s.changes, week_on_week: s.weeks, not_compared: s.notCompared, compared: s.compared, notes: s.notes,
      })),
      skipped: loaded.skipped.map(([where, reason]) => ({ where, reason })),
      warnings: grouped(loaded.warnings).map(([warning, times, first, detail]) => ({ warning, times, first, detail })),
      copies: loaded.copies,
    };
  }

  // ---- render.py (Markdown; the page draws its own view) ----

  // A table cell: blank for a count the report does not carry
  const n = (v, low) => (v === null ? '' : countText(v, low));
  // CommonMark section 2.1 ends a line at LF, CR or CRLF; U+2028 and U+2029 are line breaks to
  // other readers. Each becomes one space, so provider text cannot split a table row.
  const md = (t) => t.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r\n|[\r\n\u2028\u2029]/g, ' ')
    // Control characters as \xNN, as render.py clean() writes them: a saved or piped summary
    // often ends up in a terminal, where an escape sequence from a report would act
    .replace(/[\x00-\x1f\x7f-\x9f]/g, (c) => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'));
  const plural = (k, word) => k + ' ' + word + (k === 1 ? '' : 's');
  const countsLine = (loaded, ss) => plural(loaded.reports.length, 'report') + ' in ' + plural(ss.length, 'stream') + '.';
  const span = (s) => (s.first === s.last ? s.first : s.first + ' to ' + s.last) + ': ' + plural(s.days.length, 'report') + (s.missing ? ', ' + plural(s.missing, 'day') + ' with no report' : '');
  const rowDay = (row) => (row.until === row.day ? row.day : row.day + ' to ' + row.until);

  // Column names, cells and trend lines with the unwanted share after the placement counts
  // when the stream has one (render.py _headers, _cells, _trends)
  const withShare = (s, list, extra) => (s.shareCols ? [...list.slice(0, s.shareAt), extra, ...list.slice(s.shareAt)] : list);
  const headers = (s) => withShare(s, s.titles, SHARE);
  const cells = (s, row) => withShare(s, row.values.map((v, c) => n(v, row.low[c])), shareText(s.rowShare(row)));
  // The share's line runs through the middle of its range
  const trends = (s) => withShare(s, s.columns.map((_, i) => s.trend(i)), s.shareTrend.map(([x, [lo, hi]]) => [x, lo + hi]));

  function toMarkdown(loaded, version) {
    const ss = streams(loaded.reports);
    const lines = ['# APRF placement summary', '', countsLine(loaded, ss) + ' ' + CAVEAT, ''];
    for (const s of ss) {
      lines.push('## ' + md(s.source) + ': ' + md(s.heading) + ', selector ' + md(s.selector), '', span(s), '');
      const cols = headers(s);
      if (!cols.length) { lines.push(NO_COUNTS, ''); continue; }
      lines.push('| Day | Segment | ' + cols.map(md).join(' | ') + ' |');
      lines.push('|---|---|' + '---:|'.repeat(cols.length));
      for (const row of s.rows) {
        if (row.segment === null) lines.push('| ' + rowDay(row) + ' | no report |' + ' |'.repeat(cols.length));
        else lines.push('| ' + row.day + ' | ' + md(row.segment) + ' | ' + cells(s, row).join(' | ') + ' |');
      }
      lines.push('');
      if (s.changes.length || s.weeks.length) lines.push('Changes worth a look:', '', ...s.changes.concat(s.weeks).map((c) => '- ' + md(c)), '');
      if (s.notes.length) lines.push(...s.notes.map((t) => '- ' + md(t)), '');
    }
    if (loaded.warnings.length) lines.push('## Warnings', '', WARNINGS_NOTE, '', ...grouped(loaded.warnings).map((g) => '- ' + md(warningText(g))), '');
    if (loaded.skipped.length) lines.push('## Skipped', '', ...loaded.skipped.map(([w, r]) => '- ' + md(w) + ': ' + md(r)), '');
    if (loaded.copies) lines.push(copiesLine(loaded.copies), '');
    lines.push('Read by aprf-reader ' + version + ' against ' + DRAFT + '.');
    return lines.join('\n') + '\n';
  }

  // Line over [day offset, value] points, broken where days are missing. span is the stream's
  // last day offset, so a count that stops early stops early on the line.
  function spark(points, span) {
    if (points.length < 2) return '';
    const w = 96; const h = 20;
    const top = Math.max(...points.map((p) => p[1])) || 1;
    const step = w / span;
    const path = [];
    let prev = null;
    for (const [x, v] of points) {
      path.push((prev !== null && x - prev === 1 ? 'L' : 'M') + tenth(x * step) + ',' + tenth(h - 1 - (v / top) * (h - 2)));
      prev = x;
    }
    return '<svg class="spark" viewBox="-1 0 ' + (w + 2) + ' ' + h + '" width="' + w + '" height="' + h + '" aria-hidden="true"><path d="' + path.join(' ') +
      '" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  }

  // Python's html.escape
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

  const CSS = `
:root{--bg:#fff;--fg:#1a1a1a;--muted:#5f6368;--line:#dadce0;--gap:#f6f6f6;--accent:#1a5fb4}
@media (prefers-color-scheme:dark){:root{--bg:#161616;--fg:#e8e8e8;--muted:#a0a0a0;--line:#3a3a3a;--gap:#202020;--accent:#78aeed}}
body{background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;margin:0 auto;max-width:960px;padding:24px 16px}
h1{font-size:1.5rem}h2{font-size:1.15rem;margin-top:2rem}
.muted{color:var(--muted)}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{border-bottom:1px solid var(--line);padding:4px 8px;text-align:right;white-space:nowrap}
th:nth-child(-n+2),td:nth-child(-n+2){text-align:left}
tr.gap td{background:var(--gap);color:var(--muted)}tr.trend td{border-bottom:2px solid var(--line)}
.spark{color:var(--accent);vertical-align:middle}
`;

  // The same page as aprf-reader --html
  // One decimal, a half rounded up. toFixed and Python's format disagree on a half (12.25 is
  // 12.3 to one and 12.2 to the other), so both sides round this way (render.py _tenth).
  const tenth = (v) => (Math.floor(v * 10 + 0.5) / 10).toFixed(1);

  function toHtml(loaded, version) {
    const ss = streams(loaded.reports);
    const parts = [
      '<!doctype html><html lang=en><head><meta charset=utf-8>',
      '<meta name=viewport content="width=device-width,initial-scale=1">',
      '<title>APRF placement summary</title><style>' + CSS + '</style></head><body>',
      '<h1>APRF placement summary</h1>',
      '<p>' + countsLine(loaded, ss) + '</p><p class=muted>' + esc(CAVEAT) + '</p>',
    ];
    for (const s of ss) {
      const cols = headers(s);
      parts.push('<h2>' + esc(s.source) + ': ' + esc(s.heading) + ', selector ' + esc(s.selector) + '</h2>');
      if (!cols.length) { parts.push('<p class=muted>' + esc(span(s)) + '</p><p>' + NO_COUNTS + '</p>'); continue; }
      parts.push('<p class=muted>' + esc(span(s)) + '</p><div class=wrap><table><thead><tr><th>Day<th>Segment');
      parts.push(cols.map((c) => '<th>' + esc(c)).join('') + '</thead><tbody>');
      parts.push('<tr class=trend><td>Trend<td class=muted>sum per day');
      parts.push(trends(s).map((t) => '<td>' + spark(t, between(s.first, s.last))).join(''));
      for (const row of s.rows) {
        if (row.segment === null) parts.push('<tr class=gap><td>' + rowDay(row) + '<td>no report' + '<td>'.repeat(cols.length));
        else parts.push('<tr><td>' + row.day + '<td>' + esc(row.segment) + cells(s, row).map((c) => '<td>' + c).join(''));
      }
      parts.push('</tbody></table></div>');
      if (s.changes.length || s.weeks.length) parts.push('<p>Changes worth a look:</p><ul>' + s.changes.concat(s.weeks).map((c) => '<li>' + esc(c)).join('') + '</ul>');
      if (s.notes.length) parts.push('<ul>' + s.notes.map((t) => '<li>' + esc(t)).join('') + '</ul>');
    }
    if (loaded.warnings.length) parts.push('<h2>Warnings</h2><p class=muted>' + WARNINGS_NOTE + '</p><ul>' + grouped(loaded.warnings).map((g) => '<li>' + esc(warningText(g))).join('') + '</ul>');
    if (loaded.skipped.length) parts.push('<h2>Skipped</h2><ul>' + loaded.skipped.map(([w, r]) => '<li>' + esc(w) + ': ' + esc(r)).join('') + '</ul>');
    if (loaded.copies) parts.push('<p class=muted>' + esc(copiesLine(loaded.copies)) + '</p>');
    parts.push('<p class=muted>Read by aprf-reader ' + esc(version) + ' against ' + DRAFT + '.</p>');
    parts.push('</body></html>');
    return parts.join('\n') + '\n';
  }

  // A skip reason as a stable code, for the usage note. The reason strings are
  // written for a person reading the page; these codes are written to be counted.
  // A code never carries the filename or the exception text, so a note can say
  // what kind of file was refused without saying anything about whose it was.
  // too_deep and unsupported_format are newer than the rest: dns-audit.com keeps a closed set of
  // codes and ignores one it does not know, so it needs them added to count them.
  const SKIP_CODES = [
    [/inside a zip is not read/, 'nested_archive'],
    [/^encrypted in the zip$/, 'encrypted'],
    [/^larger than /, 'too_large'],
    // An attachment over the cap: the reason starts with its label
    [/ is larger than 10 MB$/, 'too_large'],
    [/^too large for the browser/, 'too_large'],
    [/could not be unpacked/, 'unpack_failed'],
    [/does not unpack/, 'unpack_failed'],
    // A broken archive is a file that could not be unpacked, not a report that could not be read
    [/^not a readable (gzip|zip) file$/, 'unpack_failed'],
    [/with no report attached$/, 'no_report_attached'],
    [/^no messages found/, 'no_report_attached'],
    [/^no report attachment, which section 8 calls for$/, 'no_report_attached'],
    [/^no report files in the zip$/, 'no_report_attached'],
    [/report files in one zip$/, 'zip_too_many'],
    [/^parts nested more than \d+ deep/, 'too_deep'],
    [/^an Outlook \.msg file/, 'unsupported_format'],
  ];
  // Anything unmatched is 'parse_failed': a parse failure, which is the one skip
  // reason that may mean the reader has a bug rather than the file being wrong.
  function skipCode(reason) {
    const text = typeof reason === 'string' ? reason : '';
    for (const [re, code] of SKIP_CODES) if (re.test(text)) return code;
    return 'parse_failed';
  }

  const APRF = { SHARE, shareText, countText, headers, cells, sortFiles, pastedName, DRAFT, CAVEAT, NO_COUNTS, WARNINGS_NOTE, grouped, warningText, copiesLine, ReportError, parse, load, wanted, streams, toDict, toMarkdown, toHtml, span, rowDay, plural, fmt, addDays, dayOffset: between, skipCode };
  root.APRF = APRF;
  if (typeof module !== 'undefined' && module.exports) module.exports = APRF;
})(typeof window !== 'undefined' ? window : globalThis);
