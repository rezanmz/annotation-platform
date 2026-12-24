import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { decodePDFRawStream, PDFDocument, PDFPageLeaf, PDFRawStream } from 'pdf-lib';
import { CRITERIA, QUESTIONS } from '../lib/guidelines.ts';

const dir = await mkdtemp(join(tmpdir(), 'annotation-guidelines-'));
after(() => rm(dir, { recursive: true, force: true }));
process.env.DATABASE_PATH = join(dir, 'app.db');
process.env.GUIDELINES_DIR = dir;
await promisify(execFile)(process.execPath, ['--no-warnings', 'scripts/migrate.ts'], { cwd: new URL('../', import.meta.url) });
const bundle = join(dir, 'guidelines.cjs');
await build({ entryPoints: [new URL('../lib/server/guidelines.ts', import.meta.url).pathname], outfile: bundle, bundle: true, platform: 'node', format: 'cjs' });
const { readGuideline, readAnnotatorGuideline, saveGuideline, removeGuideline } = createRequire(import.meta.url)(bundle);

async function fixture(widths, legacy = false) {
  const pdf = await PDFDocument.create();
  for (const [i, width] of widths.entries()) {
    pdf.addPage([width, 600]).drawText(legacy && i === widths.length - 1 ? 'Qualification test' : 'Reading page ' + (i + 1));
  }
  return pdf.save();
}

async function checkReadingPages(bytes, widths) {
  const pdf = await PDFDocument.load(bytes);
  assert.deepEqual(pdf.getPages().map(page => page.getWidth()), widths);
  // Simply hiding the last page in the page tree would leave its PDF objects in the download.
  const pageObjects = pdf.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFPageLeaf);
  assert.equal(pageObjects.length, widths.length);
}

// The generator draws each line in Helvetica as a WinAnsi hex string.
async function guideText(bytes) {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().map(page => {
    const stream = page.node.Contents().lookup(0, PDFRawStream);
    const content = Buffer.from(decodePDFRawStream(stream).decode()).toString('ascii');
    return Array.from(content.matchAll(/<([0-9a-f]+)> Tj/gi), ([, hex]) =>
      new TextDecoder('windows-1252').decode(Buffer.from(hex, 'hex'))).join(' ');
  });
}

test('both generated guides retain all six criteria and every instruction page without the online quiz', async () => {
  await promisify(execFile)(process.execPath, ['scripts/generate-guidelines.mjs', dir], { cwd: new URL('../', import.meta.url) });
  for (const domain of ['legal', 'chemistry']) {
    const original = await readFile(join(dir, domain + '_annotation_guidelines.pdf'));
    const pages = await guideText(original);
    const text = pages.join(' ');
    assert.equal(pages.length, 4);
    assert.ok(text.includes('Are the factual assumptions in the question supported by the document?'));
    for (const item of CRITERIA) assert.ok(text.includes(item.question), item.id);
    assert.doesNotMatch(text, /qualification test/i);
    for (const item of QUESTIONS) assert.ok(!text.includes(item.question), item.question);

    // Read the generated PDF directly, without an admin upload flag.
    await writeFile(join(dir, domain + '.pdf'), original);
    assert.deepEqual(await guideText(await readAnnotatorGuideline(domain)), pages);
    await removeGuideline(domain);
  }
});

test('existing quiz pages stay private and new uploads retain all instructions, including one-page PDFs', async () => {
  const original = await fixture([310, 320, 330, 340], true);
  const db = new DatabaseSync(process.env.DATABASE_PATH);
  try {
    db.prepare('INSERT INTO guidelines (domain, bytes, sha256, updated_at) VALUES (?, ?, ?, ?)')
      .run('legal', original, createHash('sha256').update(original).digest('hex'), '2026-01-01');
  } finally { db.close(); }
  await checkReadingPages(await readAnnotatorGuideline('legal'), [310, 320, 330]);
  assert.deepEqual(await readGuideline('legal'), original);

  const replacement = await fixture([400, 500]);
  await saveGuideline('legal', replacement);
  await checkReadingPages(await readAnnotatorGuideline('legal'), [400, 500]);
  assert.deepEqual(await readGuideline('legal'), replacement);
  await saveGuideline('legal', await fixture([500]));
  await checkReadingPages(await readAnnotatorGuideline('legal'), [500]);
  await assert.rejects(saveGuideline('legal', Buffer.from('%PDF-unreadable')), error => error.status === 400);
  await checkReadingPages(await readAnnotatorGuideline('legal'), [500]);
  await removeGuideline('legal');
  await assert.rejects(readAnnotatorGuideline('legal'), error => error.status === 503);
});

test('legacy PDFs use the same reader and a test-only or unreadable source never supplies a reading copy', async () => {
  const file = join(dir, 'chemistry.pdf');
  await writeFile(file, await fixture([270, 280, 290], true));
  await checkReadingPages(await readAnnotatorGuideline('chemistry'), [270, 280]);
  await writeFile(file, await fixture([290], true));
  await assert.rejects(readAnnotatorGuideline('chemistry'), error => error.status === 503);
  await writeFile(file, 'Unreadable PDF');
  await assert.rejects(readAnnotatorGuideline('chemistry'), error => error.status === 503);
});
