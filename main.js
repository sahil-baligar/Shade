// Shade - private meeting copilot overlay.
// The window is excluded from screen capture at the OS level (SetWindowDisplayAffinity
// WDA_EXCLUDEFROMCAPTURE via setContentProtection), hidden from the taskbar and Alt+Tab,
// and driven by global shortcuts so it works even while click-through is on.

const { app, BrowserWindow, globalShortcut, ipcMain, session, desktopCapturer, screen } = require('electron');
const fs = require('fs');
const koffi = require('koffi');
const path = require('path');

// ---------- config ----------

function loadEnv() {
    const env = {};
    for (const file of [path.join(__dirname, '.env'), path.join(app.getPath('userData'), '.env')]) {
        if (!fs.existsSync(file)) continue;
        for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
            const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
            if (m && m[2]) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
        }
    }
    return { ...env, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('OPENAI_'))) };
}

const ENV = loadEnv();
const OPENAI_BASE = (ENV.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = {
    model: ENV.OPENAI_MODEL || 'gpt-5.4-mini',
    effort: 'none',
    transcribeModel: ENV.OPENAI_TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe',
    language: 'en',
    silenceMs: 700,
    autoAnswer: true,
    autoScreen: false,
    codeMode: false,
    listen: true,
    screenRegion: null,
    profiles: [{ name: 'Default', context: '' }],
    activeProfile: 'Default',
    bounds: null,
};

function loadSettings() {
    try {
        return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
    } catch {
        return { ...DEFAULTS };
    }
}

let settings;
function saveSettings() {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}

// ---------- window ----------

let win;
let clickThrough = false;

function createWindow() {
    const wa = screen.getPrimaryDisplay().workArea;
    const b = settings.bounds || { width: 460, height: 560, x: wa.x + wa.width - 480, y: wa.y + 40 };

    win = new BrowserWindow({
        ...b,
        minWidth: 280,
        minHeight: 160,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: false,
        resizable: false, // transparent windows can't use native resize on Windows; we resize via setBounds
        alwaysOnTop: true,
        skipTaskbar: true, // no taskbar button
        type: 'toolbar', // WS_EX_TOOLWINDOW: also keeps it out of Alt+Tab / Win+Tab
        focusable: false, // WS_EX_NOACTIVATE: clicking Shade never pulls focus from your meeting app
        show: false,
        title: '',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
        },
    });

    // Invisible to Teams / Zoom / Meet / OBS / Snipping Tool / PrintScreen (Windows 10 2004+).
    win.setContentProtection(true);
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setMenu(null);
    setActivatable(false);
    keepClicks(hwnd());

    if (process.env.SHADE_DEBUG) win.webContents.on('console-message', e => console.log('[renderer]', e.message));
    win.loadFile('index.html');
    win.once('ready-to-show', () => win.showInactive());

    let saveTimer;
    const rememberBounds = () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            settings.bounds = win.getBounds();
            saveSettings();
        }, 400);
    };
    win.on('move', rememberBounds);
    win.on('resize', rememberBounds);
    // Re-assert protection if Windows ever resets it (e.g. after display changes).
    win.on('show', () => win.setContentProtection(true));
    win.on('blur', () => {
        typing = false;
        setActivatable(false);
    });
    watchForEatenClicks();

    // Stay above everything, including fullscreen windows that grab topmost after we did.
    // Neither call activates the window, so focus stays where it is.
    setInterval(() => {
        if (win.isDestroyed() || !win.isVisible()) return;
        win.setAlwaysOnTop(true, 'screen-saver');
        win.moveTop();
        if (!typing) setActivatable(false);
    }, 1000);
}

// ---------- keyboard focus (Win32) ----------
// Shade carries WS_EX_NOACTIVATE so clicks never steal focus. To type, the flag is cleared and the
// window brought forward; Esc or clicking elsewhere puts it back. Electron's setFocusable() is never
// used for this: setFocusable(false) makes Chromium swallow every mouse-down and the UI freezes.

