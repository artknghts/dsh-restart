/* dsh-restart 客户端半（探针版 v0.3.13）
 * 这个文件只做一件事：证明「界面侧代码」这条路是通的。
 * 它被宿主加载时：①渲染进程控制台打一行；②往 localStorage 写一个 ASCII 标记
 * （标记能被我事后从 leveldb 里 grep 出来，不必让人开 devtools）。
 * 真正的功能（把接续写回输入框草稿）在 0.4.0 里接上 conversation.input.setDraft。
 */
window.__ModuleLoader__.load({
  id: 'dsh-restart',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const log = (...args) => {
      try { (window.console || console).log('[dsh-restart][client]', ...args); } catch (e) { /* 忽略 */ }
    };

    const stamp = new Date().toISOString();
    log('客户端半已加载（probe 0.3.13）', stamp);
    try {
      window.localStorage.setItem('dsh-restart:client-probe', 'DSHRESTART_PROBE_OK ' + stamp);
      log('已写入 localStorage 标记 dsh-restart:client-probe');
    } catch (e) {
      log('写 localStorage 失败：' + (e && e.message));
    }

    exports.name = 'dsh-restart';
    exports.inject = [];
    exports.apply = function () {
      log('apply() 已执行，宿主认这个模块');
    };

    return module.exports;
  }
});