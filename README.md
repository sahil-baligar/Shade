# Shade

Private meeting copilot. From launch it is always listening: it listens to the meeting audio (what the other people say), transcribes it, and streams a short suggested reply based on the meeting context you pasted in. The window is visible only to you.

## Quick start

Needs 64-bit Windows 10 (version 2004) or later, [Node.js](https://nodejs.org) 22 or later (x64), and an [OpenAI API key](https://platform.openai.com/api-keys).

```powershell
git clone https://github.com/sahil-baligar/Shade.git
cd Shade
npm ci
npm run setup    # creates .env
notepad .env     # put your key after OPENAI_API_KEY=
npm run setup    # should now say "Ready"
npm start
```

After that, double-click `Shade.vbs` to start it without a terminal. For logs, run `$env:SHADE_DEBUG=1; npm start` in PowerShell.

**Using a coding agent?** Give it this repo and say "set this up and start it". The steps it needs are in [AGENTS.md](AGENTS.md).

Shade sends meeting audio, screenshots you take (or that Auto takes) and your pasted context to OpenAI, billed to your key. Tell people when you're recording or transcribing them where the law or the meeting's rules require it.

## Invisibility

- Excluded from all screen capture at the OS level (`SetWindowDisplayAffinity` → `WDA_EXCLUDEFROMCAPTURE`): Teams, Zoom, Meet, OBS, PrintScreen and Snipping Tool all see straight through it.
- No taskbar button, and it doesn't appear in Alt+Tab or Win+Tab (tool window).
- Task Manager still lists it as `electron.exe`.
- Hover tooltips and dropdowns are drawn inside the window (native ones are separate OS popups that screen share can see), and the mouse cursor never changes shape over it.
- It never takes keyboard focus unless you click a text box or press Ctrl+Alt+I; Esc gives focus back.
- It re-asserts topmost every second so it stays above fullscreen windows.

## Hotkeys

| Keys | Action |
|---|---|
| Ctrl+Alt+H | Hide / show |
| Ctrl+Alt+X | Toggle click-through |
| Ctrl+Alt+Enter | Answer again (re-answer what was just said) |
| Ctrl+Alt+S | Analyze screen: screenshot + what they just said → answer |
| Ctrl+Alt+A | Auto screen on/off |
| Ctrl+Alt+C | Code mode on/off |
| Ctrl+Alt+L | Listening on/off (remembered) |
| Ctrl+Alt+I | Focus the input box to type a question |
| Ctrl+Alt+Arrows | Move the window |
| Ctrl+Alt+Q | Quit |

**Screen** (or Ctrl+Alt+S) screenshots the monitor your mouse is on (Shade never appears in it) and answers using that image plus the conversation, e.g. when they share a slide and ask "what do you think of this?" or put a question on screen. If you've typed something in the box first, that becomes the instruction ("which option is cheapest?"). The last 6 screenshots stay attached to the following answers, so you can capture a long page in several shots and ask about the whole thing; **Clear** forgets them.

To screenshot only part of the screen, set `"screenRegion": { "x1": 5, "y1": 185, "x2": 1909, "y2": 1139 }` (physical pixels, top-left and bottom-right) in `%APPDATA%\Shade\settings.json`; `null` captures the whole monitor.

**Auto** (or Ctrl+Alt+A) checks the screen every 2 seconds and sends a screenshot only when the screen has changed and then settled, so an unchanged screen costs nothing. Each answer sees the last 6 screenshots, so a page captured over several scrolls is read as one. The setting is remembered between launches.

**Code** (or Ctrl+Alt+C) makes Shade work like a pairing developer: it reads the README to pin down the task, tells you which folders and files to open next to explore the codebase, then gives numbered steps with exact files, lines and complete code to add or replace, plus how to verify. Answers are built from all recent screenshots plus your meeting context. It uses a little reasoning (`low`) for correctness, so answers take a few seconds longer.

Drag the top bar to move the window. Drag the left, right or bottom edges (or the bottom corners) to resize it.

## Configuration

- `.env` holds `OPENAI_API_KEY` (optional: `OPENAI_MODEL`, `OPENAI_TRANSCRIBE_MODEL`, `OPENAI_BASE_URL`).
- **Context** button: create one profile per meeting and paste your notes into it. Context changes apply to the next answer; listening never stops. Profiles are saved in `%APPDATA%\Shade\settings.json`.
- Settings (under Context):
  - Answer model: `gpt-5.4-mini` is the fastest; `gpt-5.5` is the smartest.
  - Transcription model.
  - Pause length before answering.
  - Auto-answer on/off.