const user32 = koffi.load('user32.dll');
const GetWindowLongPtrW = user32.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t hWnd, int nIndex)');
const SetWindowLongPtrW = user32.func('intptr_t __stdcall SetWindowLongPtrW(intptr_t hWnd, int nIndex, intptr_t dwNewLong)');
const GetForegroundWindow = user32.func('intptr_t __stdcall GetForegroundWindow()');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(intptr_t hWnd)');
// The freeze: on a click, Windows asks the window "activate?" (WM_MOUSEACTIVATE) and Chromium
// sometimes answers MA_NOACTIVATEANDEAT for a non-focusable window, which discards the mouse-down,
// so buttons, typing and dragging all stop working. native/clickkeeper.dll subclasses the window
// and answers MA_NOACTIVATE instead: the click is delivered and focus stays in your meeting app.
// (It must be native: a JavaScript window procedure crashes Electron.)
const KeepClicks = koffi.load(path.join(__dirname, 'native', 'clickkeeper.dll')).func('int __cdecl KeepClicks(intptr_t hwnd)');

function keepClicks(h) {
    if (!KeepClicks(h)) log('clickkeeper: SetWindowSubclass failed');
}
const GWL_EXSTYLE = -20;
const WS_EX_NOACTIVATE = 0x08000000;

const hwnd = () => Number(win.getNativeWindowHandle().readBigUInt64LE());
let previousForeground = 0;
let typing = false;

function setActivatable(on) {
    const ex = Number(GetWindowLongPtrW(hwnd(), GWL_EXSTYLE));
    const next = on ? ex & ~WS_EX_NOACTIVATE : ex | WS_EX_NOACTIVATE;
    if (next !== ex) SetWindowLongPtrW(hwnd(), GWL_EXSTYLE, next);
}

// Typing goes through a separate pop-up input bar. The main window never changes focusability
// (toggling it either froze clicks or let clicks steal focus); only the bar takes keyboard focus,
// and only while it's open. It closes on Enter, Esc or clicking elsewhere, and focus goes back.
let inputWin = null;

