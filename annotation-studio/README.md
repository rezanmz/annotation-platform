# Annotation Studio

A private annotation application for EUR-Lex, United Nations, and chemistry question and evidence
evaluation. React/TypeScript frontend, `vinext` (Next.js-compatible) server, individual email/password
accounts, explicit project memberships, and SQLite on a persistent volume.

## Local development

Node 22.18 or newer is required.

Run `npm ci`. Use `npm run guidelines` to generate or replace both standard PDFs in the repository
root. Skip that command when supplying custom guides. Run `npm run dev` and open
`http://localhost:5173/login`. Startup applies the
migrations and imports the supplied materials from the repository
root. Place `legal_annotation_guidelines.pdf`, `chemistry_annotation_guidelines.pdf`, and
`qualification-answer-keys.json` there, or set `ANNOTATION_MATERIALS_DIR` to their directory.
To create the first administrator, set these variables before starting the app.

```sh
export BOOTSTRAP_ADMIN_EMAIL=you@example.test
export BOOTSTRAP_ADMIN_NAME="Workspace administrator"
export BOOTSTRAP_ADMIN_PASSWORD='at-least-12-characters'
npm run dev
```

`DATABASE_PATH` defaults to `.data/app.db`. Anonymous requests to `/`, `/admin`, and
`/account/password` redirect to `/login`. The optional sample workspace uses `DEMO_ENABLED=1`
and its own `DEMO_QUALIFICATION_KEYS_JSON`.

## Production

Docker generates the standard PDFs at build time. For a private container build, put the key file
and any custom PDF overrides inside `annotation-studio/guidelines/`. Alternatively, point
`ANNOTATION_MATERIALS_DIR` at a mounted directory containing the three files.
See the [operations guide](docs/OPERATIONS.md).

The container and `npm start` apply migrations and create the first administrator when configured.
Build once with `npm run build` before using `npm start`. The container runs under Litestream when
configured. The health endpoint is `/api/health`.

## Accounts and access

- Each person has an individual account. Roles come from the database; there is no public signup.
- Each annotator has one active assignment. For EUR-Lex, UN, and Chemistry, select a project and a
  document language in `/admin`, then create or assign accounts under **Annotators**. Several
  reviewers can share an assignment and each sees only their own reviews.
- The server checks the assigned project and language on each document request, including direct
  links. An open review rechecks access every 15 seconds and when the tab regains focus. It hides
  the review while returning to the tab or if access cannot be verified. A changed assignment
  clears the old review. Text already seen or copied cannot be recalled.
- Under **Documents**, choose the destination language and [import the CSV](#importing-evidence).
  Qualification is per annotator and project. Custom projects support project-only assignments.
- To remove a question, find it under **Documents**, choose **Delete**, check the number of saved
  submissions, then choose **Delete permanently**. This removes the question and all its reviews
  from the project, progress counts and future exports. Export first if you need a copy. If the
  count changes, review it and confirm again. **Remove unsubmitted** skips questions with reviews.
- Annotators can change their own password at `/account/password`; this revokes their other sessions.
  `/admin` → **Annotators** creates and assigns accounts, assigns existing accounts, resets
  passwords, disables/reactivates, removes project access, erases an identity (keeping submitted
  work), and creates additional administrators.
- `/admin` → **Projects** creates, edits, and removes projects (only when empty); each project uses
  the legal or chemistry guideline domain.
- Under **Guidelines**, upload a PDF containing just the instructions. Annotators see all
  instruction pages. They take the ten-question qualification test separately on the website.
- `/admin` → **Administrators** creates and manages administrator accounts.
- Disabled accounts cannot sign in and existing sessions stop working. Password resets and account
  erasure revoke sessions.

## Importing evidence

Use one UTF-8 CSV per language, with up to 500 rows and 10 MB per file.
Include `document`, `question`, and `evidence` in any order. All three values must be nonempty.
Copy one continuous passage from the document into `evidence`. Capitalization, punctuation,
spaces and line breaks must match exactly. Quote fields containing commas, quotes or line breaks
and double any quotation marks inside a quoted field.

```csv
document,question,evidence,qa_id
"The meeting opened on Monday. It ended on Tuesday.","When did the meeting open?","The meeting opened on Monday.",QA001
```

The optional `qa_id` and `answer` columns are available only in administrator exports. A missing
identifier exports as `null` and a missing answer as an empty string. Other columns are ignored.
Changing only an identifier or answer does not make a repeated document, question and evidence
combination unique. See [sample files](public/samples).

Earlier imports without evidence remain in the admin list and exports of saved annotations.
To include those items in the new review queue, import a new file with the evidence column.
The original reviews remain unchanged.

## Scoring and saving

Reviewers use only the question and evidence to decide whether the passage supplies all, some,
or none of the requested information. The `evidence_sufficiency` rating stores `yes`, `partially`,
or `no` in its `score` field. Comments are optional for this rating.

Reviewers score five aspects of the question from 1 to 5. For **Grounding**, they check
“Are the factual assumptions in the question supported by the document?” against the full
document. They also rate search realism, standalone clarity, focus and formulation, and
linguistic quality. Comments are required for 1–3 and optional for 4–5.
“Cannot assess” requires a choice of missing material or insufficient expertise and an explanation.

Submitting saves that document immediately. One immutable row stores all six ratings, criterion
comments, and the document comment. A unique constraint allows one submission per annotator/document
and one use of a request ID per annotator. Retries with the same request ID and payload return the
original receipt; conflicting retries return 409 and never overwrite. The save statement rechecks
membership, document existence, and the permanent project qualification. The UI only reports success
after reading the row back from the database.

## Verification

```sh
npm run typecheck
npm test
npm run build
docker build -t annotation-studio:local .
```

The test suite runs the production SQL and migrations against real SQLite, including atomic batches,
concurrent retries, membership revocation races, session rotation, password changes, and audit
records.
