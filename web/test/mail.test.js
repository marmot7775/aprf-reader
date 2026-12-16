// A report email as the page reads it: the subject and attachment name are checked against
// section 8 after decoding, as Python's email package decodes them for the command line.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { rep, eml, utf8, file, read } = require('./helpers.js');

const section8 = async (text) => (await read(file('a.eml', text))).warnings.filter((w) => /section 8/.test(w.warning));
const BASE = '20261001_example.com_s1_MüllerMail';
const report = rep(0, undefined, { source: 'Müller Mail' });

test('a subject and name sent as encoded words follow section 8 once decoded', async () => {
  const subject = 'APRF: =?utf-8?q?20261001=5Fexample=2Ecom=5Fs1=5FM=C3=BCllerMail?=';
  // RFC 2231, as Python's EmailMessage writes a name that is not ASCII
  assert.deepEqual(await section8(eml(report, subject, '', "filename*=utf-8''20261001_example.com_s1_M%C3%BCllerMail.json")), []);
  // RFC 2047 inside a quoted filename, base64, and a subject in two words and Latin-1
  const b64 = Buffer.from(BASE + '.json', 'utf8').toString('base64');
  assert.deepEqual(await section8(eml(report, 'APRF: =?iso-8859-1?Q?20261001=5Fexample.com=5Fs1=5FM=FCller?=\n =?US-ASCII?q?Mail?=', '=?utf-8?B?' + b64 + '?=')), []);
});

test('a subject and name sent as raw UTF-8 bytes are read as UTF-8', async () => {
  const doc = await section8(utf8(eml(report, 'APRF: ' + BASE, BASE + '.json')));
  assert.deepEqual(doc, []);
});

test('a wrong subject still warns, with the decoded text', async () => {
  const [w] = await section8(eml(report, 'APRF: =?utf-8?q?20261002=5Fexample=2Ecom=5Fs1=5FM=C3=BCllerMail?=', '=?utf-8?q?20261001=5Fexample=2Ecom=5Fs1=5FM=C3=BCllerMail=2Ejson?='));
  assert.equal(w.warning.split(':')[0], 'subject does not follow section 8');
  assert.equal(w.detail, 'APRF: 20261002_example.com_s1_MüllerMail; expected APRF: ' + BASE);
});

test('text that only looks like an encoded word is left as it is', async () => {
  const [w] = await section8(eml(rep(0), 'APRF: =?utf-8?x?abc?=', '20261001_example.com_s1_P.json'));
  assert.equal(w.detail, 'APRF: =?utf-8?x?abc?=; expected APRF: 20261001_example.com_s1_P');
});

// A note in -01 proposed "!" or an empty selector field for wildcard discovery, and -02
// dropped it. The draft says nothing about a stand-in for the domain field.
test('the -01 selector stand-ins and a stand-in for the domain are read with a warning', async () => {
  const check = async (header, base) => (await section8(eml(rep(0, undefined, Object.assign({ source: 'Prov' }, header)), 'APRF: ' + base, base + '.json'))).map((w) => w.warning.split(/[:;]/)[0]);
  const standin = ['attachment name writes "!" or nothing in place of the selector', 'subject writes "!" or nothing in place of the selector'];
  assert.deepEqual(await check({ dkim_selector: 's1' }, '20261001_example.com_!_Prov'), standin);
  assert.deepEqual(await check({ dkim_selector: 's1' }, '20261001_example.com__Prov'), standin);
  assert.deepEqual(await check({ dkim_selector: '*' }, '20261001_example.com_!_Prov'), standin);
  // The header's own spelling is what section 8 gives
  assert.deepEqual(await check({ dkim_selector: 's1' }, '20261001_example.com_s1_Prov'), []);
  assert.deepEqual(await check({ dkim_selector: 's1' }, '20261001_example.com_s2_Prov'), ['attachment name does not follow section 8', 'subject does not follow section 8']);
  const rolled = ['attachment name stands in for the whole rolled-up domain', 'subject stands in for the whole rolled-up domain'];
  assert.deepEqual(await check({ dkim_domain: '*.example.org' }, '20261001_!_s1_Prov'), rolled);
  assert.deepEqual(await check({ dkim_domain: '*.example.org' }, '20261001__s1_Prov'), rolled);
  // Not rolled up: a stand-in for the domain is a plain mismatch
  assert.deepEqual(await check({}, '20261001_!_s1_Prov'), ['attachment name does not follow section 8', 'subject does not follow section 8']);
});
