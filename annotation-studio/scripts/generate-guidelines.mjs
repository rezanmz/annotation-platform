// Run from annotation-studio with: node scripts/generate-guidelines.mjs [output-directory]
// The default destination is the repository root. Pass "guidelines" for a private container build.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, PageSizes, StandardFonts, rgb } from "pdf-lib";
import { CRITERIA } from "../lib/guidelines.ts";

const destination = process.argv[2] ?? fileURLToPath(new URL("../../", import.meta.url));
const [evidenceCheck, groundingCheck, ...checks] = CRITERIA;
const domains = {
  legal: {
    name: "Legal",
    guidance: "For EUR-Lex, track who must act, what is required or permitted, and any conditions or exceptions. For UN records, distinguish a speaker’s proposal from an adopted decision. A reference to another provision supports only what the excerpt itself states.",
    question: "Under the reporting rule, who must file the annual report and by what date?",
    evidence: [
      ["Registered operators must file the annual report by 31 March.", "The excerpt names the responsible party and gives the deadline."],
      ["Registered operators must file the annual report.", "The duty is clear. The excerpt leaves the filing deadline open."],
      ["The authority retains annual reports for five years.", "Retention tells us neither who files the report nor when it is due."],
    ],
    grounding: {
      guidance: "Check who must act, which rules apply and whether a measure was proposed or adopted. Keep any conditions or exceptions that affect the claim.",
      document: "Registered operators must file their annual report with the transport authority. The report is due by 31 March. The committee rejected a proposal to move the deadline to 30 June.",
      examples: [
        [4, "Which filing deadline did the committee consider and reject?", "The document confirms that the committee rejected a proposed deadline."],
        [1, "When did the new deadline of 30 June take effect?", "The question assumes that the deadline changed. The proposal was rejected."],
        [4, "Did the committee adopt the proposed deadline of 30 June?", "The question asks the reader to check whether the proposal passed. A negative answer is valid."],
      ],
      question: "By what date must registered operators file their annual report?",
      evidence: "Registered operators must file their annual report with the transport authority.",
      missing: "The passage gives the filing duty but omits the deadline.",
      supported: "The document confirms that registered operators must file an annual report. The date is what the question asks for.",
    },
    checks: [
      ["Look for a practical legal or policy need. A simple question about a duty, date or exception can be useful. Length, difficulty and public importance alone add no value.",
        [4, "Which operators may file a simplified annual report?", "A practitioner could use this to check eligibility."],
        [1, "Which word appears immediately before ‘report’ in the rule?", "Word position alone serves no apparent legal need."]],
      ["Read the question without its excerpt. Look for the legal setting, actors and requested information. Require conditions, territory or time only when they affect the request.",
        [4, "When must registered operators file their annual compliance reports?", "The obligation and the people it applies to are identifiable."],
        [1, "When must they file it?", "Neither the responsible party nor the filing is identifiable."]],
      ["Allow related details that serve one purpose. Keep necessary legal terms. Check for repetition, copied background or an aimless list of topics.",
        [4, "Who must file the annual report and by what date?", "Both details clarify one filing obligation."],
        [2, "What about reports, licences, inspections and committee votes?", "The list combines several topics and omits the specific request."]],
      ["Judge grammar, terminology and sentence structure in the question’s original language. Allow legal vocabulary and older expressions in quoted provisions.",
        [4, "Which authority receives the annual compliance report?", "The sentence reads naturally and uses precise terminology."],
        [2, "Which authority the reports receives annual?", "Word order makes the question difficult to read."]],
    ],
    note: "The question says ‘the authority’ without identifying its role. Specify whether it receives the report or decides an appeal.",
  },
  chemistry: {
    name: "Chemistry",
    guidance: "Match substances, stages, units and conditions to the requested experiment. Distinguish a proposed use from a demonstrated effect. A figure or table number alone cannot establish a value. Check what the excerpt actually reports.",
    question: "In the coating trial, how long did the initial drying stage last and at what temperature?",
    evidence: [
      ["In the coating trial, the initial drying stage lasted 20 minutes at 60 °C.", "The duration and temperature both refer to the requested stage."],
      ["In the coating trial, the initial drying stage lasted 20 minutes.", "The excerpt gives the duration but leaves out the temperature."],
      ["In the coating trial, the final curing stage lasted 30 minutes at 80 °C.", "Both values describe a different stage. Neither resolves the request."],
    ],
    grounding: {
      guidance: "Check the substances, experimental stages, units and conditions. Distinguish a planned experiment from one the researchers actually performed.",
      document: "The coating trial included an initial drying stage. The coating dried for 20 minutes at 60 °C. The team proposed a second trial at 80 °C but never performed it.",
      examples: [
        [4, "What temperature did the team propose for the second trial?", "The document confirms that the team proposed a second trial."],
        [1, "How long did the coating dry in the second trial at 80 °C?", "The question assumes that the team performed a trial that never took place."],
        [4, "Did the team perform the proposed trial at 80 °C?", "The question asks the reader to check whether the trial took place. A negative answer is valid."],
      ],
      question: "How long did the initial drying stage last in the coating trial?",
      evidence: "The coating trial included an initial drying stage.",
      missing: "The passage identifies the drying stage but omits its duration.",
      supported: "The document confirms that the trial included an initial drying stage. The duration is what the question asks for.",
    },
    checks: [
      ["Consider whether a researcher or practitioner would seek this information. A simple question can meet a genuine need. Check whether the question already states everything it asks for.",
        [4, "What temperature was used for the initial drying of the coating?", "The temperature helps a researcher compare trial conditions."],
        [1, "The coating dried at 60 °C. At what temperature did it dry?", "The question itself gives the only detail being requested."]],
      ["Read the question without its excerpt. Identify the substance or process, the necessary conditions and the information sought. Check for references to an unseen formula or diagram. A named chemical class can suffice.",
        [4, "How long did the initial drying stage last in the coating trial?", "Both the process and the stage are clear."],
        [1, "How long did it last?", "The reader cannot identify the process or the stage."]],
      ["Allow connected details in one request and keep necessary chemical names. Look for specific repetition or unrelated demands before deducting points.",
        [4, "How long and at what temperature did the coating dry?", "Both details describe the same step."],
        [3, "How long did the drying stage, the stage when the coating dried, last?", "Repeating the stage description adds words without clarifying it."]],
      ["Judge grammar, terminology and sentence structure in the question’s original language. Allow precise technical terms that a reader with the relevant expertise would know.",
        [4, "Which solvent was used to prepare the coating mixture?", "The wording is natural and the terminology is precise."],
        [2, "Which solvent prepare coating mixture was use?", "Word order and verb forms make the question difficult to read."]],
    ],
    note: "The question asks for the duration of ‘the treatment’ without identifying the stage. Specify whether it means drying or curing.",
  },
};

