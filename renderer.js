const $ = id => document.getElementById(id);
const api = window.shade;

let settings;
let history = []; // chat messages sent to the model: [Them]/[Me] lines + previous answers
let listening = false;
let audio = null; // { stream, ctx, node }
let autoAnswer = null; // in-flight auto answer, replaced when new speech arrives
const MAX_HISTORY = 60;

marked.setOptions({ gfm: true, breaks: true });
const md = text => DOMPurify.sanitize(marked.parse(text));

// ---------- in-window dropdowns ----------
// Native <select> popups are separate OS windows that screen capture can see, so each <select>
// is hidden and driven by an in-DOM dropdown instead.

function enhanceSelect(sel) {
    const wrap = document.createElement('div');
    wrap.className = 'dd';
    const btn = document.createElement('button');
    btn.type = 'button';
    const list = document.createElement('div');
    list.className = 'dd-list';
    list.hidden = true;
    wrap.append(btn, list);
    sel.after(wrap);
    sel.hidden = true;

    sel.refresh = () => {
        btn.textContent = sel.selectedOptions[0]?.textContent || '';
        list.innerHTML = '';
        for (const o of sel.options) {
            const item = document.createElement('div');
            item.textContent = o.textContent;
            item.classList.toggle('sel', o.value === sel.value);
            item.onmousedown = e => {
                e.preventDefault();
                sel.value = o.value;
                list.hidden = true;
                sel.refresh();
                sel.dispatchEvent(new Event('change'));
            };
            list.appendChild(item);
        }
    };
    btn.onclick = () => {
        const open = list.hidden;
        document.querySelectorAll('.dd-list').forEach(l => (l.hidden = true));
        list.hidden = !open;
    };
    sel.refresh();
}
document.addEventListener('mousedown', e => {
    if (!e.target.closest('.dd')) document.querySelectorAll('.dd-list').forEach(l => (l.hidden = true));
});
document.querySelectorAll('select').forEach(enhanceSelect);

// ---------- profiles / context ----------

const activeProfile = () =>
    settings.profiles.find(p => p.name === settings.activeProfile) || settings.profiles[0];

function renderProfiles() {
    $('profile').innerHTML = '';
    for (const p of settings.profiles) {
        const o = document.createElement('option');
        o.value = o.textContent = p.name;
        $('profile').appendChild(o);
    }
    const p = activeProfile();
    $('profile').value = p.name;
    $('profile').refresh();
    $('pname').value = p.name;
    $('context').value = p.context;
}

function renderSettings() {
    $('model').value = settings.model;
    $('effort').value = settings.effort;
    $('tmodel').value = settings.transcribeModel;
    for (const id of ['model', 'effort', 'tmodel']) $(id).refresh();
    $('silence').value = settings.silenceMs;
    $('auto').checked = settings.autoAnswer;
}

async function saveSetup() {
    const p = activeProfile();
    const name = $('pname').value.trim() || p.name;
    if (name !== p.name && settings.profiles.some(x => x.name === name)) {
        $('saved').textContent = 'Name already used';
        return false;
    }
    p.name = name;
    p.context = $('context').value;
    settings = await api.setSettings({
        profiles: settings.profiles,
        activeProfile: name,
        model: $('model').value,
        effort: $('effort').value,
        transcribeModel: $('tmodel').value,
        silenceMs: Math.max(300, +$('silence').value || 700),
        autoAnswer: $('auto').checked,
    });
    renderProfiles();
    $('saved').textContent = 'Saved ✓';
    setTimeout(() => ($('saved').textContent = ''), 1500);
    return true;
}

function showSetup(on) {
    $('setup').hidden = !on;
    $('live').hidden = on;
    $('btn-context').classList.toggle('on', on);
}

// ---------- feed ----------

function addHeard(who, text) {
    const el = document.createElement('div');
    el.className = 'heard' + (who === 'Me' ? ' me' : '');
    el.innerHTML = `<b>${who === 'Me' ? 'You' : 'Them'}:</b> <span></span>`;
    el.lastElementChild.textContent = text;
    appendToFeed(el);
    console.log(`heard ${who}: ${text}`);
    return el.lastElementChild;
}

