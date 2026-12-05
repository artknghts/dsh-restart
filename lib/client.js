/* dsh-restart 客户端半（探针版 v0.3.12）
 * 这个文件只做一件事：证明「界面侧代码」这条路是通的。
 * 它被宿主加载时会在渲染进程控制台打一行，并在 apply() 时再打一行。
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

    log('客户端半已加载（probe 0.3.12）');

    exports.name = 'dsh-restart';
    exports.inject = [];
    exports.apply = function () {
      log('apply() 已执行，宿主认这个模块');
    };

    return module.exports;
  }
});