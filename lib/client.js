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

    var LOGKEY = "dsh-restart:submit-log";
    var BOOTKEY = "dsh-restart:boot";
    var VERSION = "0.4.2";
    function markBoot(v) { try { window.localStorage.setItem(BOOTKEY, v); } catch (e) {} log("boot", v); }

    function submitLog() {
      try { return JSON.parse(window.localStorage.getItem(LOGKEY) || "[]") || []; } catch (e) { return []; }
    }
    function rememberSubmit(head) {
      try {
        var arr = submitLog();
        arr.push({ t: Date.now(), head: head });
        window.localStorage.setItem(LOGKEY, JSON.stringify(arr.slice(-10)));
      } catch (e) {}
    }
    // 防循环：同一个进程 30 分钟内最多自动提交 2 次；12 小时内同样内容不重复提交
    function loopGuard(text) {
      var arr = submitLog();
      var now = Date.now();
      var recent = arr.filter(function (x) { return x && now - x.t < 30 * 60 * 1000; });
      if (recent.length >= 2) return "30 分钟内已自动提交 " + recent.length + " 次";
      var head = text.slice(0, 40);
      var dup = arr.filter(function (x) { return x && x.head === head && now - x.t < 12 * 60 * 60 * 1000; });
      if (dup.length > 0) return "12 小时内提交过同样内容";
      return "";
    }
    function pressEnter(el) {
      var opt = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
      try {
        el.dispatchEvent(new KeyboardEvent("keydown", opt));
        el.dispatchEvent(new KeyboardEvent("keypress", opt));
        el.dispatchEvent(new KeyboardEvent("keyup", opt));
        return true;
      } catch (e) { return false; }
    }
    function pickSendButton(el) {
      var box = el.getBoundingClientRect();
      var best = null, bestD = 1e9;
      var btns = Array.prototype.slice.call(document.querySelectorAll("button"));
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i], r = b.getBoundingClientRect();
        if (r.width < 16 || r.height < 16) continue;
        var label = (b.getAttribute("aria-label") || "") + (b.getAttribute("title") || "") + (b.textContent || "");
        var named = /send|发送|提交/i.test(label);
        var near = Math.abs(r.top - box.bottom) < 90 && r.left > box.right - 140;
        if (!named && !near) continue;
        var d = Math.abs(r.left - box.right) + Math.abs(r.top - box.bottom);
        if (d < bestD) { bestD = d; best = b; }
      }
      return best;
    }
    function maybeSubmit(el, text, state) {
      var why = loopGuard(text);
      if (why) { mark("DSHRESTART_SUBMIT_SKIP " + why + " " + nowIso()); return; }
      var before = (el.innerText || "").length;
      pressEnter(el);
      setTimeout(function () {
        var now = (el.innerText || "").length;
        if (now < Math.max(4, before / 2)) {
          rememberSubmit(text.slice(0, 40));
          mark("DSHRESTART_SUBMIT_OK enter len0=" + before + " " + nowIso());
          return;
        }
        var btn = pickSendButton(el);
        if (!btn) { mark("DSHRESTART_SUBMIT_FAIL no-button len0=" + before + " now=" + now + " " + nowIso()); return; }
        try { btn.click(); } catch (e) {}
        setTimeout(function () {
          var after = (el.innerText || "").length;
          if (after < Math.max(4, before / 2)) {
            rememberSubmit(text.slice(0, 40));
            mark("DSHRESTART_SUBMIT_OK click len0=" + before + " " + nowIso());
          } else {
            mark("DSHRESTART_SUBMIT_FAIL click-noop len0=" + before + " now=" + after + " " + nowIso());
          }
        }, 1500);
      }, 1500);
    }

    function run(attempt) {
      attempt = attempt || 0;
      return readState().then(function (state) {
        log('状态', state);
        markBoot("DSHRESTART_CLIENT_BOOT " + VERSION + " state autoSubmit=" + state.autoSubmit + " restoreDraft=" + state.restoreDraft + " " + nowIso());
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
          if (state.autoSubmit === 'on') {
            try { setTimeout(function () { try { maybeSubmit(el, text, state); } catch (e) { mark('DSHRESTART_SUBMIT_ERR ' + (e && e.message ? e.message : e) + ' ' + nowIso()); } }, 1200); }
            catch (e) { mark('DSHRESTART_SUBMIT_ERR schedule ' + (e && e.message ? e.message : e) + ' ' + nowIso()); }
          }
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
      markBoot("DSHRESTART_CLIENT_BOOT " + VERSION + " " + nowIso());
      log('apply() 被调用');
      setTimeout(function () { run(0); }, 1200);
    };

    return module.exports;
  },
});
