const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('overlay', {
    close: () => ipcRenderer.invoke('LYRICS:CLOSE'),
    lock: () => ipcRenderer.invoke('LYRICS:LOCK', true),
    onText: fn => ipcRenderer.on('LYRICS:TEXT', (_, data) => fn(data)),
    onLock: fn => ipcRenderer.on('LYRICS:LOCKED', (_, value) => fn(value))
});
