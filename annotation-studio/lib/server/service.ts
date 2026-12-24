import { randomBytes } from "node:crypto";
import questions from "./questionnaire.json";
import { qualificationKeys } from "./keys";
import type { Database, RunResult } from "./db";
import { recordAudit } from "./audit";
import { hashPassword } from "./password";
import { ApiError, object, string, validId, validateAnswers, validateSubmission, type Domain } from "./validation";
import { AuthService, normalizeEmail } from "./auth";
import { languageNames, type Language } from "../languages";

export type Actor = { id: string; name: string; email: string; isAdmin: boolean };
type Project = { id: string; name: string; domain: Domain; description: string };
type KeyRow = { domain: Domain; version: string; answers: string; confirmed_at: string };
type QualificationRow = { version: string; passed_at: string };
type SubmissionRow = { id: string; project_id: string; document_id: string; request_id: string; payload: string; saved_at: string };
type MembershipRow = { project_id: string; language: Language | null; email: string; user_id: string | null };
type AccountRow = { id: string; name: string; email: string; role: string; active: number; must_change_password: number };
export async function listProjects(db: Database): Promise<Project[]> {
  return (await db.prepare("SELECT id, name, domain, description FROM projects ORDER BY created_at, id").all<Project>()).results;
}
export async function projectById(db: Database, id: string): Promise<Project> {
  const project = await db.prepare("SELECT id, name, domain, description FROM projects WHERE id = ?").bind(id).first<Project>();
  if (!project) throw new ApiError(404, "Project not found.");
  return project;
}
function receipt(row: SubmissionRow) { return { id: row.id, savedAt: row.saved_at, requestId: row.request_id }; }
function changed(result: RunResult) { return result.meta.changes > 0; }
function requireAdmin(actor: Actor) { if (!actor.isAdmin) throw new ApiError(403, "Administrator access is required."); }
// The exact text, including whitespace at either end, determines excerpt membership.
function verbatimText(value: unknown, label: string) {
  if (typeof value !== "string" || !value.trim() || value.length > 200000) {
    throw new ApiError(400, `${label} is required and must be at most 200000 characters.`);
  }
  return value;
}
// Recheck the one-project invariant inside writes, including legacy databases
// whose inconsistent membership records have not yet been repaired.
const singleAssignment = "(SELECT count(*) FROM memberships other WHERE other.user_id = m.user_id OR lower(other.email) = lower(m.email)) = 1";
const membershipGuard = `EXISTS (SELECT 1 FROM memberships m WHERE m.project_id = ? AND m.user_id = ? AND ${singleAssignment})`;
// IS also matches the NULL language used by project-only assignments.
const assignedRecords = `SELECT d.project_id, d.language, d.id, d.title, d.source, d.question, d.evidence, d.created_at
  FROM documents d JOIN memberships m ON m.project_id = d.project_id AND m.language IS d.language
  WHERE m.user_id = ? AND m.project_id = ? AND m.language IS ? AND ${singleAssignment}`;
