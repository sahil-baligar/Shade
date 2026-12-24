const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('shade', {
    getSettings: () => ipcRenderer.invoke('settings:get'),
    setSettings: patch => ipcRenderer.invoke('settings:set', patch),

    captureScreen: () => ipcRenderer.invoke('screen:capture'),
    captureScreenIfChanged: () => ipcRenderer.invoke('screen:capture-if-changed'),
    resetScreen: () => ipcRenderer.send('screen:reset'),
    transcribe: (wav, prompt) => ipcRenderer.invoke('transcribe', wav, prompt),
    startAnswer: (id, history, context) => ipcRenderer.send('answer:start', { id, history, context }),
    abortAnswer: id => ipcRenderer.send('answer:abort', id),
    onAnswer: cb => ipcRenderer.on('answer', (_e, msg) => cb(msg)),

    getBounds: () => ipcRenderer.invoke('win:get-bounds'),
    setBounds: b => ipcRenderer.send('win:set-bounds', b),
    hide: () => ipcRenderer.send('win:hide'),
    requestFocus: () => ipcRenderer.invoke('win:request-focus'),
    releaseFocus: () => ipcRenderer.send('win:release-focus'),
    setClickThrough: on => ipcRenderer.send('win:click-through', on),
    quit: () => ipcRenderer.send('win:quit'),

    onCommand: cb => ipcRenderer.on('cmd', (_e, cmd) => cb(cmd)),
    onTyped: cb => ipcRenderer.on('typed', (_e, text) => cb(text)),
    submitTyped: text => ipcRenderer.send('typed:submit', text),
    closeInput: () => ipcRenderer.send('typed:close'),
    onState: cb => ipcRenderer.on('state', (_e, s) => cb(s)),
});
