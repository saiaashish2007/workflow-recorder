# Workflow Recorder

A Chrome extension that watches someone do a repetitive browser task, and a report that shows how the task is really done, what it costs, and a first draft of a bot that could do it.

Teams that automate office work usually start by sitting with the person who does it, taking notes and timing them. This records that directly.

## What you get

- **Steps and timings** compared across several recordings, including where items were done differently.
- **Repeated entry**: values copied or retyped from one place to another.
- **Cost** per month and return, from the measured time and numbers you enter.
- **A Playwright bot** that runs the task for each row of a spreadsheet and waits for a yes before any step that saves or sends.

There is no AI model and no database. The analysis is ordinary code that runs in your browser, and recordings are never uploaded.

## Install

1. Download the extension from [workflow-recorder.vercel.app](https://workflow-recorder.vercel.app) and unzip it.
2. In Chrome, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick the unzipped folder.

### Run it from source

```bash
npm install
npm run build:ext    # extension in extension/dist
npm run dev          # report at http://localhost:3210
```

The extension opens the hosted report. To use the local one, change **Report address** in the extension.

## Record a task

1. Click the extension, name the task and start recording.
2. Do the task. Begin every item from the same page.
3. Press **Next item** (Alt+Shift+N) for each new one. Three to five is enough.
4. Press **Finish** (Alt+Shift+F), then **Open report**.

## Run the bot

```bash
npm install playwright && npx playwright install chromium
node bot.mjs items.csv
```

Fill in `items.csv` and any fixed values at the top of `bot.mjs`. The recorder hides values, so it cannot fill these in for you. The bot stops at the first problem, saves a screenshot, and says whether that row may already have been saved.

## Privacy

Typed, pasted, copied and selected values are replaced with keyed hashes before anything is saved. The key never leaves the extension. Passwords, card fields and one-time codes are not even hashed.

These are stored as they appear: field labels, button names, column headings, site addresses and page paths. Ids and query values are removed from paths, along with emails and long numbers in labels. Links to individual records, such as search results, are treated as values and masked. A name used as a button label or in a path, such as `/clients/jane-doe`, would still be kept. The length and type of each value are also kept. Check a file before sharing it, and get permission before recording someone.

## Limits

- Browser tasks only. Desktop apps are not recorded, though pasting from one is noticed.
- Apps that draw their own grid, such as Google Sheets, show copy and paste but not individual cells.
- "Copy" buttons that write to the clipboard directly are not seen as copies.
- Drag and drop, hovering and closed shadow DOM are not recorded.
- The bot follows the most common path and does not make decisions.
- Steps that save are recognised by form type and button wording. Check the marked steps before using the bot.

## Tests

```bash
npm test             # analysis, masking, cost, bot generation
npm run test:e2e     # needs: npx playwright install chromium
npm run test:youtube # the same loop on the real YouTube
```

The end-to-end test installs the built extension, records two tasks on local test sites, checks that no business value was stored, runs the generated bots on new rows, and compares what the sites saved.
