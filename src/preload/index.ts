import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { EVENT_CHANNELS, INVOKE_CHANNELS, type InvokeApi, type XtoolApi } from '../shared/api.ts';

function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
    const listener = (_event: IpcRendererEvent, value: T) => callback(value);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
}

const invoke = Object.fromEntries(
    INVOKE_CHANNELS.map(channel => [channel, (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)]),
) as unknown as InvokeApi;

const api: XtoolApi = {
    ...invoke,
    onSnapshot: callback => subscribe(EVENT_CHANNELS.snapshot, callback),
    onNotice: callback => subscribe(EVENT_CHANNELS.notice, callback),
    onStartRequest: callback => subscribe<void>(EVENT_CHANNELS.startRequest, callback),
    getPathForFile: file => webUtils.getPathForFile(file),
};

contextBridge.exposeInMainWorld('xtool', api);
