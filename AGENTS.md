# Instructions for coding agents

Shade is a Windows-only Electron overlay. It transcribes meeting audio and streams suggested replies from the OpenAI API. There is no build step.

## Set up and start

Run from the repo root:

```powershell
npm ci
npm run setup
```

`npm run setup` creates `.env` if needed, checks the install, and lists anything missing (exit code 1 until ready). If it reports no OpenAI key, ask the user to put theirs after `OPENAI_API_KEY=` in `.env`. Don't ask them to paste it in chat, and don't print or commit it. Run setup again until it says `Ready`, then:

```powershell
npm start
```

`npm start` keeps running until Shade quits, so run it in the background. To start it without a terminal: `wscript Shade.vbs`.

Tell the user before starting: Shade begins listening to system audio right away and sends it to OpenAI, billed to their key.

## Check that it runs

- You can't screenshot the window. It is excluded from screen capture and has no taskbar button. Ask the user whether they see it at the top right of the main monitor.
- For logs, start with `$env:SHADE_DEBUG=1; npm start`. A working start prints `[renderer] status: Listening`.
- With `SHADE_DEBUG` set, Ctrl+Alt+F12 saves a picture of the window to `%APPDATA%\Shade\debug.png`.
- Only one copy runs at a time; a second one exits immediately. Quit the first with Ctrl+Alt+Q.

## Files

| File | What it does |
|---|---|
| `main.js` | Main process: windows, hotkeys, screenshots, OpenAI calls, system prompts |
| `renderer.js`, `index.html`, `styles.css` | Overlay UI, speech detection, conversation history |
| `preload.js` | IPC bridge between the two |
| `input.html`, `input.js` | Pop-up text box, the only window that takes keyboard focus |
| `audio-worklet.js` | Passes raw audio samples to the renderer |
| `native/clickkeeper.dll` | Required at startup, prebuilt for x64. Source and build command are in `clickkeeper.c` |
| `scripts/setup.js` | The `npm run setup` check |

User settings, meeting profiles and `shade.log` live in `%APPDATA%\Shade`, outside the repo.

## When changing code

- Don't call `setFocusable()` on the main window; it freezes clicks. See the comments in `main.js`.
- Don't use native `<select>` popups or tooltips; they are separate windows that screen share can see.
- There are no automated tests. Run `node --check <file>` on changed files, then restart Shade.
- Never commit `.env`, meeting notes or anything from `%APPDATA%\Shade`.