function createInputWindow() {
    inputWin = new BrowserWindow({
        width: 400,
        height: 64,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: false,
        resizable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        type: 'toolbar',
        show: false,
        title: '',
        webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    inputWin.setContentProtection(true);
    inputWin.setAlwaysOnTop(true, 'screen-saver');
    inputWin.setMenu(null);
    inputWin.loadFile('input.html');
    inputWin.on('blur', () => closeInput(false));
}

function takeFocus() {
    if (clickThrough) setClickThrough(false);
    if (!win.isVisible()) win.showInactive();
    if (!inputWin || inputWin.isDestroyed()) createInputWindow();
    const fg = Number(GetForegroundWindow());
    const inputHwnd = Number(inputWin.getNativeWindowHandle().readBigUInt64LE());
    if (fg !== hwnd() && fg !== inputHwnd) previousForeground = fg;
    const b = win.getBounds();
    inputWin.setBounds({ x: b.x + 6, y: b.y + b.height - 70, width: b.width - 12, height: 64 });
    typing = true;
    inputWin.show();
    inputWin.setContentProtection(true);
    inputWin.setAlwaysOnTop(true, 'screen-saver');
    inputWin.moveTop();
    SetForegroundWindow(inputHwnd);
    inputWin.focus();
    inputWin.webContents.focus();
    inputWin.webContents.send('cmd', 'focus-input');
}

function closeInput(restoreFocus = true) {
    typing = false;
    if (!inputWin || inputWin.isDestroyed() || !inputWin.isVisible()) return;
    inputWin.hide();
    if (restoreFocus && previousForeground) SetForegroundWindow(previousForeground);
}

function releaseFocus() {
    closeInput(true);
}

// Diagnostics: a mouse-up with no mouse-down means the press was swallowed (the "frozen" state).
// Recorded in shade.log so the next freeze can be traced.
function watchForEatenClicks() {
    let lastDown = 0;
    let lastHeal = 0;
    win.webContents.on('input-event', (_e, input) => {
        if (input.type === 'mouseDown') lastDown = Date.now();
        else if (input.type === 'mouseUp' && Date.now() - lastDown > 1500 && Date.now() - lastHeal > 3000) {
            lastHeal = Date.now();
            const ex = Number(GetWindowLongPtrW(hwnd(), GWL_EXSTYLE));
            // Log only: the available repair (setFocusable(true)) would make clicks steal focus.
            log(`eaten click detected (exstyle 0x${ex.toString(16)}, focusable ${win.isFocusable()}, typing ${typing})`);
        }
    });
}

function log(msg) {
    try {
        fs.appendFileSync(path.join(app.getPath('userData'), 'shade.log'), `${new Date().toISOString()} ${msg}\n`);
    } catch {}
}

function setClickThrough(on) {
    clickThrough = on;
    win.setIgnoreMouseEvents(on, { forward: true });
    win.webContents.send('state', { clickThrough });
}

function toggleVisible() {
    if (win.isVisible()) win.hide();
    else {
        win.showInactive();
        win.setAlwaysOnTop(true, 'screen-saver');
    }
}

function nudge(dx, dy) {
    const b = win.getBounds();
    win.setBounds({ ...b, x: b.x + dx, y: b.y + dy });
}

function registerShortcuts() {
    const map = {
        'CommandOrControl+Alt+H': toggleVisible,
        'CommandOrControl+Alt+X': () => setClickThrough(!clickThrough),
        'CommandOrControl+Alt+Enter': () => win.webContents.send('cmd', 'answer-now'),
        'CommandOrControl+Alt+S': () => win.webContents.send('cmd', 'analyze-screen'),
        'CommandOrControl+Alt+A': () => win.webContents.send('cmd', 'toggle-auto-screen'),
        'CommandOrControl+Alt+C': () => win.webContents.send('cmd', 'toggle-code-mode'),
        'CommandOrControl+Alt+L': () => win.webContents.send('cmd', 'toggle-listen'),
        'CommandOrControl+Alt+I': () => {
            takeFocus();
            win.webContents.send('cmd', 'focus-input');
        },
        'CommandOrControl+Alt+Up': () => nudge(0, -40),
        'CommandOrControl+Alt+Down': () => nudge(0, 40),
        'CommandOrControl+Alt+Left': () => nudge(-40, 0),
        'CommandOrControl+Alt+Right': () => nudge(40, 0),
        'CommandOrControl+Alt+Q': () => app.quit(),
    };
    if (process.env.SHADE_DEBUG) {
        // Screen capture can't see the window, so debug builds can snapshot their own contents.
        map['CommandOrControl+Alt+F12'] = async () =>
            fs.writeFileSync(path.join(app.getPath('userData'), 'debug.png'), (await win.webContents.capturePage()).toPNG());
    }
    const failed = Object.entries(map).filter(([accel, fn]) => !globalShortcut.register(accel, fn)).map(([a]) => a);
    if (failed.length) {
        console.warn('Shortcuts taken by another app:', failed.join(', '));
        win.webContents.once('did-finish-load', () => win.webContents.send('state', { failedShortcuts: failed }));
    }
}

// ---------- screen ----------

// Screenshot of the monitor the mouse is on. Shade itself is excluded from capture, so it
// never appears in the image and doesn't need to be hidden first.
// settings.screenRegion = { x1, y1, x2, y2 } in physical screen pixels limits every screenshot to
// that rectangle (on the monitor that contains it). Without it the whole monitor under the mouse is used.
const physicalBounds = d => ({
    x: Math.round(d.bounds.x * d.scaleFactor),
    y: Math.round(d.bounds.y * d.scaleFactor),
    width: Math.round(d.size.width * d.scaleFactor),
    height: Math.round(d.size.height * d.scaleFactor),
});

async function grabScreen() {
    const r = settings.screenRegion;
    const inside = (b, x, y) => x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height;
    const d =
        (r && screen.getAllDisplays().find(d => inside(physicalBounds(d), r.x1, r.y1))) ||
        screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const pb = physicalBounds(d);
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: pb.width, height: pb.height } });
    const src = sources.find(s => s.display_id === String(d.id)) || sources[0];
    if (!src) throw new Error('No screen to capture');
    const img = src.thumbnail;
    if (!r || !inside(pb, r.x1, r.y1)) return img;

    const k = img.getSize().width / pb.width; // thumbnail pixels per physical pixel
    const x = Math.max(0, Math.round((Math.min(r.x1, r.x2) - pb.x) * k));
    const y = Math.max(0, Math.round((Math.min(r.y1, r.y2) - pb.y) * k));
    const width = Math.min(img.getSize().width - x, Math.round(Math.abs(r.x2 - r.x1) * k));
    const height = Math.min(img.getSize().height - y, Math.round(Math.abs(r.y2 - r.y1) * k));
    return width > 10 && height > 10 ? img.crop({ x, y, width, height }) : img;
}

