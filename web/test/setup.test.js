// src/setup.js: the setup check. A made-up zone stands in for DNS, so no test
// makes a network call. Every name is under example.org or example.net.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/setup.js');

const LABEL = 'aprfchecktest';
// zone: { name: [txt, ...] }, with a name starting "*." answering for any one
// label in its place. A value of 'SERVFAIL' or 'HANG' makes that lookup fail.
function dns(zone) {
  const asked = [];
  const fetchFn = (url, init) => {
    const u = new URL(url);
    const name = u.searchParams.get('name');
    asked.push({ url, name, init });
    let hit = zone[name];
    if (hit === undefined) hit = zone['*.' + name.split('.').slice(1).join('.')];
    if (hit === 'HANG') return new Promise(() => {});
    if (hit === 'SERVFAIL') return Promise.resolve({ ok: true, json: async () => ({ Status: 2 }) });
    if (hit === 'HTTP') return Promise.resolve({ ok: false, status: 500 });
    if (hit === undefined) return Promise.resolve({ ok: true, json: async () => ({ Status: 3 }) });
    return Promise.resolve({ ok: true, json: async () => ({ Status: 0, Answer: hit.map((txt) => ({ name, type: 16, data: '"' + txt + '"' })) }) });
  };
  return { fetchFn, asked };
}
const run = async (zone, domain, selector) => {
  const d = dns(zone);
  const r = await S.check(domain, selector || '', d.fetchFn, { label: LABEL, timeoutMs: 50 });
  return { r, said: S.describe(r), asked: d.asked };
};
const texts = (said) => said.lines.map((l) => l.text).join('\n');
const GOOD = 'v=APRFv1; rua=mailto:reports@example.org';

test('what was typed: a domain, an address, a link, or a whole record name', () => {
  assert.deepEqual(S.parseInput(' Example.ORG. ', ''), { domain: 'example.org', selector: '', selectorOk: true });
  assert.equal(S.parseInput('someone@mail.example.org', '').domain, 'mail.example.org');
  assert.equal(S.parseInput('https://example.org/path?x=1', '').domain, 'example.org');
  assert.deepEqual(S.parseInput('sel1._aprf._domainkey.example.org', ''), { domain: 'example.org', selector: 'sel1', selectorOk: true });
  assert.deepEqual(S.parseInput('_aprf._domainkey.example.org', ''), { domain: 'example.org', selector: '', selectorOk: true });
  assert.deepEqual(S.parseInput('*._aprf._domainkey.example.org', ''), { domain: 'example.org', selector: '', selectorOk: true });
  assert.deepEqual(S.parseInput('s2._domainkey.example.org', ''), { domain: 'example.org', selector: 's2', selectorOk: true });
  // A selector typed in its own box wins over one in the name
  assert.equal(S.parseInput('s2._domainkey.example.org', 'S9').selector, 's9');
  assert.equal(S.parseInput('bücher.example', '').domain, 'xn--bcher-kva.example');
});

test('what was typed: nothing that is not a DNS name is ever looked up', () => {
  for (const bad of ['', 'example', '192.0.2.1', 'exa mple.org', 'example.org; rm', '-a.example.org', 'a..example.org', 'x'.repeat(64) + '.example.org']) assert.equal(S.parseInput(bad, '').domain, '', bad);
  assert.deepEqual(S.parseInput('example.org', 'sel 1'), { domain: 'example.org', selector: '', selectorOk: false });
  assert.equal(S.parseInput('example.org', 'a/b').selectorOk, false);
  assert.equal(S.parseInput('example.org', 'google.2026').selector, 'google.2026');
});

test('a lookup carries the name and type=TXT and nothing else', async () => {
  const { asked } = await run({ '_aprf._domainkey.example.org': [GOOD] }, 'example.org', 'sel1');
  assert.deepEqual(asked.map((a) => a.name).sort(), ['_aprf._domainkey.example.org', LABEL + '._aprf._domainkey.example.org', 'sel1._aprf._domainkey.example.org'].sort());
  for (const a of asked) {
    assert.equal(a.url, 'https://cloudflare-dns.com/dns-query?name=' + a.name + '&type=TXT');
    assert.deepEqual(a.init.headers, { accept: 'application/dns-json' });
    assert.equal(a.init.credentials, 'omit');
    assert.equal(a.init.referrerPolicy, 'no-referrer');
    assert.equal(a.init.method, undefined);
    assert.equal(a.init.body, undefined);
  }
});

