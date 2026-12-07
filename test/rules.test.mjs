// Tests for site/rules.js. Run: node test/rules.test.mjs
// If PGHOST is set, also checks the website's link rule gives the same
// answer as the database's sidera_text_ok() for every case.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as R from '../site/rules.js';

export const LINK_CASES = [
  ['Hello Sidera', true],
  ['Read 10.1038/s41586-020-2649-2 today.', true],
  ['e.g. motor imagery, i.e. MI. Fig.1 and U.S. data', true],
  ['the example.community word', true],
  ['et al. reported 3.5 Hz', true],
  ['look http://example.com', false],
  ['https://doi.org/10.1/x', false],
  ['see www.example', false],
  ['visit mylab.org for more', false],
  ['bit.ly/abc', false],
  ['email me at a@cua.edu', false],
  ['ftp://files', false],
  ['Science.org/doi/10.1126/x', false],
];

let n = 0;
for (const [text, ok] of LINK_CASES) { assert.equal(R.hasNoLinks(text), ok, text); n++; }

assert.equal(R.bareDois('see https://doi.org/10.1038/abc and http://dx.doi.org/10.1000/X'), 'see 10.1038/abc and 10.1000/X'); n++;
assert.equal(R.postProblem('  '), 'Write something first.'); n++;
assert.equal(R.postProblem('a'.repeat(501)), 'Posts can be up to 500 characters.'); n++;
assert.equal(R.postProblem('ok 10.1038/x'), ''); n++;
assert.match(R.postProblem('go to mylab.com'), /Links aren/); n++;
assert.equal(R.normalizeDoi('https://doi.org/10.3389/FNEUR.2025.001'), '10.3389/fneur.2025.001'); n++;
assert.equal(R.normalizeDoi('doi: 10.1000/abc.'), '10.1000/abc'); n++;
assert.equal(R.normalizeDoi('not a doi'), ''); n++;
assert.deepEqual(R.splitDois('See 10.1038/abc. Then (10.1000/x).'), [
  { text: 'See ' }, { doi: '10.1038/abc', text: '10.1038/abc' }, { text: '. Then (' },
  { doi: '10.1000/x', text: '10.1000/x' }, { text: ').' },
]); n++;
assert.deepEqual(R.splitDois('no dois'), [{ text: 'no dois' }]); n++;
assert.ok(R.figureImageOk('https://europepmc.org/articles/PMC123/bin/fig1.jpg')); n++;
assert.ok(!R.figureImageOk('https://imgur.com/a.jpg')); n++;
assert.ok(!R.figureImageOk('javascript:alert(1)')); n++;
assert.deepEqual(Object.keys(R.figureForStorage({ id: 'F1', label: 'Figure 1', image: 'x', source_image: 's', credit: 'c', extra: 1 })),
  ['id', 'label', 'title', 'caption', 'source_image', 'credit']); n++;

if (process.env.PGHOST) {
  const sql = LINK_CASES.map(([t]) => `select sidera_text_ok(${"'" + t.replace(/'/g, "''") + "'"});`).join('\n');
  const out = execFileSync('psql', ['-At', '-d', process.env.PGDATABASE || 'sidera_test', '-c', sql]).toString().trim().split('\n');
  LINK_CASES.forEach(([t], i) => { assert.equal(out[i] === 't', R.hasNoLinks(t), `database and website disagree on: ${t}`); n++; });
}

console.log(`All ${n} checks passed.`);
