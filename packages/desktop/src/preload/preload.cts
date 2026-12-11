// 화면에 노출하는 좁은 API (contextIsolation + sandbox). 샌드박스 preload는 CommonJS여야 한다.
import electron = require('electron');
import type { IpcRendererEvent } from 'electron';

const { contextBridge, ipcRenderer, webUtils } = electron;

contextBridge.exposeInMainWorld('hq', {
  call: (method: string, params: unknown) => ipcRenderer.invoke('hq:call', method, params),
  onPush: (fn: (p: unknown) => void) => {
    const listener = (_e: IpcRendererEvent, p: unknown) => fn(p);
    ipcRenderer.on('hq:push', listener);
    return () => ipcRenderer.off('hq:push', listener);
  },
  pickFolder: () => ipcRenderer.invoke('hq:pickFolder') as Promise<string | null>,
  pickAttachments: (kind: 'file' | 'dir') => ipcRenderer.invoke('hq:pickAttachments', kind) as Promise<string[]>,
  // 끌어다 놓은 파일·폴더의 경로 (샌드박스 화면에서는 File.path가 없다)
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  openExternal: (url: string) => ipcRenderer.invoke('hq:openExternal', url),
  restartBackend: () => ipcRenderer.invoke('hq:restartBackend'),
  restartEngineNow: () => ipcRenderer.invoke('hq:restartEngineNow'),
  windowPrefs: () => ipcRenderer.invoke('hq:windowPrefs'),
  setCloseAction: (v: string) => ipcRenderer.invoke('hq:setCloseAction', v),
});
