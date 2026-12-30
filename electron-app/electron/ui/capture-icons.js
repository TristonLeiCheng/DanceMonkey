// Line icons for the screenshot windows. Usage: <i data-icon="check"></i>.
(() => {
  const paths = {
    check: '<path d="M5 12.5 9.5 17 19 7.5"/>',
    close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    edit: '<path d="M4 20l4.2-1L19 8.2a2.1 2.1 0 0 0-3-3L5.1 16 4 20Z"/><path d="M14.5 6.5l3 3"/>',
    ai: '<path d="M12 3.5l1.7 4.8 4.8 1.7-4.8 1.7L12 16.5l-1.7-4.8L5.5 10l4.8-1.7Z"/><path d="M18 15.5l.6 1.9 1.9.6-1.9.6-.6 1.9-.6-1.9-1.9-.6 1.9-.6Z"/>',
    text: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><path d="M8.5 9h7M12 9v7"/>',
    again: '<path d="M4.5 8.5A2 2 0 0 1 6.5 6.5h1.8L9.8 4.5h4.4l1.5 2h1.8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2Z"/><circle cx="12" cy="12.5" r="3.3"/>',
    insert: '<path d="M14 3.5H6.5a1.5 1.5 0 0 0-1.5 1.5v14a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V8.5Z"/><path d="M14 3.5v5h5M12 11.5v6M9 14.5h6"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
    save: '<path d="M12 4.5v10M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>',
    note: '<path d="M6.5 3.5h8l4 4v12a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z"/><path d="M14.5 3.5v4h4M9 12.5h6M9 16h4"/>',
    chat: '<path d="M5 5.5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-4.5 3.5V16.5H5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z"/>',
    undo: '<path d="M9 14 4.5 9.5 9 5"/><path d="M4.5 9.5H14a5.5 5.5 0 0 1 0 11h-2.5"/>',
    pen: '<path d="M4 20c2.5-.5 4-2.5 5.5-5S13 9 16 6.5s4 .5 1.5 3S12 16 9.5 17"/>',
    mosaic: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 4v16"/><path d="M4 4h8v8H4zM12 12h8v8h-8z" fill="currentColor" stroke="none" opacity=".35"/>',
    rect: '<rect x="4" y="6" width="16" height="12" rx="1.8"/>',
    arrow: '<path d="M5.5 18.5 18.5 5.5M10 5.5h8.5V14"/>',
    stamp: '<path d="M12 4a3 3 0 0 0-3 3c0 1.8 1.6 2.8 1.6 4.8H7.5A2 2 0 0 0 5.5 13.8v2.2h13v-2.2a2 2 0 0 0-2-2h-3.1c0-2 1.6-3 1.6-4.8a3 3 0 0 0-3-3ZM5.5 19.5h13"/>',
  };
  const render = (root = document) => {
    for (const slot of root.querySelectorAll('i[data-icon]')) {
      slot.outerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[slot.dataset.icon] || ''}</svg>`;
    }
  };
  window.captureIcons = { render, svg: name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || ''}</svg>` };
  render();
})();
