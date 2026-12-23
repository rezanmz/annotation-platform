import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SAMPLE_DOCUMENTS } from '../../lib/sample-documents.ts';
import { parseDocumentCsv } from './csv.ts';

test('preserves verbatim text with BOM, reordered headers, embedded newlines, commas, and escaped quotes', () => {
  const result = parseDocumentCsv('\uFEFFevidence,document,question\r\n" ""right"", here.\r\nSecond "," First ""right"", here.\r\nSecond paragraph. "," What is it? "\r\n');
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.documents, [{ source: ' First "right", here.\r\nSecond paragraph. ', question: 'What is it?', evidence: ' "right", here.\r\nSecond ' }]);
  assert.equal(result.totalRows, 1);
});

test('requires one exact continuous passage without trimming, case folding, or line break conversion', () => {
  for (const evidence of ['a b c', 'A C', ' A', 'C ', 'A B\nC', 'A  B']) {
    const result = parseDocumentCsv(`document,question,evidence\n"A B\r\nC",Question,"${evidence}"`);
    assert.equal(result.documents.length, 0);
    assert.match(result.errors[0], /Line 2: evidence must match/);
  }
});

test('rejects a truncated quoted row without returning partial data', () => {
  const result = parseDocumentCsv('document,question,evidence\nFirst,Question,First\n"Unclosed,Question,Unclosed');
  assert.equal(result.documents.length, 0);
  assert.match(result.errors[0], /not closed/);
});

test('requires each content header once and rejects ambiguous optional headers', () => {
  for (const headers of ['document,question,answer', 'document,question,evidence,Question', 'document,question,evidence,EVIDENCE']) {
    assert.match(parseDocumentCsv(headers).errors[0], /document, question, and evidence/);
  }
  for (const optional of ['qa_id', 'answer']) {
    assert.match(parseDocumentCsv(`document,question,evidence,${optional},${optional.toUpperCase()}`).errors[0], /at most once/);
  }
});

test('ignores extra columns in any position and preserves optional export fields', () => {
  const result = parseDocumentCsv('note,Answer, QA_ID ,note,question,document,id,Evidence\r\n"unused,\r\nmetadata",A,0000123,tag,Q,S,external,S\r\ntag,,,tag,Q2,S2,extra,S');
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.documents, [
    { source: 'S', question: 'Q', evidence: 'S', answer: 'A', qa_id: '0000123' },
    { source: 'S2', question: 'Q2', evidence: 'S' },
  ]);
  const extraOnly = parseDocumentCsv('evidence,unused,document,question\nS,metadata,S,Q');
  assert.deepEqual(extraOnly.errors, []);
  assert.deepEqual(extraOnly.documents, [{ source: 'S', question: 'Q', evidence: 'S' }]);
});

test('flags missing fields and malformed columns with source line numbers', () => {
  const result = parseDocumentCsv('document,question,evidence\n"Paragraph\ncontinued",Question,Paragraph\nOnly,Two\nSource,,Source\nSource,Q,   ');
  assert.equal(result.documents.length, 1);
  assert.match(result.errors[0], /Line 4: expected 3 columns/);
  assert.match(result.errors[1], /Line 5: question is empty/);
  assert.match(result.errors[2], /Line 6: evidence is empty/);
  const wide = parseDocumentCsv('tag,evidence,document,question,qa_id\nunused,S,S,Q');
  assert.match(wide.errors[0], /Line 2: expected 5 columns, found 4/);
});

test('duplicate detection considers evidence and ignores IDs, answers and unused columns', () => {
  const result = parseDocumentCsv('document,question,evidence,qa_id,answer,extra\nFirst second,Question,First,1,A,first\nFirst second,Question,First,2,B,second\nFirst second,Question,second,1,A,first');
  assert.equal(result.documents.length, 2);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /Line 3: duplicate/);
});

test('handles trailing empty fields, blank lines, and final row without newline', () => {
  const result = parseDocumentCsv('document,question,evidence\r\n\r\nSource,Question,\r\nGood source,Good question,Good');
  assert.equal(result.totalRows, 2);
  assert.match(result.errors[0], /evidence is empty/);
  assert.equal(result.documents[0].source, 'Good source');
});

test('rejects text after closing quotes and stray quotes in unquoted fields', () => {
  for (const row of ['"Source"oops,Question,Source', 'So"urce,Question,Source']) {
    const result = parseDocumentCsv(`document,question,evidence\n${row}`);
    assert.equal(result.documents.length, 0);
    assert.equal(result.errors.length, 1);
  }
});

test('caps row count and field lengths before import', () => {
  const rows = Array.from({length: 501}, (_, i) => `Source ${i},Question,Source`).join('\n');
  assert.match(parseDocumentCsv(`document,question,evidence\n${rows}`).errors[0], /500 documents/);
  const max = 'x'.repeat(200000);
  assert.deepEqual(parseDocumentCsv(`document,question,evidence\n${max},Q,${max}`).errors, []);
  for (const row of [`${max}x,Q,x,A`, `S,${'q'.repeat(20001)},S,A`, `S,Q,${max}x,A`, `S,Q,S,${'a'.repeat(100001)}`]) {
    assert.match(parseDocumentCsv(`document,question,evidence,answer\n${row}`).errors[0], /length limit/);
  }
});

test('all downloadable CSVs import and match the demo evidence exactly', () => {
  for (const [project, samples] of Object.entries(SAMPLE_DOCUMENTS)) {
    const csv = readFileSync(new URL(`../../public/samples/${project}.csv`, import.meta.url), 'utf8');
    const result = parseDocumentCsv(csv);
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.documents, samples.map(({ source, question, evidence }) => ({ source, question, evidence })));
  }
});