function appendToFeed(el) {
    const feed = $('feed');
    const stick = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
    feed.querySelector('.hint')?.remove();
    feed.appendChild(el);
    if (stick) feed.scrollTop = feed.scrollHeight;
}

function pushHistory(msg) {
    history.push(msg);
    if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY);
}

// ---------- answers ----------

const answers = new Map(); // id -> { el, text, auto, t0, turn }

// The [Them] turn currently being answered. When they keep talking after a short pause, the new
// words are merged into this turn and its earlier (partial) answer is replaced.
let themTurn = null; // { span, msg, endedAt, answerId, answerEl, answerMsg }
const CONTINUATION_GAP_MS = 4000;

function requestAnswer({ auto, force = false, t0 = performance.now(), turn = null }) {
    if (auto && autoAnswer) cancelAnswer(autoAnswer);

    const id = crypto.randomUUID();
    const el = document.createElement('div');
    el.className = 'answer pending';
    appendToFeed(el);
    answers.set(id, { el, text: '', auto, t0, turn });
    if (auto) autoAnswer = id;
    if (turn) Object.assign(turn, { answerId: id, answerEl: el, answerMsg: null });

    const msgs = contextMessages();
    if (force) msgs.push({ role: 'user', content: '[Me]: Give me the best response to what they just said.' });
    document.body.classList.add('thinking');
    api.startAnswer(id, msgs, activeProfile().context);
}

// The last few screenshots are sent as images (so several shots of one long page read as a whole);
// older ones are reduced to their text. Clear forgets them all.
const MAX_SCREENSHOTS = 6;
function contextMessages() {
    const shots = history.filter(m => Array.isArray(m.content)).slice(-MAX_SCREENSHOTS);
    return history.map(m =>
        Array.isArray(m.content) && !shots.includes(m) ? { ...m, content: m.content[0].text + ' (earlier screenshot, no longer shown)' } : m
    );
}

function cancelAnswer(id) {
    const a = answers.get(id);
    if (!a) return;
    api.abortAnswer(id);
    a.el.remove();
    answers.delete(id);
    if (autoAnswer === id) autoAnswer = null;
}

let renderQueued = new Set();
api.onAnswer(({ id, type, data }) => {
    const a = answers.get(id);
    if (!a) return;
    if (type === 'delta') {
        if (!a.text) console.log(`first token ${Math.round(performance.now() - a.t0)} ms after speech ended`);
        a.text += data;
        if (!renderQueued.size) requestAnimationFrame(flushRenders);
        renderQueued.add(id);
        return;
    }
    // terminal events
    answers.delete(id);
    if (autoAnswer === id) autoAnswer = null;
    if (!answers.size) document.body.classList.remove('thinking');
    a.el.classList.remove('pending');

    if (type === 'error') {
        a.el.hidden = false;
        a.el.classList.add('error');
        a.el.textContent = data;
    } else if (type === 'aborted') {
        a.el.remove();
    } else {
        a.el.innerHTML = md(a.text);
        const msg = { role: 'assistant', content: a.text };
        pushHistory(msg);
        if (a.turn?.answerId === id) a.turn.answerMsg = msg;
        console.log(`answer: ${a.text}`);
        const feed = $('feed');
        if (feed.scrollHeight - feed.scrollTop - feed.clientHeight < 200) feed.scrollTop = feed.scrollHeight;
    }
});

function flushRenders() {
    const feed = $('feed');
    const stick = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
    for (const id of renderQueued) {
        const a = answers.get(id);
        if (!a) continue;
        a.el.innerHTML = md(a.text);
    }
    renderQueued = new Set();
    if (stick) feed.scrollTop = feed.scrollHeight;
}

// ---------- typed input ----------

function sendTyped(typed) {
    const text = (typed ?? $('input').value).trim();
    if (!text) return;
    $('input').value = '';
    autosize();
    showSetup(false);
    themTurn = null;
    addHeard('Me', text);
    pushHistory({ role: 'user', content: `[Me]: ${text}` });
    requestAnswer({ auto: false });
}

