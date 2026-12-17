# Working on the Open House Portal

## Before and after screenshots

After any change that shows on a portal page (`open-house/portal/`), run:

```bash
npm run shots
```

It finds the pages the change touches and saves before (main) and after (this copy) side by side, at 1280px and 390px, in `.shots/`. Show those images before asking to push. To pick the pages yourself: `npm run shots -- /my-open-houses/ /`. To compare against something other than main: `--base <branch or commit>`.

The pages run with sample data from `scripts/shots-data.mjs`, not production, so nothing is emailed or saved. When a page needs data it doesn't get yet, add it there.

## Design

Keep the portal's current look: its type, colors, labels, badges and effects are deliberate. Match the existing style in new work, and don't restyle what's there unless asked.