test('no record: the page says what to publish, and that one selector alone is not seen', async () => {
  const { said, r } = await run({}, 'example.org');
  assert.equal(said.state, 'none');
  assert.equal(said.headline, 'No APRF record found for example.org.');
  assert.deepEqual(r.names, ['_aprf._domainkey.example.org', '*._aprf._domainkey.example.org']);
  assert.match(texts(said), /^Looked up _aprf\._domainkey\.example\.org and \*\._aprf\._domainkey\.example\.org\.$/m);
  assert.match(texts(said), /publish a TXT record named _aprf\._domainkey\.example\.org with the value v=APRFv1; rua=mailto:reports@example\.org/);
  assert.match(texts(said), /Add the DKIM selector to look for it\./);
  // With a selector there is nothing left unseen
  assert.doesNotMatch(texts((await run({}, 'example.org', 'sel1')).said), /Add the DKIM selector/);
});

test('a record for the whole domain, in order', async () => {
  const { said, r } = await run({ '_aprf._domainkey.example.org': [GOOD] }, 'example.org');
  assert.equal(said.state, 'ok');
  assert.equal(said.headline, 'example.org asks for APRF reports for the whole domain, and the record is in order.');
  assert.match(texts(said), /would send them to reports@example\.org\./);
  assert.match(texts(said), /Checked against draft-ietf-mailmaint-aprf-02\.$/);
  assert.deepEqual(said.records, [{ name: '_aprf._domainkey.example.org', record: GOOD }]);
  assert.equal(r.applies.kind, 'bare');
  assert.deepEqual(r.destinations, []);
});

test('the most specific record wins: selector, then wildcard, then the bare name (section 4.2)', async () => {
  const zone = {
    '_aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:bare@example.org'],
    '*._aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:wild@example.org'],
    'sel1._aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:sel@example.org'],
  };
  const named = await run(zone, 'example.org', 'sel1');
  assert.deepEqual(named.r.records.map((x) => x.kind), ['selector', 'wildcard', 'bare']);
  assert.equal(named.said.headline, 'example.org asks for APRF reports for this selector, and the record is in order.');
  assert.match(texts(named.said), /^Mail signed with selector sel1 uses the record at sel1\._aprf\._domainkey\.example\.org, the most specific one published \(section 4\.2\)\.$/m);
  assert.match(texts(named.said), /would send them to sel@example\.org\./);
  // Another selector answers with the wildcard's record, which is not its own
  const other = await run(zone, 'example.org', 'sel2');
  assert.deepEqual(other.r.records.map((x) => x.kind), ['wildcard', 'bare']);
  assert.equal(other.r.applies.name, '*._aprf._domainkey.example.org');
  assert.match(texts(other.said), /would send them to wild@example\.org\./);
  // With no selector the wildcard still beats the bare name
  const none = await run(zone, 'example.org');
  assert.equal(none.said.headline, 'example.org asks for APRF reports for every selector, and the record is in order.');
});

test('a record a provider must ignore: wrong v, no v, no destination (section 4.1)', async () => {
  const at = '_aprf._domainkey.example.org';
  const wrong = await run({ [at]: ['v=APRF1; rua=mailto:reports@example.org'] }, 'example.org');
  assert.equal(wrong.said.state, 'bad');
  assert.equal(wrong.said.headline, 'example.org has an APRF record for the whole domain, but a provider must ignore it.');
  assert.match(texts(wrong.said), /^The record has v=APRF1\. It must hold exactly v=APRFv1, or a provider ignores the record \(section 4\.1\)\.$/m);
  assert.doesNotMatch(texts(wrong.said), /would send them/);
  const lower = await run({ [at]: ['v=aprfv1; rua=mailto:reports@example.org'] }, 'example.org');
  assert.equal(lower.said.state, 'bad');
  const nov = await run({ [at]: ['rua=mailto:reports@example.org'] }, 'example.org');
  assert.match(texts(nov.said), /^The record has no v part\./m);
  const norua = await run({ [at]: ['v=APRFv1;'] }, 'example.org');
  assert.equal(norua.said.state, 'bad');
  assert.match(texts(norua.said), /names no destination\. rua must hold at least one address written as mailto:reports@example\.org/);
  const bare = await run({ [at]: ['v=APRFv1; rua=reports@example.org'] }, 'example.org');
  assert.equal(bare.said.state, 'bad');
  assert.match(texts(bare.said), /"reports@example\.org" in rua is not mailto: followed by an address\. Write it as mailto:reports@example\.org\./);
});