const choices = [
  ["Yes", "The evidence contains everything needed, including essential conditions and qualifications."],
  ["Partially", "The evidence supplies some of the requested information, but an essential detail is missing."],
  ["No", "The evidence supplies none of the requested information. A topic match alone is insufficient."],
];
const scale = [
  ["5 — Exceptional", "The question fully meets this criterion and shows a specific strength beyond ordinary good work."],
  ["4 — Fully successful", "The question meets this criterion. It can earn a 4 even when you find no flaw."],
  ["3 — Needs improvement", "The question is usable, but a specific limitation affects this criterion."],
  ["2 — Major issues", "A significant problem requires substantial correction."],
  ["1 — Unacceptable", "The question fails this criterion or lacks essential information."],
];

// Apply the same scale to each dimension before showing its question and examples.
const scoreGuidance = {
  grounding: [
    "All assumptions are supported. The wording preserves a subtle but important distinction.",
    "All assumptions are supported, or the question makes no factual assumptions.",
    "A minor detail has weak support. The main premise is sound.",
    "An important assumption lacks support and needs substantial correction.",
    "The document contradicts the central premise or gives no basis for it.",
  ],
  search_realism: [
    "The request has exceptional practical value. You can explain what makes it stand out.",
    "An expert has a clear, plausible reason to seek this information.",
    "The request has a possible use, but its practical value is limited.",
    "The request has little practical use, even though it asks for a fact.",
    "There is no apparent information need, or the question gives its entire answer.",
  ],
  standalone_clarity: [
    "The wording makes even subtle distinctions clear without extra context.",
    "The subject and the information sought are clear from the question alone.",
    "The context is broad, but the reader can still identify the request.",
    "An essential distinction is missing. The reader must consult other material.",
    "The reader cannot identify the subject of the question.",
  ],
  focus_formulation: [
    "Exceptionally concise wording captures the full request without losing a necessary detail.",
    "The question has one clear purpose. Any connected parts serve that purpose.",
    "Repetition or excess background distracts from an identifiable request.",
    "Unrelated demands or a list of topics make the main request hard to identify.",
    "The reader cannot tell what is being asked.",
  ],
  linguistic_quality: [
    "The wording is exceptionally natural and precise, with a specific strength you can identify.",
    "The language is correct and natural for a professional reader.",
    "An awkward expression stands out, but the question remains understandable.",
    "Errors in grammar, word choice or sentence structure make reading difficult.",
    "The language makes the question unintelligible.",
  ],
};

