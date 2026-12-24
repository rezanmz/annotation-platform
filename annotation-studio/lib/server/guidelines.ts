import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { getDatabase } from "./db";
import { guidelinesDir } from "./env";
import { ApiError } from "./validation";

export type GuidelineDomain = "legal" | "chemistry";
export const GUIDELINE_DOMAINS = ["legal", "chemistry"] as const;
const MAX_BYTES = 25 * 1024 * 1024;

export type GuidelineStatus = {
  domain: GuidelineDomain;
  exists: boolean;
  bytes: number;
  updatedAt: string | null;
  sha256: string | null;
};

type Row = { bytes: Uint8Array; sha256: string; updated_at: string };
type GuidelineSource = { bytes: Uint8Array; sha256: string; instructionsOnly: boolean };
const annotatorCopies = new Map<GuidelineDomain, GuidelineSource>();
const instructionsKey = (domain: GuidelineDomain) => `guideline-instructions/${domain}`;

export function isGuidelineDomain(value: string): value is GuidelineDomain {
  return value === "legal" || value === "chemistry";
}

function pathFor(domain: GuidelineDomain): string {
  return join(guidelinesDir(), `${domain}.pdf`);
}

/** Read the instructions-only flag and corresponding PDF as one consistent revision. */
async function guidelineSource(domain: GuidelineDomain): Promise<GuidelineSource> {
  const db = getDatabase();
  const row = await db.prepare(`SELECT g.bytes, g.sha256, EXISTS (
    SELECT 1 FROM material_imports WHERE name = ? AND sha256 = g.sha256
  ) AS instructionsOnly FROM guidelines g WHERE g.domain = ?`)
    .bind(instructionsKey(domain), domain).first<{ bytes: Uint8Array; sha256: string; instructionsOnly: number }>();
  if (row) return { ...row, instructionsOnly: !!row.instructionsOnly };
  // A deleted supplied guide must not fall back to an older practice file.
  if (!await db.prepare("SELECT 1 FROM material_imports WHERE name = ?").bind(`guideline/${domain}`).first()) {
    try {
      const bytes = await readFile(pathFor(domain));
      return { bytes, sha256: createHash("sha256").update(bytes).digest("hex"), instructionsOnly: false };
    }
    catch { /* No legacy file is available. */ }
  }
  throw new ApiError(503, "The project guideline is not installed on this server yet.");
}

export async function readGuideline(domain: GuidelineDomain): Promise<Uint8Array> {
  return (await guidelineSource(domain)).bytes;
}

async function annotatorPdf(domain: GuidelineDomain, original: GuidelineSource, errorStatus: 400 | 503) {
  const cached = annotatorCopies.get(domain);
  if (cached?.sha256 === original.sha256 && cached.instructionsOnly === original.instructionsOnly) return cached.bytes;

  try {
    const source = await PDFDocument.load(original.bytes, { updateMetadata: false });
    const instructionPages = source.getPageIndices();
    // Older copies bundled a final quiz. Generated guides identify their format
    // in PDF metadata, and new uploads use a revision marker to keep the original intact.
    if (!original.instructionsOnly && source.getSubject() !== "Annotation Studio instructions") instructionPages.pop();
    if (!instructionPages.length) throw new ApiError(errorStatus, "The guideline needs at least one instruction page.");
    // Rebuild the reader so removed legacy test pages cannot remain in the download.
    const reader = await PDFDocument.create({ updateMetadata: false });
    reader.setSubject("Annotation Studio instructions");
    for (const page of await reader.copyPages(source, instructionPages)) reader.addPage(page);
    const bytes = await reader.save();
    annotatorCopies.set(domain, { ...original, bytes });
    return bytes;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(errorStatus, "The guideline PDF could not be opened. A readable, unencrypted PDF is required.");
  }
}

export async function readAnnotatorGuideline(domain: GuidelineDomain) {
  return annotatorPdf(domain, await guidelineSource(domain), 503);
}

export async function guidelineStatus(domain: GuidelineDomain): Promise<GuidelineStatus> {
  const row = await getDatabase().prepare("SELECT bytes, sha256, updated_at FROM guidelines WHERE domain = ?").bind(domain).first<Row>();
  return row
    ? { domain, exists: true, bytes: row.bytes.byteLength, updatedAt: row.updated_at, sha256: row.sha256 }
    : { domain, exists: false, bytes: 0, updatedAt: null, sha256: null };
}

export async function saveGuideline(domain: GuidelineDomain, bytes: Uint8Array): Promise<GuidelineStatus> {
  if (bytes.byteLength === 0) throw new ApiError(400, "Choose a PDF file to upload.");
  if (bytes.byteLength > MAX_BYTES) throw new ApiError(413, "Guideline PDFs are limited to 25 MB.");
  if (bytes.byteLength < 5 || Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") throw new ApiError(400, "The uploaded file is not a PDF.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await annotatorPdf(domain, { bytes, sha256, instructionsOnly: true }, 400);
  const updatedAt = new Date().toISOString();
  const db = getDatabase();
  await db.batch([
    db.prepare("INSERT INTO guidelines (domain, bytes, sha256, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(domain) DO UPDATE SET bytes = excluded.bytes, sha256 = excluded.sha256, updated_at = excluded.updated_at")
      .bind(domain, bytes, sha256, updatedAt),
    db.prepare("INSERT INTO material_imports (name, sha256) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET sha256 = excluded.sha256")
      .bind(instructionsKey(domain), sha256),
  ]);
  return { domain, exists: true, bytes: bytes.byteLength, updatedAt, sha256 };
}

export async function removeGuideline(domain: GuidelineDomain): Promise<void> {
  const db = getDatabase();
  await db.batch([
    db.prepare("DELETE FROM guidelines WHERE domain = ?").bind(domain),
    db.prepare("DELETE FROM material_imports WHERE name = ?").bind(instructionsKey(domain)),
  ]);
  annotatorCopies.delete(domain);
  // Remove any legacy file so the fallback cannot resurrect a deleted guideline.
  await rm(pathFor(domain), { force: true });
}
