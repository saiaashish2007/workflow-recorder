# Chrome Web Store listing

Upload `extension/chrome-web-store.zip` (made by `npm run build:ext`) at https://chrome.google.com/webstore/devconsole.
Screenshots at 1280 x 800 are made by `npm run test:e2e`: `e2e/output/welcome.png` and `noticed.png`.

**Name:** Workflow Recorder
**Category:** Workflow and planning
**Privacy policy:** https://workflow-recorder.vercel.app/privacy
**Summary:** Notices what you do over and over in Chrome, then does it for you.

**Description:** Just work as usual. When you do the same thing three times, on any website, a card offers to do it for you. It asks for anything that changes, waits for your yes before saving or sending, and hands over if a page has changed. Everything stays on your computer.

**Single purpose:** Notice repeated browser tasks and repeat them for the user.

| Permission | Why |
| --- | --- |
| Access to all sites | Repeated tasks can happen on any site, and often span two |
| storage | Keeps what it noticed on the computer |
| tabs, webNavigation | Follows a task from page to page and between tabs |
| scripting | Starts in tabs that were already open, and hands a task to the report page |
| alarms | Runs a task daily when the user asks for it |

**Data use:** Handles web history, user activity and website content, on the device only. Not sold, not shared, no remote code.
