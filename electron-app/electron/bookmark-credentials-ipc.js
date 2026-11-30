function registerBookmarkCredentialsIpc({ ipcMain, service, trusted }) {
  const authorize = event => {
    if (!trusted(event)) throw Error('此操作只能从书签页面发起');
  };
  for (const method of ['get', 'save', 'remove', 'reveal', 'copy']) {
    ipcMain.handle(`bookmarkCredentials:${method}`, async (event, input) => {
      const frame = event.senderFrame;
      const check = () => { authorize(event); if (event.senderFrame !== frame || event.sender.isDestroyed()) throw Error('密码请求已失效，请重新打开书签页面'); };
      check();
      const result = await service[method](input, check); check(); return result;
    });
  }
  ipcMain.handle('bookmarkCredentials:generate', event => { authorize(event); return service.generate(() => authorize(event)); });
}
module.exports = { registerBookmarkCredentialsIpc };
