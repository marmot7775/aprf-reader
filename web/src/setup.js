// setup.js: the setup check. A visitor types the domain their mail is signed
// with, and the page looks up the APRF record a provider would find for it.
//
// Nothing here runs on page load, on a drop or on a paste: the page calls
// check() only when the button is pressed. Each lookup is one GET to
// cloudflare-dns.com that carries a DNS name and type=TXT, nothing else. fetch
// is passed in, so the tests make no network call.
//
// The rules are the draft's: where the record lives (section 4), which record
// wins (4.2), what makes a provider ignore one (4.1), the sdi part (4.3) and a
// destination on another domain (9). Where the draft is silent the page says
// so instead of picking an answer. describe() writes every word the page shows.
(function (root) {
  'use strict';

  const DRAFT = 'draft-ietf-mailmaint-aprf-02';
  const DOH = 'https://cloudflare-dns.com/dns-query';
  const TIMEOUT_MS = 6000;
  // How many destinations on other domains get their own lookup
  const DESTINATION_CAP = 4;
  // A name this page will query: DNS labels only
  const NAME_OK = /^(?=.{1,253}$)([a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/;
  const LABELS_OK = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*$/;

  // What was typed, as a signing domain and a selector. A whole record name
  // (sel1._aprf._domainkey.example.org, or a DKIM key name) is taken apart, and
  // an address or a link gives its host. domain is '' when it is not a domain.
  function parseInput(domainText, selectorText) {
    let d = String(domainText || '').trim().toLowerCase();
    let s = String(selectorText || '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
    d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^.*@/, '').replace(/[/?#:].*$/, '').replace(/\.$/, '');
    const m = /^(?:(.+?)\.)?_domainkey\.(.+)$/.exec(d);
    if (m) {
      d = m[2];
      const named = (m[1] || '').replace(/(^|\.)_aprf$/, '');
      if (!s && named && named !== '*') s = named;
    }
    if (/[^\x00-\x7f]/.test(d)) { try { d = new URL('http://' + d).hostname; } catch (e) { d = ''; } }
    const domain = NAME_OK.test(d) && !/^[0-9.]+$/.test(d) ? d : '';
    const selectorOk = !s || (LABELS_OK.test(s) && ('x.' + s + '._aprf._domainkey.' + domain).length <= 253);
    return { domain, selector: selectorOk ? s : '', selectorOk };
  }

  // TXT data as DNS over HTTPS JSON writes it: one or more quoted strings,
  // which join with nothing between them.
  function txtJoin(data) {
    const s = String(data || '');
    const parts = [];
    const re = /"((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = re.exec(s))) parts.push(m[1].replace(/\\(\d{3})/g, (x, n) => String.fromCharCode(+n)).replace(/\\(.)/g, '$1'));
    return parts.length ? parts.join('') : s;
  }

  // One TXT lookup. Resolves to { name, records, failed }: a name that does not
  // exist or holds no TXT record gives no records, and anything else that is
  // not an answer (a server failure, a timeout, no reply) is failed.
  async function lookup(name, fetchFn, timeoutMs) {
    const out = { name, records: [], failed: false };
    if (!NAME_OK.test(name)) return Object.assign(out, { failed: true });
    let timer;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => { if (ctl) ctl.abort(); resolve(null); }, timeoutMs || TIMEOUT_MS); });
    try {
      const req = fetchFn(DOH + '?name=' + encodeURIComponent(name) + '&type=TXT', { headers: { accept: 'application/dns-json' }, signal: ctl ? ctl.signal : undefined, credentials: 'omit', referrerPolicy: 'no-referrer' })
        .then((r) => (r.ok ? r.json() : null));
      const res = await Promise.race([req, timeout]);
      if (!res || (res.Status !== 0 && res.Status !== 3)) return Object.assign(out, { failed: true });
      if (res.Status === 0) out.records = (Array.isArray(res.Answer) ? res.Answer : []).filter((a) => a.type === 16).map((a) => txtJoin(a.data));
      return out;
    } catch (e) {
      return Object.assign(out, { failed: true });
    } finally {
      clearTimeout(timer);
    }
  }

  // Every key=value part of a record, in order, keys in lower case
  function parts(txt) {
    const out = [];
    for (const part of String(txt).split(';')) {
      const at = part.indexOf('=');
      if (at >= 0) out.push([part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()]);
    }
    return out;
  }
  // The first value of each key. A key given twice keeps its first value here; repeats()
  // names it, since the draft does not say which one a provider reads.
  function tags(txt) {
    const out = {};
    for (const [key, value] of parts(txt)) if (!(key in out)) out[key] = value;
    return out;
  }
  // The keys a record gives more than once, in the order first seen
  function repeats(txt) {
    const keys = parts(txt).map(([k]) => k);
    return keys.filter((k, i) => keys.indexOf(k) === i && keys.indexOf(k, i + 1) > i);
  }

  // Whether a TXT answer is meant as an APRF record. A wildcard higher up the
  // zone answers these names too, with a record that has nothing to do with
  // APRF. Only a v that starts APRF, or no v and an rua, is read as one.
  function candidate(txt) {
    const t = tags(txt);
    return 'v' in t ? t.v.toUpperCase().startsWith('APRF') : 'rua' in t;
  }

  // Section 4.3: a header name, a comma, and one separator character that is
  // printable ASCII and none of ; = ,
  function sdiOk(sdi) {
    const at = sdi.indexOf(',');
    if (at < 1) return false;
    const sep = sdi.slice(at + 1);
    return /^[!-9;-~]+$/.test(sdi.slice(0, at)) && sep.length === 1 && /^[!-~]$/.test(sep) && !';=,'.includes(sep);
  }

  // Section 4.1 applied to one record: { record, valid, reason, rua, bad, sdi, sdiOk }.
  // reason is 'v' or 'rua' when a provider must ignore the record. bad lists
  // the rua items that are not mailto: and an address.
  // The addresses in one rua value, and the items that are not mailto: and an address
  function addresses(value) {
    const rua = []; const bad = [];
    for (const raw of value.split(',')) {
      const item = raw.trim();
      if (!item) continue;
      const address = item.slice(0, 7).toLowerCase() === 'mailto:' ? item.slice(7).trim() : '';
      const at = address.lastIndexOf('@');
      if (at > 0 && !/[\s<>]/.test(address) && NAME_OK.test(address.slice(at + 1).toLowerCase().replace(/\.$/, ''))) rua.push(address);
      else bad.push(item);
    }
    return { rua, bad };
  }

  // Section 4.1 applied to one record. repeated lists the parts given more than once, and
  // ruaAll every address in every rua part, for the section 9 check: the draft does not say
  // which rua a provider reads when there are two.
  function parseRecord(txt) {
    const t = tags(txt);
    const { rua, bad } = addresses(t.rua || '');
    const ruaAll = [...new Set(parts(txt).filter(([k]) => k === 'rua').flatMap(([, v]) => addresses(v).rua))];
    const reason = t.v !== 'APRFv1' ? 'v' : !rua.length ? 'rua' : '';
    const sdi = t.sdi || '';
    return { record: txt, valid: !reason, reason, v: 'v' in t ? t.v : null, rua, ruaAll, bad, sdi, sdiOk: !sdi || sdiOk(sdi), repeated: repeats(txt) };
  }

  // Section 9: "the value MUST be "v=APRFv1;" or "v=APRFv1"". Space around the parts is allowed.
  const AGREES = ['v=APRFv1;', 'v=APRFv1'];
  const agrees = (txt) => AGREES.includes(String(txt).replace(/\s+/g, ''));

  const under = (a, b) => a === b || a.endsWith('.' + b);

  function randomLabel() {
    const bytes = new Uint8Array(6);
    root.crypto.getRandomValues(bytes);
    return 'aprfcheck' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // The whole check for one signing domain, and one selector when given.
  // Resolves to { domain, selector, names, records, applies, destinations,
  // destinationsTotal, failed }. failed is the name whose lookup did not
  // finish; nothing is concluded from a lookup that failed.
  //   records: one per name that answered, most specific first, each a
  //     parseRecord() with kind (selector, wildcard, bare), name and count
  //   applies: the record a provider uses, by section 4.2, or null
  //   destinations: each address outside the signing domain, with the section
  //     9 name, authorized true, false, or null when that lookup did not
  //     finish, and related when the two names share a parent
  async function check(domain, selector, fetchFn, opts) {
    const label = (opts && opts.label) || randomLabel();
    const timeoutMs = opts && opts.timeoutMs;
    const bare = '_aprf._domainkey.' + domain;
    // A label nobody publishes: an answer there can only come from a wildcard
    const asked = [['bare', bare], ['wildcard', label + '.' + bare]];
    if (selector) asked.push(['selector', selector + '.' + bare]);
    const out = { domain, selector: selector || '', names: asked.map((a) => (a[0] === 'wildcard' ? '*.' + bare : a[1])), records: [], applies: null, destinations: [], destinationsTotal: 0, failed: '' };
    const answers = await Promise.all(asked.map((a) => lookup(a[1], fetchFn, timeoutMs)));
    const down = answers.findIndex((a) => a.failed);
    if (down >= 0) { out.failed = out.names[down]; return out; }
    const found = answers.map((a) => a.records.filter(candidate));
    const same = (x, y) => x.length === y.length && x.slice().sort().join('\n') === y.slice().sort().join('\n');
    asked.forEach(([kind], i) => {
      if (!found[i].length) return;
      // Under a wildcard every selector name answers with the wildcard's own
      // record. Only a different record is the selector's own.
      if (kind === 'selector' && same(found[i], found[1])) return;
      out.records.push(Object.assign(parseRecord(found[i][0]), { kind, name: out.names[i], count: found[i].length }));
    });
    const order = { selector: 0, wildcard: 1, bare: 2 };
    out.records.sort((a, b) => order[a.kind] - order[b.kind]);
    out.applies = out.records[0] || null;

    // Section 9: a destination not aligned with the signing domain is asked
    // whether it agrees, at <selector>.<DKIM domain>._aprf.<its domain>. Only the
    // record a provider uses for this mail counts (section 4): the one that
    // applies, or when that must be ignored, the next one in order, since the
    // draft leaves open whether a provider falls back to it.
    const seen = new Set();
    const used = out.applies && out.applies.valid ? out.applies : out.records.find((x) => x.valid);
    for (const rec of used ? [used] : []) {
      for (const address of rec.ruaAll) {
        const host = address.slice(address.lastIndexOf('@') + 1).toLowerCase().replace(/\.$/, '');
        if (under(host, domain) || under(domain, host) || seen.has(host)) continue;
        seen.add(host);
        // Two names under one parent may be one organization. Without the public
        // suffix list the page cannot tell, so it says so and does not decide.
        const related = host.split('.').slice(-2).join('.') === domain.split('.').slice(-2).join('.');
        out.destinations.push({ address, domain: host, related, name: (selector || '*') + '.' + domain + '._aprf.' + host, query: (selector || label) + '.' + domain + '._aprf.' + host, authorized: null });
      }
    }
    out.destinationsTotal = out.destinations.length;
    out.destinations = out.destinations.slice(0, DESTINATION_CAP);
    await Promise.all(out.destinations.map(async (dest) => {
      const a = await lookup(dest.query, fetchFn, timeoutMs);
      if (a.failed) return;
      dest.authorized = a.records.some(agrees);
      // A record there that starts as agreement but holds more is not the value section 9 asks for
      const near = a.records.find((r) => !agrees(r) && tags(r).v === 'APRFv1');
      if (!dest.authorized && near !== undefined) dest.inexact = near;
    }));
    return out;
  }

  const quote = (s) => '"' + s + '"';
  const list = (xs) => (xs.length < 2 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]);
  // The word on the chip beside the headline; no color carries the state alone
  const WORD = { ok: 'In order', look: 'Look', bad: 'Ignored' };
  const CODE = { ok: 'published', look: 'look', bad: 'ignored' };
  // What the page says before any lookup
  const UI = {
    noDomain: 'Type the domain your mail is signed with, such as example.com.',
    badSelector: 'That selector is not a DNS name. Use the s= value from a DKIM-Signature header, such as selector1.',
    working: 'Looking up the record...',
    published: 'Published at',
  };
  const WHERE = { selector: 'for this selector', wildcard: 'for every selector', bare: 'for the whole domain' };

  // Every word the page shows for a check: { state, code, word, headline, lines, records }.
  // code is how the check ended, for the usage note: published, look, ignored, none, or
  // unavailable when a lookup did not finish. It never holds a name.
  // state and each line's state are ok, look, bad or none. records lists what
  // was found as [{ name, record }] for the page to show as published.
  function describe(r) {
    const lines = [];
    const say = (state, text) => lines.push({ state, text });
    const looked = 'Looked up ' + list(r.names) + '.';
    if (r.failed) {
      return { state: 'none', code: 'unavailable', word: 'No answer', headline: 'The lookup of ' + r.failed + ' did not finish, so there is no answer.', lines: [{ state: 'none', text: 'A lookup that fails says nothing about the record. Try again in a moment.' }], records: [] };
    }
    if (!r.records.length) {
      say('none', looked);
      say('none', 'To ask for reports, publish a TXT record named _aprf._domainkey.' + r.domain + ' with the value v=APRFv1; rua=mailto:reports@' + r.domain + ', using an address you read.');
      if (!r.selector) say('none', 'A record published for one selector only does not show here. Add the DKIM selector to look for it.');
      return { state: 'none', code: 'none', word: 'No record', headline: 'No APRF record found for ' + r.domain + '.', lines, records: [] };
    }
    const top = r.applies;
    const others = r.records.filter((x) => x !== top);
    const fallback = others.find((x) => x.valid);
    let state = top.valid ? 'ok' : 'bad';
    const worse = () => { if (state === 'ok') state = 'look'; };

    // Which record a provider reads
    if (r.records.length > 1 || r.selector) {
      say('none', (r.selector ? 'Mail signed with selector ' + r.selector : 'Mail signed with any selector that has no record of its own') + ' uses the record at ' + top.name + ', the most specific one published (section 4.2).');
    }
    const explain = (rec) => {
      const at = rec === top && r.records.length === 1 ? 'The record' : 'The record at ' + rec.name;
      if (rec.reason === 'v') say('bad', at + (rec.v === null ? ' has no v part.' : ' has v=' + rec.v + '.') + ' It must hold exactly v=APRFv1, or a provider ignores the record (section 4.1).');
      else if (rec.reason === 'rua') say('bad', at + ' names no destination. rua must hold at least one address written as mailto:reports@' + r.domain + ', or a provider ignores the record (section 4.1).');
      for (const item of rec.bad) {
        say(rec.valid ? 'look' : 'bad', quote(item) + ' in rua is not mailto: followed by an address' + (/^[^\s:@]+@[^\s:@]+$/.test(item) ? '. Write it as mailto:' + item + '.' : '.') + (rec.valid ? ' No report goes there.' : ''));
        if (rec.valid && rec === top) worse();
      }
      if (rec.count > 1) {
        say('look', rec.count + ' APRF records are published at ' + rec.name + '. The draft does not say which one a provider reads. Publish one.');
        if (rec === top) worse();
      }
      for (const key of rec.repeated) {
        say('look', key === 'rua'
          ? 'The record gives rua more than once. The draft does not say which one a provider reads, or whether it reads them all. Publish one rua with every address, each with its own mailto: and separated by commas (section 4.1).'
          : 'The record gives ' + key + ' more than once. The draft does not say which one a provider reads. Publish it once.');
        if (rec === top) worse();
      }
      if (!rec.sdiOk) {
        say('look', 'The sdi part ' + quote(rec.sdi) + ' is not a header name, a comma and one separator character other than ; = or a comma. A provider ignores it, so reports are not split into segments (section 4.3).');
        if (rec === top) worse();
      }
    };
    explain(top);
    if (!top.valid && fallback) {
      say('look', 'A wider record at ' + fallback.name + ' is in order. The draft does not say whether a provider falls back to it when a more specific record is ignored.');
    }
    others.forEach(explain);
    if (others.some((x) => !x.valid) && top.valid) worse();

    if (top.valid) say('ok', 'A provider that sends APRF reports would send them to ' + list(top.rua) + '.');

    // Destinations on another domain
    let unseen = '';
    for (const d of r.destinations) {
      const need = d.domain + ' publishes a TXT record named ' + d.name + ' with the value v=APRFv1';
      if (d.authorized) say('ok', d.domain + ' has agreed to receive reports for ' + r.domain + ' (section 9).');
      else if (d.authorized === null) { say('none', 'Whether ' + d.domain + ' has agreed to receive these reports could not be looked up. It agrees when ' + need + ' (section 9).'); }
      else if (d.inexact !== undefined) { say('look', d.domain + ' publishes ' + d.inexact + ' at ' + d.name + '. Section 9 says the value MUST be "v=APRFv1;" or "v=APRFv1", so a provider may not count this as agreement.'); worse(); }
      // Two names under one parent may be one organization, or two under a public suffix such
      // as co.uk; without the public suffix list the page cannot tell, so it does not call it in order
      else if (d.related) { say('look', d.address + ' is outside ' + r.domain + '. The two share a parent name and may be one organization, but the page cannot tell: under a public suffix such as co.uk they are not. A provider that does not count them as one looks for a record where ' + need + ' (section 9). None was found' + (r.selector ? '.' : ' for every selector.')); worse(); if (!r.selector) unseen = ', on your domain or on the destination\'s'; }
      else if (r.selector) { say('look', d.address + ' is on another domain, and ' + d.domain + ' has not agreed to receive these reports. A provider should check before it sends there. It agrees when ' + need + ' (section 9).'); worse(); }
      else { say('look', d.address + ' is on another domain, and no record was found where ' + d.domain + ' agrees to reports for every selector. It agrees when ' + need + ' (section 9).'); worse(); unseen = ', on your domain or on the destination\'s'; }
    }
    if (r.destinationsTotal > r.destinations.length) say('none', (r.destinationsTotal - r.destinations.length) + ' more destinations on other domains were not looked up.');
    if (!r.selector) say('none', 'A record published for one selector only does not show here' + unseen + '. Add the DKIM selector to look for it.');
    say('none', looked + ' Checked against ' + DRAFT + '.');

    const headline = state === 'bad'
      ? r.domain + ' has an APRF record ' + WHERE[top.kind] + ', but a provider must ignore it.'
      : state === 'look' ? r.domain + ' asks for APRF reports ' + WHERE[top.kind] + ', with something to look at.'
        : r.domain + ' asks for APRF reports ' + WHERE[top.kind] + ', and the record is in order.';
    return { state, code: CODE[state], word: WORD[state], headline, lines, records: r.records.map((x) => ({ name: x.name, record: x.record })) };
  }

  const APRFSetup = { DRAFT, DOH, UI, parseInput, txtJoin, lookup, tags, repeats, candidate, parseRecord, check, describe };
  root.APRFSetup = APRFSetup;
  if (typeof module !== 'undefined' && module.exports) module.exports = APRFSetup;
})(typeof window !== 'undefined' ? window : globalThis);
