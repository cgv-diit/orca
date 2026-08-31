# Orca Share — upload page mocks

Static, self-contained mocks for the browser upload surface
(`apps/api/src/routes/artifact-upload-page.ts`). Open any file directly in a
browser. Each mock includes a **Ready** / **Shared** toggle (top-right, mock-only)
so you can judge both the upload-ready and post-upload states on one page.

Each mock **is the page** — a full-bleed browser surface, the way it will
actually be served. The look is the **Orca desktop app in dark mode**: quiet
monochrome, dense controls, hairline borders, Geist + SF Mono, and the real
`.dark` tokens from `orca-infra` `main.css` (`#0a0a0a` canvas, `#171717`
panels, `#e5e5e5` primary, 3px ring focus, `h-9` controls). A light touch of
marketing polish carries over — a slim app top bar with the Orca wordmark and a
couple of quiet links (Docs, GitHub). Brand and links live in **one place** (the
top bar); there is no footer. No marketing hero, gradient text, or blueprint
grid.

There is **no environment label** ("Staging" was a deploy detail, not user-
facing) and **no upload token field** — auth becomes the account login. None of
the mocks render the uploaded file — only metadata and the link.

The segmented **Ready / Shared** control in each top bar switches between the
upload-ready and post-upload states; it is a review aid only.

| File | Concept | Shape |
| --- | --- | --- |
| `concept-a-single-column.html` | **Single Column** | One quiet centered column; drop target is the first control, result replaces the action row in place. |
| `concept-b-split-panel.html` | **Split Panel** | Two panes — left drop/preview, right form → result. The disciplined evolution of today's layout. |
| `concept-c-inline-composer.html` | **Inline Composer** | One framed composer widget with stacked rows + action bar; swaps to result mode in place. |

See the design tradeoff summary in the PR / task notes for the recommended
direction.
