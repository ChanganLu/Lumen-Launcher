import { contextBridge, ipcRenderer } from 'electron';
import type { LumenBridge, LumenEvent } from '../shared/api';

const bridge: LumenBridge = {
  invoke: (method, params) => ipcRenderer.invoke('lumen:invoke', method, params ?? {}),
  onEvent: (listener) => {
    const wrapped = (_event: unknown, payload: LumenEvent) => listener(payload);
    ipcRenderer.on('lumen:event', wrapped);
    return () => {
      ipcRenderer.removeListener('lumen:event', wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('lumen', bridge);
