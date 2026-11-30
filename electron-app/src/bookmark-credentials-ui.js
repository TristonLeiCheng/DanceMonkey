(() => {
  function create(api, { esc, attr, rerender, onClose = () => {} }) {
    const service = api.bookmarkCredentials;
    let opened = false, item = null, saved = null, username = '', password = '', revealed = '', showDraft = false;
    let working = false, error = '', notice = '', acknowledge = false, deleting = false, generation = 0, concealEpoch = 0, hideTimer;
    const button = (action, text, extra = '') => `<button type="button" data-bmc-action="${action}" ${extra}>${text}</button>`;
    const restricted = () => working || (saved?.targetChanged && !acknowledge);
    const input = () => ({ id: item.id, expectedRevision: saved.revision, targetToken: saved.targetToken, acknowledgeTarget: acknowledge });
    function hide() {
      concealEpoch++;
      clearTimeout(hideTimer); revealed = ''; showDraft = false;
      const form = document.querySelector('[data-bmc-form]');
      const stored = form?.querySelector('[data-bmc-stored]'); if (stored) { stored.value = ''; stored.type = 'password'; }
      const draft = form?.querySelector('[name="credentialPassword"]'); if (draft) draft.type = 'password';
      if (opened) rerender();
    }
    function clear() {
      generation++; clearTimeout(hideTimer); password = ''; revealed = ''; username = ''; showDraft = false;
      saved = null; item = null; error = ''; notice = ''; acknowledge = false; deleting = false; opened = false; working = false;
      for (const field of document.querySelectorAll?.('[data-bmc-form] input') || []) field.value = '';
    }
    function closeModal(force = false) {
      if (!opened) return false;
      if (working && !force) return true;
      clear(); rerender(); onClose(); return true;
    }
    window.addEventListener?.('blur', hide);
    window.addEventListener?.('pagehide', clear);
    document.addEventListener?.('visibilitychange', () => { if (document.visibilityState === 'hidden') closeModal(true); });
    service?.onHide?.(() => closeModal(true));
    service?.onChanged?.(event => {
      if (Number.isSafeInteger(event.revision) && event.revision <= (saved?.revision || 0)) return;
      if (opened && !working && event.id === item?.id) { hide(); error = '账号密码已更新，请重新读取后再操作。未保存的输入仍保留。'; rerender(); }
    });
    async function run(fn) {
      if (working) return;
      const current = generation; working = true; error = ''; notice = ''; rerender();
      try { await fn(() => opened && generation === current); }
      catch (cause) { if (generation === current) error = cause.message || '账号密码操作失败，请重试'; }
      finally { if (generation === current) { working = false; rerender(); } }
    }
    async function refresh(valid) {
      const result = await service.get(item.id);
      if (valid()) { saved = result; username = result.username; acknowledge = false; }
    }
    async function open(bookmark) {
      clear(); item = { id: bookmark.id, name: bookmark.name }; opened = true;
      if (!service) { rerender(); return; }
      await run(refresh);
    }
    function renderModal() {
      if (!opened) return '';
      let content;
      if (!service) content = '<p>请在桌面应用中使用账号密码功能。密码由系统安全存储加密，不会写入浏览器存储。</p>';
      else if (deleting) content = `<p>删除「${esc(item.name)}」在本机保存的账号和密码？书签会保留，账号密码删除后不可撤销。</p><div class="bmc-actions">${button('cancel-delete', '返回', working ? 'disabled' : '')}${button('confirm-delete', '删除本机账号密码', `class="bm-danger" ${working ? 'disabled' : ''}`)}</div>`;
      else if (!saved) content = `<p>${working ? '正在读取系统安全存储…' : '暂时无法读取账号密码。'}</p>${!working ? button('reload', '重试读取') : ''}`;
      else content = `<p class="bmc-bookmark-name">${esc(item.name)}</p><div class="bmc-target"><span>当前地址</span><strong>${esc(saved.currentTarget)}</strong></div>
        ${saved.targetChanged ? `<div class="bmc-address-warning"><p>书签地址已变化。原密码保存于：<strong>${esc(saved.savedTarget)}</strong></p><label class="bmc-check"><input type="checkbox" data-bmc-ack ${acknowledge ? 'checked' : ''} ${working ? 'disabled' : ''}>我已核对地址，确认仍适用此账号密码</label></div>` : ''}
        <fieldset ${working ? 'disabled' : ''}><label>账号<input name="credentialUsername" value="${attr(username)}" maxlength="1024" autocomplete="off" spellcheck="false" placeholder="邮箱、用户名或手机号"></label>
        ${saved.exists ? `<div class="bmc-actions">${button('copy-username', '复制已存账号', `${restricted() || !saved.username ? 'disabled' : ''}`)}</div><label>已保存密码<div class="bmc-input-row"><input data-bmc-stored type="${revealed ? 'text' : 'password'}" readonly autocomplete="off" spellcheck="false" placeholder="••••••••••••" aria-label="已保存密码">${button(revealed ? 'hide' : 'reveal', revealed ? '隐藏' : '显示', restricted() ? 'disabled' : '')}${button('copy-password', '复制', restricted() ? 'disabled' : '')}</div></label>` : ''}
        <label>${saved.exists ? '新密码（留空保留已保存密码）' : '密码'}<div class="bmc-input-row"><input name="credentialPassword" type="${showDraft ? 'text' : 'password'}" maxlength="4096" autocomplete="new-password" spellcheck="false" ${saved.exists ? '' : 'required'} placeholder="${saved.exists ? '需要更换密码时填写' : '输入要保存的密码'}">${button('toggle-draft', showDraft ? '隐藏输入' : '显示输入')}</div></label>
        <div class="bmc-actions">${button('generate', '生成随机密码', restricted() ? 'disabled' : '')}${saved.exists ? button('delete', '删除账号密码…', `class="bm-danger" ${working ? 'disabled' : ''}`) : ''}</div></fieldset>
        <p class="bmc-help">仅在此设备加密保存。复制的内容在 ${saved.clearAfterSeconds} 秒后清理（剪贴板内容未变化时）；显示的密码在 20 秒后隐藏。</p>
        ${saved.exists ? `<p class="bmc-updated">已保存 · ${esc(new Date(saved.updatedAt).toLocaleString())}</p>` : ''}`;
      return `<div class="module-modal-backdrop bm-backdrop"><form class="module-modal bm-modal bmc-modal" data-bmc-form role="dialog" aria-modal="true" aria-labelledby="bmc-title"><h2 id="bmc-title">账号与密码</h2>${content}${error ? `<div class="module-error" role="alert">${esc(error)}</div>${saved ? button('reload', '重新读取已存信息', working ? 'disabled' : '') : ''}` : ''}${notice ? `<p role="status">${esc(notice)}</p>` : ''}<div class="module-modal-actions">${button('close', '关闭', working ? 'disabled' : '')}${service && saved && !deleting ? `<button type="submit" class="module-primary" ${restricted() ? 'disabled' : ''}>${working ? '保存中…' : '保存账号密码'}</button>` : ''}</div></form></div>`;
    }
    async function handleClick(event) {
      const target = event.target.closest('[data-bmc-action]');
      if (!target?.dataset.bmcAction) return false;
      event.preventDefault(); event.stopPropagation();
      const action = target.dataset.bmcAction;
      if (working) return true;
      if (action === 'close') { closeModal(); return true; }
      if (action === 'hide') { hide(); return true; }
      if (action === 'toggle-draft') {
        showDraft = !showDraft; clearTimeout(hideTimer);
        if (showDraft || revealed) hideTimer = setTimeout(hide, 20000);
        rerender(); return true;
      }
      if (action === 'delete' || action === 'cancel-delete') { hide(); deleting = action === 'delete'; rerender(); return true; }
      await run(async valid => {
        if (action === 'reload') { hide(); await refresh(valid); }
        else if (action === 'reveal') {
          const before = concealEpoch;
          const result = await service.reveal(input());
          if (valid() && before === concealEpoch) { revealed = result.password; clearTimeout(hideTimer); hideTimer = setTimeout(hide, 20000); }
        } else if (action === 'generate') {
          const result = await service.generate();
          if (valid()) { password = result.password; showDraft = false; notice = '已生成 20 位随机密码，点击保存后生效。'; }
        } else if (action === 'copy-password' || action === 'copy-username') {
          const result = await service.copy({ ...input(), field: action === 'copy-password' ? 'password' : 'username' });
          if (valid()) notice = `已复制，将在 ${result.clearAfterSeconds} 秒后清理未变化的剪贴板。`;
        } else if (action === 'confirm-delete') {
          const result = await service.remove(input());
          if (valid()) { saved = result; username = ''; password = ''; revealed = ''; showDraft = false; deleting = false; notice = '本机保存的账号密码已删除，书签已保留。'; }
        }
      });
      return true;
    }
    async function save(form) {
      if (!saved || restricted() || !form.reportValidity()) return;
      await run(async valid => {
        const result = await service.save({ ...input(), username, ...(password ? { password } : {}) });
        if (valid()) { saved = result; password = ''; revealed = ''; showDraft = false; acknowledge = false; notice = '账号密码已加密保存到此设备。'; }
      });
    }
    function bind(scope) {
      const form = scope.querySelector('[data-bmc-form]'); if (!form) return;
      const draft = form.querySelector('[name="credentialPassword"]'); if (draft) draft.value = password;
      const stored = form.querySelector('[data-bmc-stored]'); if (stored) stored.value = revealed;
      const account = form.querySelector('[name="credentialUsername"]');
      if (account) account.oninput = () => { username = account.value; };
      if (draft) draft.oninput = () => { password = draft.value; };
      const ack = form.querySelector('[data-bmc-ack]'); if (ack) ack.onchange = () => { acknowledge = ack.checked; rerender(); };
      form.onsubmit = event => { event.preventDefault(); void save(form); };
      form.onkeydown = event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeModal(); }
        if (event.key === 'Tab') {
          const controls = [...form.querySelectorAll('input, button')].filter(node => !node.disabled && node.getClientRects().length);
          if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
          else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
        }
      };
      if (!form.contains(document.activeElement)) (account || form.querySelector('button:not(:disabled)'))?.focus();
    }
    return { open, renderModal, handleClick, bind, closeModal, isOpen: () => opened, deactivate: () => { if (opened) clear(); } };
  }
  window.DMBookmarkCredentialsUI = { create };
})();
