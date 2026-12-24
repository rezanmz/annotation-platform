import { CRITERIA } from "../guidelines";
import { EVIDENCE_CRITERION, isCannotAssessReason, requiresComment, validScore, type CannotAssessReason, type RatingScore } from "../scoring";

export const CRITERION_IDS = CRITERIA.map(criterion => criterion.id);
// Keep the original order when comparing retries with immutable, older submissions.
const PREVIOUS_RUBRICS = [
  [EVIDENCE_CRITERION, "search_realism", "standalone_clarity", "focus_formulation", "linguistic_quality"],
  ["grounding", "precision", "numerical_fidelity", "search_realism", "standalone_clarity", "information_value", "focus_formulation", "linguistic_quality"],
];
export type Domain = "legal" | "chemistry";
export type Rating = { criterionId: string; score: RatingScore; comment: string; cannotAssessReason?: CannotAssessReason };

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ApiError(400, "A JSON object is required.");
  return value as Record<string, unknown>;
}
export function string(value: unknown, label: string, max = 5000, allowEmpty = false): string {
  if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.trim())) throw new ApiError(400, `${label} is required and must be at most ${max} characters.`);
  return value.trim();
}
export function validId(value: unknown, label = "ID"): string {
  const id = string(value, label, 120);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) throw new ApiError(400, `${label} contains unsupported characters.`);
  return id;
}
export function validateSubmission(body: Record<string, unknown>, replay: boolean) {
  const ratings = body.ratings;
  const previous = replay && Array.isArray(ratings) ? PREVIOUS_RUBRICS.find(ids => ids.length === ratings.length) : undefined;
  const ids = previous ?? CRITERION_IDS;
  if (!Array.isArray(ratings) || ratings.length !== ids.length) throw new ApiError(400, "Complete the evidence check and all five question ratings, including Grounding.");
  const byId = new Map<string, Rating>();
  for (const entry of ratings) {
    const row = object(entry);
    const criterionId = string(row.criterionId, "Criterion", 100);
    if (!ids.includes(criterionId) || byId.has(criterionId)) throw new ApiError(400, "Each criterion must appear exactly once.");
    const score = row.score;
    if (!validScore(criterionId, score)) throw new ApiError(400, criterionId === EVIDENCE_CRITERION
      ? "Choose Yes, Partially or No for evidence sufficiency."
      : "Question scores must be whole numbers from 1 to 5, or Cannot assess.");
    const comment = row.comment === undefined ? "" : string(row.comment, "Criterion explanation", 10000, true);
    if (requiresComment(score) && !comment) throw new ApiError(400, "Add an explanation for scores 1–3 and for Cannot assess.");
    const rating: Rating = { criterionId, score, comment };
    if (score === null && !(replay && row.cannotAssessReason === undefined)) {
      if (!isCannotAssessReason(row.cannotAssessReason)) throw new ApiError(400, "Choose missing material or insufficient expertise for Cannot assess.");
      rating.cannotAssessReason = row.cannotAssessReason;
    }
    byId.set(criterionId, rating);
  }
  return { ratings: ids.map((id) => byId.get(id)!), comment: body.comment === undefined ? "" : string(body.comment, "Document comment", 20000, true) };
}
export function validateAnswers(value: unknown): Record<string, string> {
  const input = object(value);
  if (Object.keys(input).length !== 10) throw new ApiError(400, "Answer all ten qualification questions.");
  return Object.fromEntries(Array.from({ length: 10 }, (_, i) => {
    const id = String(i + 1);
    const answer = input[id];
    if (typeof answer !== "string" || !/^[A-D]$/.test(answer)) throw new ApiError(400, "Choose one answer for every qualification question.");
    return [id, answer];
  }));
}
