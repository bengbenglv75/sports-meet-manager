/* ============================================================
 * cloudsync.js — 编排页「云端同步层」
 *
 * 目标：让编排页的数据以云端为唯一来源，彻底免去「导出 JSON →
 * 上传导入」的手工搬运。界面、按钮、业务逻辑（ui.js）完全不动。
 *
 * 工作原理：
 *  1. 打开页面先登录管理员（手机号 + 验证码，首次填激活码）。
 *  2. 从 sm_meets.data 拉取本届编排底稿，灌入本地 Store（瞬时）。
 *  3. 数据就绪后再加载 ui.js —— 它启动时读到的就是云端最新数据。
 *  4. 之后任何 setXXX 触发 Store.emit()，防抖 900ms 写回云端。
 *  5. 断网时把待写快照留在本机，联网后自动补传。
 *
 * 同步字段与云管理平台「导入本地数据」完全一致：
 *   meet / teams / athletes / session / heats / records / timing / penalties
 * 成绩（scores）不写回本层——成绩由裁判页 judge.html 实时写 sm_scores 表。
 * 但编排页会以「只读」方式定时从 sm_scores 拉成绩灌入本地 Store，供
 * 现场录分 / 实时积分 / 名次统计 / 纪录查询页查看；写入走静默路径
 * （直接 localStorage，不 emit），绝不触发编排数据写回，形成单向流：
 *   裁判页 → sm_scores → 编排页（只读） / 公众页（只读）。
 * 成绩确认：编排页「成绩确认」按已同步成绩调用晋级引擎，把录取名单写回
 * sm_meets.data.heats（裁判端轮询可见），并在 meet.publishedScoreKeys 盖章；
 * 公众页只展示已盖章的成绩，确认前不公开。
 * ============================================================ */