function autosize() {
    const t = $('input');
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 120) + 'px';
}

// ---------- analyze screen ----------

let analyzing = false;

async function analyzeScreen() {
    if (analyzing) return;
    analyzing = true;
    $('btn-screen').classList.add('on');
    setStatus('Reading screen…');
    const t0 = performance.now();
    try {
        // Include what they're saying right now: cut the utterance in progress and wait for its text.
        flushSpeech();
        const [shot] = await Promise.all([api.captureScreen(), transcribeChain]);
        // This answer replaces any auto answer still streaming for the same speech.
        if (autoAnswer) cancelAnswer(autoAnswer);
        themTurn = null;
        const typed = $('input').value.trim();
        if (typed) {
            $('input').value = '';
            autosize();
        }
        console.log(`screen captured in ${Math.round(performance.now() - t0)} ms`);
        sendScreenshot(shot, typed, false, t0);
    } catch (err) {
        setStatus('Screen capture failed: ' + err.message);
    } finally {
        analyzing = false;
        $('btn-screen').classList.remove('on');
        if (listening) setStatus(vad.speaking ? 'Hearing…' : 'Listening');
    }
}

function sendScreenshot(shot, typed, auto, t0 = performance.now()) {
    const ask = auto
        ? 'The screen just changed (auto). Using all recent screenshots together and the conversation, give the best response for what is on screen now.'
        : typed || 'This is my screen right now. Using it and what they just said, give me the best response.';
    const span = addHeard('Me', auto ? '[auto screen]' : typed ? `[screen] ${typed}` : '[screen]');
    const img = document.createElement('img');
    img.className = 'shot';
    img.src = shot;
    span.parentElement.appendChild(img);
    pushHistory({
        role: 'user',
        content: [
            { type: 'text', text: `[Screen]${auto ? ' (auto)' : ''} [Me]: ${ask}` },
            { type: 'image_url', image_url: { url: shot, detail: 'high' } },
        ],
    });
    // Auto answers replace each other: a newer screen cancels a still-streaming older answer.
    requestAnswer({ auto, t0 });
}

// Auto screen: check every 2 s; main only hands back a frame when the screen settled on something new.
const AUTO_SCREEN_MS = 2000;
let autoScreenTimer = null;
let autoScreenBusy = false;

function setAutoScreen(on) {
    clearInterval(autoScreenTimer);
    autoScreenTimer = on ? setInterval(autoScreenTick, AUTO_SCREEN_MS) : null;
    $('btn-auto').classList.toggle('on', on);
    if (settings.autoScreen !== on) api.setSettings({ autoScreen: on }).then(s => (settings = s));
    setStatus(on ? 'Auto screen on' : listening ? 'Listening' : 'Auto screen off');
}

async function autoScreenTick() {
    if (autoScreenBusy || analyzing) return;
    autoScreenBusy = true;
    try {
        const shot = await api.captureScreenIfChanged();
        if (shot) {
            themTurn = null;
            sendScreenshot(shot, '', true);
        }
    } catch (err) {
        console.log('auto screen: ' + err.message);
    } finally {
        autoScreenBusy = false;
    }
}

function setCodeMode(on) {
    $('btn-code').classList.toggle('on', on);
    if (settings.codeMode !== on) api.setSettings({ codeMode: on }).then(s => (settings = s));
    setStatus(on ? 'Code mode on' : 'Code mode off');
}

// ---------- listening: system audio -> VAD -> transcription ----------

const RATE = 16000;
const FRAME_MS = 20;
const PREROLL = 15; // frames (300 ms) kept from before speech starts
const MAX_UTTERANCE_MS = 25000;
const HALLUCINATIONS = /^(thank you\.?|thanks for watching!?|you|bye\.?|\.|okay\.?|so\.?)$/i;

const vad = { speaking: false, above: 0, silentMs: 0, voicedMs: 0, frames: [], preroll: [], floor: 0.004 };
let transcribeChain = Promise.resolve();