const [width, height] = PageSizes.A4;
const margin = 51, right = width - margin;
const ink = rgb(0, 0, 0), navy = rgb(0.098, 0.227, 0.314), muted = rgb(0.384, 0.467, 0.522);
const header = rgb(0.918, 0.941, 0.961), line = rgb(0.847, 0.878, 0.902);

async function generate(domain) {
  // Avoid timestamp-only changes when startup checks the supplied files for revisions.
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(`${domain.name} annotation guidelines`);
  pdf.setSubject("Annotation Studio instructions");
  pdf.setLanguage("en");
  const sans = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page;

  // Work in baselines measured from the top of the page.
  function text(value, x, y, size = 10.5, font = sans, color = ink, end = right, leading = size * 1.35) {
    const lines = [];
    for (const word of value.split(" ")) {
      const next = lines.length ? lines.at(-1) + " " + word : word;
      if (lines.length && font.widthOfTextAtSize(next, size) <= end - x) lines[lines.length - 1] = next;
      else lines.push(word);
    }
    for (const row of lines) {
      page.drawText(row, { x, y: height - y, size, font, color });
      y += leading;
    }
    return y;
  }
  function fit(y, limit) {
    if (y > limit) throw new Error(`${domain.name} page ${pdf.getPageCount()} exceeds a section by ${y - limit} points.`);
  }
  function newPage() {
    page = pdf.addPage(PageSizes.A4);
    text("QUESTION ANNOTATION GUIDELINES", margin, 31, 7.8, sans, muted);
    const footer = `${domain.name} guidelines    •    ${pdf.getPageCount()} / 4`;
    page.drawText(footer, { x: right - sans.widthOfTextAtSize(footer, 8), y: height - 816, size: 8, font: sans, color: muted });
  }
  function table(y, label, rows, columnWidth = 136) {
    const column = margin + columnWidth;
    page.drawRectangle({ x: margin, y: height - y - 17, width: right - margin, height: 17, color: header });
    text(label, margin + 5, y + 12, 10, bold);
    text("Meaning", column, y + 12, 10, bold);
    y += 17;
    for (const [rating, meaning] of rows) {
      text(rating, margin + 5, y + 12, 10, bold);
      y = text(meaning, column, y + 12, 10, sans, ink, right - 5, 12) - 6;
      page.drawLine({ start: { x: margin, y: height - y }, end: { x: right, y: height - y }, thickness: 0.5, color: line });
    }
    return y;
  }
  function example(y, quote, rating, explanation) {
    text("Example:", margin, y, 10.5, bold, navy);
    const x = margin + 55;
    y = text(`“${quote}”`, x, y);
    if (rating) {
      const label = typeof rating === "number" ? `Score ${rating}/5.` : `${rating}.`;
      text(label, x, y + 2, 10.5, bold);
      y = text(explanation, x + bold.widthOfTextAtSize(label, 10.5) + 4, y + 2);
    }
    return y;
  }

  function questionCheck(y, number, check, guide) {
    y = text(`${number}. ${check.name}`, margin, y, 13, bold, navy);
    y = text(guide, margin, y + 4);
    const rows = scoreGuidance[check.id].map((meaning, index) => [String(5 - index), meaning]);
    y = table(y, "Score", rows, 49);
    return text(check.question, margin, y + 21, 11, bold, navy);
  }

  // Explain both scales before any of the six assessment questions.
  newPage();
  text(`Guidelines for reviewing ${domain.name.toLowerCase()} questions`, margin, 60, 16, bold, navy);
  let y = text("Decide how much of the question the evidence answers. Then rate the question itself on five criteria. Judge each criterion independently. A clear, useful question can have incomplete evidence.", margin, 81);
  y = text("Scoring the question (criteria 2–6)", margin, y + 10, 12.5, bold, navy);
  y = table(y - 6, "Score", scale);
  y = text("Explain each score of 1, 2 or 3. Comments are optional for 4 and 5.", margin, y + 17, 10.5, bold, navy);
  y = text("Choose “Cannot assess” only if missing material or insufficient expertise prevents you from judging a question criterion. Select the reason and explain what is missing.", margin, y + 4);
  y = text(`1. ${evidenceCheck.name}`, margin, y + 10, 13, bold, navy);
  y = table(y - 6, "Choice", choices, 74);
  y = text("Comments are optional for all three evidence choices.", margin, y + 17, 10.5, bold, navy);
  y = text("Use only the question and the quoted evidence. Do not fill in gaps from the rest of the document or from outside knowledge.", margin, y + 4);
  y = text(domain.guidance, margin, y + 3);
  y = text(evidenceCheck.question, margin, y + 8, 11, bold, navy);
  y = text("Compare the three evidence passages for this question.", margin, y + 6, 10.5, bold);
  y = example(y + 4, domain.question);
  for (const [i, [quote, explanation]] of domain.evidence.entries()) {
    y = example(y + 9, quote, choices[i][0], explanation);
  }
  fit(y, 798);

  newPage();
  const grounding = domain.grounding;
  y = questionCheck(59, 2, groundingCheck, `Identify the facts the question treats as true. Check each one against the full document. Do not rely on outside knowledge. ${grounding.guidance}`);
  y = text("A question can ask you to verify a claim that turns out to be false. Only score the facts it takes for granted.", margin, y + 5);
  y = text("Document", margin, y + 16, 11, bold, navy);
  y = example(y + 5, grounding.document);
  for (const [score, quote, note] of grounding.examples) {
    y = example(y + 13, quote, score, note);
  }
  y = text("How grounding and evidence sufficiency can differ", margin, y + 24, 13, bold, navy);
  y = text("Use the same document. This time the quoted evidence includes only its first sentence.", margin, y + 5);
  y = text("Question", margin, y + 9, 10.5, bold);
  y = example(y + 3, grounding.question);
  y = text("Evidence", margin, y + 9, 10.5, bold);
  y = example(y + 3, grounding.evidence);
  y = text(`Evidence sufficiency — No. ${grounding.missing}`, margin, y + 10);
  y = text(`Grounding — 4/5. ${grounding.supported}`, margin, y + 6);
  fit(y, 798);

  for (const offset of [0, 2]) {
    newPage();
    y = 59;
    for (let i = offset; i < offset + 2; i++) {
      const [guide, ...examples] = domain.checks[i];
      y = questionCheck(y, i + 3, checks[i], guide);
      for (const [score, quote, note] of examples) {
        y = example(y + 12, quote, score, note);
      }
      y += 28;
    }
    if (offset) {
      y = text("Record your judgments", margin, y, 13, bold, navy);
      y = text("Check that you have selected Yes, Partially or No for the evidence and rated each of the five question criteria. If the passage lacks a requested fact, choose Partially or No according to what it does supply.", margin, y + 4);
      y = text("For each score of 1, 2 or 3, identify the problem in that criterion’s comment and suggest a specific correction.", margin, y + 7);
      y = example(y + 8, domain.note);
    }
    fit(y, 798);
  }

  return pdf.save();
}

for (const [domain, guide] of Object.entries(domains)) {
  await writeFile(join(destination, `${domain}_annotation_guidelines.pdf`), await generate(guide));
}
