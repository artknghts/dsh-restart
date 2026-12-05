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
    var VERSION = "0.10.9";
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
    // 0.9.8：用量估算结果（/dsh-restart/usage）。预算闸优先用「近几轮真实用量的平均值」，
    // 没取到或没填单价时退回用户填的固定 costPerRoundYuan。
    var USAGE = null;
    var AUTO_RE_LAST = 0;
    function loadUsage() {
      try {
        return fetchJSON('/dsh-restart/usage').then(function (d) {
          if (d && d.ok) USAGE = d;
          return d;
        }).catch(function () { return null; });
      } catch (e) { return Promise.resolve(null); }
    }
    // 0.10.9：GitHub 点星状态（/dsh-restart/starred）。宿主拿不到 GitHub 凭据时 ok=false，按空心处理。
    var STAR = null;
    function loadStar() {
      try {
        return fetchJSON('/dsh-restart/starred').then(function (d) {
          STAR = d || null;
          var el = document.querySelector('[data-dr-star]');
          if (!el) return d;
          var on = !!(d && d.ok && d.starred);
          el.textContent = (on ? '★' : '☆') + ' 去 GitHub 点星';
          el.style.color = on ? '#e3b341' : '';
          el.style.opacity = on ? '1' : '0.8';
          return d;
        }).catch(function () { return null; });
      } catch (e) { return Promise.resolve(null); }
    }
    // 0.10.0：会话级开销（/dsh-restart/budget）。窗口从用户最后一次亲手输入开始，预算闸用它。
    var BUDGET = null;
    var BUDGET_AT = 0;
    function loadBudget() {
      var now = Date.now();
      if (BUDGET && now - BUDGET_AT < 20000) return Promise.resolve(BUDGET);
      var sid = (USAGE && USAGE.sessionId) ? ('?session=' + encodeURIComponent(USAGE.sessionId)) : '';
      try {
        return fetchJSON('/dsh-restart/budget' + sid).then(function (d) {
          if (d && d.ok) { BUDGET = d; BUDGET_AT = Date.now(); }
          return d;
        }).catch(function () { return null; });
      } catch (e) { return Promise.resolve(null); }
    }
    // 0.10.0：冷备唤醒 —— 在输入框里打唤醒词（默认「读取接续文件」），就把本会话未删除的冷备读出来。
    var STATE = null;
    var WAKE_BUSY = false;
    function wakePhrases(state) {
      return String((state && state.coldWakePhrases) || '读取接续文件')
        .split(/[,，;；]/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length >= 2; });
    }
    function checkColdWake() {
      if (WAKE_BUSY || !STATE) return;
      try {
        var el = composer();
        if (!el) return;
        var text = (el.innerText || '').trim();
        if (!text || text.length > 60) return;
        var hit = wakePhrases(STATE).filter(function (p) { return text === p || text.indexOf(p) === 0; })[0];
        if (!hit) return;
        WAKE_BUSY = true;
        fetchJSON('/dsh-restart/pending?cold=1').then(function (d) {
          var recs = (d && d.cold) || [];
          if (!recs.length) { wakeFail(el, '没有找到本会话未删除的冷备'); WAKE_BUSY = false; return; }
          var sid = (USAGE && USAGE.sessionId) || '';
          var pick = null;
          if (sid) { for (var i = recs.length - 1; i >= 0; i--) { if (recs[i].sessionId === sid) { pick = recs[i]; break; } } }
          else pick = recs[recs.length - 1];
          if (!pick) { wakeFail(el, '本会话没有未删除的冷备'); WAKE_BUSY = false; return; }
          var r = insert(el, String(pick.pending || ''), true);
          mark('DSHRESTART_COLD_WAKE ' + (r.ok ? 'ok' : 'insert-fail') + ' id=' + pick.id + ' len=' + String(pick.pending || '').length + ' verified=' + r.verified + ' ' + nowIso());
          WAKE_BUSY = false;
        }).catch(function (e) { WAKE_BUSY = false; mark('DSHRESTART_COLD_WAKE fail ' + (e && e.message ? e.message : e) + ' ' + nowIso()); });
      } catch (e) { WAKE_BUSY = false; }
    }
    // 冷备没读到就把结论写回输入框：让模型知道「确实没有」，别去翻别处；不触发自动发送。
    function wakeFail(el, why) {
      var note = '（冷备唤醒：' + why + '）';
      try {
        el.focus();
        el.innerText = note;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      } catch (e) {}
      mark('DSHRESTART_COLD_WAKE empty ' + why + ' ' + nowIso());
    }
    // 0.10.1：防循环改成「每小时最多 N 次 + 同内容至少间隔 M 小时」，五个预设按钮。
    var GUARD_PRESETS = {
      loose: { label: '宽松', maxPerHour: 12, dupHours: 6 },
      standard: { label: '标准', maxPerHour: 6, dupHours: 12 },
      strict: { label: '严格', maxPerHour: 3, dupHours: 24 },
      none: { label: '不限制', maxPerHour: 0, dupHours: 0 },
      custom: { label: '自定义', maxPerHour: -1, dupHours: -1 },
    };
    function guardValues(state) {
      var s = state || {};
      var max = Number(s.guardMaxPerHour);
      if (!(max >= 0)) max = 12;
      var dup = Number(s.guardSameContentHours);
      if (!(dup >= 0)) dup = 6;
      return { max: max, dup: dup };
    }
    function loopGuard(text, state) {
      // 总开销闸（0.5.0）：用「自动提交次数 x 每轮估算」近似累计花费，超过上限就停。
      try {
        var hour = new Date().getHours();
        var wd = new Date().getDay();
        var workday = wd >= 1 && wd <= 5;
        if (state && state.autoSubmitValleyOnly === 'on' && workday) {
          var noonOk = state.noonValley === 'on';
          var nightOk = state.nightValley === 'on';
          var inNoon = hour >= 12 && hour < 14;
          var inPeak = (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
          var inNight = hour >= 18 || hour < 9;
          if (inPeak) return 'VALLEY_STOP 现在是峰时（工作日 09:00-12:00、14:00-18:00），仅谷时自动发送已开启';
          if (inNoon && !noonOk) return 'VALLEY_STOP 中午谷时已关闭（12:00-14:00 不自动发送）';
          if (inNight && !nightOk) return 'VALLEY_STOP 夜间谷时已关闭（18:00-09:00 不自动发送）';
        }
  var bal = Number(state && state.balanceYuan) || 0;
  var low = Number(state && state.lowBalanceStopYuan) || 0;
  if (bal > 0 && low > 0 && bal <= low) {
    return 'LOW_BALANCE_STOP 余额 ' + bal + ' 元 ≤ 阈值 ' + low + ' 元';
  }
  var budget = Number(state && state.budgetYuan) || 0;
        // 0.10.0：预算闸改成按会话（窗口 = 用户最后一次亲手输入之后），数据来自 /dsh-restart/budget。
        if (budget > 0) {
          var b = BUDGET;
          var spent = b && b.ok ? (Number(b.spentYuan) || 0) : 0;
          if (spent >= budget) {
            return 'BUDGET_STOP 本会话已用 ' + spent.toFixed(2) + ' 元（窗口内 ' + ((b && b.rounds) || 0) + ' 轮）达上限 ' + budget + ' 元';
          }
        }
      } catch (e) {}
      var arr = submitLog();
      var now = Date.now();
      var gv = guardValues(state);
      if (gv.max > 0) {
        var recent = arr.filter(function (x) { return x && now - x.t < 60 * 60 * 1000; });
        if (recent.length >= gv.max) return 'GUARD_STOP 最近 60 分钟内已自动提交 ' + recent.length + ' 次（上限 ' + gv.max + ' 次/小时）';
      }
      if (gv.dup > 0) {
        var head = text.slice(0, 40);
        var dup = arr.filter(function (x) { return x && x.head === head && now - x.t < gv.dup * 60 * 60 * 1000; });
        if (dup.length > 0) return 'GUARD_STOP 最近 ' + gv.dup + ' 小时内提交过同样内容';
      }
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
      var why = loopGuard(text, state);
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
        STATE = state;
        loadUsage().then(function () { return loadBudget(); });
        loadBudget();
        markBoot("DSHRESTART_CLIENT_BOOT " + VERSION + " state autoSubmit=" + state.autoSubmit + " restoreDraft=" + state.restoreDraft + " " + nowIso());
        if (state.restoreDraft === 'off') { mark('DSHRESTART_RESTORE_SKIP off ' + nowIso()); return; }
        if (state.restartArmed) { mark('DSHRESTART_RESTORE_SKIP armed ' + nowIso()); return; }
        if (!state.hasPending) { mark('DSHRESTART_RESTORE_SKIP no-pending ' + nowIso()); return; }
        var text = String(state.pending || '').replace(/\s+$/, '');
        if (!text) { mark('DSHRESTART_RESTORE_SKIP empty ' + nowIso()); return; }
        return waitComposer(20000).then(function (el) {
          if (!el) { mark('DSHRESTART_RESTORE_FAIL no-composer ' + nowIso()); return; }
          var cur = (el.innerText || '').trim();
          if (state.restoreDraft === 'default') { text = String(state.restoreDefaultText || '已重启'); }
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

    // ── 设置面板（0.5.0）：照 dsh-bili-scroll 的 settings.section 写法 ──
    var React = null;
    try { React = require('react'); } catch (e) { React = null; }
    var PANEL_CSS = [
      '[data-dr-panel]{font-size:13px;line-height:1.9;}',
      '[data-dr-row]{display:flex;align-items:center;gap:10px;margin:6px 0;}',
      '[data-dr-label]{width:150px;opacity:.85;}',
      '[data-dr-hint]{opacity:.5;font-size:11px;white-space:pre-line;}',
      '[data-dr-unit-wrap]{display:inline-flex;align-items:center;gap:6px;}',
      '[data-dr-unit]{opacity:.55;font-size:12px;}',
      '[data-dr-panel] input[type=number],[data-dr-panel] input[type=text]{width:120px;padding:2px 6px;}',
      '[data-dr-btn]{padding:3px 12px;border-radius:6px;border:1px solid rgba(127,127,127,.5);background:transparent;color:inherit;cursor:pointer;}',
      '[data-dr-btn][disabled]{opacity:.5;cursor:default;}',
      '[data-dr-btn][data-dr-on="1"]{background:rgba(120,160,255,.28);border-color:rgba(120,160,255,.85);font-weight:600;}',
      '[data-dr-msg]{margin-top:8px;font-size:12px;opacity:.8;}',
      '[data-dr-ver]{font-family:ui-monospace,monospace;opacity:.9;}',
    ].join('');

    function fetchJSON(url, opt) {
      return fetch(url, Object.assign({ cache: 'no-store', credentials: 'same-origin' }, opt || {})).then(function (r) {
        return r.text().then(function (t) {
          var d;
          try { d = JSON.parse(t); } catch (e) { d = { error: 'HTTP ' + r.status + ' ' + t.slice(0, 120) }; }
          if (!r.ok) throw new Error((d && d.error) || ('HTTP ' + r.status));
          return d;
        });
      });
    }    var h = null;

    function DRPanel() {
      var s1 = React.useState(null), cfg = s1[0], setCfg = s1[1];
      var s2 = React.useState(''), msg = s2[0], setMsg = s2[1];
      var s3 = React.useState(false), busy = s3[0], setBusy = s3[1];
      var s4 = React.useState(VERSION), ver = s4[0], setVer = s4[1];
      // 0.9.8：会话日志里最近几轮的真实 token 用量（/dsh-restart/usage）
      var s5 = React.useState(null), usage = s5[0], setUsage = s5[1];
      // 0.10.3：重新估计结果（跨会话，从接续文件里的 token 用量重算）
      var s6 = React.useState(null), re = s6[0], setRe = s6[1];
      React.useEffect(function () { load(); }, []);
      function load() {
        fetchJSON('/dsh-restart/config').then(function (d) {
          setCfg(d.config);
          if (d.version) setVer(d.version);
          setMsg(d.configExists ? '' : '还没有配置文件，保存后生成');
          loadStar();
          loadUsage().then(function (u) {
            if (!u || !u.ok) return;
            setUsage(u);
            // 0.10.6：每 10 轮自动重算一次，且只在勾选「自动发送」时计数
            if (!d.config || d.config.autoSubmit !== 'on') return;
            var n = u.avg ? Number(u.avg.rounds) || 0 : 0;
            if (!AUTO_RE_LAST) { AUTO_RE_LAST = n; return; }
            if (n - AUTO_RE_LAST >= 10) { AUTO_RE_LAST = n; setTimeout(function () { reestimate(); }, 300); }
          });
        }).catch(function (e) { setMsg('读取失败：' + (e && e.message ? e.message : e)); });
      }
      // 0.9.7：「重新读取」改成问脚本版要它实际读到的设置。
      // 脚本有自己的一套默认值和老字段迁移，和面板不一定一致；只更新脚本用到的这几项，
      // 插件专用的项（回填强度、自动发送、额度）不动，免得一次重读把没保存的编辑抹掉。
      var SCRIPT_KEYS = ['preDelaySec', 'relaunchDelaySec', 'gracefulWaitSec', 'pendingTtlMinutes', 'coldKeepDays', 'pendingPath'];
      function readScript(file) {
        setBusy(true);
        setMsg('正在问脚本版要设置' + (file ? '（' + file + '）' : '') + '…');
        fetchJSON('/dsh-restart/script-config' + (file ? '?file=' + encodeURIComponent(file) : '')).then(function (d) {
          setBusy(false);
          if (!d || !d.ok) { setMsg('读脚本版设置失败：' + ((d && d.why) || '未知原因') + '。可以先点「生成」再试。'); return; }
          var n = Object.assign({}, cfg);
          var changed = [];
          SCRIPT_KEYS.forEach(function (k) {
            if (d.config && Object.prototype.hasOwnProperty.call(d.config, k)) {
              if (cfg[k] !== d.config[k]) changed.push(k);
              n[k] = d.config[k];
            }
          });
          setCfg(n);
          setMsg('已按脚本版' + (d.file ? '（' + d.file + '）' : '') + '重读（只改脚本用到的 ' + SCRIPT_KEYS.length + ' 项，插件专用项没动）。'
            + (changed.length ? '有变化：' + changed.join('、') : '和面板一致。')
            + (d.configExists ? '' : ' 脚本版也没读到配置文件，用的是内置默认值。'));
        }).catch(function (e) { setBusy(false); setMsg('读脚本版设置失败：' + (e && e.message ? e.message : e)); });
      }
      function checkUpdate() {
        setBusy(true);
        setMsg('正在读 GitHub 最新版本…');
        fetchJSON('/dsh-restart/check-update').then(function (d) {
          setBusy(false);
          if (!d || !d.ok) { setMsg('检查更新失败：' + ((d && d.why) || '未知原因') + '（GitHub 连不上时属正常）'); return; }
          if (d.hasUpdate) {
            setMsg('有新版 v' + d.latest + '（当前 v' + d.current + '）。下载地址：' + d.url + ' —— 下载 zip 后按 README 的安装步骤替换即可。');
          } else if (d.behind) {
            setMsg('本机 v' + d.current + ' 比 GitHub 最新发布 v' + d.latest + ' 新（这些改动还没发 release）。');
          } else {
            setMsg('已是最新（当前 v' + d.current + '，GitHub 最新 v' + d.latest + '）。');
          }
        }).catch(function (e) { setBusy(false); setMsg('检查更新失败：' + (e && e.message ? e.message : e)); });
      }
      function usageText() {
        var u = usage;
        if (!u || !u.avg || !u.avg.rounds) return '还没读到（点「读取」或稍后刷新）';
        return usageModeLabel() + '：输入 ' + u.avg.input
          + ' / 缓存读 ' + u.avg.cacheRead + ' / 输出 ' + u.avg.output + ' token';
      }
      function usageModeLabel() {
        return '近 ' + (Number(cfg && cfg.usageRounds) || 5) + ' 轮平均';
      }
      function reBlock(d) {
        if (!d) return null;
        if (!d.ok) return h('div', { 'data-dr-msg': '' }, '重新估计失败：' + (d.why || '未知原因'));
        var rows = (d.rows || []).slice(-20).map(function (r) {
          var t = new Date(r.at);
          var hh = ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2);
          var dd = (t.getMonth() + 1) + '-' + t.getDate();
          return h('div', { 'data-dr-ver': '', style: { fontSize: '12px', lineHeight: '1.7' } },
            dd + ' ' + hh + '  ' + (r.model || '?') + '  ' + (r.peak ? '峰' : '谷') + '  '
            + '输入 ' + r.input + ' / 缓存读 ' + r.cacheRead + ' / 输出 ' + r.output + ' → ' + r.yuan.toFixed(4) + ' 元');
        });
        return h('div', { 'data-dr-row': '', style: { display: 'block', padding: '6px 0' } }, [
          h('div', { 'data-dr-ver': '' }, '重新估计：抓到 ' + d.count + ' 轮（跳过没记 token 的 ' + (d.skipped || 0) + ' 条），合计 '
            + d.totalYuan.toFixed(3) + ' 元，平均 ' + d.avgYuan.toFixed(4) + ' 元/轮'),
          rows.length ? h('div', { style: { maxHeight: '150px', overflow: 'auto', marginTop: '4px' } }, rows) : null,
          h('div', { 'data-dr-ver': '', style: { fontSize: '12px', opacity: 0.75 } }, d.note || ''),
        ]);
      }
      function reestimate() {
        setBusy(true);
        setMsg('正在按时间抓跨会话的接续记录…');
        fetchJSON('/dsh-restart/reestimate').then(function (d) {
          setBusy(false);
          setRe(d);
          setMsg(d && d.ok ? '' : ('重新估计失败：' + ((d && d.why) || '未知原因')));
        }).catch(function (e) { setBusy(false); setMsg('重新估计失败：' + (e && e.message ? e.message : e)); });
      }
      function patch(k, v) { var n = Object.assign({}, cfg); n[k] = v; setCfg(n); }
    // 一次改多个键，避免连续 patch 互相覆盖（0.10.2）
    function patchMany(obj) { setCfg(Object.assign({}, cfg, obj)); }
      function resetDefaults() {
    if (!window.confirm('恢复所有设置为默认值？')) return;
    setBusy(true);
    fetchJSON('/dsh-restart/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reset: true }) })
      .then(function (d) { setCfg(d.config); setBusy(false); setMsg('已恢复默认值并保存。'); })
      .catch(function (e) { setBusy(false); setMsg('恢复失败：' + (e && e.message ? e.message : e)); });
  }
  function openDir() {
        fetchJSON('/dsh-restart/open-pending-dir', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          .then(function (d) { setMsg('已打开 ' + d.dir); })
          .catch(function (e) { setMsg('打开失败：' + (e && e.message ? e.message : e)); });
      }
      function genScript() {
        setBusy(true);
        fetchJSON('/dsh-restart/gen-script', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          .then(function (d) {
            setBusy(false);
            var n = (d.files && d.files.length) || 0;
            setMsg('脚本版已写到 ' + d.dir + '（' + n + ' 个文件）。不需要 DSH 也能用：在那个目录跑 restart-dsh.ps1 -List / -Read / -Reason "..."，配置和接续与插件版共用。');
          })
          .catch(function (e) { setBusy(false); setMsg('生成脚本版失败：' + (e && e.message ? e.message : e)); });
      }
      // 0.10.8：覆盖 = 用当前设置重写所选脚本；读取 = 读所选脚本的设置并应用到当前。
      function pickScript(mode) {
        setBusy(true);
        fetchJSON('/dsh-restart/scripts')
          .then(function (d) {
            setBusy(false);
            var files = (d && d.files) || [];
            if (!files.length) { setMsg('scripts 目录里还没有脚本，先点「生成」。'); return; }
            setMsg(mode === 'read' ? ('选一个脚本，读它的设置并应用到当前：' + files.join('、')) : ('选一个脚本，用当前设置覆盖它：' + files.join('、')));
            scriptPicker(files, mode);
          })
          .catch(function (e) { setBusy(false); setMsg('列脚本失败：' + (e && e.message ? e.message : e)); });
      }
      function scriptPicker(files, mode) {
        var existing = document.querySelector('[data-dr-picker]');
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        var box = h('div', { 'data-dr-picker': '' }, files.map(function (name) {
          return h('button', {
            'data-dr-btn': '', style: { marginRight: '6px', marginTop: '4px', whiteSpace: 'nowrap' },
            onClick: function () { if (mode === 'read') { removePicker(); readScript(name); } else { updateScript(name); } },
          }, name);
        }));
        if (panel) panel.appendChild(box);
      }
      function removePicker() {
        var picker = document.querySelector('[data-dr-picker]');
        if (picker && picker.parentNode) picker.parentNode.removeChild(picker);
      }
      function updateScript(name) {
        setBusy(true);
        fetchJSON('/dsh-restart/gen-script', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ file: name }) })
          .then(function (d) {
            setBusy(false);
            var picker = document.querySelector('[data-dr-picker]');
            if (picker && picker.parentNode) picker.parentNode.removeChild(picker);
            if (!d || !d.ok) { setMsg('更新失败：' + ((d && d.why) || '未知原因')); return; }
            setMsg('已用当前版本重写 ' + name + '。');
          })
          .catch(function (e) { setBusy(false); setMsg('更新失败：' + (e && e.message ? e.message : e)); });
      }
      function save() {
        setBusy(true);
        fetchJSON('/dsh-restart/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cfg) })
          .then(function (d) { setCfg(d.config); setBusy(false); setMsg('已写入 ' + d.path + '；前摇/后摇/体面等待在下次 restart_dsh 时读取，回填与自动发送下一轮生效。'); })
          .catch(function (e) { setBusy(false); setMsg('保存失败：' + (e && e.message ? e.message : e)); });
      }
      function row(label, node, hint) {
        return h('div', { 'data-dr-row': '' }, h('span', { 'data-dr-label': '' }, label), node, hint ? h('span', { 'data-dr-hint': '' }, hint) : null);
      }
      // 0.10.2：数字也用文本框（不要上下箭头），光标进来就能直接改。
      function num(k, step) { return h('input', { 'data-dr-in': '', type: 'text', inputmode: step && step !== 1 ? 'decimal' : 'numeric', value: cfg[k], onChange: function (e) { patch(k, Number(e.target.value) || 0); } }); }
    function unit(node, u) { return h('span', { 'data-dr-unit-wrap': '' }, [node, h('span', { 'data-dr-unit': '' }, u)]); }
      function timeInput(k) {
      return h('input', { 'data-dr-in': '', type: 'text', value: cfg[k] || '', placeholder: 'HH:MM', onChange: function (e) { patch(k, e.target.value); } });
    }
    function guardButtons(state, disabled) {
      var cur = String((state && state.guardLevel) || 'loose');
      var nodes = [h('span', { 'data-dr-unit': '', style: { marginRight: '6px' } }, '档位')];
      Object.keys(GUARD_PRESETS).forEach(function (k) {
        var pv = GUARD_PRESETS[k];
        nodes.push(h('button', {
          'data-dr-btn': '', 'data-dr-guard': k, disabled: !!disabled,
          style: { marginRight: '4px', fontWeight: cur === k ? 'bold' : 'normal', opacity: (cur === k ? 1 : 0.65) * (disabled ? 0.6 : 1) },
          onClick: function () {
            // patch() 每次都是从同一个旧 cfg 合并，连着调会把前一次覆盖掉——必须一次改三个。
            var next = { guardLevel: k };
            if (pv.maxPerHour >= 0) next.guardMaxPerHour = pv.maxPerHour;
            if (pv.dupHours >= 0) next.guardSameContentHours = pv.dupHours;
            patchMany(next);
          },
        }, pv.label));
      });
      return nodes;
    }
    function sel(k, opts) {
        return h('select', { value: cfg[k], onChange: function (e) { patch(k, e.target.value); } },
          opts.map(function (o) { return h('option', { key: o[0], value: o[0] }, o[1]); }));
      }
      function _unusedReadBalance() {
        fetch('/dsh-restart/balance', { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!j || !j.ok) { window.alert('读余额失败：' + ((j && j.why) || '未知原因')); return; }
            patch('balanceYuan', Number(j.balance) || 0);
            window.alert('读到余额 ' + j.balance + ' ' + (j.currency || 'CNY') + '（来源 ' + (j.via || '') + '），确认无误后点保存。');
          })
          .catch(function (e) { window.alert('读余额失败：' + (e && e.message ? e.message : e)); });
      }
      if (!cfg) return h('div', { 'data-dr-panel': '' }, h('div', { 'data-dr-msg': '' }, msg || '读取中…'));
      // 0.10.2：没勾「自动发送」时，下面这些发送相关的项都不让改（避免改了也不生效）。
      var gateOff = cfg.autoSubmit !== 'on';
      return h('div', { 'data-dr-panel': '' },
        row('前摇', unit(num('preDelaySec'), '秒'), '回复发完到开始关窗口'),
        row('后摇', unit(num('relaunchDelaySec'), '秒'), '关完到重新拉起'),
        row('体面等待', unit(num('gracefulWaitSec'), '秒'), '等窗口自己退出，超时才强杀'),
        row('热备时长', unit(num('pendingTtlMinutes', 5), '分钟'), '主动读接续，超时转冷备'),
        row('冷备保留', unit(num('coldKeepDays'), '天'), '不主动读接续，每日首次运行删除超时接续'),
        row('冷备唤醒词', h('input', { 'data-dr-in': '', type: 'text', value: cfg.coldWakePhrases || '', placeholder: '读取接续文件', onChange: function (e) { patch('coldWakePhrases', e.target.value); } }), '输入后读取当前会话未删冷备；多个用逗号隔开'),
        row('接续文件回填强度', sel('restoreDraft', [['off', '不回填'], ['default', '固定文本回填'], ['light', '轻量回填'], ['full', '全量回填']]), '不回填也会读取热备接续文件'),
        row('固定回填文本', h('input', { 'data-dr-in': '', type: 'text', value: cfg.restoreDefaultText || '', disabled: cfg.restoreDraft !== 'default', onChange: function (e) { patch('restoreDefaultText', e.target.value); } }), '选「固定文本回填」时可改'),
        row('自动发送', h('input', { type: 'checkbox', checked: cfg.autoSubmit === 'on', onChange: function (e) { patch('autoSubmit', e.target.checked ? 'on' : 'off'); } }), '回填后自动敲回车'),
        row('仅谷时自动发送', h('input', { type: 'checkbox', checked: cfg.autoSubmitValleyOnly === 'on', disabled: gateOff, onChange: function (e) { patch('autoSubmitValleyOnly', e.target.checked ? 'on' : 'off'); } }), '峰时 = 工作日 09-12 与 14-18；周末整天算谷时'),
        (gateOff || cfg.autoSubmitValleyOnly !== 'on') ? null : h('div', { 'data-dr-sub': '' }, [
          row('　中午谷时 12:00-14:00', h('input', { type: 'checkbox', checked: cfg.noonValley === 'on', onChange: function (e) { patch('noonValley', e.target.checked ? 'on' : 'off'); } }), '工作日中午也算谷时'),
          row('　夜间谷时 18:00-09:00', h('input', { type: 'checkbox', checked: cfg.nightValley === 'on', onChange: function (e) { patch('nightValley', e.target.checked ? 'on' : 'off'); } }), '晚上与夜里算谷时'),
        ]),
        row('每小时最多发送', unit(h('input', { 'data-dr-in': '', type: 'text', inputmode: 'numeric', value: cfg.guardMaxPerHour, placeholder: '0 = 不限制', disabled: gateOff, onChange: function (e) { patch('guardMaxPerHour', Number(e.target.value) || 0); } }), '次'), '自动发送次数上限'),
        row('发送同内容至少间隔', unit(h('input', { 'data-dr-in': '', type: 'text', inputmode: 'numeric', value: cfg.guardSameContentHours, placeholder: '0 = 不限制', disabled: gateOff, onChange: function (e) { patch('guardSameContentHours', Number(e.target.value) || 0); } }), '小时'), '同样的内容隔多久才允许再发'),
        h('div', { 'data-dr-row': '' }, guardButtons(cfg, gateOff)),
        row('低余额停止自动发送', unit(h('input', { 'data-dr-in': '', type: 'text', inputmode: 'decimal', value: cfg.lowBalanceStopYuan, placeholder: '0 = 不限制', disabled: gateOff, onChange: function (e) { patch('lowBalanceStopYuan', Number(e.target.value) || 0); } }), '元'), '余额未知时不参与判断'),
        row('自动发送限额', unit(h('input', { 'data-dr-in': '', type: 'text', inputmode: 'decimal', value: cfg.budgetYuan, placeholder: '0 = 不限制', disabled: gateOff, onChange: function (e) { patch('budgetYuan', Number(e.target.value) || 0); } }), '元'), '按会话累计，每次非回填输入后重置'),
        h('div', { 'data-dr-row': '' }, (function () {
          // 高亮直接写在样式上，不依赖注入的 CSS 有没有赶上（0.10.7 修「两个按钮都不亮」）
          var on = { background: 'rgba(120,160,255,.28)', borderColor: 'rgba(120,160,255,.85)', fontWeight: '600' };
          var off = { background: 'transparent', fontWeight: '400' };
          var isManual = cfg.pricingMode === 'manual';
          return [
            h('button', { 'data-dr-btn': '', 'data-dr-on': isManual ? '0' : '1', style: isManual ? off : on, onClick: function () { patch('pricingMode', 'auto'); } }, 'DeepSeek（自动取价）'),
            h('button', { 'data-dr-btn': '', 'data-dr-on': isManual ? '1' : '0', style: isManual ? on : off, onClick: function () { patch('pricingMode', 'manual'); } }, '非 DeepSeek（自己填价）'),
          ];
        })()),
        cfg.pricingMode === 'manual' ? h('div', { 'data-dr-sub': '' }, [
          row('　输入单价', unit(num('peakInputPerM'), '元/百万'), '缓存未命中'),
          row('　缓存读单价', unit(num('peakCacheReadPerM'), '元/百万'), '缓存命中'),
          row('　输出单价', unit(num('peakOutputPerM'), '元/百万'), ''),
          row('　低价时段', h('input', { type: 'checkbox', checked: cfg.offPeakEnabled === 'on', onChange: function (e) { patch('offPeakEnabled', e.target.checked ? 'on' : 'off'); } }), '不是所有模型都有峰谷；开了才自选时段，填下面三个谷时价'),
          cfg.offPeakEnabled === 'on' ? h('div', { 'data-dr-sub2': '' }, [
            row('　谷时开始', timeInput('offPeakStart'), 'HH:MM'),
            row('　谷时结束', timeInput('offPeakEnd'), 'HH:MM；跨零点写 22:00 → 08:00'),
            row('　谷时输入', unit(num('offPeakInputPerM'), '元/百万'), '缓存未命中'),
            row('　谷时缓存读', unit(num('offPeakCacheReadPerM'), '元/百万'), '缓存命中'),
            row('　谷时输出', unit(num('offPeakOutputPerM'), '元/百万'), ''),
          ]) : null,
        ]) : null,
        row('单轮 token 开销预估', h('span', { 'data-dr-ver': '' }, usageText()), null),
        row('用量估算取', h('span', { style: { display: 'inline-flex', gap: '8px', alignItems: 'center' } }, [
          unit(num('usageRounds'), '轮'),
          h('button', { 'data-dr-btn': '', style: { whiteSpace: 'nowrap', flexShrink: 0 }, onClick: reestimate, disabled: busy }, busy ? '估算中…' : '重新估计'),
        ]), '每 10 轮自动重算一次（只在勾选自动发送时计数）'),
        re ? reBlock(re) : null,
        row('接续存放路径', h('input', { 'data-dr-in': '', type: 'text', value: cfg.pendingPath || '', placeholder: '留空 = 默认位置', onChange: function (e) { patch('pendingPath', e.target.value); } }), '默认 D:\\.dsh\\restart-dsh\\pending；\n按会话分文件，热备在 hot\\、冷备在 cold\\'),
        row('脚本版', h('span', { style: { display: 'inline-flex', gap: '8px', alignItems: 'center' } }, [
          h('button', { 'data-dr-btn': '', style: { whiteSpace: 'nowrap' }, onClick: genScript, disabled: busy }, busy ? '生成中…' : '生成'),
          h('button', { 'data-dr-btn': '', style: { whiteSpace: 'nowrap' }, onClick: function () { pickScript('overwrite'); }, disabled: busy }, busy ? '…' : '覆盖'),
          h('button', { 'data-dr-btn': '', style: { whiteSpace: 'nowrap' }, onClick: function () { pickScript('read'); }, disabled: busy }, busy ? '…' : '读取'),
        ]), '生成：按当前设置生成一个脚本到 restart-dsh\\scripts\\；\n覆盖：用当前设置覆盖所选脚本的内容；\n读取：从 scripts 读取一个脚本的设置，并应用到当前。'),
        row('版本', h('span', { 'data-dr-verline': '' }, [
          h('span', { 'data-dr-ver': '' }, 'v' + ver),
          h('button', { 'data-dr-btn': '', onClick: checkUpdate, disabled: busy, style: { marginLeft: '10px' } }, busy ? '检查中…' : '检查更新'),
        ]), '读 GitHub 最新 release 和本机版本比；只查不下载'),
        h('div', { 'data-dr-row': '' },
          h('button', { 'data-dr-btn': '', onClick: save, disabled: busy }, busy ? '保存中…' : '保存'),
          h('button', { 'data-dr-btn': '', onClick: openDir }, '打开接续文件夹'),
          h('button', { 'data-dr-btn': '', onClick: resetDefaults }, '恢复默认'),
          h('button', { 'data-dr-btn': '', onClick: openDir, title: '打开 D:\\.dsh\\restart-dsh（配置、接续、脚本都在这里）' }, '文件目录'),
          h('a', { 'data-dr-star': '', href: 'https://github.com/artknghts/dsh-restart', target: '_blank', rel: 'noreferrer', title: '去 GitHub 点星', style: { fontSize: '12px', opacity: 0.8 } }, '☆ 去 GitHub 点星')),
        msg ? h('div', { 'data-dr-msg': '' }, msg) : null);
    }

    function registerPanel(ctx) {
      if (!React) { log('没有 react，跳过设置面板'); return; }
      h = React.createElement;
      var slots = (ctx && typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || (ctx && ctx.slots);
      if (!slots) { log('没有 slots，跳过设置面板'); return; }
      var style = document.createElement('style');
      style.setAttribute('data-plugin-css', 'dsh-restart');
      style.textContent = PANEL_CSS;
      document.head.appendChild(style);
      slots.inject('settings.section', function () {
        try {
          slots.register({ name: 'settings.section', id: 'dsh-restart', order: 31, label: '自动重启' }, function () { return h(DRPanel); });
          log('设置面板已注册');
        } catch (e) { log('设置面板注册失败：' + (e && e.message ? e.message : e)); }
      });
    }
    exports.name = 'dsh-restart';
    exports.inject = [];
    exports.apply = function apply(ctx) {
      markBoot("DSHRESTART_CLIENT_BOOT " + VERSION + " " + nowIso());
      log('apply() 被调用');
      try { registerPanel(ctx); } catch (e) { log('设置面板异常：' + (e && e.message ? e.message : e)); }
      setTimeout(function () { run(0); }, 1200);
      setInterval(checkColdWake, 2000);
    };

    return module.exports;
  },
});
