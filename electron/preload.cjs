const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('docutrackDesktop', {
  isElectron: true,
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke('docutrack:pick-folder'),
  scanFolder: (folderPath) => ipcRenderer.invoke('docutrack:scan-folder', folderPath),
  readFolderFile: (rootPath, relPath) => ipcRenderer.invoke('docutrack:read-folder-file', rootPath, relPath),
  writeFolderFile: (rootPath, relPath, bytes) =>
    ipcRenderer.invoke('docutrack:write-folder-file', rootPath, relPath, bytes),
  deleteFolderFile: (rootPath, relPath) =>
    ipcRenderer.invoke('docutrack:delete-folder-file', rootPath, relPath),
});
