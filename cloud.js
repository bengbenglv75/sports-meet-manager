/* ============================================================
 * cloud.js — 云端运动会管理平台（阶段 1：登录 + 建届 + 部门 + 邀请码）
 * 数据全部存云数据库 sm_* 表；公众公告页见 public.html（阶段 3）
 * 纯前端零构建，复用 WorkBuddy Cloud SDK
 * ============================================================ */
(function () {
  'use strict';

  // ===== 云服务客户端（一个全局实例） =====
  var cloud = WorkBuddyCloud.createWorkBuddyCloud({
    endpoint: 'https://yz-sports-meet.app.workbuddy.host',
    oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
    publishableKey: (window.WorkbuddyCloudConfig && window.WorkbuddyCloudConfig.publishableKey) || ''
  });

  var ME = null;        // { id, name, phone, role, meetKey, deptId }
  var LOGIN_ROLE = 'admin';
  var pending = { admin: null, judge: null };
  var CUR_MEET = null;  // 当前选中届次记录

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function unwrap(r) { if (r && r.error) throw r.error; return r ? r.data : null; }
  function uid(p) { return (p || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function err(msg) { $('lgErr').textContent = msg || ''; }
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(t._tm); t._tm = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }

  // ===== 模态框 =====
  function modal(title, html, onOk, okText) {
    var root = $('modalRoot');
    root.innerHTML = '<div class="modal-mask"><div class="modal"><h3>' + esc(title) + '</h3><div id="modalBody">' + html + '</div>' +
      '<div class="modal-foot"><button class="btn soft" id="mCancel">取消</button><button class="btn primary" id="mOk">' + esc(okText || '确定') + '</button></div></div></div>';
    $('mCancel').onclick = function () { root.innerHTML = ''; };
    $('mOk').onclick = async function () {
      var btn = this; btn.disabled = true;
      try { var r = onOk(); if (r && r.then) await r; }
      catch (e) { toast('操作失败：' + (e.message || e)); }
      finally { btn.disabled = false; }
    };
  }
  function closeModal() { $('modalRoot').innerHTML = ''; }

  // ===== 认证 =====
  async function getSession() {
    try { var r = await cloud.auth.getSession(); return r && r.data ? r.data : null; } catch (e) { return null; }
  }

  async function ensureProfile(session, opts) {
    var user = session && session.user;
    if (!user) return null;
    opts = opts || {};
    ME = { id: user.id || '', name: user.name || user.phone || '用户', phone: user.phone || '', role: 'judge', meetKey: '', deptId: '' };
    var rows = unwrap(await cloud.database.from('sm_profiles').select('*')) || [];
    var mine = rows.filter(function (p) { return p.owner_id === user.id; })[0];
    if (!mine) {
      // 新用户：只能以 judge 身份建档（数据库策略强制）
      try {
        var ins = unwrap(await cloud.database.from('sm_profiles').insert({ display_name: ME.name, phone: ME.phone, role: 'judge' }).select('*'));
        mine = ins && ins[0];
      } catch (e) {
        rows = unwrap(await cloud.database.from('sm_profiles').select('*')) || [];
        mine = rows.filter(function (p) { return p.owner_id === user.id; })[0];
      }
    }
    if (!mine) throw new Error('无法创建用户档案');

    // 管理员激活码：走服务端函数校验并升级（前端不可直接写 role）
    if (opts.adminCode) {
      var up = unwrap(await cloud.database.rpc('sm_claim_admin', { p_code: opts.adminCode }));
      if (!up) throw new Error('管理员激活码不正确');
      rows = unwrap(await cloud.database.from('sm_profiles').select('*')) || [];
      mine = rows.filter(function (p) { return p.owner_id === user.id; })[0] || mine;
    }
    // 裁判邀请码：走服务端函数绑定部门与届次
    if (opts.inviteCode) {
      var meetKey = opts.meetKey || (await pickActiveMeetKey());
      var ir = unwrap(await cloud.database.rpc('sm_register_judge', { p_code: opts.inviteCode, p_meet_key: meetKey }));
      if (ir !== 'ok') throw new Error(ir || '邀请码无效');
      rows = unwrap(await cloud.database.from('sm_profiles').select('*')) || [];
      mine = rows.filter(function (p) { return p.owner_id === user.id; })[0] || mine;
    }
    ME.role = mine.role || 'judge';
    ME.meetKey = mine.meet_key || '';
    ME.deptId = mine.dept_id || '';
    ME.name = mine.display_name || ME.name;
    return ME;
  }

  async function pickActiveMeetKey() {
    var rows = unwrap(await cloud.database.from('sm_meets').select('meet_key').eq('status', 'active')) || [];
    return rows.length ? rows[0].meet_key : '';
  }

  // 发送验证码（两种身份共用）
  async function sendOtp(phone, btn) {
    if (!/^1\d{10}$/.test(phone)) { err('请输入正确的 11 位手机号'); return null; }
    err(''); btn.disabled = true; btn.textContent = '发送中…';
    try {
      var sent = await cloud.auth.sendOtp({ phone: phone });
      if (sent && sent.error) { err(sent.error.message); btn.disabled = false; btn.textContent = '获取验证码'; return null; }
      var d = (sent && sent.data) || {};
      err('验证码已发送，请注意查收');
      var n = 60; btn.textContent = n + 's';
      var tm = setInterval(function () { n--; if (n <= 0) { clearInterval(tm); btn.disabled = false; btn.textContent = '重新获取'; } else btn.textContent = n + 's'; }, 1000);
      return { phone: phone, verificationId: d.verificationId, isExistingUser: d.isExistingUser };
    } catch (e) { err('发送失败，请重试'); btn.disabled = false; btn.textContent = '获取验证码'; return null; }
  }

  async function verifyOtp(p, code) {
    if (!p) throw new Error('请先获取验证码');
    if (!code) throw new Error('请输入验证码');
    var res = await cloud.auth.verifyOtp({ phone: p.phone, verificationId: p.verificationId, isExistingUser: p.isExistingUser, token: code });
    if (res && res.error) throw new Error(res.error.message || '验证码错误');
    return res.data;
  }

  // ===== 登录入口绑定 =====
  $('roleTabs').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-role]'); if (!b) return;
    LOGIN_ROLE = b.getAttribute('data-role');
    [].forEach.call(this.querySelectorAll('button'), function (x) { x.classList.toggle('on', x === b); });
    $('adminFields').classList.toggle('hide', LOGIN_ROLE !== 'admin');
    $('judgeFields').classList.toggle('hide', LOGIN_ROLE !== 'judge');
    $('publicFields').classList.toggle('hide', LOGIN_ROLE !== 'public');
    $('loginTip').textContent = LOGIN_ROLE === 'admin'
      ? '管理员首次登录请填写激活码；注册成功后即可新建运动会届次、设置部门并发放裁判邀请码。'
      : LOGIN_ROLE === 'judge'
      ? '裁判员用手机号验证码注册，并填写管理员发放的邀请码；登录后只能看到本部门的现场录入界面。'
      : '公众查看成绩公告无需登录，打开公告链接即可看到实时成绩、积分榜与纪录榜。';
    err('');
  });

  $('lgSend').onclick = async function () { pending.admin = await sendOtp($('lgPhone').value.trim(), this); };
  $('jdSend').onclick = async function () { pending.judge = await sendOtp($('jdPhone').value.trim(), this); };

  $('lgSubmit').onclick = async function () {
    var btn = this; btn.disabled = true; err('');
    try {
      var sess = await verifyOtp(pending.admin, $('lgCode').value.trim());
      await ensureProfile(sess, { adminCode: $('lgAdminCode').value.trim() });
      if (ME.role !== 'admin') throw new Error('激活码不正确或该账号不是管理员');
      pending.admin = null;
      await enterApp();
    } catch (e) { err(e.message || '登录失败'); btn.disabled = false; }
  };
  $('jdSubmit').onclick = async function () {
    var btn = this; btn.disabled = true; err('');
    try {
      var sess = await verifyOtp(pending.judge, $('jdCode').value.trim());
      await ensureProfile(sess, { inviteCode: $('jdInvite').value.trim() });
      pending.judge = null;
      // 裁判登录后直接进入专门的现场录入页
      window.location.href = 'judge.html';
    } catch (e) { err(e.message || '登录失败'); btn.disabled = false; }
  };
  $('lgCode').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('lgSubmit').click(); });
  $('jdCode').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('jdSubmit').click(); });
  $('pubOpen').onclick = function () { window.open('public.html', '_blank'); };
  $('btnPublic').onclick = function () { window.open('public.html', '_blank'); };
  $('btnLogout').onclick = async function () { await cloud.auth.signOut(); location.reload(); };

  // ===== 进入工作台 =====
  async function enterApp() {
    // 管理后台只接受管理员账号进入；裁判/公众/未知角色一律停在登录页并提示，不再偷偷跳转
    if (!ME || ME.role !== 'admin') {
      $('loginMask').classList.remove('hide');
      $('app').classList.add('hide');
      err('当前账号不是管理员。请用管理员手机号登录（验证码即可，激活码无需再填），或从上方切换到「裁判员」录入页。');
      return;
    }
    $('loginMask').classList.add('hide');
    $('app').classList.remove('hide');
    $('topRole').textContent = '管理员';
    await renderAdmin();
  }

  // ===== 管理员工作台 =====
  async function renderAdmin() {
    var meets = unwrap(await cloud.database.from('sm_meets').select('*')) || [];
    meets.sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    var depts = unwrap(await cloud.database.from('sm_departments').select('*')) || [];
    var invites = unwrap(await cloud.database.from('sm_invites').select('*')) || [];
    var cur = meets.filter(function (m) { return m.meet_key === ME.meetKey; })[0] || meets[0];
    CUR_MEET = cur || null;
    var curInvites = invites.filter(function (v) { return cur && v.meet_key === cur.meet_key; });
    var deptMap = {}; depts.forEach(function (d) { deptMap[d.dept_key] = d.name; });

    var html = '<div class="welcome"><h1>管理员工作台</h1><p>新建运动会届次、按现场分工设置部门、发放裁判邀请码。数据实时保存在云端。</p></div>';
    html += '<div class="grid">';
    html += '<div class="card"><h3>① 运动会届次</h3><p class="desc">每届独立：队伍、项目、成绩、纪录互不干扰。可复制上届项目再修改。</p>' +
      '<div class="row"><button class="btn primary" data-a="newMeet">+ 新建一届</button>' +
      (cur ? '<span class="tag blue">当前：' + esc(cur.name) + '</span>' : '<span class="muted small">尚无届次</span>') + '</div>' +
      (cur ? '<div style="margin-top:14px"><button class="btn soft mini" data-a="switchMeet">切换当前届次</button> <button class="btn soft mini" data-a="editMeet">编辑本届名称</button> <button class="btn ok mini" data-a="importData">导入本地数据</button></div>' : '') + '</div>';
    html += '<div class="card"><h3>② 现场部门</h3><p class="desc">按比赛现场分工：径赛部、田赛项目各部等。每个部门单独发邀请码。</p>' +
      '<div class="row"><button class="btn primary" data-a="newDept">+ 新增部门</button><span class="muted small">' + depts.filter(function (d) { return !cur || d.meet_key === cur.meet_key; }).length + ' 个部门</span></div></div>';
    html += '<div class="card"><h3>③ 裁判邀请码</h3><p class="desc">裁判注册时填码即绑定部门，登录后只看本部门录入页。邀请码在下方「部门与邀请码」表中查看和复制。</p>' +
      '<div class="row"><button class="btn primary" data-a="newInvite">+ 生成邀请码</button><span class="muted small">' + curInvites.length + ' 个邀请码</span></div>' +
      '</div>';
    html += '</div>';

    html += '<div class="section-title">届次列表</div><div class="card"><table><thead><tr><th>名称</th><th>年份</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead><tbody>';
    if (!meets.length) html += '<tr><td colspan="5" class="empty">还没有届次，点「新建一届」开始</td></tr>';
    meets.forEach(function (m) {
      html += '<tr><td><b>' + esc(m.name) + '</b>' + (m.meet_key === (CUR_MEET && CUR_MEET.meet_key) ? ' <span class="tag green">当前</span>' : '') + '</td>' +
        '<td>' + esc(m.year || '—') + '</td><td>' + (m.status === 'active' ? '<span class="tag blue">进行中</span>' : '<span class="tag gray">归档</span>') + '</td>' +
        '<td class="muted small">' + esc(String(m.created_at || '').slice(0, 10)) + '</td>' +
        '<td><button class="btn soft mini" data-a="useMeet" data-k="' + esc(m.meet_key) + '">设为当前</button> ' +
        '<button class="btn soft mini" data-a="renameMeet" data-k="' + esc(m.meet_key) + '">改名</button> ' +
        '<button class="btn ok mini" data-a="importDataK" data-k="' + esc(m.meet_key) + '">导入数据</button></td></tr>';
    });
    html += '</tbody></table></div>';

    html += '<div class="section-title">部门与邀请码（' + (cur ? esc(cur.name) : '未选届次') + '）</div><div class="card"><table><thead><tr><th>部门</th><th>负责项目</th><th>已生成的邀请码</th><th>操作</th></tr></thead><tbody>';
    var curDepts = depts.filter(function (d) { return cur && d.meet_key === cur.meet_key; });
    if (!curDepts.length) html += '<tr><td colspan="4" class="empty">本届尚无部门</td></tr>';
    curDepts.forEach(function (d) {
      var its = invites.filter(function (v) { return v.dept_key === d.dept_key && v.meet_key === cur.meet_key; });
      var itsHtml = its.length ? its.map(function (v) {
        return '<div class="dept-invite"><code class="invite-code">' + esc(v.code) + '</code>' +
          (v.active ? '' : '<span class="tag gray">停用</span>') +
          (v.used_by ? '<span class="tag blue">已使用</span>' : '') +
          '<button class="btn soft mini" data-a="copyInvite" data-c="' + esc(v.code) + '">复制</button></div>';
      }).join('') : '<span class="tag gray">未发放</span>';
      html += '<tr><td><b>' + esc(d.name) + '</b> <span class="muted small">' + esc(d.dept_key) + '</span></td>' +
        '<td class="muted">' + esc((d.event_ids || []).length ? (d.event_ids || []).join('、') : '全部项目') + '</td>' +
        '<td>' + itsHtml + '</td>' +
        '<td style="white-space:nowrap"><button class="btn soft mini" data-a="inviteFor" data-d="' + esc(d.dept_key) + '">发邀请码</button> ' +
        '<button class="btn danger mini" data-a="delDept" data-d="' + esc(d.dept_key) + '">删除</button></td></tr>';
    });
    html += '</tbody></table>';

    html += '<div class="section-title">邀请码明细</div><table><thead><tr><th>邀请码</th><th>部门</th><th>角色</th><th>状态</th><th>使用者</th><th>操作</th></tr></thead><tbody>';
    if (!curInvites.length) html += '<tr><td colspan="6" class="empty">尚未生成邀请码</td></tr>';
    curInvites.forEach(function (v) {
      html += '<tr><td><pre class="code" style="display:inline;padding:3px 7px">' + esc(v.code) + '</pre></td>' +
        '<td>' + esc(deptMap[v.dept_key] || v.dept_key || '—') + '</td>' +
        '<td>' + (v.role === 'admin' ? '<span class="tag blue">管理员</span>' : '裁判') + '</td>' +
        '<td>' + (v.active ? '<span class="tag green">有效</span>' : '<span class="tag gray">停用</span>') + '</td>' +
        '<td class="muted small">' + esc(v.used_by ? '已使用' : '未使用') + '</td>' +
        '<td><button class="btn soft mini" data-a="toggleInvite" data-i="' + v.id + '">' + (v.active ? '停用' : '启用') + '</button> ' +
        '<button class="btn danger mini" data-a="delInvite" data-i="' + v.id + '">删除</button></td></tr>';
    });
    html += '</tbody></table></div>';
    $('mainWrap').innerHTML = html;
    bindAdmin(cur);
  }

  function bindAdmin(cur) {
    $('mainWrap').onclick = async function (e) {
      var b = e.target.closest('button[data-a]'); if (!b) return;
      var a = b.getAttribute('data-a');
      try {
        if (a === 'newMeet') return newMeet();
        if (a === 'switchMeet' || a === 'useMeet') return switchMeet(b.getAttribute('data-k'));
        if (a === 'editMeet' || a === 'renameMeet') return renameMeet(b.getAttribute('data-k') || (CUR_MEET && CUR_MEET.meet_key));
        if (a === 'importData') return importData(cur && cur.meet_key);
        if (a === 'importDataK') return importData(b.getAttribute('data-k'));
        if (a === 'newDept') return newDept(cur);
        if (a === 'delDept') return delDept(b.getAttribute('data-d'), cur);
        if (a === 'newInvite') return newInvite(cur, '');
        if (a === 'copyInvite') {
          var code = b.getAttribute('data-c') || '';
          try { await navigator.clipboard.writeText(code); toast('已复制邀请码：' + code); }
          catch (ex) { modal('邀请码', '<p>请手动复制：</p><pre class="code">' + esc(code) + '</pre>', function () {}, '知道了'); }
          return;
        }
        if (a === 'inviteFor') return newInvite(cur, b.getAttribute('data-d'));
        if (a === 'toggleInvite') return toggleInvite(b.getAttribute('data-i'));
        if (a === 'delInvite') return delInvite(b.getAttribute('data-i'));
      } catch (ex) { toast('操作失败：' + (ex.message || ex)); }
    };
  }

  // ---- 导入本地备份数据到届次 ----
  function importData(meetKey) {
    if (!meetKey) { toast('请先选中一届运动会'); return; }
    modal('导入本地版备份数据',
      '<p class="muted" style="line-height:1.7;margin:0 0 12px">在本地版用「导出中心 → 导出全部数据(JSON)」得到备份文件，在这里上传。导入后裁判即可按部门录入成绩。</p>' +
      '<div class="field"><label>选择备份文件（.json）</label><input type="file" id="impFile" accept=".json,application/json" style="width:100%;padding:10px;border:1px solid #cbd5e1;border-radius:10px"></div>' +
      '<p class="muted small">将覆盖本届现有的项目/名单/分组底稿（成绩与纪录另存，不受影响）。</p>',
      async function () {
        var f = $('impFile').files[0]; if (!f) { toast('请先选择文件'); return; }
        var text = await f.text();
        var snap;
        try { snap = JSON.parse(text); } catch (e) { toast('文件不是有效 JSON'); return; }
        if (!snap || snap._app !== 'sports-meet-manager') { toast('不是「运动会管理系统」的备份文件'); return; }
        var data = {
          meet: snap.meet || null, teams: snap.teams || [], athletes: snap.athletes || [],
          session: snap.session || { assignments: [] }, heats: snap.heats || [],
          records: snap.records || [], timing: snap.timing || { type: 'none' }, penalties: snap.penalties || [],
          importedAt: new Date().toISOString()
        };
        unwrap(await cloud.database.from('sm_meets').update({ data: data }).eq('meet_key', meetKey));
        // 同步把项目写入 config.events，供"复制上届项目"使用
        unwrap(await cloud.database.from('sm_meets').update({ config: { events: (snap.meet && snap.meet.events) || [], scoringRule: (snap.meet && snap.meet.scoringRule) || null, meet: snap.meet || null, source: 'imported' } }).eq('meet_key', meetKey));
        closeModal();
        toast('导入成功：' + data.teams.length + ' 队 / ' + data.athletes.length + ' 人 / ' + data.heats.length + ' 组');
        await renderAdmin();
      }, '导入');
  }

  // ---- 建届（可复制上届项目） ----
  async function newMeet() {
    var meets = unwrap(await cloud.database.from('sm_meets').select('*')) || [];
    meets.sort(function (a, b) { return String(b.created_at || '').localeCompare(String(a.created_at || '')); });
    var last = meets[0];
    var opts = last ? '<label style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:13px"><input type="checkbox" id="mCopy" checked> 复制上一届「' + esc(last.name) + '」的项目与规则设置</label>' : '';
    modal('新建运动会届次',
      '<div class="field"><label>运动会名称</label><input id="mName" placeholder="如：2026 年春季田径运动会"></div>' +
      '<div class="field"><label>年份</label><input id="mYear" value="' + new Date().getFullYear() + '"></div>' + opts +
      '<p class="muted small">新届次从空白队伍/成绩开始；勾选复制仅带入项目、计分规则等设置，不含往届成绩与纪录。</p>',
      async function () {
        var name = $('mName').value.trim(), year = $('mYear').value.trim();
        if (!name) { toast('请填写运动会名称'); return; }
        var config = { events: [], scoringRule: null, source: 'cloud' };
        var copy = $('mCopy') && $('mCopy').checked;
        if (copy && last && last.config) {
          config.events = last.config.events || [];
          config.scoringRule = last.config.scoringRule || null;
          config.meet = last.config.meet || null;
        }
        var key = uid('m');
        unwrap(await cloud.database.from('sm_meets').insert({ meet_key: key, name: name, year: year, config: config, status: 'active' }).select('*'));
        unwrap(await cloud.database.from('sm_profiles').update({ meet_key: key }).eq('owner_id', ME.id));
        ME.meetKey = key; closeModal(); toast('届次已创建'); await renderAdmin();
      }, '创建');
  }

  async function switchMeet(key) {
    if (!key) return;
    unwrap(await cloud.database.from('sm_profiles').update({ meet_key: key }).eq('owner_id', ME.id));
    ME.meetKey = key; toast('已切换当前届次'); await renderAdmin();
  }

  async function renameMeet(key) {
    var m = (unwrap(await cloud.database.from('sm_meets').select('*')) || []).filter(function (x) { return x.meet_key === key; })[0];
    if (!m) return;
    modal('修改届次名称', '<div class="field"><label>名称</label><input id="rName" value="' + esc(m.name) + '"></div>',
      async function () {
        var v = $('rName').value.trim(); if (!v) { toast('名称不能为空'); return; }
        unwrap(await cloud.database.from('sm_meets').update({ name: v }).eq('meet_key', key));
        closeModal(); toast('已保存'); await renderAdmin();
      }, '保存');
  }

  // ---- 部门 ----
  async function newDept(cur) {
    if (!cur) { toast('请先新建或选中一届运动会'); return; }
    modal('新增现场部门',
      '<div class="field"><label>部门名称</label><input id="dName" placeholder="如：径赛部 / 跳高部 / 铅球部"></div>' +
      '<div class="field"><label>负责项目（逗号分隔，留空=全部项目）</label><input id="dEvents" placeholder="如：100米,200米,4x100米接力"></div>' +
      '<p class="muted small">部门标识自动生成；裁判凭该部门的邀请码注册后，只能录入本部门项目。</p>',
      async function () {
        var name = $('dName').value.trim(); if (!name) { toast('请填写部门名称'); return; }
        var evs = $('dEvents').value.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean);
        var dk = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        unwrap(await cloud.database.from('sm_departments').insert({ meet_key: cur.meet_key, dept_key: dk, name: name, event_ids: evs }).select('*'));
        closeModal(); toast('部门已创建'); await renderAdmin();
      }, '创建');
  }

  async function delDept(dk, cur) {
    if (!dk || !cur) return;
    modal('删除部门', '<p>确定删除该部门？已发出的邀请码会一并失效。</p>', async function () {
      var r = unwrap(await cloud.database.from('sm_departments').delete().eq('meet_key', cur.meet_key).eq('dept_key', dk).select('id'));
      unwrap(await cloud.database.from('sm_invites').delete().eq('meet_key', cur.meet_key).eq('dept_key', dk));
      if (!r || !r.length) throw new Error('未删除任何数据：登录状态可能已过期，请先退出后重新登录');
      closeModal(); toast('已删除'); await renderAdmin();
    }, '确认删除');
  }

  // ---- 邀请码 ----
  async function newInvite(cur, deptKey) {
    if (!cur) { toast('请先新建或选中一届运动会'); return; }
    var depts = unwrap(await cloud.database.from('sm_departments').select('*')) || [];
    depts = depts.filter(function (d) { return d.meet_key === cur.meet_key; });
    if (!depts.length) { toast('请先新增部门'); return; }
    var opts = depts.map(function (d) { return '<option value="' + esc(d.dept_key) + '"' + (d.dept_key === deptKey ? ' selected' : '') + '>' + esc(d.name) + '</option>'; }).join('');
    modal('生成裁判邀请码',
      '<div class="field"><label>所属部门</label><select id="iDept" style="width:100%;padding:11px;border:1px solid #cbd5e1;border-radius:10px">' + opts + '</select></div>' +
      '<div class="field"><label>备注（可选）</label><input id="iLabel" placeholder="如：径赛-张三裁判"></div>',
      async function () {
        var dk = $('iDept').value, label = $('iLabel').value.trim();
        var code = 'YZ' + Math.random().toString(36).slice(2, 8).toUpperCase();
        unwrap(await cloud.database.from('sm_invites').insert({ meet_key: cur.meet_key, dept_key: dk, code: code, role: 'judge', label: label, active: true }).select('*'));
        closeModal();
        modal('邀请码已生成', '<p>请把下面的邀请码发给对应裁判：</p><pre class="code">' + esc(code) + '</pre><p class="muted small">裁判注册时填写此码，即绑定「' + esc((depts.filter(function (d) { return d.dept_key === dk; })[0] || {}).name || '') + '」部门。</p>', function () {}, '知道了');
        await renderAdmin();
      }, '生成');
  }

  async function toggleInvite(id) {
    var rows = unwrap(await cloud.database.from('sm_invites').select('*')) || [];
    var v = rows.filter(function (x) { return String(x.id) === String(id); })[0]; if (!v) return;
    var r = unwrap(await cloud.database.from('sm_invites').update({ active: !v.active }).eq('id', v.id).select('id'));
    if (!r || !r.length) throw new Error('操作未生效：登录状态可能已过期，请退出后重新登录');
    toast(v.active ? '已停用' : '已启用'); await renderAdmin();
  }

  async function delInvite(id) {
    var rows = unwrap(await cloud.database.from('sm_invites').select('*')) || [];
    var v = rows.filter(function (x) { return String(x.id) === String(id); })[0]; if (!v) return;
    modal('删除邀请码', '<p>确定删除邀请码 <b>' + esc(v.code) + '</b>？删除后立即失效，裁判将无法再用此码注册。</p>', async function () {
      var r = unwrap(await cloud.database.from('sm_invites').delete().eq('id', v.id).select('id'));
      if (!r || !r.length) throw new Error('未删除任何数据：登录状态可能已过期，请先退出后重新登录');
      closeModal(); toast('邀请码已删除'); await renderAdmin();
    }, '确认删除');
  }

  // ===== 裁判工作台（跳到专门的现场录入页 judge.html） =====
  async function renderJudge() {
    var deptName = '未分配';
    if (ME.deptId) {
      var d = unwrap(await cloud.database.from('sm_departments').select('name').eq('dept_key', ME.deptId)) || [];
      if (d[0]) deptName = d[0].name;
    }
    window.location.href = 'judge.html';
  }

  // ===== 启动：恢复会话 =====
  (async function () {
    var sess = await getSession();
    if (sess) {
      try {
        await ensureProfile(sess);
        // 只有管理员才自动进入工作台；裁判/公众账号留在登录页，避免被跳转
        if (ME && ME.role === 'admin') { await enterApp(); return; }
      } catch (e) { /* 落到登录页 */ }
    }
    $('loginMask').classList.remove('hide');
    if (ME && ME.role && ME.role !== 'admin') {
      err('当前账号不是管理员（身份：' + (ME.role === 'judge' ? '裁判员' : ME.role) + '）。请用管理员手机号登录，或切换到「裁判员」标签录入成绩。');
    }
  })();
})();
