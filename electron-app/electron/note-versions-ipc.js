// IPC for note version history. A window can only reach its own vault (and, for
// document windows, its own note), like note AI.
const { readableText } = require('../src/html-note-model');

const REASONS = new Set(['恢复前', '手动保存']);
function registerNoteVersionsIpc({ ipcMain, getContext, trusted, assertWritable }) {
  function context(event, payload = {}) {
    if (!trusted(event) || event.senderFrame !== event.sender.mainFrame) throw new Error('无效的历史版本请求');
    const value = getContext(event);
    if (payload.root !== value.workspace.root || (value.path && value.path !== payload.path)) throw new Error('笔记库或文档已变化，请重新打开笔记。');
    return value.workspace;
  }
  ipcMain.handle('noteVersions:list', (event, payload = {}) => context(event, payload).listVersions(payload.path));
  ipcMain.handle('noteVersions:read', (event, payload = {}) => {
    const content = context(event, payload).readVersion(payload.path, payload.id);
    return { content, readable: readableText(payload.path, content) };
  });
  ipcMain.handle('noteVersions:snapshot', (event, payload = {}, generation) => {
    const workspace = context(event, payload);
    assertWritable(generation);
    if (!REASONS.has(payload.reason)) throw new Error('无效的历史版本原因');
    return workspace.snapshotVersion(payload.path, payload.reason);
  });
}
module.exports = { registerNoteVersionsIpc };
