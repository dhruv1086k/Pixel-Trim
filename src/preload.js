const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('pixeltrim', {
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
  getDroppedPaths: files => [...files].map(file => { try { return webUtils.getPathForFile(file); } catch { return ''; } }).filter(Boolean),
  scanPaths: paths => ipcRenderer.invoke('scan-paths', paths),
  getHistory: () => ipcRenderer.invoke('get-history'),
  undoRun: id => ipcRenderer.invoke('undo-run', id),
  findReferences: mappings => ipcRenderer.invoke('find-references', mappings),
  applyReferenceChanges: (runId, planId) => ipcRenderer.invoke('apply-reference-changes', {runId,planId}),
  findDuplicates: images => ipcRenderer.invoke('find-duplicates', images),
  startWatch: folder => ipcRenderer.invoke('start-watch', folder),
  stopWatch: () => ipcRenderer.invoke('stop-watch'),
  onWatchNewImage: callback => ipcRenderer.on('watch-new-image', (_event, image) => callback(image)),
  runJobs: jobs => ipcRenderer.invoke('run-jobs', jobs),
  getAppInfo: () => ipcRenderer.invoke('app-info'),
  onMenuAction: callback => ipcRenderer.on('menu-action', (_event, action) => callback(action)),
  onProgress: callback => ipcRenderer.on('job-progress', (_event, progress) => callback(progress))
});