async function captureScreen() {
    return encodeShot(await grabScreen());
}

function encodeShot(img) {
    if (img.getSize().width > 1920) img = img.resize({ width: 1920, quality: 'best' });
    const jpg = img.toJPEG(82);
    if (process.env.SHADE_DEBUG) fs.writeFileSync(path.join(app.getPath('userData'), 'screen-debug.jpg'), jpg);
    return 'data:image/jpeg;base64,' + jpg.toString('base64');
}

// Auto screen: called every couple of seconds. Returns a screenshot only once the screen has
// changed since the last one sent AND has stopped changing (so scrolling or a tab switch sends
// one settled frame, not a burst). Otherwise returns null and nothing is sent to the API.
const CHANGED_PIXELS = 0.004; // fraction of a 128x72 grayscale thumbnail that must differ (a small scroll counts)
let prevSig = null;
let sentSig = null;

function signature(img) {
    const bmp = img.resize({ width: 128, height: 72 }).toBitmap(); // BGRA
    const sig = new Uint8Array(128 * 72);
    for (let i = 0; i < sig.length; i++) sig[i] = (bmp[i * 4] + bmp[i * 4 + 1] * 2 + bmp[i * 4 + 2]) >> 2;
    return sig;
}

function differs(a, b) {
    if (!a || !b) return true;
    let n = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 16) n++;
    return n > a.length * CHANGED_PIXELS;
}

async function captureScreenIfChanged() {
    const img = await grabScreen();
    const sig = signature(img);
    const settled = prevSig && !differs(sig, prevSig);
    prevSig = sig;
    if (!settled || !differs(sig, sentSig)) return null;
    sentSig = sig;
    return encodeShot(img);
}

// ---------- OpenAI ----------

