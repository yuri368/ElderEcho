// Injected by the desktop host only; the browser entry uses the existing HTTP chooser.
(() => {
  const transport = window.chrome?.webview;
  if (!transport || window.elderEchoDesktop) return;
  const pending = new Map();
  let sequence = 0, busy, maximizeButton;
  transport.addEventListener('message', ({ data }) => {
    if (data?.type === 'window-state' && typeof data.maximized === 'boolean' && typeof document !== 'undefined') {
      document.documentElement.classList.toggle('desktop-maximized', data.maximized);
      if (maximizeButton) {
        const label = data.maximized ? '还原窗口' : '最大化';
        maximizeButton.setAttribute('aria-label', label);
        maximizeButton.title = label;
      }
      return;
    }
    if (!data || data.type !== 'folder-result' || !pending.has(data.id)) return;
    const request = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) request.reject(new Error(String(data.error)));
    else if (data.path === null || typeof data.path === 'string') request.resolve({ path: data.path });
    else request.reject(new Error('目录选择器返回了无效路径'));
  });
  window.elderEchoDesktop = Object.freeze({
    openTransfer() {
      transport.postMessage({ type: 'open-transfer' });
    },
    focusWorkbench() {
      transport.postMessage({ type: 'focus-workbench' });
    },
    windowCommand(action) {
      if (!['minimize', 'toggle-maximize', 'close'].includes(action)) throw new Error('窗口操作无效');
      transport.postMessage({ type: 'window-command', action });
    },
    pickFolder({ kind, initialPath = '' }) {
      if (!['mods', 'profiles', 'export', 'import', 'game'].includes(kind) || typeof initialPath !== 'string' || initialPath.includes('\0')) {
        return Promise.reject(new Error('文件夹请求参数无效'));
      }
      const id = 'folder-' + (++sequence);
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try { transport.postMessage({ type: 'pick-folder', id, kind, initialPath }); }
        catch (error) { pending.delete(id); reject(error); }
      });
    },
    setBusy(value) {
      if (busy === !!value) return;
      try { transport.postMessage({ type: 'busy', value: !!value }); busy = !!value; } catch { /* Window is closing. */ }
    }
  });
  function mountWindowChrome() {
    document.documentElement.classList.add('desktop-host');
    const titlebar = document.querySelector('.titlebar');
    if (!titlebar) return;
    const actions = document.createElement('div');
    actions.className = 'desktop-title-actions';
    const more = document.querySelector('#chromeMenu');
    if (more) actions.append(more);
    const controls = document.createElement('div');
    controls.className = 'desktop-window-controls';
    for (const [action, label, icon] of [['close', '关闭窗口', 'close'], ['minimize', '最小化', 'minimize'], ['toggle-maximize', '最大化', 'maximize']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'desktop-window-button';
      button.setAttribute('aria-label', label);
      button.title = label;
      button.addEventListener('click', () => window.elderEchoDesktop.windowCommand(action));
      const glyph = document.createElement('span');
      glyph.className = 'window-' + icon + '-icon';
      glyph.setAttribute('aria-hidden', 'true');
      button.append(glyph);
      controls.append(button);
      if (action === 'toggle-maximize') maximizeButton = button;
    }
    titlebar.insertBefore(controls, titlebar.firstChild);
    titlebar.append(actions);
    transport.postMessage({ type: 'window-ready' });
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountWindowChrome, { once: true });
    else mountWindowChrome();
  }
})();