// Older imports have no evidence. Preserve their receipts and exports without
// counting them as pending work or letting a new review use a generated answer.
const assignedDocuments = `${assignedRecords} AND d.evidence IS NOT NULL`;
export class AnnotationService {
  constructor(private db: Database, private actor: Actor) {}
  private async audit(action: string, target: string, metadata: Record<string, unknown> = {}): Promise<void> {
    await recordAudit(this.db, this.actor.id, action, target, metadata);
  }
  private async assignedMembership() {
    const rows = (await this.db.prepare("SELECT project_id, language, email, user_id FROM memberships WHERE user_id = ? OR lower(email) = ?").bind(this.actor.id, this.actor.email.toLowerCase()).all<MembershipRow>()).results;
    if (rows.length > 1) throw new ApiError(409, "Multiple project assignments were found for this account. Ask an administrator to keep only one assignment before continuing.");
    return rows[0] ?? null;
  }
  async claimInvitations() {
    if (this.actor.isAdmin) return;
    await this.assignedMembership();
    await this.db.prepare("UPDATE memberships SET user_id = ? WHERE lower(email) = ? AND user_id IS NULL AND NOT EXISTS (SELECT 1 FROM memberships existing WHERE existing.user_id = ?)")
      .bind(this.actor.id, this.actor.email.toLowerCase(), this.actor.id).run();
  }
  async assertMember(projectId: string, adminAllowed = false) {
    const project = await projectById(this.db, projectId);
    if (adminAllowed && this.actor.isAdmin) return { ...project, language: null };
    const member = await this.assignedMembership();
    if (!member || member.project_id !== projectId || member.user_id !== this.actor.id) throw new ApiError(404, "Project not found or access has not been assigned.");
    return { ...project, language: member.language };
  }
  async key(domain: Domain) { return this.db.prepare("SELECT * FROM answer_keys WHERE domain = ?").bind(domain).first<KeyRow>(); }
  private async originalPass(projectId: string) {
    // Earlier versions allowed requalification. Preserve the first successful pass
    // even when a legacy account has several historical qualification records.
    return this.db.prepare("SELECT version, passed_at FROM qualifications WHERE project_id = ? AND user_id = ? ORDER BY passed_at, version LIMIT 1").bind(projectId, this.actor.id).first<QualificationRow>();
  }
  async qualification(project: Project) {
    const pass = await this.originalPass(project.id);
    const acknowledgement = await this.db.prepare("SELECT acknowledged_at FROM guideline_acknowledgements WHERE project_id = ? AND user_id = ?").bind(project.id, this.actor.id).first<{ acknowledged_at: string }>();
    // A recorded successful pass is permanent for this user and project. In
    // particular, editing or withdrawing today's answer key cannot invalidate it.
    if (pass) return { passed: true, ready: true, version: pass.version, guidelineRead: true, guidelineReadAt: acknowledgement?.acknowledged_at ?? pass.passed_at, passedAt: pass.passed_at };
    const key = await this.key(project.domain);
    return { passed: false, ready: !!key, version: key?.version ?? null, guidelineRead: !!acknowledgement, guidelineReadAt: acknowledgement?.acknowledged_at ?? null, passedAt: null };
  }
  async acknowledgeGuideline(projectId: string, body: unknown) {
    const project = await this.assertMember(projectId);
    if (object(body).acknowledged !== true) throw new ApiError(400, "Confirm that you have read the guideline before continuing.");
    await this.db.prepare(`INSERT INTO guideline_acknowledgements (project_id, user_id, acknowledged_at) SELECT ?, ?, ? WHERE ${membershipGuard} ON CONFLICT DO NOTHING`)
      .bind(projectId, this.actor.id, new Date().toISOString(), projectId, this.actor.id).run();
    await this.assertMember(projectId);
    return this.qualification(project);
  }
  async sessionProjects() {
    if (this.actor.isAdmin) return [];
    await this.claimInvitations();
    const membership = await this.assignedMembership();
    if (membership?.user_id !== this.actor.id) return [];
    const project = await this.db.prepare("SELECT id, name, domain, description FROM projects WHERE id = ?").bind(membership.project_id).first<Project>();
    if (!project) return [];
    const counts = await this.db.prepare(`SELECT count(*) AS total, count(s.id) AS submitted FROM (${assignedDocuments}) d
      LEFT JOIN submissions s ON s.project_id = d.project_id AND s.document_id = d.id AND s.user_id = ?`)
      .bind(this.actor.id, project.id, membership.language, this.actor.id).first<{ total: number; submitted: number }>();
    const q = await this.qualification(project);
    return [{ ...project, language: membership.language, total: counts?.total ?? 0, submitted: counts?.submitted ?? 0, qualified: q.passed, qualificationReady: q.ready, guidelineRead: q.guidelineRead, guidelineReadAt: q.guidelineReadAt, passedAt: q.passedAt }];
  }
  async project(projectId: string) {
    const project = await this.assertMember(projectId);
    const qualification = await this.qualification(project);
    // No dataset titles or content are returned until this user has passed.
    const documents = qualification.passed ? (await this.db.prepare(`SELECT d.id, d.title, s.id IS NOT NULL AS submitted FROM (${assignedDocuments}) d
      LEFT JOIN submissions s ON s.project_id = d.project_id AND s.document_id = d.id AND s.user_id = ? ORDER BY d.created_at, d.id`)
      .bind(this.actor.id, projectId, project.language, this.actor.id).all<{ id: string; title: string; submitted: number }>()).results.map((d) => ({ ...d, submitted: !!d.submitted })) : [];
    return { project, documents, qualification, questions: qualification.guidelineRead && !qualification.passed ? questions : [] };
  }
  async document(projectId: string, documentId: string) {
    const project = await this.assertMember(projectId);
    if (!(await this.qualification(project)).passed) throw new ApiError(403, "Pass all ten qualification questions before opening annotation documents.");
    const row = await this.db.prepare(`SELECT d.id, d.language, d.title, d.source, d.question, d.evidence, s.id AS submissionId, s.request_id AS requestId, s.saved_at AS savedAt, s.payload
      FROM (${assignedDocuments}) d LEFT JOIN submissions s ON s.project_id = d.project_id AND s.document_id = d.id AND s.user_id = ? WHERE d.id = ?`)
      .bind(this.actor.id, projectId, project.language, this.actor.id, documentId).first<{ submissionId: string | null; requestId: string | null; savedAt: string | null; payload: string | null; [key: string]: unknown }>();
    if (!row) throw new ApiError(404, "Document not found.");
    const { submissionId, requestId, savedAt, payload, ...document } = row;
    return { ...document, submission: payload ? { id: submissionId, requestId, savedAt, ...JSON.parse(payload) } : null };
  }
  async qualify(projectId: string, body: unknown) {
    const project = await this.assertMember(projectId);
    const qualification = await this.qualification(project);
    if (qualification.passed) return { passed: true, correct: 10, total: 10 };
    if (!qualification.guidelineRead) throw new ApiError(403, "Read the guideline and confirm that you have read it before taking the qualification test.");
    const answers = validateAnswers(object(body).answers);
    const key = await this.key(project.domain);
    if (!key) throw new ApiError(409, "The administrator must confirm the qualification answer key first.");
    const expected = JSON.parse(key.answers) as string[];
    const correct = expected.reduce((count, answer, i) => count + (answers[String(i + 1)] === answer ? 1 : 0), 0);
    const now = new Date().toISOString();
    const guard = `${membershipGuard} AND EXISTS (SELECT 1 FROM guideline_acknowledgements WHERE project_id = ? AND user_id = ?) AND EXISTS (SELECT 1 FROM answer_keys WHERE domain = ? AND version = ?) AND NOT EXISTS (SELECT 1 FROM qualifications WHERE project_id = ? AND user_id = ?)`;
    const guardValues = [projectId, this.actor.id, projectId, this.actor.id, project.domain, key.version, projectId, this.actor.id];
    const statements = [this.db.prepare(`INSERT INTO qualification_attempts (id, project_id, user_id, version, answers, correct, attempted_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard}`).bind(crypto.randomUUID(), projectId, this.actor.id, key.version, JSON.stringify(answers), correct, now, ...guardValues)];
    if (correct === 10) statements.push(this.db.prepare(`INSERT OR IGNORE INTO qualifications (project_id, user_id, version, passed_at) SELECT ?, ?, ?, ? WHERE ${guard}`).bind(projectId, this.actor.id, key.version, now, ...guardValues));
    const results = await this.db.batch(statements);
    if (!changed(results[0])) {
      // Another request may have already passed the test while this request was
      // in flight. Return that original success without recording another attempt.
      await this.assertMember(projectId);
      if (await this.originalPass(projectId)) return { passed: true, correct: 10, total: 10 };
      throw new ApiError(409, "Access or the qualification test changed. Refresh and try again.");
    }
    return { passed: correct === 10, correct, total: 10 };
  }
  async submit(projectId: string, documentId: string, body: unknown) {
    const project = await this.assertMember(projectId);
    const request = object(body);
    const expectedLanguage = request.expectedLanguage;
    if (expectedLanguage !== undefined && expectedLanguage !== project.language) throw new ApiError(409, "Your language assignment changed. Reopen your assigned project before submitting.");
    const requestId = validId(request.requestId, "Submission request ID");
    const scope = [this.actor.id, projectId, project.language];
    // Check existing receipts first so a safe retry remains possible after a key revision.
    const retries = this.db.prepare(`SELECT s.* FROM (${assignedRecords}) d JOIN submissions s ON s.project_id = d.project_id AND s.document_id = d.id
      WHERE s.user_id = ? AND (s.request_id = ? OR d.id = ?)`).bind(...scope, this.actor.id, requestId, documentId);
    const existing = await retries.all<SubmissionRow>();
    // Only exact replays can use a prior rubric. This path never writes.
    const payload = JSON.stringify(validateSubmission(request, existing.results.length > 0));
    if (existing.results.length) return this.resolveRetry(existing.results, projectId, documentId, requestId, payload);
    const qualification = await this.qualification(project);
    if (!qualification.passed) throw new ApiError(403, "Pass the qualification test before submitting annotations.");
    const visibleDocument = `SELECT 1 FROM (${assignedDocuments}) WHERE id = ?`;
    const doc = await this.db.prepare(visibleDocument).bind(...scope, documentId).first();
    if (!doc) throw new ApiError(404, "Document not found.");
    const id = crypto.randomUUID();
    const savedAt = new Date().toISOString();
    // One atomic, immutable record contains the complete five-criterion submission.
    // Membership, document existence and the original permanent qualification
    // are rechecked inside the INSERT. Later answer keys do not require retesting.
    const result = await this.db.prepare(`INSERT INTO submissions (id, project_id, document_id, user_id, request_id, payload, qualification_version, saved_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (${visibleDocument})
      AND EXISTS (SELECT 1 FROM qualifications WHERE project_id = ? AND user_id = ? AND version = ?)
      ON CONFLICT DO NOTHING`).bind(id, projectId, documentId, this.actor.id, requestId, payload, qualification.version, savedAt, ...scope, documentId, projectId, this.actor.id, qualification.version).run();
    if (!changed(result)) {
      const rows = await retries.all<SubmissionRow>();
      if (rows.results.length) return this.resolveRetry(rows.results, projectId, documentId, requestId, payload);
      throw new ApiError(409, "Access or qualification changed. Your annotation was not saved; refresh and retry.");
    }
    // Read back from the same primary session. Never claim success on a queued/local write.
    const persisted = await this.db.prepare(`SELECT * FROM submissions WHERE id = ? AND user_id = ? AND EXISTS (${visibleDocument})`).bind(id, this.actor.id, ...scope, documentId).first<SubmissionRow>();
    if (!persisted) throw new ApiError(503, "Save confirmation is unavailable. Keep this page open and retry with the same submission.");
    return receipt(persisted);
  }
  private resolveRetry(rows: SubmissionRow[], projectId: string, documentId: string, requestId: string, payload: string) {
    if (rows.length === 1 && rows[0].project_id === projectId && rows[0].document_id === documentId && rows[0].request_id === requestId && rows[0].payload === payload) return receipt(rows[0]);
    throw new ApiError(409, "This document or submission ID has already been saved with different data. Reload the saved submission; it has not been overwritten.");
  }
  private async projectScope(projectId: unknown, choice: unknown, allowUnlabeled = false) {
    const project = await projectById(this.db, validId(projectId, "Project ID"));
    const { results } = await this.db.prepare("SELECT language FROM project_languages WHERE project_id = ?").bind(project.id).all<{ language: Language }>();
    if (choice == null && (!results.length || (allowUnlabeled && choice === null))) return { ...project, language: null };
    const selected = results.find((row) => row.language === choice);
    if (!selected) throw new ApiError(400, "Choose a supported language for this project.");
    return { ...project, language: selected.language };
  }
  async adminOverview() {
    requireAdmin(this.actor);
    const memberships = (await this.db.prepare("SELECT m.project_id AS projectId, m.language, m.email, m.user_id AS userId, m.created_at AS createdAt, a.name, a.active, 0 AS mustChangePassword FROM memberships m LEFT JOIN local_accounts a ON a.id = m.user_id ORDER BY m.project_id, m.email").all()).results;
    const accounts = (await this.db.prepare("SELECT a.id, a.name, a.email, a.role, a.active, 0 AS mustChangePassword, CASE WHEN count(m.project_id) = 1 THEN min(m.project_id) ELSE NULL END AS projectId, CASE WHEN count(m.project_id) = 1 THEN min(m.language) ELSE NULL END AS language, count(m.project_id) AS assignmentCount FROM local_accounts a LEFT JOIN memberships m ON m.user_id = a.id OR lower(m.email) = lower(a.email) GROUP BY a.id ORDER BY a.name, a.email").all<{ active: number; mustChangePassword: number; [key: string]: unknown }>()).results.map((account) => ({ ...account, active: !!account.active, mustChangePassword: false }));
    const projectRows = await listProjects(this.db);
    const { results: languageRows } = await this.db.prepare(`SELECT l.project_id AS projectId, l.language AS code,
      (SELECT count(*) FROM documents d WHERE d.project_id = l.project_id AND d.language = l.language) AS total,
      (SELECT count(*) FROM memberships m WHERE m.project_id = l.project_id AND m.language = l.language) AS members
      FROM project_languages l`).all<{ projectId: string; code: Language; total: number; members: number }>();
    languageRows.sort((a, b) => languageNames[a.code].localeCompare(languageNames[b.code], "en"));
    const projects = await Promise.all(projectRows.map(async (project) => {
      const counts = await this.db.prepare("SELECT (SELECT count(*) FROM documents WHERE project_id = ?) AS total, (SELECT count(*) FROM memberships WHERE project_id = ?) AS members").bind(project.id, project.id).first();
      const languages = languageRows.filter((row) => row.projectId === project.id).map(({ code, total, members }) => ({ code, total, members }));
      return { ...project, ...counts, languages };
    }));
    const defaults = qualificationKeys();
    const answerKeys = await Promise.all((["legal", "chemistry"] as const).map(async (domain) => {
      const key = await this.key(domain);
      return { domain, version: key?.version ?? defaults?.version ?? "unconfirmed", confirmed: !!key, answers: key ? JSON.parse(key.answers) : null, proposedAnswers: defaults?.answers[domain] ?? null, confirmedAt: key?.confirmed_at ?? null };
    }));
    return { memberships, projects, answerKeys, questions, accounts };
  }
  async adminAction(body: unknown) {
    requireAdmin(this.actor);
    const input = object(body);
    switch (input.action) {
      case "createAnnotator": return this.createAnnotator(input);
      case "createAdmin": return this.createAdmin(input);
      case "eraseAnnotator": return this.eraseAnnotator(input);
      case "setAccountRole": return this.setAccountRole(input);
      case "setAccountActive": return this.setAccountActive(input);
      case "resetAccountPassword": return this.resetAccountPassword(input);
      case "eraseAccount": return this.eraseAccount(input);
      case "deleteLoadTestDocument": return this.deleteLoadTestDocument(input);
      case "createProject": return this.createProject(input);
      case "updateProject": return this.updateProject(input);
      case "deleteProject": return this.deleteProject(input);
      case "deleteDocument": return this.deleteDocument(input);
      case "deleteUnsubmittedDocuments": return this.deleteUnsubmittedDocuments(input);
      case "addMember": {
        const project = await this.projectScope(input.projectId, input.language);
        const account = await this.annotatorAccount(input.email);
        if (!account.active) throw new ApiError(409, "Reactivate this account before assigning a project.");
        const existing = (await this.db.prepare("SELECT project_id, language, email, user_id FROM memberships WHERE user_id = ? OR lower(email) = ?").bind(account.id, account.email).all<MembershipRow>()).results;
        if (existing.length === 1 && existing[0].project_id === project.id && existing[0].language === project.language && existing[0].user_id === account.id) return { ok: true };
        if (existing.length) throw new ApiError(409, "Remove the current assignment before assigning another project or language.");
        try {
          const result = await this.db.prepare("INSERT INTO memberships (project_id, language, email, user_id, created_at) SELECT ?, ?, ?, id, ? FROM local_accounts WHERE id = ? AND role = 'annotator' AND active = 1").bind(project.id, project.language, account.email, new Date().toISOString(), account.id).run();
          if (!changed(result)) throw new ApiError(409, "The annotator account changed before assignment. Refresh the account list and try again.");
          await this.audit("membership.add", `${project.id}:${account.email}`, { language: project.language });
        } catch (error) {
          if (String(error).includes("UNIQUE constraint")) throw new ApiError(409, "This annotator was assigned by another request. Refresh the account list; each annotator can have only one project.");
          throw error;
        }
        return { ok: true };
      }
      case "removeMember": {
        const project = await this.projectScope(input.projectId, input.language, true);
        const email = string(input.email, "Email", 254).toLowerCase();
        const removed = await this.db.prepare("DELETE FROM memberships WHERE project_id = ? AND language IS ? AND email = ?").bind(project.id, project.language, email).run();
        if (changed(removed)) await this.audit("membership.remove", `${project.id}:${email}`, { language: project.language });
        return { ok: true };
      }
      case "resetAnnotatorPassword": {
        const account = await this.annotatorAccount(input.email);
        await new AuthService(this.db).resetPassword(account.id, input.password);
        await this.audit("password.reset", account.id, { email: account.email });
        return { ok: true };
      }
      case "setAnnotatorActive": {
        const account = await this.annotatorAccount(input.email);
        if (typeof input.active !== "boolean") throw new ApiError(400, "Choose whether the annotator account is active.");
        await new AuthService(this.db).setActive(account.id, input.active);
        return { ok: true };
      }
      case "confirmKey": return this.confirmKey(input);
      case "importDocuments": return this.importDocuments(input);
      default: throw new ApiError(400, "Unknown administrator action.");
    }
  }
  private async createAdmin(input: Record<string, unknown>) {
    const email = normalizeEmail(input.email);
    const name = string(input.name, "Administrator name", 120);
    const account = await new AuthService(this.db).createAccount({ name, email, password: input.password, role: "admin" });
    await this.audit("admin.create", account.id, { email: account.email });
    return { ok: true, account };
  }
  private async eraseAnnotator(input: Record<string, unknown>) {
    const account = await this.annotatorAccount(input.email);
    const now = new Date().toISOString();
    const scrub = await hashPassword(randomBytes(32).toString("base64url"));
    await this.db.batch([
      this.db.prepare("UPDATE local_accounts SET email = ?, name = ?, password_hash = ?, active = 0, updated_at = ? WHERE id = ?").bind(`deleted+${account.id}@invalid.local`, "Deleted annotator", scrub, now, account.id),
      this.db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").bind(account.id),
      this.db.prepare("DELETE FROM memberships WHERE user_id = ? OR lower(email) = ?").bind(account.id, account.email),
    ]);
    await this.audit("account.erase", account.id, { email: account.email });
    return { ok: true };
  }
  async auditTrail(limit = 100, before?: string) {
    requireAdmin(this.actor);
    const size = Math.min(Math.max(Number.isFinite(limit) ? Math.trunc(limit) : 100, 1), 500);
    const rows = await this.db.prepare("SELECT id, actor_id AS actorId, action, target, metadata, created_at AS createdAt FROM audit_log WHERE (? IS NULL OR created_at < ?) ORDER BY created_at DESC, id DESC LIMIT ?")
      .bind(before ?? null, before ?? null, size)
      .all<{ id: string; actorId: string; action: string; target: string; metadata: string; createdAt: string }>();
    return { entries: rows.results.map(({ metadata, ...entry }) => ({ ...entry, metadata: JSON.parse(metadata) })) };
  }
  async listDocuments(projectId: string, language?: string | null) {
    requireAdmin(this.actor);
    const project = language === undefined ? await projectById(this.db, projectId) : await this.projectScope(projectId, language, true);
    const filter = language === undefined ? "" : "AND d.language IS ?";
    const params = language === undefined ? [project.id] : [project.id, language];
    const rows = (await this.db.prepare(`SELECT d.id, d.title, d.language, d.created_at AS createdAt, d.evidence IS NOT NULL AS hasEvidence,
      CASE WHEN length(d.question) > 180 THEN substr(d.question, 1, 180) || '…' ELSE d.question END AS questionPreview,
      (SELECT count(*) FROM submissions s WHERE s.project_id = d.project_id AND s.document_id = d.id) AS submitted
      FROM documents d WHERE d.project_id = ? ${filter} ORDER BY d.created_at, d.id`).bind(...params).all<{ id: string; language: Language | null; title: string; questionPreview: string; createdAt: string; submitted: number; hasEvidence: number }>()).results;
    return { project, documents: rows.map((row) => ({ ...row, submitted: Number(row.submitted), hasEvidence: !!row.hasEvidence })) };
  }
  private async deleteDocument(input: Record<string, unknown>) {
    const project = await this.projectScope(input.projectId, input.language, true);
    const documentId = validId(input.documentId, "Document ID");
    const { expectedSubmissions = 0 } = input;
    if (typeof expectedSubmissions !== "number" || !Number.isSafeInteger(expectedSubmissions) || expectedSubmissions < 0) {
      throw new ApiError(400, "The submission count must be a nonnegative whole number.");
    }
    // Only record a deletion if the count the admin confirmed still matches.
    // Both deletes depend on this exact audit entry in the same write transaction.
    const auditId = crypto.randomUUID();
    const metadata = JSON.stringify({ language: project.language, deletedSubmissions: expectedSubmissions });
    const confirmed = "EXISTS (SELECT 1 FROM audit_log WHERE id = ?)";
    const [recorded, submissions] = await this.db.batch([
      this.db.prepare(`INSERT INTO audit_log (id, actor_id, action, target, metadata, created_at)
        SELECT ?, ?, 'document.delete', ?, ?, ? FROM documents d
        WHERE d.project_id = ? AND d.language IS ? AND d.id = ?
        AND (SELECT count(*) FROM submissions s WHERE s.project_id = d.project_id AND s.document_id = d.id) = ?`)
        .bind(auditId, this.actor.id, `${project.id}:${documentId}`, metadata, new Date().toISOString(), project.id, project.language, documentId, expectedSubmissions),
      this.db.prepare(`DELETE FROM submissions WHERE project_id = ? AND document_id = ? AND ${confirmed}`)
        .bind(project.id, documentId, auditId),
      this.db.prepare(`DELETE FROM documents WHERE project_id = ? AND language IS ? AND id = ? AND ${confirmed}`)
        .bind(project.id, project.language, documentId, auditId),
    ]);
    if (!changed(recorded)) {
      const document = await this.db.prepare("SELECT 1 FROM documents WHERE project_id = ? AND language IS ? AND id = ?").bind(project.id, project.language, documentId).first();
      if (!document) throw new ApiError(404, "Document not found.");
      throw new ApiError(409, "The submission count changed. Nothing was deleted. Review the updated count before confirming again.");
    }
    return { ok: true, deletedSubmissions: submissions.meta.changes };
  }
  private async deleteUnsubmittedDocuments(input: Record<string, unknown>) {
    const project = await this.projectScope(input.projectId, input.language, true);
    const result = await this.db.prepare("DELETE FROM documents WHERE project_id = ? AND language IS ? AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.project_id = documents.project_id AND s.document_id = documents.id)").bind(project.id, project.language).run();
    await this.audit("documents.deleteUnsubmitted", project.id, { language: project.language, deleted: result.meta.changes });
    return { ok: true, deleted: result.meta.changes };
  }
  private async createProject(input: Record<string, unknown>) {
    const id = validId(input.id, "Project ID");
    const name = string(input.name, "Project name", 120);
    const domain = input.domain;
    if (domain !== "legal" && domain !== "chemistry") throw new ApiError(400, "Choose a valid project domain.");
    const description = typeof input.description === "string" ? string(input.description, "Description", 500, true) : "";
    try {
      await this.db.prepare("INSERT INTO projects (id, name, domain, description, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, name, domain, description, new Date().toISOString()).run();
    } catch (error) {
      if (String(error).includes("UNIQUE constraint")) throw new ApiError(409, "A project with this identifier already exists.");
      throw error;
    }
    await this.audit("project.create", id, { domain });
    return { ok: true, project: { id, name, domain, description } };
  }
  private async updateProject(input: Record<string, unknown>) {
    const id = validId(input.projectId, "Project ID");
    await projectById(this.db, id);
    const name = string(input.name, "Project name", 120);
    const description = typeof input.description === "string" ? string(input.description, "Description", 500, true) : "";
    await this.db.prepare("UPDATE projects SET name = ?, description = ? WHERE id = ?").bind(name, description, id).run();
    await this.audit("project.update", id);
    return { ok: true, project: { id, name, description } };
  }
  private async deleteProject(input: Record<string, unknown>) {
    const id = validId(input.projectId, "Project ID");
    await projectById(this.db, id);
    const counts = await this.db.prepare("SELECT (SELECT count(*) FROM documents WHERE project_id = ?) AS documents, (SELECT count(*) FROM submissions WHERE project_id = ?) AS submissions, (SELECT count(*) FROM memberships WHERE project_id = ?) AS memberships, (SELECT count(*) FROM qualifications WHERE project_id = ?) AS qualifications, (SELECT count(*) FROM qualification_attempts WHERE project_id = ?) AS attempts, (SELECT count(*) FROM guideline_acknowledgements WHERE project_id = ?) AS acknowledgements").bind(id, id, id, id, id, id).first<{ documents: number; submissions: number; memberships: number; qualifications: number; attempts: number; acknowledgements: number }>();
    if ((counts?.documents ?? 0) + (counts?.submissions ?? 0) + (counts?.memberships ?? 0) + (counts?.qualifications ?? 0) + (counts?.attempts ?? 0) + (counts?.acknowledgements ?? 0) > 0) {
      throw new ApiError(409, "Remove all documents, submissions, member assignments, and qualification history before deleting this project.");
    }
    await this.db.prepare("DELETE FROM projects WHERE id = ?").bind(id).run();
    await this.audit("project.delete", id);
    return { ok: true };
  }
  private async deleteLoadTestDocument(input: Record<string, unknown>) {
    const project = await this.projectScope(input.projectId, input.language, true);
    const documentId = validId(input.documentId, "Document ID");
    if (!documentId.startsWith("load-")) throw new ApiError(400, "Only load-test documents can be removed through this action.");
    await this.db.batch([
      this.db.prepare("DELETE FROM submissions WHERE project_id = ? AND document_id = ? AND EXISTS (SELECT 1 FROM documents d WHERE d.project_id = submissions.project_id AND d.id = submissions.document_id AND d.language IS ?)").bind(project.id, documentId, project.language),
      this.db.prepare("DELETE FROM documents WHERE project_id = ? AND language IS ? AND id = ?").bind(project.id, project.language, documentId),
    ]);
    await this.audit("loadtest.delete", `${project.id}:${documentId}`);
    return { ok: true };
  }
  private async managedAccount(value: unknown, allowAdmin = false) {
    const email = normalizeEmail(value);
    const account = await this.db.prepare("SELECT id, name, email, role, active, must_change_password FROM local_accounts WHERE email = ?").bind(email).first<AccountRow>();
    if (!account) throw new ApiError(404, "Account not found.");
    if (!allowAdmin && account.role !== "annotator") throw new ApiError(403, "Use the administrator controls for an administrator account.");
    return account;
  }
  private async assertAnotherAdmin(excludingId: string) {
    const row = await this.db.prepare("SELECT count(*) AS n FROM local_accounts WHERE role = 'admin' AND active = 1 AND id <> ?").bind(excludingId).first<{ n: number }>();
    if (!row || row.n < 1) throw new ApiError(409, "Create or activate another administrator before changing the last active administrator.");
  }
  private async setAccountRole(input: Record<string, unknown>) {
    const account = await this.managedAccount(input.email, true);
    const role = input.role;
    if (role !== "admin" && role !== "annotator") throw new ApiError(400, "Choose a valid account role.");
    if (account.role === role) return { ok: true };
    if (account.role === "admin") await this.assertAnotherAdmin(account.id);
    const now = new Date().toISOString();
    const statements = [this.db.prepare("UPDATE local_accounts SET role = ?, updated_at = ? WHERE id = ?").bind(role, now, account.id)];
    if (role === "admin") statements.push(this.db.prepare("DELETE FROM memberships WHERE user_id = ? OR lower(email) = ?").bind(account.id, account.email));
    await this.db.batch(statements);
    await this.audit("account.role", account.id, { email: account.email, role });
    return { ok: true };
  }
  private async setAccountActive(input: Record<string, unknown>) {
    const account = await this.managedAccount(input.email, true);
    if (typeof input.active !== "boolean") throw new ApiError(400, "Choose whether the account is active.");
    if (!input.active && account.role === "admin") await this.assertAnotherAdmin(account.id);
    await new AuthService(this.db).setActive(account.id, input.active);
    await this.audit("account.setActive", account.id, { email: account.email, active: input.active });
    return { ok: true };
  }
  private async resetAccountPassword(input: Record<string, unknown>) {
    const account = await this.managedAccount(input.email, true);
    await new AuthService(this.db).resetPassword(account.id, input.password);
    await this.audit("password.reset", account.id, { email: account.email });
    return { ok: true };
  }
  private async eraseAccount(input: Record<string, unknown>) {
    const account = await this.managedAccount(input.email, true);
    if (account.role === "admin") await this.assertAnotherAdmin(account.id);
    const now = new Date().toISOString();
    const scrub = await hashPassword(randomBytes(32).toString("base64url"));
    await this.db.batch([
      this.db.prepare("UPDATE local_accounts SET email = ?, name = ?, password_hash = ?, active = 0, updated_at = ? WHERE id = ?").bind(`deleted+${account.id}@invalid.local`, "Deleted account", scrub, now, account.id),
      this.db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").bind(account.id),
      this.db.prepare("DELETE FROM memberships WHERE user_id = ? OR lower(email) = ?").bind(account.id, account.email),
    ]);
    await this.audit("account.erase", account.id, { email: account.email, role: account.role });
    return { ok: true };
  }
  private async annotatorAccount(value: unknown) {
    const email = normalizeEmail(value);
    const account = await this.db.prepare("SELECT id, name, email, role, active, must_change_password FROM local_accounts WHERE email = ?").bind(email).first<AccountRow>();
    if (!account) throw new ApiError(404, "Create an annotator account before assigning a project or changing its password.");
    if (account.role !== "annotator") throw new ApiError(403, "Administrator accounts cannot be managed or assigned through annotator controls.");
    return account;
  }
  private async createAnnotator(input: Record<string, unknown>) {
    const project = await this.projectScope(input.projectId, input.language);
    const email = normalizeEmail(input.email);
    const name = string(input.name, "Annotator name", 120);
    const id = crypto.randomUUID();
    const membership = this.db.prepare("INSERT INTO memberships (project_id, language, email, user_id, created_at) VALUES (?, ?, ?, ?, ?)").bind(project.id, project.language, email, id, new Date().toISOString());
    try {
      const account = await new AuthService(this.db).createAccount({ id, name, email, password: input.password, role: "annotator" }, [membership]);
      await this.audit("account.create", account.id, { email: account.email, projectId: project.id, language: project.language });
      return { ok: true, account, projectId: project.id, language: project.language };
    } catch (error) {
      if (String(error).includes("UNIQUE constraint")) throw new ApiError(409, "An account or project assignment already exists for this email. Use the existing account controls; no new account was created.");
      throw error;
    }
  }
  private async confirmKey(input: Record<string, unknown>) {
    const domain = input.domain;
    if (domain !== "legal" && domain !== "chemistry") throw new ApiError(400, "Unknown guideline domain.");
    if (!Array.isArray(input.answers) || input.answers.length !== 10 || input.answers.some((a) => typeof a !== "string" || !/^[A-D]$/.test(a))) throw new ApiError(400, "Confirm exactly ten A–D answers.");
    const version = validId(input.version, "Answer key version");
    const answers = JSON.stringify(input.answers);
    const prior = await this.key(domain);
    if (prior?.version === version) {
      if (prior.answers !== answers) throw new ApiError(409, "Use a new version when changing an answer key. Existing qualifications must not silently change meaning.");
      return { ok: true, version };
    }
    const used = await this.db.prepare("SELECT 1 FROM answer_key_versions WHERE domain = ? AND version = ?").bind(domain, version).first();
    if (used) throw new ApiError(409, "This answer key version was already used. Choose a new version.");
    const now = new Date().toISOString();
    try {
      await this.db.batch([
        this.db.prepare("INSERT INTO answer_key_versions (domain, version, answers, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?, ?)").bind(domain, version, answers, this.actor.id, now),
        this.db.prepare("INSERT INTO answer_keys (domain, version, answers, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(domain) DO UPDATE SET version = excluded.version, answers = excluded.answers, confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at").bind(domain, version, answers, this.actor.id, now),
      ]);
    } catch (error) {
      if (String(error).includes("UNIQUE constraint")) throw new ApiError(409, "This version was confirmed by another request. Refresh and review the current answer key.");
      throw error;
    }
    await this.audit("answerKey.confirm", `${domain}:${version}`);
    return { ok: true, version };
  }
  private async importDocuments(input: Record<string, unknown>) {
    const project = await this.projectScope(input.projectId, input.language);
    if (!Array.isArray(input.documents) || input.documents.length === 0 || input.documents.length > 500) throw new ApiError(400, "Import between 1 and 500 documents at a time.");
    const ids = new Set<string>(), hashes = new Set<string>();
    const now = new Date().toISOString();
    const statements = [];
    for (const entry of input.documents) {
      const item = object(entry);
      const id = validId(item.id, "Document ID");
      const qaId = item.qa_id ?? null;
      if (qaId !== null && typeof qaId !== "string") throw new ApiError(400, "qa_id must be text.");
      const title = string(item.title, "Document title", 500);
      const source = verbatimText(item.source, "Document text");
      const question = string(item.question, "Question", 20000);
      const evidence = verbatimText(item.evidence, "Evidence");
      if (!source.includes(evidence)) throw new ApiError(400, "Evidence must be an exact, continuous excerpt from the document.");
      const answer = string(item.answer ?? "", "Answer", 100000, true);
      // A historical answer may itself have been a quotation. Keep those
      // records distinct from fresh imports of the same text as evidence.
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(["evidence", source, question, evidence])));
      const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      if (ids.has(id) || hashes.has(hash)) throw new ApiError(409, "The import contains duplicate documents. No documents were imported.");
      ids.add(id); hashes.add(hash);
      statements.push(this.db.prepare("INSERT INTO documents (project_id, language, id, qa_id, title, source, question, evidence, answer, content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(project.id, project.language, id, qaId?.trim() ? qaId : null, title, source, question, evidence, answer, hash, now));
    }
    try { await this.db.batch(statements); }
    catch (error) {
      if (String(error).includes("UNIQUE constraint")) throw new ApiError(409, "At least one document ID or document content already exists. No documents were imported.");
      throw error;
    }
    await this.audit("documents.import", project.id, { language: project.language, imported: statements.length });
    return { ok: true, imported: statements.length };
  }
  async export(projectId: string, language?: string | null) {
    requireAdmin(this.actor);
    const project = language == null ? await projectById(this.db, projectId) : await this.projectScope(projectId, language);
    const rows = await this.db.prepare(`SELECT s.id, s.project_id AS projectId, s.document_id AS documentId, d.qa_id, s.user_id AS userId,
      s.request_id AS requestId, s.qualification_version AS qualificationVersion,
      (SELECT q.passed_at FROM qualifications q WHERE q.project_id = s.project_id AND q.user_id = s.user_id AND q.version = s.qualification_version ORDER BY q.passed_at LIMIT 1) AS qualificationPassedAt,
      s.saved_at AS savedAt, s.payload, d.language, d.title, d.source, d.question, d.evidence, d.answer
      FROM submissions s JOIN documents d ON d.project_id = s.project_id AND d.id = s.document_id
      WHERE s.project_id = ? AND (? IS NULL OR d.language = ?) ORDER BY s.saved_at, s.id`)
      .bind(projectId, language ?? null, language ?? null).all<{ payload: string; [key: string]: unknown }>();
    const answerKeys = (await this.db.prepare("SELECT version, answers, confirmed_by AS confirmedBy, confirmed_at AS confirmedAt FROM answer_key_versions WHERE domain = ? ORDER BY confirmed_at").bind(project.domain).all<{ answers: string; [key: string]: unknown }>()).results.map((key) => ({ ...key, answers: JSON.parse(key.answers) }));
    await this.audit("annotations.export", projectId, { language: language ?? null, annotations: rows.results.length });
    return { project, exportedAt: new Date().toISOString(), answerKeys, annotations: rows.results.map(({ payload, ...row }) => ({ ...row, ...JSON.parse(payload) })) };
  }
}