function authHeaders() {
    if (!ENV.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY missing - add it to Shade/.env');
    return { Authorization: `Bearer ${ENV.OPENAI_API_KEY}` };
}

async function transcribe(wavBuffer, prompt) {
    const form = new FormData();
    form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'audio.wav');
    form.append('model', settings.transcribeModel);
    if (settings.language) form.append('language', settings.language);
    if (prompt) form.append('prompt', prompt);
    const res = await fetch(`${OPENAI_BASE}/audio/transcriptions`, { method: 'POST', headers: authHeaders(), body: form });
    if (!res.ok) throw new Error(`Transcription ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return ((await res.json()).text || '').trim();
}

const SYSTEM_PROMPT = `You are a silent, real-time copilot for the user during a live business meeting (pitch, sales call, investor or partner meeting). You hear what the other people say (lines marked [Them]) and sometimes the user types to you directly (lines marked [Me]).

Your job: give the user the best thing to SAY next, written in first person so they can read it aloud naturally.

Rules:
- Default length 3-5 sentences. Go up to 10 sentences only when the question genuinely needs it (multi-part, technical, numbers). Never pad.
- Lead with the direct answer. No preamble like "Great question" or "You could say".
- Use the meeting context below as the source of truth for facts, numbers, and names. Never invent metrics; if the context lacks a fact, give an honest, confident answer that doesn't fabricate (e.g. offer to follow up).
- Use Markdown when it helps scanning: **bold** key numbers, short bullet lists, tables or code blocks if relevant.
- When the user types to you ([Me]), answer their request directly - it may be a question for you, not something to say aloud.
- Speech arrives in pieces split at pauses, so a [Them] line can be a fragment ("can you tell me about... how you built the renderer?"). Work out the complete question they are asking and answer that. If the line still sounds cut off, infer the most likely full question and answer it anyway.
- Several [Screen] messages in a row are usually parts of one thing (e.g. a long page scrolled through); read them together as a whole.
- [Screen] messages marked (auto) are captured automatically whenever the screen settles on something new. Build up the full picture across them and answer about what is on screen now; if it's the same item as before with more of it visible, give the improved, complete answer.
- A [Screen] message carries a screenshot of the user's screen, often someone else's shared screen (slides, a doc, code, a question, a chart). Combine it with what was just said: if they asked something about it, answer that; if it shows a question or problem, answer or solve it; otherwise give the user a sharp, specific comment or opinion on what's shown. Refer to concrete details you can see.
- Always give a response. For small talk or a statement that isn't a question, give a natural, brief reply or a useful talking point.`;

// Appended to the system prompt while Code mode is on (Ctrl+Alt+C).
const CODE_MODE_PROMPT = `# CODE WALKTHROUGH MODE (overrides the length rule above)
The user is looking at code on screen: an IDE, a README, a terminal, possibly someone else's desktop over remote control, and has to solve the task live. You only see what's on screen, so you work like a developer pairing with them: read the README, understand the task, explore the codebase by telling them what to open, then build the solution. Never answer with advice like "you should fix X" or "consider improving Y"; always move the work forward with concrete actions.

Every answer uses these sections, updated with everything seen across all screenshots so far:

**Task**: one or two lines: what the README (or the person) is asking for, the requirements and the definition of done. Refine it as you see more.

**What I've seen**: a very short map of the relevant structure seen so far (folders, key files, functions, how they connect). Skip once the picture is clear.

**Explore next**: only while you still need more to write a correct solution: 1-3 exact actions to reveal the missing piece, e.g. "Open \`src/api/handlers.py\` and scroll to \`parse_request\`", "Expand the \`models\` folder", "Open \`requirements.txt\`", "Run \`git log --oneline -5\`". Say what you're looking for in each.

**Solution**: ALWAYS include this, from the very first answer. If you're still exploring, give the best working draft based on what's visible (say which parts the files under Explore next will confirm) so the user can start immediately. Numbered steps they can perform right now:
   - Navigation: "Open \`handlers.py\`", "Go to \`def parse_request\` (around line 42)". Use the exact folder, file, function and line numbers visible (explorer tree, tabs, gutter line numbers, README).
   - Edits: exactly where ("replace lines 42-47 with", "after line 18 add", "change \`timeout=5\` to \`timeout=30\`"), then the complete code in a fenced code block with the language. Real, working code that matches the project's existing style, never pseudocode or placeholders.
   - Commands: the exact terminal command in a code block and the expected output.
   - Last step: how to verify it (run/test command and what success looks like).

Rules:
- Combine the README, every file seen, errors and the meeting context (product, stack, people, goals) into one solution. Use the meeting context wherever it's relevant.
- Only name files, functions and lines you have actually seen. A file you need but haven't seen goes under Explore next; if you must write code for it anyway, say it's based on what's visible.
- Earlier screenshots may show the same file with less of it visible; treat newer ones as more complete and update the solution rather than starting over.
- No filler: as many steps as the task needs and nothing else.`;

const streams = new Map(); // id -> AbortController

async function streamAnswer(id, history, profileContext) {
    const controller = new AbortController();
    streams.set(id, controller);
    const send = (type, data) => !win.isDestroyed() && win.webContents.send('answer', { id, type, data });

    let system = SYSTEM_PROMPT;
    if (settings.codeMode) system += `\n\n${CODE_MODE_PROMPT}`;
    if (profileContext?.trim()) system += `\n\n# Meeting context (pasted by the user)\n${profileContext.trim()}`;
    const body = {
        model: settings.model,
        stream: true,
        messages: [{ role: 'system', content: system }, ...history],
    };
    // Code fixes need a little reasoning to be correct; everything else stays on the fastest setting.
    const effort = settings.codeMode && settings.effort === 'none' ? 'low' : settings.effort;
    if (/^(gpt-5|o\d)/.test(settings.model) && effort) body.reasoning_effort = effort;

    try {
        const res = await fetch(`${OPENAI_BASE}/chat/completions`, {
            method: 'POST',
            headers: { ...authHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: controller.signal,
        });
        if (!res.ok) throw new Error(`Chat ${res.status}: ${(await res.text()).slice(0, 300)}`);

        const decoder = new TextDecoder();
        let buf = '';
        for await (const chunk of res.body) {
            buf += decoder.decode(chunk, { stream: true });
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, nl).trim();
                buf = buf.slice(nl + 1);
                if (!line.startsWith('data:')) continue;
                const payload = line.slice(5).trim();
                if (payload === '[DONE]') continue;
                const delta = JSON.parse(payload).choices?.[0]?.delta?.content;
                if (delta) send('delta', delta);
            }
        }
        send('done');
    } catch (err) {
        if (err.name === 'AbortError') send('aborted');
        else send('error', err.message);
    } finally {
        streams.delete(id);
    }
}

// ---------- IPC ----------

function registerIpc() {
    ipcMain.handle('settings:get', () => ({ ...settings, hasKey: !!ENV.OPENAI_API_KEY }));
    ipcMain.handle('settings:set', (_e, patch) => {
        settings = { ...settings, ...patch };
        saveSettings();
        return settings;
    });
    ipcMain.handle('screen:capture', () => captureScreen());
    ipcMain.handle('screen:capture-if-changed', () => captureScreenIfChanged());
    // After Clear, the screen currently showing counts as new again.
    ipcMain.on('screen:reset', () => (sentSig = null));
    ipcMain.handle('transcribe', (_e, wav, prompt) => transcribe(Buffer.from(wav), prompt));
    ipcMain.on('answer:start', (_e, { id, history, context }) => streamAnswer(id, history, context));
    ipcMain.on('answer:abort', (_e, id) => streams.get(id)?.abort());

    ipcMain.on('win:set-bounds', (_e, b) => win.setBounds(b));
    ipcMain.handle('win:get-bounds', () => win.getBounds());
    ipcMain.on('win:hide', () => win.hide());
    ipcMain.handle('win:request-focus', () => takeFocus());
    ipcMain.on('win:release-focus', releaseFocus);
    ipcMain.on('typed:submit', (_e, text) => {
        closeInput(true);
        win.webContents.send('typed', text);
    });
    ipcMain.on('typed:close', () => closeInput(true));
    ipcMain.on('win:click-through', (_e, on) => setClickThrough(on));
    ipcMain.on('win:quit', () => app.quit());
}

// ---------- boot ----------

app.setName('Shade');
// The Windows Graphics Capture path fails to start on some machines ("Could not start video
// source"); the classic capturer is reliable and we only need its loopback audio anyway.
app.commandLine.appendSwitch('disable-features', 'AllowWgcScreenCapturer,AllowWgcDesktopCapturer');
if (!app.requestSingleInstanceLock()) app.quit();

app.whenReady().then(() => {
    settings = loadSettings();

    // System-audio (loopback) capture: renderer calls getDisplayMedia, we answer with the
    // primary screen + loopback audio. The video track is discarded immediately.
    session.defaultSession.setDisplayMediaRequestHandler(
        async (_req, callback) => {
            const sources = await desktopCapturer.getSources({ types: ['screen'] });
            callback({ video: sources[0], audio: 'loopback' });
        },
        { useSystemPicker: false }
    );

    registerIpc();
    createWindow();
    registerShortcuts();
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