test('a record in order with one bad destination still stands, with a note', async () => {
  const { said } = await run({ '_aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:reports@example.org, https://example.org/in'] }, 'example.org');
  assert.equal(said.state, 'look');
  assert.match(texts(said), /"https:\/\/example\.org\/in" in rua is not mailto: followed by an address\. No report goes there\./);
  assert.match(texts(said), /would send them to reports@example\.org\./);
});

test('an ignored selector record beside a wider one in order: the page does not pick', async () => {
  const { said } = await run({ 'sel1._aprf._domainkey.example.org': ['v=APRFv2; rua=mailto:a@example.org'], '_aprf._domainkey.example.org': [GOOD] }, 'example.org', 'sel1');
  assert.equal(said.state, 'bad');
  assert.match(texts(said), /A wider record at _aprf\._domainkey\.example\.org is in order\. The draft does not say whether a provider falls back to it/);
});

test('a TXT record that is not APRF, answered by a wildcard higher up, is not read as one', async () => {
  const { said } = await run({ '_aprf._domainkey.example.org': ['v=DKIM1; p='], '*._aprf._domainkey.example.org': ['v=spf1 -all', 'some site verification'] }, 'example.org');
  assert.equal(said.state, 'none');
  assert.equal(said.headline, 'No APRF record found for example.org.');
});

test('two APRF records at one name, and an sdi part that is not in form (section 4.3)', async () => {
  const two = await run({ '_aprf._domainkey.example.org': [GOOD, 'v=APRFv1; rua=mailto:b@example.org'] }, 'example.org');
  assert.equal(two.said.state, 'look');
  assert.match(texts(two.said), /2 APRF records are published at _aprf\._domainkey\.example\.org\. The draft does not say which one a provider reads\. Publish one\./);
  for (const sdi of ['MsgInfo,^', 'Signer-Info,|', 'X,:']) assert.equal(S.parseRecord(GOOD + ';sdi=' + sdi).sdiOk, true, sdi);
  for (const sdi of ['MsgInfo', 'MsgInfo,', ',^', 'MsgInfo,^^', 'MsgInfo,,', 'Msg Info,^', 'Msg:Info,^', 'MsgInfo, ']) assert.equal(S.parseRecord(GOOD + ';sdi=' + sdi).sdiOk, false, sdi);
  const bad = await run({ '_aprf._domainkey.example.org': [GOOD + '; sdi=MsgInfo'] }, 'example.org');
  assert.equal(bad.said.state, 'look');
  assert.match(texts(bad.said), /The sdi part "MsgInfo" is not a header name, a comma and one separator character/);
  assert.equal((await run({ '_aprf._domainkey.example.org': [GOOD + '; sdi=MsgInfo,^'] }, 'example.org')).said.state, 'ok');
});

test('a destination on another domain needs that domain to agree (section 9)', async () => {
  const rec = { '_aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:in@reports.example.net'] };
  const no = await run(rec, 'example.org', 'sel1');
  assert.equal(no.said.state, 'look');
  assert.equal(no.r.destinations[0].name, 'sel1.example.org._aprf.reports.example.net');
  assert.ok(no.asked.some((a) => a.name === 'sel1.example.org._aprf.reports.example.net'));
  assert.match(texts(no.said), /in@reports\.example\.net is on another domain, and reports\.example\.net has not agreed to receive these reports\. A provider should check before it sends there\. It agrees when reports\.example\.net publishes a TXT record named sel1\.example\.org\._aprf\.reports\.example\.net with the value v=APRFv1 \(section 9\)\./);
  for (const value of ['v=APRFv1', 'v=APRFv1;']) {
    const yes = await run(Object.assign({ 'sel1.example.org._aprf.reports.example.net': [value] }, rec), 'example.org', 'sel1');
    assert.equal(yes.said.state, 'ok', value);
    assert.match(texts(yes.said), /reports\.example\.net has agreed to receive reports for example\.org \(section 9\)\./);
  }
  // A wildcard on the destination's side covers every selector
  const wild = await run(Object.assign({ '*.example.org._aprf.reports.example.net': ['v=APRFv1'] }, rec), 'example.org');
  assert.equal(wild.said.state, 'ok');
  // Without a selector, one selector's own agreement cannot be seen, and the page says so
  const blind = await run(Object.assign({ 'sel1.example.org._aprf.reports.example.net': ['v=APRFv1'] }, rec), 'example.org');
  assert.equal(blind.said.state, 'look');
  assert.equal(blind.r.destinations[0].name, '*.example.org._aprf.reports.example.net');
  assert.match(texts(blind.said), /^A record published for one selector only does not show here, on your domain or on the destination's\. Add the DKIM selector to look for it\.$/m);
  // That lookup failing is not a no
  const down = await run(Object.assign({ 'sel1.example.org._aprf.reports.example.net': 'SERVFAIL' }, rec), 'example.org', 'sel1');
  assert.equal(down.r.destinations[0].authorized, null);
  assert.equal(down.said.state, 'ok');
  assert.match(texts(down.said), /could not be looked up/);
});

