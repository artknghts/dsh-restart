// dsh-restart 客户端半（手写 bundle，不需要打包）
// 宿主加载约定见 lib/client.js 的兄弟实现（meow-memory / dsh-context 同款）：
//   window.__ModuleLoader__.load({ id, factory: (require) => module.exports })
// 职责：重启后把接续记录写回当前打开的输入框（草稿），让用户只管按回车。
window.__ModuleLoader__.load({
  id: 'dsh-restart',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    var TAG = '[dsh-restart][client]';
    var MARK = 'dsh-restart:restore';
    var ROUTE = '/dsh-restart/pending';

    function log() {
      try { console.log.apply(console, [TAG].concat(Array.prototype.slice.call(arguments))); } catch (e) {}
    }
    function nowIso() { return new Date().toISOString(); }
    function mark(v) {
      try { window.localStorage.setItem(MARK, v); } catch (e) {}
      log(v);
    }

    function readState() {
      return fetch(ROUTE, { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
    }

    function consume() {
      try {
        fetch(ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ consume: true }),
        }).catch(function () {});
      } catch (e) {}
    }

    // 输入框：宿主用的是 contenteditable。取可见的那一个，别碰隐藏的。
    function composer() {
      var nodes = Array.prototype.slice.call(document.querySelectorAll('[contenteditable="true"]'));
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        var rect = el.getBoundingClientRect();
        if (el.isContentEditable && rect.width > 80 && rect.height > 8) return el;
      }
      return null;
    }

    function waitComposer(ms) {
      var t0 = Date.now();
      return new Promise(function (resolve) {
        (function tick() {
          var el = composer();
          if (el) return resolve(el);
          if (Date.now() - t0 > ms) return resolve(null);
          setTimeout(tick, 300);
        })();
      });
    }

    function insert(el, text, replaceAll) {
      try {
        el.focus();
        var sel = window.getSelection();
        var range = document.createRange();
        range.selectNodeContents(el);
        if (!replaceAll) range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
        var ok = false;
        try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
        if (!ok) {
          try {
            var dt = new DataTransfer();
            dt.setData('text/plain', text);
            el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
            ok = true;
          } catch (e2) { ok = false; }
        }
        var after = el.innerText || '';
        var head = text.slice(0, 12).trim();
        var verified = head === '' || after.indexOf(head) >= 0;
        return { ok: ok, verified: verified, len: after.length };
      } catch (e) {
        return { ok: false, verified: false, error: e && e.message ? e.message : String(e) };
      }
    }

    function run(attempt) {
      attempt = attempt || 0;
      return readState().then(function (state) {
        log('状态', state);
        if (state.restoreDraft === 'off') { mark('DSHRESTART_RESTORE_SKIP off ' + nowIso()); return; }
        if (!state.hasPending) { mark('DSHRESTART_RESTORE_SKIP no-pending ' + nowIso()); return; }
        var text = String(state.pending || '').replace(/\s+$/, '');
        if (!text) { mark('DSHRESTART_RESTORE_SKIP empty ' + nowIso()); return; }
        return waitComposer(20000).then(function (el) {
          if (!el) { mark('DSHRESTART_RESTORE_FAIL no-composer ' + nowIso()); return; }
          var cur = (el.innerText || '').trim();
          if (state.restoreDraft === 'light' && cur !== '') {
            mark('DSHRESTART_RESTORE_SKIP dirty light len=' + cur.length + ' ' + nowIso());
            return;
          }
          var r = insert(el, text, state.restoreDraft === 'full');
          log('写入结果', r);
          if (!r.ok) { mark('DSHRESTART_RESTORE_FAIL insert ' + (r.error || '') + ' ' + nowIso()); return; }
          mark('DSHRESTART_RESTORE_OK ' + state.restoreDraft + ' len=' + text.length + ' verified=' + r.verified + ' ' + nowIso());
          setTimeout(consume, 3000);
        });
      }).catch(function (e) {
        if (attempt < 12) return setTimeout(function () { run(attempt + 1); }, 1500);
        mark('DSHRESTART_RESTORE_FAIL fetch ' + (e && e.message ? e.message : e) + ' ' + nowIso());
      });
    }

    exports.name = 'dsh-restart';
    exports.inject = [];
    exports.apply = function apply() {
      log('apply() 被调用');
      setTimeout(function () { run(0); }, 1200);
    };

    return module.exports;
  },
});