async function startListening() {
    if (listening) return;
    try {
        const stream = await captureSystemAudio();
        stream.getVideoTracks().forEach(t => t.stop());
        if (settings.listen === false) return stream.getTracks().forEach(t => t.stop()); // turned off meanwhile
        if (!stream.getAudioTracks().length) throw new Error('No system audio track available');

        const ctx = new AudioContext({ sampleRate: RATE });
        await ctx.audioWorklet.addModule('audio-worklet.js');
        const src = ctx.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(ctx, 'tap');
        node.port.onmessage = e => onFrame(e.data);
        src.connect(node);
        audio = { stream, ctx, node };
        listening = true;
        setStatus('Listening');
        // Always-on: if the audio stream dies (device change, sleep/resume), reconnect.
        stream.getAudioTracks()[0].addEventListener('ended', restartListening);
    } catch (err) {
        setStatus('Audio error, retrying: ' + err.message);
        setTimeout(() => settings.listen !== false && startListening(), 3000);
    }
    document.body.classList.toggle('listening', listening);
}

// Windows only exposes loopback audio alongside a screen video track; we drop the video.
async function captureSystemAudio() {
    try {
        return await navigator.mediaDevices.getDisplayMedia({
            audio: true,
            video: { frameRate: 1, width: { ideal: 320 }, height: { ideal: 180 } },
        });
    } catch (err) {
        console.log('getDisplayMedia failed, falling back to desktop capture: ' + err.message);
        return navigator.mediaDevices.getUserMedia({
            audio: { mandatory: { chromeMediaSource: 'desktop' } },
            video: { mandatory: { chromeMediaSource: 'desktop', maxWidth: 320, maxHeight: 180, maxFrameRate: 1 } },
        });
    }
}

function stopListening() {
    if (audio) {
        audio.stream.getTracks().forEach(t => t.stop());
        audio.ctx.close();
    }
    audio = null;
    listening = false;
    Object.assign(vad, { speaking: false, above: 0, frames: [], preroll: [] });
    document.body.classList.remove('listening');
    $('meter').firstElementChild.style.width = '0%';
}

function setListen(on) {
    $('btn-listen').classList.toggle('on', on);
    if (settings.listen !== on) api.setSettings({ listen: on }).then(s => (settings = s));
    if (on) startListening();
    else {
        stopListening();
        setStatus('Not listening');
    }
}

function restartListening() {
    if (settings.listen === false) return;
    if (audio) {
        audio.stream.getTracks().forEach(t => t.stop());
        audio.ctx.close();
    }
    audio = null;
    listening = false;
    Object.assign(vad, { speaking: false, above: 0, frames: [], preroll: [] });
    setStatus('Reconnecting audio…');
    setTimeout(startListening, 1000);
}

function setStatus(s) {
    $('status').textContent = s;
    console.log('status: ' + s);
}

function onFrame(frame) {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / frame.length);
    $('meter').firstElementChild.style.width = Math.min(100, rms * 600) + '%';

    const threshold = Math.max(0.01, vad.floor * 3.5);
    const loud = rms > threshold;

    if (!vad.speaking) {
        vad.floor = vad.floor * 0.98 + Math.min(rms, 0.05) * 0.02; // adapt to background noise
        vad.preroll.push(frame);
        if (vad.preroll.length > PREROLL) vad.preroll.shift();
        vad.above = loud ? vad.above + 1 : 0;
        if (vad.above >= 3) {
            vad.speaking = true;
            vad.startedAt = performance.now() - PREROLL * FRAME_MS;
            vad.frames = [...vad.preroll];
            vad.preroll = [];
            vad.silentMs = 0;
            vad.voicedMs = 0;
            setStatus('Hearing…');
        }
        return;
    }

    vad.frames.push(frame);
    if (loud) {
        vad.silentMs = 0;
        vad.voicedMs += FRAME_MS;
    } else vad.silentMs += FRAME_MS;

    const total = vad.frames.length * FRAME_MS;
    if (vad.silentMs >= settings.silenceMs || total >= MAX_UTTERANCE_MS) {
        setStatus('Listening');
        flushSpeech(true);
    }
}