test('a destination under the signing domain, or above it, needs no agreement', async () => {
  for (const [domain, to] of [['example.org', 'in@mail.example.org'], ['mail.example.org', 'in@example.org'], ['example.org', 'in@EXAMPLE.org']]) {
    const { r, said } = await run({ ['_aprf._domainkey.' + domain]: ['v=APRFv1; rua=mailto:' + to] }, domain);
    assert.deepEqual(r.destinations, [], to);
    assert.equal(said.state, 'ok', to);
  }
});

test('two names under one parent: the page does not decide whether they are one organization', async () => {
  const { r, said } = await run({ '_aprf._domainkey.mail.example.org': ['v=APRFv1; rua=mailto:in@reports.example.org'] }, 'mail.example.org', 'sel1');
  assert.equal(r.destinations[0].related, true);
  // Without agreement it is something to look at: the page cannot tell one organization from two
  assert.equal(said.state, 'look');
  assert.match(texts(said), /in@reports\.example\.org is outside mail\.example\.org\. The two share a parent name and may be one organization, but the page cannot tell: under a public suffix such as co\.uk they are not\. A provider that does not count them as one looks for a record where reports\.example\.org publishes a TXT record named sel1\.mail\.example\.org\._aprf\.reports\.example\.org with the value v=APRFv1 \(section 9\)\. None was found\./);
});

test('two names under a public suffix such as co.uk are not called in order without agreement', async () => {
  const { said } = await run({ '_aprf._domainkey.shop.co.uk': ['v=APRFv1; rua=mailto:reports@stranger.co.uk'] }, 'shop.co.uk', 'sel1');
  assert.equal(said.state, 'look');
  assert.match(said.headline, /with something to look at/);
});

test('only the record a provider uses for this mail has its destinations checked (sections 4 and 9)', async () => {
  const zone = {
    'sel1._aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:reports@example.org'],
    '_aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:x@other.example.net'],
  };
  const { r, said, asked } = await run(zone, 'example.org', 'sel1');
  assert.equal(r.applies.kind, 'selector');
  assert.deepEqual(r.destinations, []);
  assert.ok(!asked.some((a) => a.name.endsWith('._aprf.other.example.net')));
  assert.equal(said.state, 'ok');
  assert.doesNotMatch(texts(said), /other\.example\.net has not agreed/);
  // No selector: the wildcard wins for every selector, so the bare record's destination is not checked
  const wild = await run({ '*._aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:reports@example.org'],
    '_aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:x@other.example.net'] }, 'example.org');
  assert.deepEqual(wild.r.destinations, []);
  assert.equal(wild.said.state, 'ok');
  // An ignored record that wins leaves the draft open on falling back, so the wider record's
  // destinations are still checked
  const fallback = await run({ 'sel1._aprf._domainkey.example.org': ['v=APRFv2; rua=mailto:reports@example.org'],
    '_aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:x@other.example.net'] }, 'example.org', 'sel1');
  assert.equal(fallback.r.destinations.length, 1);
});

