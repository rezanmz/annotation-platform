import { EVIDENCE_CRITERION } from "./scoring.ts";

// Both the sample workspace and the live qualification test use the same questions.
// The private answer keys are loaded separately on the server.
export { default as QUESTIONS } from "./server/questionnaire.json" with { type: "json" };

export const CRITERIA = [
  {
    id: EVIDENCE_CRITERION,
    name: "Evidence sufficiency",
    question: "Does the provided evidence contain all the information needed to correctly and completely answer the question?",
    description: "Use only the question and the evidence. Choose Yes if every requested detail is supported, Partially if some information is present but something essential is missing, or No if the passage provides none of the requested information. A shared topic alone is insufficient. Check the actors, obligations, conditions and exceptions.",
    chemistryDescription: "Use only the question and the evidence. Choose Yes if every requested detail is supported, Partially if some information is present but something essential is missing, or No if the passage provides none of the requested information. Check that the substances, units and experimental conditions match the request.",
  },
  {
    id: "grounding",
    name: "Grounding",
    question: "Are the factual assumptions in the question supported by the document?",
    description: "Use the full document to check who must act, which rule applies and whether a proposal was adopted. Judge only facts the question takes for granted. It may ask you to verify a claim that turns out to be false. Give 4 if there are no assumptions to check, 2 for an unsupported important detail and 1 for an unsupported or contradicted central premise.",
    chemistryDescription: "Use the full document to check substances, experimental conditions and reported results. Distinguish a proposed trial from one that took place. Judge only facts the question takes for granted. It may ask you to verify a claim that turns out to be false. Give 4 if there are no assumptions to check, 2 for an unsupported important detail and 1 for an unsupported or contradicted central premise.",
  },
  {
    id: "search_realism",
    name: "Search realism",
    question: "Would an expert reasonably need this information?",
    description: "Would someone make this request to meet a real legal need? A simple request can be useful. Give 4 for a plausible need and 1–2 for a largely pointless request. Length, difficulty and public importance do not earn extra credit.",
    chemistryDescription: "Would a researcher or practitioner seek this information? Simple questions can succeed fully. A question stating its complete answer seeks nothing new. Judge the request independently of the evidence.",
  },
  {
    id: "standalone_clarity",
    name: "Standalone clarity",
    question: "Is the question understandable on its own?",
    description: "Read the question on its own. Does it identify the legal setting, actors and information sought? Require conditions, territory or time only when necessary. Give 4 for sufficient context, 3 for broad but usable context, at most 2 for a missing essential distinction and 1 for an unidentifiable subject.",
    chemistryDescription: "Does the question identify the subject, conditions and information sought without relying on an unseen formula, drawing or passage? A named chemical class may suffice. Give at most 2 for essential missing context and 1 for an unidentifiable subject.",
  },
  {
    id: "focus_formulation",
    name: "Focus and formulation",
    question: "Does the question make one clear, focused request?",
    description: "Check that the question expresses one purpose using only the wording needed. Allow connected parts. Avoid unnecessary background and extensive copying of ordinary source wording. Keep necessary legal terms. Give 4 for a focused question, 3 for loose wording and 1–2 for a diffuse request.",
    chemistryDescription: "Check that the question expresses one purpose using only the wording needed. Allow connected details in one request. Identify specific repetition or unrelated demands before deducting. Keep necessary chemical names.",
  },
  {
    id: "linguistic_quality",
    name: "Linguistic quality",
    question: "Is the language clear and natural?",
    description: "Assess the question’s grammar, sentence structure and terminology in its original language for a reader with appropriate legal knowledge. Give 4 for correct professional writing, 3 for awkward wording and 1–2 for language that seriously hinders understanding.",
    chemistryDescription: "Assess the question’s grammar, terminology and sentence structure in its original language. Give 4 for clear ordinary writing, 3 for a specific awkward expression, 2 for language that impedes reading and 1 if unintelligible.",
  },
];
