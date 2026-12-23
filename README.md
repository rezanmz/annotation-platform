# Annotation platform

A private annotation workspace for evaluating questions and verbatim evidence. The application is in
[`annotation-studio/`](annotation-studio/README.md). Operations and recovery procedures are in
[`annotation-studio/docs/OPERATIONS.md`](annotation-studio/docs/OPERATIONS.md).

Production runs as a single Node 22 container on Railway with SQLite on a persistent `/data` volume.
Keep the qualification answer keys and any privately supplied PDFs outside version control.
The application includes a generator for the standard legal and chemistry guides.
Skip `npm run guidelines` if you already have the PDFs you want to use.

```sh
cd annotation-studio
npm ci
npm run guidelines
npm run dev
```

Open `http://localhost:5173/login`. Administrators create annotator accounts and assign each
reviewer to a corpus and language in the admin workspace.
Startup imports
`legal_annotation_guidelines.pdf`, `chemistry_annotation_guidelines.pdf`, and
`qualification-answer-keys.json` from this directory. For administrator and deployment setup,
see the [application README](annotation-studio/README.md).