test('a section 9 record with more than v=APRFv1 is not counted as agreement', async () => {
  const rec = { '_aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:r@vendor.example.net'] };
  const { r, said } = await run(Object.assign({ 'sel1.example.org._aprf.vendor.example.net': ['v=APRFv1; rua=mailto:someone@elsewhere.example'] }, rec), 'example.org', 'sel1');
  assert.equal(r.destinations[0].authorized, false);
  assert.equal(said.state, 'look');
  assert.doesNotMatch(texts(said), /has agreed/);
  assert.match(texts(said), /vendor\.example\.net publishes v=APRFv1; rua=mailto:someone@elsewhere\.example at sel1\.example\.org\._aprf\.vendor\.example\.net\. Section 9 says the value MUST be "v=APRFv1;" or "v=APRFv1", so a provider may not count this as agreement\./);
  // Space around the parts is still the value
  const spaced = await run(Object.assign({ 'sel1.example.org._aprf.vendor.example.net': [' v=APRFv1 ; '] }, rec), 'example.org', 'sel1');
  assert.equal(spaced.r.destinations[0].authorized, true);
});

test('a part given twice is something to look at, and every rua is checked under section 9', async () => {
  const { r, said } = await run({ '_aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:a@example.org; rua=mailto:b@other.example.net'] }, 'example.org', 'sel1');
  assert.equal(said.state, 'look');
  assert.match(texts(said), /The record gives rua more than once\. The draft does not say which one a provider reads, or whether it reads them all\. Publish one rua with every address, each with its own mailto: and separated by commas \(section 4\.1\)\./);
  assert.deepEqual(r.destinations.map((d) => d.address), ['b@other.example.net']);
  for (const record of ['v=APRFv1; v=APRFv2; rua=mailto:a@example.org', 'v=APRFv1; rua=mailto:a@example.org; sdi=H,^; sdi=X,^']) {
    const twice = await run({ '_aprf._domainkey.example.org': [record] }, 'example.org');
    assert.equal(twice.said.state, 'look', record);
    assert.match(texts(twice.said), /The record gives (v|sdi) more than once\. The draft does not say which one a provider reads\. Publish it once\./, record);
  }
});

test('at most four destinations on other domains are looked up, and the rest are counted', async () => {
  const rua = [1, 2, 3, 4, 5, 6].map((n) => 'mailto:in@d' + n + '.example.net').join(',');
  const { r, said, asked } = await run({ '_aprf._domainkey.example.org': ['v=APRFv1; rua=' + rua] }, 'example.org', 'sel1');
  assert.equal(r.destinations.length, 4);
  assert.equal(asked.length, 3 + 4);
  assert.match(texts(said), /^2 more destinations on other domains were not looked up\.$/m);
});

test('a lookup that fails or hangs gives no answer, never "no record"', async () => {
  for (const how of ['SERVFAIL', 'HANG', 'HTTP']) {
    const { said, r } = await run({ '_aprf._domainkey.example.org': how }, 'example.org');
    assert.equal(r.failed, '_aprf._domainkey.example.org', how);
    assert.equal(said.state, 'none');
    assert.equal(said.headline, 'The lookup of _aprf._domainkey.example.org did not finish, so there is no answer.');
    assert.doesNotMatch(said.headline + texts(said), /No APRF record/);
  }
  const thrown = await S.check('example.org', '', () => Promise.reject(new Error('offline')), { label: LABEL });
  assert.equal(thrown.failed, '_aprf._domainkey.example.org');
});

test('TXT strings split across quotes join with nothing between them', () => {
  assert.equal(S.txtJoin('"v=APRFv1; rua=mailto:re" "ports@example.org"'), 'v=APRFv1; rua=mailto:reports@example.org');
  assert.equal(S.txtJoin('"a\\"b\\059c"'), 'a"b;c');
});

test('no sentence uses a dash as punctuation', async () => {
  const cases = [await run({}, 'example.org'), await run({ '_aprf._domainkey.example.org': ['v=APRFv1; rua=mailto:in@x.example.net, bad; sdi=x'] }, 'example.org')];
  for (const c of cases) assert.doesNotMatch(c.said.headline + texts(c.said), /[–—]| - /);
});

// ---- the page ----
const { page } = require('./dom.js');
const { rep } = require('./helpers.js');
const tick = () => new Promise((r) => setTimeout(r, 20));
const out = (p) => p.$('setup-out').textContent;