// End the current utterance now and send it for transcription.
function flushSpeech(autoReply = false) {
    if (!vad.speaking) return;
    const { frames, voicedMs, startedAt } = vad;
    vad.speaking = false;
    vad.frames = [];
    vad.above = 0;
    if (voicedMs >= 300) handleUtterance(frames, startedAt, autoReply);
}

// Short acknowledgements are kept as context but don't need a reply.
const BACKCHANNEL = /^(ok(ay)?|yeah|yes|yep|right|sure|mm+-?hmm|uh-?huh|got it|cool|great|nice|perfect|thanks?( you)?)[.!]?$/i;

function handleUtterance(frames, startedAt, autoReply = true) {
    const t0 = performance.now();
    const wav = encodeWav(frames);
    const ctx = activeProfile().context.trim();
    const prompt = 'Business meeting conversation.' + (ctx ? ' Relevant terms: ' + ctx.slice(0, 400) : '');
    // Fire immediately, but apply results in the order the speech happened.
    const pending = api.transcribe(wav, prompt).catch(err => ({ error: err.message }));
    transcribeChain = transcribeChain.then(async () => {
        const result = await pending;
        if (typeof result !== 'string') return setStatus('Transcribe error: ' + result.error);
        const text = result.trim();
        if (!text || HALLUCINATIONS.test(text)) return;
        console.log(`transcribed in ${Math.round(performance.now() - t0)} ms`);

        if (BACKCHANNEL.test(text)) {
            addHeard('Them', text);
            pushHistory({ role: 'user', content: `[Them]: ${text}` });
            return;
        }

        const turn = themTurn;
        if (turn && startedAt - turn.endedAt < CONTINUATION_GAP_MS) {
            // They paused mid-thought and kept going: grow the same turn and re-answer it whole.
            if (turn.answerId) cancelAnswer(turn.answerId);
            turn.answerEl?.remove();
            if (turn.answerMsg) history = history.filter(m => m !== turn.answerMsg);
            turn.msg.content += ' ' + text;
            turn.span.textContent += ' ' + text;
            turn.endedAt = t0;
            console.log(`continued: ${turn.msg.content}`);
        } else {
            const msg = { role: 'user', content: `[Them]: ${text}` };
            pushHistory(msg);
            themTurn = { span: addHeard('Them', text), msg, endedAt: t0 };
        }
        if (settings.autoAnswer && autoReply) requestAnswer({ auto: true, t0, turn: themTurn });
    });
}

