# Workflow Recorder

A Chrome extension that notices what you do over and over, then does it for you. [workflow-recorder.vercel.app](https://workflow-recorder.vercel.app)

There is nothing to record or set up. When you do the same thing three times, on any website, a card offers to take it over. After that it is one click, or every day at a time you choose.

- **It asks for what changes.** Values that differ each time become a short form. Values that are always the same are filled in.
- **It asks before saving.** Steps that look like saving, sending or paying wait for a yes. The page itself cannot press that button.
- **It hands over.** If something is missing or a page has changed, it stops, lets you do that step, and carries on.

There is no AI model, account or database. Everything runs in the browser.

## Install

1. Download it from [the site](https://workflow-recorder.vercel.app) and open the zip so it becomes a folder.
2. Go to `chrome://extensions` and turn on Developer mode.
3. Click **Load unpacked** and choose that folder, not the zip.

## How it works

| Part | What it does |
| --- | --- |
| `extension/src/content.ts` | Describes clicks, typing, copying and choices in terms that survive a page reload |
| `core/steps.ts` | Turns raw events into the steps a person would describe, and marks the ones that save |
| `core/detect.ts` | Finds repeats in the stream, allowing for skipped and extra steps |
| `core/plan.ts` | Works out what stays the same, what changes, and what is copied from another page |
| `extension/src/actor.ts`, `background.ts` | Carries out the plan, and pauses for a person |

**Time and cost** in the extension opens a report with the time per step, repeated entry, monthly cost, and a Playwright script for running the task over a whole spreadsheet.

## Privacy

What it notices stays on the computer for up to 14 days. Typed, copied and picked text is replaced with keyed hashes before it is written to disk. Readable values are held in memory until Chrome closes, except fixed values in a task you have run, which are saved so you are not asked again. Passwords, card fields and private windows are never read.

Page addresses, button names and field labels are kept as they appear, apart from record numbers and query values. See the [privacy page](https://workflow-recorder.vercel.app/privacy).

## Limits

- Browser only. Desktop apps are not seen.
- Apps that draw their own page, such as Google Sheets and Docs, are handed over to you.
- Uploads, passwords, drag and drop, and sites that reject scripted clicks need you for that step.
- It repeats steps. It does not make decisions.
- Steps that save are recognised by form type and button wording, so check the list of steps before the first run.
- A daily task runs only if Chrome is open at the time.

## Develop

```bash
npm install
npm run build:ext     # extension/dist, plus a zip for the Chrome Web Store
npm run dev           # site and report at http://localhost:3210
npm test              # noticing, planning, masking, cost
npx playwright install chromium
npm run test:e2e      # works normally on local test sites, then lets the extension take over
npm run test:real     # the same on YouTube, Wikipedia, GitHub and Hacker News search
```