test('the page looks nothing up when it opens, or when a report is read', async () => {
  const p = page();
  await p.paste(JSON.stringify(rep(0)));
  assert.deepEqual(p.asked, []);
  // The visit note and the read note are the only things sent
  assert.equal(p.sent.length, 2);
  assert.ok(p.sent.every((s) => s.url === 'https://dns-audit.com/api/usage'));
});

test('the button looks up the typed domain and shows the answer, and one note says how it ended', async () => {
  const p = page({ '_aprf._domainkey.example.org': [GOOD] });
  p.$('setup-domain').value = 'Example.org';
  p.$('setup-go').click();
  assert.match(out(p), /^Looking up the record/);
  await tick();
  assert.equal(p.asked.length, 2);
  assert.ok(p.asked.includes('_aprf._domainkey.example.org'));
  assert.ok(p.asked.every((n) => n.endsWith('._aprf._domainkey.example.org') || n === '_aprf._domainkey.example.org'));
  assert.match(out(p), /In orderexample\.org asks for APRF reports for the whole domain, and the record is in order\./);
  assert.match(out(p), /Published at _aprf\._domainkey\.example\.org/);
  assert.ok(out(p).includes(GOOD));
  // The visit note, then the check's note, which holds no name. A direct visit has no ref.
  assert.equal(p.sent.length, 2);
  assert.equal(p.sent[1].url, 'https://dns-audit.com/api/usage');
  assert.deepEqual(p.sent[1].body, { tool: 'aprf-reader', check: true, status: 'published' });
  assert.doesNotMatch(JSON.stringify(p.sent[1].body), /example|aprf\._domainkey|mailto/);
});

test('the note for a check is one of five words, and nothing is sent for text that was never looked up', async () => {
  const ended = async (zone, domain, selector) => {
    const p = page(zone);
    p.$('setup-domain').value = domain;
    p.$('setup-selector').value = selector || '';
    p.$('setup-go').click();
    await tick();
    return p.sent.slice(1).map((s) => s.body.status);
  };
  const at = '_aprf._domainkey.example.org';
  assert.deepEqual(await ended({}, 'example.org'), ['none']);
  assert.deepEqual(await ended({ [at]: [GOOD] }, 'example.org'), ['published']);
  assert.deepEqual(await ended({ [at]: [GOOD + '; sdi=x'] }, 'example.org'), ['look']);
  assert.deepEqual(await ended({ [at]: ['v=APRF1; rua=mailto:a@example.org'] }, 'example.org'), ['ignored']);
  assert.deepEqual(await ended({}, 'not a domain'), []);
  assert.deepEqual(await ended({}, 'example.org', 'sel 1'), []);
  // A lookup that did not finish
  const r = await S.check('example.org', '', () => Promise.reject(new Error('offline')), { label: LABEL });
  assert.equal(S.describe(r).code, 'unavailable');
});

test('Enter in either box runs the check, with the selector', async () => {
  const p = page({ 'sel1._aprf._domainkey.example.org': [GOOD] });
  p.$('setup-domain').value = 'example.org';
  p.$('setup-selector').value = 'sel1';
  p.$('setup-selector').fire('keydown', { key: 'a' });
  assert.deepEqual(p.asked, []);
  p.$('setup-selector').fire('keydown', { key: 'Enter' });
  await tick();
  assert.equal(p.asked.length, 3);
  assert.match(out(p), /asks for APRF reports for this selector/);
});

test('something that is not a domain, or not a selector, is never looked up', async () => {
  const p = page();
  for (const typed of ['', 'not a domain', '192.0.2.1']) {
    p.$('setup-domain').value = typed;
    p.$('setup-go').click();
    await tick();
    assert.equal(out(p), 'Type the domain your mail is signed with, such as example.com.');
  }
  p.$('setup-domain').value = 'example.org';
  p.$('setup-selector').value = 'sel 1';
  p.$('setup-go').click();
  await tick();
  assert.match(out(p), /^That selector is not a DNS name\./);
  assert.deepEqual(p.asked, []);
});

test('the built page may connect to the usage endpoint and the DNS service, and nowhere else', () => {
  const { build } = require('../build.js');
  const { csp } = build();
  assert.match(csp, /; connect-src https:\/\/dns-audit\.com https:\/\/cloudflare-dns\.com; /);
  assert.match(csp, /^default-src 'none'; /);
});