function encodeWav(frames) {
    const n = frames.reduce((s, f) => s + f.length, 0);
    const buf = new ArrayBuffer(44 + n * 2);
    const v = new DataView(buf);
    const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    str(0, 'RIFF');
    v.setUint32(4, 36 + n * 2, true);
    str(8, 'WAVEfmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, 1, true); // mono
    v.setUint32(24, RATE, true);
    v.setUint32(28, RATE * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    str(36, 'data');
    v.setUint32(40, n * 2, true);
    let o = 44;
    for (const f of frames)
        for (let i = 0; i < f.length; i++, o += 2) v.setInt16(o, Math.max(-1, Math.min(1, f[i])) * 0x7fff, true);
    return new Uint8Array(buf);
}

// ---------- resize (native resize is unavailable on transparent windows) ----------

document.querySelectorAll('.grip').forEach(grip => {
    grip.addEventListener('pointerdown', async e => {
        grip.setPointerCapture(e.pointerId);
        const edge = grip.dataset.edge;
        const start = await api.getBounds();
        const sx = e.screenX, sy = e.screenY;
        const move = ev => {
            const dx = ev.screenX - sx, dy = ev.screenY - sy;
            const b = { ...start };
            if (edge.includes('e')) b.width = Math.max(280, start.width + dx);
            if (edge.includes('s')) b.height = Math.max(160, start.height + dy);
            if (edge.includes('w')) {
                b.width = Math.max(280, start.width - dx);
                b.x = start.x + start.width - b.width;
            }
            api.setBounds(b);
        };
        const up = () => {
            grip.removeEventListener('pointermove', move);
            grip.removeEventListener('pointerup', up);
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', up);
    });
});

// ---------- wiring ----------

$('btn-screen').onclick = analyzeScreen;
$('btn-auto').onclick = () => setAutoScreen(!autoScreenTimer);
$('btn-code').onclick = () => setCodeMode(!settings.codeMode);
$('btn-listen').onclick = () => setListen(settings.listen === false);
$('btn-answer').onclick = () => requestAnswer({ auto: true, force: true });
$('btn-context').onclick = () => showSetup($('setup').hidden);
$('btn-clear').onclick = () => {
    for (const id of [...answers.keys()]) cancelAnswer(id);
    history = [];
    themTurn = null;
    api.resetScreen();
    $('feed').innerHTML = '';
};
$('btn-ghost').onclick = () => api.setClickThrough(true);
$('btn-hide').onclick = () => api.hide();

$('profile').onchange = async () => {
    settings = await api.setSettings({ activeProfile: $('profile').value });
    renderProfiles();
};
$('btn-new').onclick = async () => {
    let i = settings.profiles.length + 1;
    while (settings.profiles.some(p => p.name === `Meeting ${i}`)) i++;
    settings.profiles.push({ name: `Meeting ${i}`, context: '' });
    settings = await api.setSettings({ profiles: settings.profiles, activeProfile: `Meeting ${i}` });
    renderProfiles();
    $('pname').focus();
    $('pname').select();
};
$('btn-del').onclick = async () => {
    if (settings.profiles.length < 2) return;
    const profiles = settings.profiles.filter(p => p.name !== settings.activeProfile);
    settings = await api.setSettings({ profiles, activeProfile: profiles[0].name });
    renderProfiles();
};
$('btn-save').onclick = saveSetup;
$('btn-start').onclick = async () => {
    if (!(await saveSetup())) return;
    showSetup(false);
};

$('ask').onsubmit = e => {
    e.preventDefault();
    sendTyped();
};
$('input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendTyped();
    }
});
$('input').addEventListener('input', autosize);

// Shade's main window never takes keyboard focus (clicking buttons leaves your meeting app focused).
// Clicking the chat box opens the pop-up input bar, which takes focus only while you type.
document.addEventListener('mousedown', e => {
    const field = e.target.closest('textarea, input');
    if (!field) return;
    e.preventDefault();
    if (field.id === 'input') api.requestFocus();
});
api.onTyped(text => sendTyped(text));
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
        document.activeElement?.blur();
        api.releaseFocus();
    }
});

api.onCommand(cmd => {
    if (cmd === 'answer-now') requestAnswer({ auto: true, force: true });
    if (cmd === 'analyze-screen') analyzeScreen();
    if (cmd === 'toggle-auto-screen') setAutoScreen(!autoScreenTimer);
    if (cmd === 'toggle-code-mode') setCodeMode(!settings.codeMode);
    if (cmd === 'toggle-listen') setListen(settings.listen === false);
    if (cmd === 'focus-input') {
        showSetup(false);
        $('input').focus();
    }
});
api.onState(s => {
    if (s.failedShortcuts) setStatus('Hotkeys in use elsewhere: ' + s.failedShortcuts.join(', ').replace(/CommandOrControl/g, 'Ctrl'));
    if ('clickThrough' in s) {
        document.body.classList.toggle('ghost', s.clickThrough);
        $('btn-ghost').classList.toggle('on', s.clickThrough);
    }
});

(async () => {
    settings = await api.getSettings();
    renderProfiles();
    renderSettings();
    if (!settings.hasKey) setStatus('No OPENAI_API_KEY in .env');
    // First run (no context yet): open the context screen.
    if (!activeProfile().context.trim()) showSetup(true);
    setListen(settings.listen !== false);
    if (settings.autoScreen) setAutoScreen(true);
    $('btn-code').classList.toggle('on', !!settings.codeMode);
})();
