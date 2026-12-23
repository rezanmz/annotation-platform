export const EVIDENCE_CRITERION = "evidence_sufficiency";
export const evidenceChoices = [
  { value: "yes", label: "Yes", detail: "All requested information" },
  { value: "partially", label: "Partially", detail: "Some of it" },
  { value: "no", label: "No", detail: "None of it" },
] as const;

export type RatingScore = typeof evidenceChoices[number]["value"] | number | null;

export function validScore(criterionId: string, score: unknown): score is RatingScore {
  if (criterionId === EVIDENCE_CRITERION) return evidenceChoices.some(choice => choice.value === score);
  return score === null || (typeof score === "number" && Number.isInteger(score) && score >= 1 && score <= 5);
}

export const cannotAssessReasons = {
  missing_material: "Missing material",
  insufficient_expertise: "Insufficient expertise",
} as const;

export type CannotAssessReason = keyof typeof cannotAssessReasons;

export function isCannotAssessReason(value: unknown): value is CannotAssessReason {
  return value === "missing_material" || value === "insufficient_expertise";
}

export function requiresComment(score: RatingScore | undefined) {
  return score === null || score === 1 || score === 2 || score === 3;
}
