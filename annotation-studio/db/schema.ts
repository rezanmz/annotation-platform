import { sql } from "drizzle-orm";
import { sqliteTable, text, integer, blob, primaryKey, foreignKey, uniqueIndex, index } from "drizzle-orm/sqlite-core";

export const localAccounts = sqliteTable("local_accounts", {
  id: text("id").primaryKey(), email: text("email").notNull(), name: text("name").notNull(), passwordHash: text("password_hash").notNull(),
  // must_change_password is retained for existing databases only. Authentication
  // ignores it; account creation and administrator resets explicitly store 0.
  role: text("role", { enum: ["admin", "annotator"] }).notNull(), active: integer("active").notNull().default(1), mustChangePassword: integer("must_change_password").notNull().default(1),
  createdAt: text("created_at").notNull(), updatedAt: text("updated_at").notNull(),
}, (t) => [uniqueIndex("local_account_email").on(t.email)]);
export const authSessions = sqliteTable("auth_sessions", {
  tokenHash: text("token_hash").primaryKey(), userId: text("user_id").notNull().references(() => localAccounts.id, { onDelete: "cascade" }), createdAt: text("created_at").notNull(), expiresAt: text("expires_at").notNull(),
}, (t) => [index("auth_sessions_expires_at").on(t.expiresAt)]);
export const authRateLimits = sqliteTable("auth_rate_limits", {
  scopeHash: text("scope_hash").primaryKey(), attempts: integer("attempts").notNull(), windowStartedAt: integer("window_started_at").notNull(),
}, (t) => [index("auth_rate_limits_window").on(t.windowStartedAt)]);

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(), name: text("name").notNull(), domain: text("domain", { enum: ["legal", "chemistry"] }).notNull(), description: text("description").notNull(), createdAt: text("created_at").notNull(),
});
export const projectLanguages = sqliteTable("project_languages", {
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  language: text("language").notNull(),
}, (t) => [primaryKey({ columns: [t.projectId, t.language] })]);

export const guidelines = sqliteTable("guidelines", {
  domain: text("domain").primaryKey(), bytes: blob("bytes").notNull(), sha256: text("sha256").notNull(), updatedAt: text("updated_at").notNull(),
});
export const materialImports = sqliteTable("material_imports", {
  name: text("name").primaryKey(), sha256: text("sha256").notNull(),
});

export const auditLog = sqliteTable("audit_log", {
  id: text("id").primaryKey(), actorId: text("actor_id").notNull(), action: text("action").notNull(), target: text("target").notNull(), metadata: text("metadata").notNull(), createdAt: text("created_at").notNull(),
}, (t) => [index("audit_log_created_at").on(t.createdAt)]);

export const memberships = sqliteTable("memberships", {
  projectId: text("project_id").notNull(), language: text("language"), email: text("email").notNull(), userId: text("user_id"), createdAt: text("created_at").notNull(),
}, (t) => [
  primaryKey({ columns: [t.projectId, t.email] }), uniqueIndex("one_project_per_email").on(t.email), uniqueIndex("one_project_per_user").on(t.userId),
  foreignKey({ columns: [t.projectId, t.language], foreignColumns: [projectLanguages.projectId, projectLanguages.language] }),
]);
export const documents = sqliteTable("documents", {
  projectId: text("project_id").notNull(), language: text("language"), id: text("id").notNull(), title: text("title").notNull(), source: text("source").notNull(), question: text("question").notNull(), answer: text("answer").notNull(), contentHash: text("content_hash").notNull(), createdAt: text("created_at").notNull(),
  qaId: text("qa_id"),
  // Only documents imported before evidence review have no excerpt.
  evidence: text("evidence"),
}, (t) => [
  primaryKey({ columns: [t.projectId, t.id] }),
  foreignKey({ columns: [t.projectId, t.language], foreignColumns: [projectLanguages.projectId, projectLanguages.language] }),
  uniqueIndex("unique_document_language_content").on(t.projectId, t.language, t.contentHash),
  uniqueIndex("unique_document_content").on(t.projectId, t.contentHash).where(sql`${t.language} IS NULL`),
]);
export const answerKeys = sqliteTable("answer_keys", {
  domain: text("domain").primaryKey(), version: text("version").notNull(), answers: text("answers").notNull(), confirmedBy: text("confirmed_by").notNull(), confirmedAt: text("confirmed_at").notNull(),
});
export const answerKeyVersions = sqliteTable("answer_key_versions", {
  domain: text("domain").notNull(), version: text("version").notNull(), answers: text("answers").notNull(), confirmedBy: text("confirmed_by").notNull(), confirmedAt: text("confirmed_at").notNull(),
}, (t) => [primaryKey({ columns: [t.domain, t.version] })]);
export const guidelineAcknowledgements = sqliteTable("guideline_acknowledgements", {
  projectId: text("project_id").notNull(), userId: text("user_id").notNull(), acknowledgedAt: text("acknowledged_at").notNull(),
}, (t) => [primaryKey({ columns: [t.projectId, t.userId] })]);
export const qualifications = sqliteTable("qualifications", {
  projectId: text("project_id").notNull(), userId: text("user_id").notNull(), version: text("version").notNull(), passedAt: text("passed_at").notNull(),
}, (t) => [primaryKey({ columns: [t.projectId, t.userId, t.version] })]);
export const qualificationAttempts = sqliteTable("qualification_attempts", {
  id: text("id").primaryKey(), projectId: text("project_id").notNull(), userId: text("user_id").notNull(), version: text("version").notNull(), answers: text("answers").notNull(), correct: integer("correct").notNull(), attemptedAt: text("attempted_at").notNull(),
});
export const submissions = sqliteTable("submissions", {
  id: text("id").primaryKey(), projectId: text("project_id").notNull(), documentId: text("document_id").notNull(), userId: text("user_id").notNull(), requestId: text("request_id").notNull(), payload: text("payload").notNull(), qualificationVersion: text("qualification_version").notNull(), savedAt: text("saved_at").notNull(),
}, (t) => [uniqueIndex("one_submission_per_document").on(t.projectId, t.documentId, t.userId), uniqueIndex("idempotency_per_user").on(t.userId, t.requestId)]);
