function registerBookmarksSyncIpc({ ipcMain, trusted, service, shell }) {
  const handle = (name, fn) => ipcMain.handle(`bookmarksSync:${name}`, (event, ...args) => {
    if (!trusted(event)) throw Error('无效的书签同步请求');
    return fn(...args);
  });
  for (const name of ['status', 'configure', 'unbind', 'setAuto', 'preview', 'apply', 'sync', 'backups', 'restore']) handle(name, (...args) => service[name](...args));
  handle('openBackup', async () => {
    require('node:fs').mkdirSync(service.backupDirectory, { recursive: true });
    if (await shell.openPath(service.backupDirectory)) throw Error('无法打开书签备份目录');
  });
}
module.exports = { registerBookmarksSyncIpc };