(function () {
  'use strict';

  // ===== 云服务客户端（与 cloud.js / judge.js 同一套配置）=====
  var cloud = WorkBuddyCloud.createWorkBuddyCloud({
    endpoint: 'https://yz-sports-meet.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: (window.WorkbuddyCloudConfig && window.WorkbuddyCloudConfig.publishableKey) || ''
  });

  var S = window.Store;
  var D = window.Domain;
  var ME = null;            // { role, name, phone }
  var MEET_KEY = null;      // 当前 active 届次
  var PUSH_QUEUE = 'smm_cloud_push_queue'; // 断网待写快照
  var pushTimer = null;
  var pushing = false;
  var pendingPush = false;
  var uiLoaded = false;

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '<', '>': '>', '"': '"', "'": '&#39;' }[c]; }); }
  function unwrap(r) { if (r && r.error) throw r.error; return r ? r.data : null; }

  function toast(m) {
    var t = $('csToast');
    if (!t) return;
    t.textContent = m; t.classList.add('show');
    clearTimeout(t._tm); t._tm = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }
  function setBadge(state, text) {
    var b = $('cloudSyncBadge'); if (!b) return;
    b.className = 'cs-badge ' + state;
    b.textContent = text;
  }

  // ===== 遮罩与状态样式（沿用云端管理平台的设计语言）=====
  function injectStyle() {
    var css = '' +
      '.hide{display:none !important}' +
      '#csMask{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:20px;background:linear-gradient(135deg,#0f172a 0%,#1e3a8a 55%,#2563eb 100%)}' +
      '#csMask.hide{display:none}' +
      '.cs-card{width:100%;max-width:420px;background:#fff;border-radius:18px;box-shadow:0 24px 70px rgba(0,0,0,.32);padding:32px 30px 26px}' +
      '.cs-brand{text-align:center;margin-bottom:20px}' +
      '.cs-logo{width:54px;height:54px;margin:0 auto 12px;border-radius:16px;background:linear-gradient(135deg,#2563eb,#1e40af);color:#fff;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:800;box-shadow:0 8px 20px rgba(37,99,235,.35)}' +
      '.cs-brand h1{font-size:20px;margin:0 0 6px}.cs-brand p{margin:0;font-size:13px;color:#64748b}' +
      '.cs-field{margin-bottom:13px}.cs-field label{display:block;font-size:13px;font-weight:600;margin-bottom:6px}' +
      '.cs-field input{width:100%;padding:12px 13px;border:1px solid #cbd5e1;border-radius:10px;font-size:15px;outline:none}' +
      '.cs-field input:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.12)}' +
      '.cs-row{display:flex;gap:8px}.cs-row input{flex:1}' +
      '.cs-row button{white-space:nowrap;padding:0 14px;border:1px solid #2563eb;background:#eff6ff;color:#1d4ed8;border-radius:10px;font-size:13px;font-weight:600;cursor:pointer}' +
      '.cs-row button:disabled{opacity:.55;cursor:default}' +
      '.cs-main{width:100%;padding:13px;border:0;border-radius:11px;background:linear-gradient(135deg,#2563eb,#1e40af);color:#fff;font-size:16px;font-weight:700;cursor:pointer;box-shadow:0 6px 16px rgba(37,99,235,.28)}' +
      '.cs-main:disabled{opacity:.6;cursor:default}' +
      '.cs-ghost{width:100%;padding:10px;margin-top:9px;border:1px solid #cbd5e1;background:#fff;border-radius:10px;color:#475569;font-size:13px;cursor:pointer}' +
      '.cs-err{min-height:18px;margin:8px 0 0;color:#dc2626;font-size:13px}' +
      '.cs-tip{margin:13px 0 0;padding:10px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;font-size:12px;line-height:1.7;color:#64748b}' +
      '.cs-loading{text-align:center;padding:10px 0;color:#475569;font-size:14px}' +
      '#csToast{position:fixed;left:50%;bottom:36px;transform:translateX(-50%);z-index:11000;background:#0f172a;color:#fff;padding:11px 20px;border-radius:10px;font-size:14px;box-shadow:0 10px 30px rgba(0,0,0,.25);opacity:0;transition:opacity .2s;pointer-events:none}' +
      '#csToast.show{opacity:1}' +
      '.cs-badge{font-size:11px;font-weight:600;padding:3px 10px;border-radius:999px;white-space:nowrap}' +
      '.cs-badge.syncing{background:#eff6ff;color:#1d4ed8}' +
      '.cs-badge.synced{background:#dcfce7;color:#166534}' +
      '.cs-badge.dirty{background:#fef3c7;color:#92400e}' +
      '.cs-badge.offline{background:#fee2e2;color:#991b1b}' +
      '.cs-badge.score{background:#f3e8ff;color:#7e22ce;cursor:default}' +
      '.cs-score-wrap{display:inline-flex;align-items:center;gap:6px}' +
      '.cs-score-btn{border:1px solid #d8b4fe;background:#faf5ff;color:#7e22ce;border-radius:999px;padding:3px 10px;font-size:11px;font-weight:600;cursor:pointer}' +
      '.cs-score-btn:disabled{opacity:.5;cursor:default}' +
      '.cs-qual-btn{border:1px solid #86efac;background:#f0fdf4;color:#166534;border-radius:999px;padding:3px 11px;font-size:11px;font-weight:700;cursor:pointer}' +
      '.cs-qual-btn:disabled{opacity:.5;cursor:default}' +
      '.cs-modal-mask{position:fixed;inset:0;z-index:12000;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:20px}' +
      '.cs-modal{width:100%;max-width:560px;max-height:80vh;overflow:auto;background:#fff;border-radius:16px;box-shadow:0 24px 70px rgba(0,0,0,.3);padding:22px}' +
      '.cs-modal h3{margin:0 0 8px;font-size:17px}' +
      '.cs-modal p{font-size:13px;color:#475569;line-height:1.7;margin:0 0 12px}' +
      '.cs-qual-list{border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;margin-bottom:14px}' +
      '.cs-qual-row{display:flex;align-items:center;gap:10px;padding:9px 11px;border-bottom:1px solid #eef2f7;font-size:13px}' +
      '.cs-qual-row:last-child{border-bottom:0}' +
      '.cs-qual-row .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.cs-qual-row .cnt{font-size:12px;color:#3b4658;font-variant-numeric:tabular-nums;flex:none}' +
      '.cs-qual-row .tag{font-size:11px;padding:2px 7px;border-radius:6px;background:#dcfce7;color:#166534;flex:none}' +
      '.cs-qual-row .tag.off{background:#f1f5f9;color:#64748b}' +
      '.cs-modal-acts{display:flex;gap:8px;justify-content:flex-end}' +
      '.cs-modal-acts button{border-radius:9px;padding:8px 14px;font-size:13px;font-weight:600;cursor:pointer;border:1px solid #cbd5e1;background:#fff;color:#475569}' +
      '.cs-modal-acts button.primary{border:0;background:#16a34a;color:#fff}';
    var st = document.createElement('style'); st.id = 'csStyle'; st.textContent = css;
    document.head.appendChild(st);
  }

  function injectMask() {
    var html = '' +
      '<div id="csMask">' +
        '<div class="cs-card">' +
          '<div class="cs-brand"><div class="cs-logo">运</div><h1>云端编排 · 登录</h1><p>兖州一中运动会 · 数据实时存云端</p></div>' +
          '<div id="csLoginBody">' +
            '<div class="cs-field"><label>手机号</label><input id="csPhone" type="tel" maxlength="11" placeholder="管理员手机号"></div>' +
            '<div class="cs-field"><label>验证码</label><div class="cs-row"><input id="csCode" type="text" maxlength="6" placeholder="收到的验证码"><button id="csSend">获取验证码</button></div></div>' +
            '<div class="cs-field" id="csSecretField"><label>管理员激活码（仅首次登录填写）</label><input id="csSecret" type="text" placeholder="已激活的管理员可留空"></div>' +
            '<button class="cs-main" id="csLogin">登录并同步</button>' +
            '<p class="cs-err" id="csErr"></p>' +
            '<button class="cs-ghost" id="csOffline">先离线使用本机数据</button>' +
            '<p class="cs-tip">登录后编排数据自动存云端，裁判页与公告页实时可见，无需再导出导入。成绩请在裁判录入页录入。</p>' +
          '</div>' +
          '<div id="csLoading" class="cs-loading hide">正在从云端读取编排数据…</div>' +
        '</div>' +
      '</div>' +
      '<div id="csToast"></div>';
    document.body.insertAdjacentHTML('afterbegin', html);
  }

  function err(m) { var e = $('csErr'); if (e) e.textContent = m || ''; }
  function hide(m) { var el = $(m); if (el) el.classList.add('hide'); }
  function show(m) { var el = $(m); if (el) el.classList.remove('hide'); }

  // ===== 登录 =====
  var pendingOtp = null;

  async function getSession() {
    try { var r = await cloud.auth.getSession(); return r && r.data ? r.data : null; } catch (e) { return null; }
  }

  async function sendOtp() {
    var phone = $('csPhone').value.trim();
    if (!/^1\d{10}$/.test(phone)) { err('请输入正确的 11 位手机号'); return; }
    var btn = $('csSend'); err(''); btn.disabled = true; btn.textContent = '发送中…';
    try {
      var sent = await cloud.auth.sendOtp({ phone: phone });
      if (sent && sent.error) { err(sent.error.message); btn.disabled = false; btn.textContent = '获取验证码'; return; }
      var d = (sent && sent.data) || {};
      pendingOtp = { phone: phone, verificationId: d.verificationId, isExistingUser: d.isExistingUser };
      err('验证码已发送');
      var n = 60; btn.textContent = n + 's';
      var tm = setInterval(function () {
        n--; if (n <= 0) { clearInterval(tm); btn.disabled = false; btn.textContent = '重新获取'; }
        else btn.textContent = n + 's';
      }, 1000);
    } catch (e) { err('发送失败，请重试'); btn.disabled = false; btn.textContent = '获取验证码'; }
  }

  async function verifyOtp() {
    if (!pendingOtp) throw new Error('请先获取验证码');
    var code = $('csCode').value.trim();
    if (!code) throw new Error('请输入验证码');
    var res = await cloud.auth.verifyOtp({
      phone: pendingOtp.phone, verificationId: pendingOtp.verificationId,
      isExistingUser: pendingOtp.isExistingUser, token: code
    });
    if (res && res.error) throw new Error(res.error.message || '验证码错误');
    return res.data;
  }

  async function resolveRole(session, adminCode) {
    var user = session && session.user;
    if (!user) throw new Error('登录状态无效');
    if (adminCode) {
      var up = unwrap(await cloud.database.rpc('sm_claim_admin', { p_code: adminCode }));
      if (!up) throw new Error('管理员激活码不正确');
    }
    var rows = unwrap(await cloud.database.from('sm_profiles').select('*')) || [];
    var mine = rows.filter(function (p) { return p.owner_id === user.id; })[0];
    var role = mine && mine.role;
    if (role !== 'admin') throw new Error('该账号不是管理员，请用管理员手机号登录');
    // 刷新恢复会话时 pendingOtp 为 null，绝不能解引用它；手机可能为空（激活码建的号），回退 session.user.phone。
    return { role: 'admin', name: (mine && mine.display_name) || user.phone || '管理员', phone: (mine && mine.phone) || user.phone || '' };
  }

  async function doLogin() {
    var btn = $('csLogin'); btn.disabled = true; err('');
    try {
      var sess = await verifyOtp();
      ME = await resolveRole(sess, $('csSecret').value.trim());
      await startApp();
    } catch (e) {
      err(e.message || '登录失败'); btn.disabled = false;
    }
  }

  // ===== 拉取云端底稿 → 灌入本地 Store =====
  async function pickActiveMeet() {
    var rows = unwrap(await cloud.database.from('sm_meets').select('*').eq('status', 'active')) || [];
    return rows.length ? rows[0] : null;
  }

  function cloudHasData(d) {
    return !!(d && (d.meet || (d.teams && d.teams.length) || (d.athletes && d.athletes.length) || (d.heats && d.heats.length)));
  }

  async function pullFromCloud() {
    var meet = await pickActiveMeet();
    if (!meet) throw new Error('云端还没有运动会届次，请先在云管理平台新建一届');
    MEET_KEY = meet.meet_key;
    var d = meet.data || {};
    var note = '';

    if (!cloudHasData(d) && S.hasData()) {
      // 云端为空但本机有编排数据：首次迁移，把本机数据推上云，绝不丢数据
      unwrap(await cloud.database.from('sm_meets').update({ data: buildPayload() }).eq('meet_key', MEET_KEY));
      note = '云端首次启用：已把本机编排数据上传';
    } else {
      // 灌入本地：与 Store.loadSnapshot 同口径，但不碰 scores / ocr.apiKey
      S.setMeet(d.meet || null);
      S.setTeams(d.teams || []);
      S.setAthletes(d.athletes || []);
      S.setSession(d.session || { assignments: [] });
      S.setHeats(d.heats || []);
      S.setRecords(d.records || []);
      S.setTiming(d.timing || { type: 'none' });
      S.setPenalties(d.penalties || []);
    }
    return {
      teams: S.getTeams().length,
      athletes: S.getAthletes().length,
      heats: S.getHeats().length,
      note: note
    };
  }

  // ===== 写回云端 =====
  function buildPayload() {
    return {
      meet: S.getMeet(), teams: S.getTeams(), athletes: S.getAthletes(),
      session: S.getSession(), heats: S.getHeats(), records: S.getRecords(),
      timing: S.getTiming(), penalties: S.getPenalties(),
      syncedAt: new Date().toISOString(), syncedBy: ME ? ME.name : '编排管理员'
    };
  }

  async function pushToCloud(force) {
    if ((!force && pushing) || !ME || ME.role !== 'admin' || !MEET_KEY) return false;
    var payload = buildPayload();
    pushing = true; pendingPush = false;
    setBadge('syncing', '同步中…');
    try {
      unwrap(await cloud.database.from('sm_meets').update({ data: payload }).eq('meet_key', MEET_KEY));
      localStorage.removeItem(PUSH_QUEUE);
      setBadge('synced', '已同步');
      return true;
    } catch (e) {
      // 断网或失败：留本机队列，联网后再补
      try { localStorage.setItem(PUSH_QUEUE, JSON.stringify({ meetKey: MEET_KEY, payload: payload })); } catch (e2) {}
      setBadge(navigator.onLine ? 'dirty' : 'offline', navigator.onLine ? '待同步' : '离线·待同步');
      return false;
    } finally { pushing = false; }
  }

  function schedulePush() {
    if (!uiLoaded) return;
    clearTimeout(pushTimer);
    setBadge('syncing', '同步中…');
    pushTimer = setTimeout(function () { pushToCloud().catch(function () {}); }, 900);
  }

  async function drainQueue() {
    if (!ME || ME.role !== 'admin' || pushing) return;
    var raw = null;
    try { raw = localStorage.getItem(PUSH_QUEUE); } catch (e) {}
    if (!raw) return;
    try {
      var q = JSON.parse(raw);
      if (!q || !q.meetKey || !q.payload) return;
      unwrap(await cloud.database.from('sm_meets').update({ data: q.payload }).eq('meet_key', q.meetKey));
      localStorage.removeItem(PUSH_QUEUE);
      setBadge('synced', '已同步');
      toast('已补传离线期间的编排改动');
    } catch (e) { /* 仍未联网，保留队列 */ }
  }

  // ===== 成绩只读同步：裁判页 → sm_scores → 编排页（只读展示）=====
  // 关键：灌入成绩走「静默写 localStorage」，不经过 S.setScores()（它会 emit
  // 触发 schedulePush 把编排数据写回云端），保证成绩单向流动、绝不写回。
  var SCORE_PULL_MS = 15000;        // 15 秒轮询（与公众页节奏一致）
  var scoreTimer = null;
  var lastScoreSig = '';            // 成绩快照签名，变化时才重绘，避免打断录入

  function setScoreBadge(state, text) {
    var b = $('csScoreBadge'); if (!b) return;
    b.className = 'cs-badge score';
    b.textContent = text;
  }

  function scoreSignature(list) {
    var parts = [];
    list.forEach(function (s) { parts.push((s.id || '') + ':' + (s.value == null ? '' : s.value) + ':' + (s.rank || '')); });
    return list.length + '|' + parts.join(',');
  }

  // 从 sm_scores 拉成绩 → 转成本地 Store 格式 → 静默写入（不 emit、不写回）
  async function pullScores(silent) {
    if (!MEET_KEY) return null;
    try {
      var rows = unwrap(await cloud.database.from('sm_scores').select('*').eq('meet_key', MEET_KEY)) || [];
      var list = rows.map(function (r) {
        var p = {};
        var payload = r.payload || {};
        Object.keys(payload).forEach(function (k) { p[k] = payload[k]; });
        p.id = p.id || r.row_key;               // 与公众页同口径：id 回退 row_key
        return p;
      });
      var sig = scoreSignature(list);
      var changed = (sig !== lastScoreSig);
      // 静默写：直接落 localStorage，绕过 Store.setScores 的 emit
      try { localStorage.setItem('smm_scores', JSON.stringify(list)); } catch (e) {}
      lastScoreSig = sig;
      setScoreBadge('ok', '成绩已同步 ' + list.length + ' 条');
      if (changed && !silent && window.UI && typeof window.UI.go === 'function') {
        // 仅成绩相关页重绘，且用户没在输入框里时才刷，避免打断录入
        var nav = document.querySelector('#nav button.active');
        var key = nav ? nav.getAttribute('data-nav') : '';
        var inInput = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '');
        if (['scoring', 'standings', 'results', 'records'].indexOf(key) >= 0 && !inInput) {
          window.UI.go(key);
        }
      }
      return list;
    } catch (e) {
      setScoreBadge('off', '成绩同步失败');
      return null;
    }
  }

  function startScoreSync() {
    // 先拉一次
    pullScores(true);
    // 定时轮询：页面可见时拉，隐藏时跳过省流量
    if (scoreTimer) clearInterval(scoreTimer);
    scoreTimer = setInterval(function () {
      if (document.visibilityState !== 'hidden') pullScores(false);
    }, SCORE_PULL_MS);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') pullScores(false);
    });
    window.addEventListener('online', function () { pullScores(false); });
  }

  // 顶栏加一个「成绩」状态徽章 + 手动刷新按钮（只读，不影响编排写回）
  function injectScoreBadge() {
    var top = document.querySelector('#topbar .topbar-right');
    if (!top || $('csScoreBadge')) return;
    var wrap = document.createElement('span');
    wrap.className = 'cs-score-wrap';
    wrap.innerHTML = '<span id="csScoreBadge" class="cs-badge score">成绩同步中…</span>' +
      '<button id="csScoreRefresh" class="cs-score-btn" title="立即从云端读取最新成绩">刷新成绩</button>' +
      '<button id="csQualBtn" class="cs-qual-btn" title="录取下一赛次并公布成绩">成绩确认</button>';
    top.insertBefore(wrap, top.firstChild);
    if (!ME || ME.role !== 'admin') $('csQualBtn').style.display = 'none';
    $('csScoreRefresh').onclick = async function () {
      var b = this; b.disabled = true;
      await pullScores(false);
      toast('成绩已从云端刷新');
      b.disabled = false;
    };
    $('csQualBtn').onclick = function () { openQualifyModal(); };
  }

  // ===== 成绩确认：按已同步成绩录取下一赛次 + 公布成绩 =====
  // 录取名单写回 sm_meets.data.heats（裁判页轮询该字段即可看到决赛名单），
  // 公布标记写在 meet.publishedScoreKeys / publishedAt（公众页只读该字段）。
  function subNameOf(sgid) {
    var groups = (S.getMeet() && S.getMeet().groups) || [];
    for (var i = 0; i < groups.length; i++) {
      var cs = groups[i].children || [];
      for (var j = 0; j < cs.length; j++) if (cs[j].id === sgid) return cs[j].name || '';
    }
    return sgid || '';
  }

  // 只读算出「可确认录取」的赛次；locked=下一赛次已有名单或已录成绩，不能重排
  function qualifyCandidates() {
    var m = S.getMeet() || {};
    var heats = S.getHeats() || [];
    var scores = S.getScores() || [];
    var groups = {};
    heats.forEach(function (h) {
      var ri = h.roundIndex == null ? 0 : h.roundIndex;
      var key = h.eventId + '|' + (h.subGroupId || '') + '|' + ri;
      (groups[key] = groups[key] || []).push(h);
    });
    var rows = [];
    Object.keys(groups).forEach(function (key) {
      var hs = groups[key];
      var ev = (m.events || []).filter(function (e) { return e.id === hs[0].eventId; })[0];
      if (!ev) return;
      var rd = D && D.roundsFor ? D.roundsFor(ev, hs[0].subGroupId) : (ev.rounds || []);
      var ri = hs[0].roundIndex == null ? 0 : hs[0].roundIndex;
      if (!rd || ri + 1 >= rd.length) return;
      var heatIds = {};
      hs.forEach(function (h) { heatIds[h.id] = true; });
      var roundScores = scores.filter(function (s) {
        return heatIds[s.heatId] && s.value !== '' && s.value != null;
      });
      if (!roundScores.length) return;
      var nextIdx = ri + 1;
      var nextHeats = heats.filter(function (h) {
        return h.eventId === ev.id && h.subGroupId === hs[0].subGroupId &&
          (h.roundIndex == null ? 0 : h.roundIndex) === nextIdx;
      });
      var locked = nextHeats.some(function (h) {
        return (h.entries && h.entries.length) || (h.relayEntries && h.relayEntries.length);
      });
      if (!locked && nextHeats.length) {
        var nextIds = {};
        nextHeats.forEach(function (h) { nextIds[h.id] = true; });
        locked = scores.some(function (s) { return nextIds[s.heatId] && s.value !== '' && s.value != null; });
      }
      var rdef = rd[ri] || {};
      var n = (rdef.qualifierBySubGroup && rdef.qualifierBySubGroup[hs[0].subGroupId]) || rdef.qualifierCount || roundScores.length;
      rows.push({
        eventId: ev.id, subGroupId: hs[0].subGroupId,
        name: subNameOf(hs[0].subGroupId) + ' ' + ev.name,
        fromKind: (rd[ri] || {}).kind || '预赛', toKind: (rd[nextIdx] || {}).kind || '决赛',
        scoreCount: roundScores.length, picked: Math.min(n, roundScores.length), locked: !!locked
      });
    });
    return rows;
  }

  function closeQualModal() {
    var box = $('csQualModal');
    if (box && box.parentNode) box.parentNode.removeChild(box);
  }

  function openQualifyModal() {
    closeQualModal();
    var rows = qualifyCandidates();
    var scores = S.getScores() || [];
    var mask = document.createElement('div');
    mask.id = 'csQualModal';
    mask.className = 'cs-modal-mask';
    var body = '<div class="cs-modal"><h3>成绩确认 · 录取与公布</h3>' +
      '<p>按裁判端已录入的成绩，确认后：<br>① 把预赛前 N 名录取进下一赛次（决赛）并回传裁判端；<br>② 将当前 <b>' + scores.length + '</b> 条成绩标记为已公布，公众网页立即可查。<br>已经录入成绩的决赛不会被重排。</p>';
    if (!rows.length) {
      body += '<div class="cs-qual-list"><div class="cs-qual-row"><span class="nm">暂无可录取的赛次（预赛尚未录入成绩）</span></div></div>';
    } else {
      body += '<div class="cs-qual-list">' + rows.map(function (r) {
        return '<div class="cs-qual-row"><span class="tag' + (r.locked ? ' off' : '') + '">' +
          esc(r.locked ? '已录取' : '待确认') + '</span><span class="nm">' + esc(r.name) + ' · ' + esc(r.fromKind) + ' → ' + esc(r.toKind) +
          '</span><span class="cnt">' + r.scoreCount + ' 条 / 取 ' + r.picked + ' 人</span></div>';
      }).join('') + '</div>';
    }
    var canDo = scores.length > 0 || rows.some(function (r) { return !r.locked; });
    body += '<div class="cs-modal-acts"><button id="csQualCancel">取消</button>' +
      (canDo ? '<button id="csQualOk" class="primary">确认录取并公布</button>' : '') + '</div></div>';
    mask.innerHTML = body;
    document.body.appendChild(mask);
    $('csQualCancel').onclick = closeQualModal;
    mask.addEventListener('click', function (e) { if (e.target === mask) closeQualModal(); });
    if ($('csQualOk')) $('csQualOk').onclick = function () { confirmQualify(rows); };
  }

  async function confirmQualify(rows) {
    var btn = $('csQualOk');
    if (btn) { btn.disabled = true; btn.textContent = '处理中…'; }
    try {
      // 确认前再拉一次，避免漏掉裁判刚录入的成绩
      await pullScores(true);
      var m = S.getMeet() || {};
      var heats = S.getHeats() || [];
      var scores = S.getScores() || [];

      // ① 先盖章并立即写云端：即使后面的录取计算出错，成绩也能公开。
      // 只发一次显式写回，不再依赖 900ms 防抖（关页/切页可能丢失）。
      var keys = scores.map(function (s) {
        return s.id || ((s.heatId || '') + '|' + (s.athleteId || s.relayTeamId || ''));
      });
      m.publishedAt = new Date().toISOString();
      m.publishedBy = (ME && ME.name) || '管理员';
      m.publishedScoreKeys = keys;
      S.setMeet(m);                       // 本地立即落库
      clearTimeout(pushTimer);            // 取消待执行的防抖，避免重复写
      var pushed = await pushToCloud(true);
      if (!pushed) toast('成绩已标记公布，但云端写入失败；请查看右上角同步状态并重试');

      // ② 录取计算：失败只提示，不影响已公布的成绩
      var promoted = 0;
      try {
        var allow = {};
        (rows || []).forEach(function (r) { if (!r.locked) allow[r.eventId + '|' + r.subGroupId] = true; });
        var res = D && D.qualifyNextRound
          ? D.qualifyNextRound(m, S.getAthletes(), heats, scores) : [];
        var newHeats = [], removeIds = {};
        res.forEach(function (r) {
          if (!allow[r.eventId + '|' + r.subGroupId]) return;
          newHeats = newHeats.concat(r.newHeats || []);
          promoted += r.promoted || 0;
          (r.removeIds || []).forEach(function (id) { removeIds[id] = true; });
        });
        if (newHeats.length) {
          var all = heats.filter(function (h) { return !removeIds[h.id]; }).concat(newHeats);
          S.setHeats(all); // 触发 emit → 900ms 后写回 sm_meets.data，裁判端轮询可见
        }
      } catch (qe) {
        toast('成绩已公布；录取计算未完成：' + (qe && qe.message ? qe.message : qe));
      }
      closeQualModal();
      toast('已公布成绩 ' + keys.length + ' 条' + (promoted ? '，录取 ' + promoted + ' 人进下一赛次' : ''));
    } catch (e) {
      toast('成绩确认失败：' + (e && e.message ? e.message : e));
      if (btn) { btn.disabled = false; btn.textContent = '确认录取并公布'; }
    }
  }

  // ===== 加载业务界面（数据就绪后才加载，保证首屏即云端数据）=====
  function loadUI() {
    if (uiLoaded) return;
    uiLoaded = true;
    var s = document.createElement('script');
    s.src = 'ui.js?v=7.23c1';
    s.onload = function () {
      // 数据已上云，更新侧栏存储说明，避免误导
      var info = $('storageInfo');
      if (info) info.textContent = ME && ME.role === 'admin' ? '云端自动同步' : '本机数据';
      injectScoreBadge();
      if (ME && ME.role === 'admin') startScoreSync();
      else setScoreBadge('off', '成绩·本机');
    };
    s.onerror = function () {
      setBadge('offline', '界面加载失败');
      toast('界面脚本加载失败，请强制刷新重试');
    };
    document.body.appendChild(s);
  }

  async function startApp() {
    hide('csMask');
    show('csLoading');
    try {
      var stat = await pullFromCloud();
      hide('csLoading');
      setBadge('synced', '已同步');
      // 数据灌入完成，再挂订阅并加载界面 —— ui.js 启动时读到的是云端数据
      S.subscribe(schedulePush);
      loadUI();
      if (stat.note) toast(stat.note + '：' + stat.teams + ' 队 / ' + stat.athletes + ' 人');
      else if (stat.teams || stat.athletes || stat.heats) {
        toast('已从云端载入：' + stat.teams + ' 队 / ' + stat.athletes + ' 人 / ' + stat.heats + ' 组');
      }
      // 有断网遗留的改动，联网后补传
      await drainQueue();
    } catch (e) {
      hide('csLoading');
      setBadge('offline', '读取云端失败');
      toast(e.message || '读取云端失败，改用本机数据');
      loadUI();
    }
  }

  function startOffline() {
    ME = null; MEET_KEY = null;
    hide('csMask');
    setBadge('offline', '离线·本机数据');
    loadUI();
    toast('当前使用本机数据，改动不会自动上云');
  }

  // ===== 启动 =====
  async function boot() {
    injectStyle();
    injectMask();
    $('csSend').onclick = sendOtp;
    $('csLogin').onclick = doLogin;
    $('csOffline').onclick = startOffline;
    $('csCode').addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });

    window.addEventListener('online', function () { drainQueue().catch(function () {}); });
    window.addEventListener('offline', function () { setBadge('offline', '离线·待同步'); });

    var sess = await getSession();
    if (sess) {
      try {
        ME = await resolveRole(sess, '');
        await startApp();
        return;
      } catch (e) { /* 会话无效或非管理员 → 显示登录框 */ }
    }
    show('csMask');
  }

  boot();
})();
