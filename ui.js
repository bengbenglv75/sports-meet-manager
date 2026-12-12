/* ============================================================
 * ui.js — 界面与交互层
 * 通过 Store 读写、Domain 计算，渲染七大页面。
 * 采用 data-action 委托，便于扩展。
 * ============================================================ */
(function () {
  'use strict';
  var D = window.Domain, S = window.Store;

  var NAV = [
    { key: 'meet', label: '初始设置' },
    { key: 'roster', label: '名单管理' },
    { key: 'schedule', label: '赛程编排' },
    { key: 'scoring', label: '现场录分' },
    { key: 'standings', label: '实时积分' },
    { key: 'results', label: '名次统计' },
    { key: 'records', label: '纪录查询' },
    { key: 'export', label: '导出中心' }
  ];
  var current = 'meet';
  // 当前选中的大组/类别：整页唯一状态（团体总分、名次人数矩阵、奖牌榜、各项目名次、导出共用）。
  // 持久化到 localStorage，刷新页面或切换导航后仍保持，避免「点了又跳回第一个」。
  var BOARD_KEY_STORE = 'smm_ui_board';
  function loadBoardKey() { try { return localStorage.getItem(BOARD_KEY_STORE) || null; } catch (e) { return null; } }
  function saveBoardKey(k) { try { if (k) localStorage.setItem(BOARD_KEY_STORE, k); } catch (e) {} }
  var standingsBoardKey = loadBoardKey();
  // §6.95：团体总分排序模式 'points' 按积分（默认） / 'team' 按代表队顺序。持久化、屏幕/打印/Word/Excel 共用。
  var TEAM_SORT_KEY = 'smm_ui_teamSort';
  var teamSortMode = (function () { try { return localStorage.getItem(TEAM_SORT_KEY) === 'team' ? 'team' : 'points'; } catch (e) { return 'points'; } })();
  function sortedTeamRows(rows) {
    if (!rows || teamSortMode !== 'team') return rows || [];
    var order = {};
    (S0().teams || []).forEach(function (t, i) { order[t.id] = i; });
    return rows.slice().sort(function (a, b) {
      var ia = order[a.teamId], ib = order[b.teamId];
      if (ia == null) ia = 1e9; if (ib == null) ib = 1e9;
      return ia - ib;
    });
  }
  var workMeet = null; // 初始设置的工作副本
  var workMeetBaseline = null; // 工作副本相对于「已加载/已保存」状态的基线（精确判断是否有未保存改动，避免 Store 被外部改动后误报）
  var setupOpenStep = null; // §6.122：初始设置页 01-08 手风琴当前展开项，null = 全部折叠
  var schedOpenStep = null; // §6.123：赛程编排页手风琴当前展开项，null = 全部折叠
  var schedSortMode = 'type'; // ② 日程：'event' 按项目分组(大组升序/先女后男) / 'type' 按项目类型(短距→长距→田赛) / 'unit' 按单元排序 / 'order' 按比赛顺序排序
  // 注：默认基础常用项目（含接力等团体项目）已迁移至 domain.js 的 Domain.defaultEvents()，
  //     新运动会初始化时自动预置，不再提供「常用项目库」勾选入口。

  function S0() {
    return { meet: S.getMeet(), teams: S.getTeams(), athletes: S.getAthletes(), session: S.getSession(), heats: S.getHeats(), scores: S.getScores(), records: S.getRecords(), timing: S.getTiming(), penalties: S.getPenalties() };
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function h(html) { var t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild; }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function flash(msg) { var f = h('<div class="flash">' + esc(msg) + '</div>'); document.body.appendChild(f); setTimeout(function () { f.style.opacity = '0'; f.style.transition = 'opacity .4s'; setTimeout(function () { f.remove(); }, 400); }, 1600); }

  function download(filename, content, mime) {
    var blob = content instanceof Blob ? content : new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob); var a = h('<a href="' + url + '" download="' + filename + '"></a>'); document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1000);
  }
  function downloadXlsx(filename, aoa, sheetName, opts) {
    return D.loadXlsx().then(function (XLSX) {
      var ws = XLSX.utils.aoa_to_sheet(aoa);
      // 可选版式：列宽 + 整行合并（用于让导出的检录单与打印排版一致）
      if (opts && opts.cols) ws['!cols'] = opts.cols;
      if (opts && opts.merges && opts.merges.length) ws['!merges'] = opts.merges;
      var wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, sheetName || 'Sheet1');
      download(filename, new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], { type: 'application/octet-stream' }));
    });
  }
  // 由二维数组推导「列宽 + 单行标题跨列合并」，让 Excel 的表单观感贴近打印稿
  function sheetLayoutFromAoa(aoa) {
    var maxC = 0;
    aoa.forEach(function (r) { if (r && r.length > maxC) maxC = r.length; });
    if (maxC < 2) return null;
    var cols = [];
    for (var c = 0; c < maxC; c++) {
      var w = 9;
      aoa.forEach(function (r) {
        if (!r || r[c] == null) return;
        var len = String(r[c]).replace(/[^\x00-\xff]/g, 'xx').length; // 中日韩字符按 2 个宽度计
        if (len > w) w = len;
      });
      cols.push({ wch: Math.min(w + 2, 42) });
    }
    var merges = [];
    aoa.forEach(function (r, i) {
      if (r && r.length === 1 && String(r[0] == null ? '' : r[0]).length > 0) {
        merges.push({ s: { r: i, c: 0 }, e: { r: i, c: maxC - 1 } });
      }
    });
    return { cols: cols, merges: merges };
  }

  /* ==================== 竞赛检录单：打印 / Word / Excel 共用版式 ==================== */
  // A4 可打印高度 = 297mm - 14mm×2 = 269mm；页面表格取 238mm，留 31mm 余量给 body 边距与分页标记。
  // 余量不足时 Chrome 会在连续多页的边界多切出一个空白页（实测 250mm 会让 3 页变 4 页）。
  // 两个 slot 各 119mm、内容垂直居中 → 两组在整张 A4 上上下平均分配，组间自然拉开大间距。
  // 跳高「高度成绩记录表」有 29 列，横过来才写得下高度（用户 2026-11-09 要求只把跳高排成横版）。
  // A4 横向可打印高度 = 210 - 14×2 = 182mm，页面表格取 160mm（约 605px @96dpi），留 22mm 余量；
  // 竖版仍用 238mm。Word 里换算成 470pt（横向可用 595.3 - 39.7×2 = 515.9pt）。
  var CK_PAGE_H = '238mm', CK_SLOT_H = '119mm', CK_GAP = '14mm';
  var CK_LAND_PAGE_H = '160mm', CK_LAND_PAGE_PX = '605', CK_LAND_WORD_H = '470pt';
  var CHECKIN_LAYOUT_CSS = ''
    + 'table.ck-page{width:100%;height:' + CK_PAGE_H + ';margin:0;border-collapse:collapse;table-layout:fixed}'
    + 'table.ck-page>tbody>tr{height:' + CK_SLOT_H + '}'
    + 'table.ck-page td.ck-slot{border:0;vertical-align:middle;padding:' + CK_GAP + ' 0;box-sizing:border-box}'
    + 'table.ck-page.ck-full>tbody>tr{height:' + CK_PAGE_H + '}'
    + 'table.ck-page.ck-full td.ck-slot{border:0;vertical-align:top;padding:0;box-sizing:border-box}'
    + '.ck-pgwrap{margin:0}'
    // 命名页：只有跳高页用 A4 横向，其它检录单仍是纵向；方向切换本身会产生分页，
    // 所以方向变化处不再额外插 .pb（否则会多出空白页）。
    + '@page ckland{size:A4 landscape;margin:14mm}'
    + '.ck-landwrap,.ck-landpb{page:ckland}'
    + '.ck-landwrap table.ck-page{height:' + CK_LAND_PAGE_H + '}'
    + '.ck-landwrap table.ck-page.ck-full>tbody>tr{height:' + CK_LAND_PAGE_H + '}'
    + '.ck-block{margin:0}'
    // 检录单的「项目内容」行（子组+项目+赛次+组数）统一靠最左侧，与表格左边缘对齐。
    // 用 .ck-block 限定，只作用于竞赛检录单；录入成绩处的预赛打印/成绩公告仍保持右对齐。
    + '.ck-block .hp-sub{text-align:left}'
    // 关键：外层页面表格 / 田赛表不能被通用 `table{page-break-inside:avoid}` 整体推到下一页。
    // 否则人数多的田赛会出现「第一页只剩标题、表格全在下一页」的大片空白。
    // 这里放开表格分页，只允许「行」保持完整；续页自动重复田赛表头。
    + 'table.ck-page,table.ck-page>tbody>tr,table.ck-field,table.ck-hj{page-break-inside:auto}'
    + 'table.ck-field thead,table.ck-hj thead{display:table-header-group}'
    + 'table.ck-field tbody tr,table.ck-hj tbody tr{page-break-inside:avoid}';

  // 把分组块规划成「页」：①项目首组必另起一页、不与别的项目混页；
  // ②同项目内每 2 组一页；③田赛按页容量（20 人）贪心排：第一页尽量排满，排不下的才顺延第二页。
  // 打印 HTML、Word、Excel 三处共用，保证三种输出的分页完全一致。
  // 跳高「高度成绩记录表」专用样式：黑色细线网格、白色底、22 个等宽高度格、底部签字行。
  // 打印稿与 Word 共用同一套结构，只是字号/行高按各自渲染尺度调整。
  function ckHjCss(fs, pad, cellH, signFs) {
    return ''
      + '.hp-title.hj-title{font-size:22px;margin:4px 0 8px}'
      + 'table.ck-hj{border-collapse:collapse;width:100%;margin-top:6px;table-layout:fixed;line-height:1.25}'
      + 'table.ck-hj th,table.ck-hj td{border:1px solid #333;text-align:center;vertical-align:middle;padding:' + pad + ';font-size:' + fs + 'px;word-break:break-word;background:#fff;color:#111}'
      + 'table.ck-hj thead th{font-weight:bold;white-space:nowrap}'
      + 'table.ck-hj .hp-rlabel{background:#fff;font-weight:normal}'
      + 'table.ck-hj td.hj-blank{height:' + cellH + 'px;background:#fff}'
      + 'table.hj-sign{border:0;border-collapse:collapse;width:100%;margin-top:4px;font-size:' + signFs + 'px}'
      + 'table.hj-sign td{border:0;padding:2px 0;width:33.3%;color:#111;background:#fff}';
  }
  // 横版跳高：页面高度只有竖版的 2/3，压缩字号/格高，保证 20 人仍在一页内；
  // 宽度变大约 1.5 倍，22 个高度格反而更好填写。打印稿与 Word 共用。
  function ckHjLandCss(cellH, fs, signFs) {
    return ''
      + '.ck-landwrap .hp-title.hj-title{font-size:20px;margin:2px 0 6px}'
      + '.ck-landwrap .hp-sub{font-size:13px;margin:0 0 6px}'
      + '.ck-landwrap table.ck-hj{margin-top:3px;line-height:1.1}'
      + '.ck-landwrap table.ck-hj th,.ck-landwrap table.ck-hj td{font-size:' + fs + 'px;padding:1px 1px}'
      + '.ck-landwrap table.ck-hj td.hj-blank{height:' + cellH + 'px}'
      // 行高按本页人数自适应，把横版页面高度用满（Word 不支持 var()，会忽略这条并回落到上面的固定格高）。
      + '.ck-landwrap table.ck-hj tbody tr{height:var(--hj-row,' + cellH + 'px)}'
      + '.ck-landwrap table.hj-sign{margin-top:2px;font-size:' + signFs + 'px}';
  }
  // 一「页」是否为横版：跳高块恒为整页单元（planCheckinPages 的 full），
  // 因此跳高页不会和径赛/其它田赛混在同一张纸上，方向可以逐页切换。
  function isCheckinLandPage(pg) {
    return !!(pg && pg.length === 1 && pg[0] && pg[0].b && pg[0].b.kind === 'highjump');
  }

  function planCheckinPages(data) {
    var fp = data.fieldPage || 20;
    var blocks = data.blocks || [];
    var units = [];
    blocks.forEach(function (b) {
      if (b.kind === 'shell') return;                       // 决赛空壳已不再生成
      // 田赛与跳高都按 20 人/页「整页」排：先排满第一页，放不下才顺延。
      // rows 记下本页固定行数：即使实际人数不足一页（甚至 0 人），表格也要铺满 20 行，
      // 多出来的行留白带框，供现场补写（用户 2026-11-09 要求）。三端共用同一个 unit。
      if (b.kind === 'field' || b.kind === 'highjump') {
        var n = (b.entries || []).length;
        if (!n) units.push({ b: b, from: 0, to: 0, full: true, rows: fp });
        else for (var p = 0; p < n; p += fp) units.push({ b: b, from: p, to: Math.min(p + fp, n), full: true, rows: fp });
        return;
      }
      units.push({ b: b, full: false });
    });
    var pages = [], cur = null;
    units.forEach(function (u) {
      if (u.full) { if (cur) pages.push(cur); pages.push([u]); cur = null; return; }
      if (!cur || cur.length >= 2 || cur[0].b.projId !== u.b.projId) { if (cur) pages.push(cur); cur = [u]; }
      else cur.push(u);
    });
    if (cur) pages.push(cur);
    return pages;
  }
  function checkinUnitSub(u) {
    var b = u.b;
    if ((b.kind !== 'field' && b.kind !== 'highjump') || !u.from) return b.subtitle;
    return b.subtitle + '　（续 ' + (u.from + 1) + '-' + u.to + '）';
  }
  // 单个分组块的 HTML（打印与 Word 共用同一份正文）
  function checkinUnitHtml(u) {
    var b = u.b, h = '';
    // 跳高的「高度成绩记录表」按参考表用略小的标题；其它检录单保持 30px 大标题。
    h += '<div class="hp-title' + (b.kind === 'highjump' ? ' hj-title' : '') + '">' + esc(b.title) + '</div>';
    h += '<div class="hp-sub">' + esc(checkinUnitSub(u)) + '</div>';
    if (b.kind === 'track') {
      var lines = b.isRelay
        ? [['代表队', function (c) { return c.team; }, ''], ['成绩', function () { return ''; }, 'fill'], ['名次', function () { return ''; }, 'fill'], ['备注', function () { return ''; }, 'fill']]
        : [['号码', function (c) { return c.number; }, ''], ['姓名', function (c) { return c.name; }, ''], ['单位', function (c) { return c.team; }, ''], ['成绩', function () { return ''; }, 'fill'], ['名次', function () { return ''; }, 'fill'], ['备注', function () { return ''; }, 'fill']];
      h += '<table class="pt-heat"><thead><tr><th class="hp-corner">' + esc(b.cornerLabel || '道次') + '</th>';
      (b.cols || []).forEach(function (c) { h += '<th>' + esc(c.laneLabel) + '</th>'; });
      h += '</tr></thead><tbody>';
      lines.forEach(function (L) {
        h += '<tr' + (L[2] === 'fill' ? ' class="hp-fill"' : '') + '><th class="hp-rlabel">' + esc(L[0]) + '</th>';
        (b.cols || []).forEach(function (c) {
          h += L[2] === 'fill' ? '<td class="hp-box"></td>' : '<td>' + esc(L[1](c)) + '</td>';
        });
        h += '</tr>';
      });
      h += '</tbody></table>';
    } else if (b.kind === 'field') {
      var ents = (b.entries || []).slice(u.from, u.to), tw = b.trialWord || '试跳', hasFinal = !!b.hasFinal;
      // §C.30：跳远/三级跳远/立定跳远多一列「预赛最好成绩」，「最好成绩」改称「最终成绩」。
      // §C.31：预赛最好成绩移到预赛试跳与决赛试跳之间；仰卧起坐只留一列「最终成绩」。
      var prelimBest = !!b.prelimBest, singleScore = !!b.singleScore;
      // 列宽显式分配：试跳格窄、姓名/单位列够宽，避免文字折行把行高撑成两倍，
      // 否则人数多的田赛会被挤出本页、在下一页只留标题（空白页）。
      // 普通田赛 12 列；跳远类 13 列（4 固定 + 预赛3 + 预赛最好1 + 决赛3 + 最终 + 名次 = 100%）；
      // 仰卧起坐 6 列（顺序/号码/姓名/单位/最终成绩/名次 = 100%）。
      var fCols;
      if (singleScore) {
        fCols = ['6%', '9%', '14%', '20%', '35%', '16%'];
      } else {
        fCols = prelimBest ? ['5%', '7%', '11%', '14%'] : ['5%', '8%', '12%', '15%'];
        for (var ct = 0; ct < 3; ct++) fCols.push(prelimBest ? '6%' : (hasFinal ? '7%' : '14%'));
        if (prelimBest) fCols.push('11%');
        if (hasFinal) for (var ct2 = 0; ct2 < 3; ct2++) fCols.push(prelimBest ? '6%' : '7%');
        if (prelimBest) fCols.push('10%', '6%'); else fCols.push('12%', '6%');
      }
      var colHtml = '<colgroup>' + fCols.map(function (w) { return '<col style="width:' + w + '">'; }).join('') + '</colgroup>';
      h += '<table class="ck-field">' + colHtml + '<thead>';
      if (singleScore) {
        h += '<tr><th class="hp-rlabel">顺序</th><th>号码</th><th>姓名</th><th>单位</th><th>最终成绩</th><th>名次</th></tr>';
      } else {
        h += '<tr><th class="hp-rlabel">顺序</th><th>号码</th><th>姓名</th><th>单位</th>'
          + '<th colspan="3">预赛' + tw + '</th>'
          + (prelimBest ? '<th>预赛最好成绩</th>' : '')
          + (hasFinal ? '<th colspan="3">决赛' + tw + '</th>' : '')
          + '<th>' + (prelimBest ? '最终成绩' : '最好成绩') + '</th><th>名次</th></tr>'
          + '<tr><th class="hp-rlabel"></th><th></th><th></th><th></th>'
          + '<th>①</th><th>②</th><th>③</th>'
          + (prelimBest ? '<th></th>' : '')
          + (hasFinal ? '<th>①</th><th>②</th><th>③</th>' : '')
          + '<th></th><th></th></tr>';
      }
      h += '</thead><tbody>';
      // 表格固定铺满本页容量（20 行）：人数不足时补整行留白的带框空格子，
      // 不印序号、不印姓名，现场可直接手写补录；表格线一直画到页底。
      var fRows = Math.max(ents.length, u.rows || 0);
      for (var fr = 0; fr < fRows; fr++) {
        var fen = ents[fr];
        h += '<tr><td class="hp-rlabel">' + (fen ? (u.from + fr + 1) : '') + '</td>'
          + '<td>' + (fen ? esc(fen.number) : '') + '</td>'
          + '<td>' + (fen ? esc(fen.name) : '') + '</td>'
          + '<td>' + (fen ? esc(fen.team) : '') + '</td>';
        if (singleScore) {
          h += '<td class="ck-trial"></td><td class="ck-trial"></td></tr>';
        } else {
          for (var t0 = 0; t0 < 3; t0++) h += '<td class="ck-trial"></td>';
          if (prelimBest) h += '<td class="ck-trial"></td>';
          if (hasFinal) for (var t1 = 0; t1 < 3; t1++) h += '<td class="ck-trial"></td>';
          h += '<td class="ck-trial"></td><td class="ck-trial"></td></tr>';
        }
      }
      h += '</tbody></table>';
    } else if (b.kind === 'highjump') {
      // 跳高专用「高度成绩记录表」：序号/号码/姓名/单位 + 26 个等宽空白高度格 + 成绩/名次/备注，
      // 底部三处签字位。列宽显式分配，保证 20 人/页也不会因文字折行撑出空白页。
      // §C.31：前四列压缩（34%→26%），腾出的宽度全部给空白高度格，仍合计 100% 正好铺满一页。
      var hEnts = (b.entries || []).slice(u.from, u.to), HC = b.heightCols || 26;
      var hjFixed = ['3%', '5%', '8%', '10%'], hjRight = ['7%', '5%', '5%'];
      var hjEach = (100 - (3 + 5 + 8 + 10 + 7 + 5 + 5)) / HC;
      var hjCols = hjFixed.slice();
      for (var hci = 0; hci < HC; hci++) hjCols.push(hjEach.toFixed(3) + '%');
      hjCols = hjCols.concat(hjRight);
      var hjColHtml = '<colgroup>' + hjCols.map(function (w) { return '<col style="width:' + w + '">'; }).join('') + '</colgroup>';
      // 横版页表格 160mm≈605px，扣掉标题/副标题/表头/签字行约 140px 后按「本页固定行数」均分；
      // 行数恒为 20（不足补空行），所以行高稳定在 24px，人少时表格也铺满整页、不会只占上半张。
      var hjRows = Math.max(hEnts.length, u.rows || 0);
      var hjRowH = hjRows ? Math.max(22, Math.min(32, Math.floor(480 / hjRows))) : 30;
      h += '<table class="ck-hj" style="--hj-row:' + hjRowH + 'px">' + hjColHtml + '<thead><tr>'
        + '<th>序<br>号</th><th>号<br>码</th><th>姓<br>名</th><th>单<br>位</th>';
      for (var hch = 0; hch < HC; hch++) h += '<th></th>';
      h += '<th>成<br>绩</th><th>名<br>次</th><th>备<br>注</th></tr></thead><tbody>';
      for (var hr = 0; hr < hjRows; hr++) {
        var hen = hEnts[hr];
        h += '<tr><td class="hp-rlabel">' + (hen ? (u.from + hr + 1) : '') + '</td>'
          + '<td>' + (hen ? esc(hen.number) : '') + '</td>'
          + '<td>' + (hen ? esc(hen.name) : '') + '</td>'
          + '<td>' + (hen ? esc(hen.team) : '') + '</td>';
        for (var hj = 0; hj < HC; hj++) h += '<td class="hj-blank"></td>';
        h += '<td class="hj-blank"></td><td class="hj-blank"></td><td class="hj-blank"></td></tr>';
      }
      h += '</tbody></table>';
      h += '<table class="hj-sign"><tr><td align="left">田赛裁判长：</td><td align="center">主裁判：</td><td align="right">记录员：</td></tr></table>';
    }
    return h;
  }
  function checkinPageHtml(pg) {
    var isFull = (pg.length === 1 && pg[0].full), land = isCheckinLandPage(pg);
    var pageH = land ? CK_LAND_PAGE_H : CK_PAGE_H;
    var pagePx = land ? CK_LAND_PAGE_PX : '899';
    var slotH = isFull ? pageH : CK_SLOT_H;
    // Word 对 mm 的 CSS 高度支持不稳，同时给出等价的像素 height 属性（96dpi：238mm≈899px、119mm≈450px、160mm≈605px）
    var slotPx = isFull ? pagePx : '450';
    var s = '<div class="ck-pgwrap' + (land ? ' ck-landwrap' : '') + '">'
      + '<table class="ck-page' + (isFull ? ' ck-full' : '') + '" height="' + pagePx + '" style="height:' + pageH + ';margin:0"><tbody>';
    for (var i = 0; i < (isFull ? 1 : 2); i++) {
      var u = pg[i];
      s += '<tr height="' + slotPx + '" style="height:' + slotH + '"><td class="ck-slot" height="' + slotPx + '" valign="' + (isFull ? 'top' : 'middle') + '"'
        + ' style="height:' + slotH + ';vertical-align:' + (isFull ? 'top' : 'middle') + ';border:0;padding:' + (isFull ? '0' : CK_GAP + ' 0') + ';box-sizing:border-box">'
        + (u ? '<div class="ck-block">' + checkinUnitHtml(u) + '</div>' : '') + '</td></tr>';
    }
    return s + '</tbody></table></div>';
  }

  /* ---- 轻量 XLSX 写出：社区版 SheetJS 不写分页符，这里自己生成带 <rowBreaks> 的 xlsx，
         使 Excel 打印时与打印稿一样「一页两组、项目首组另起一页」 ---- */
  var XL_NC = 12;   // 统一 12 列（田赛 12 列；径赛不足的列留白）
  function u8(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var s = unescape(encodeURIComponent(str)), a = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i) & 255;
    return a;
  }
  var CRC_T = (function () {
    var t = new Uint32Array(256);
    for (var i = 0; i < 256; i++) { var c = i; for (var j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); t[i] = c >>> 0; }
    return t;
  })();
  function crc32(b) { var c = 0xFFFFFFFF; for (var i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zipStored(files) {
    var parts = [], central = [], off = 0;
    files.forEach(function (f) {
      var nb = u8(f.name), db = f.data, crc = crc32(db);
      var lh = new Uint8Array(30 + nb.length), lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true); lv.setUint16(10, 0, true); lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true); lv.setUint32(18, db.length, true); lv.setUint32(22, db.length, true);
      lv.setUint16(26, nb.length, true); lv.setUint16(28, 0, true); lh.set(nb, 30);
      parts.push(lh, db);
      var ch = new Uint8Array(46 + nb.length), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true); cv.setUint16(12, 0, true); cv.setUint16(14, 0, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, db.length, true); cv.setUint32(24, db.length, true);
      cv.setUint16(28, nb.length, true); cv.setUint16(30, 0, true); cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true); cv.setUint16(36, 0, true); cv.setUint32(38, 0, true); cv.setUint32(42, off, true);
      ch.set(nb, 46); central.push(ch);
      off += lh.length + db.length;
    });
    var cdSize = 0; central.forEach(function (c) { cdSize += c.length; });
    var eo = new Uint8Array(22), ev = new DataView(eo.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(4, 0, true); ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, off, true); ev.setUint16(20, 0, true);
    var all = parts.concat(central, [eo]), total = 0, out, pos = 0;
    all.forEach(function (c) { total += c.length; });
    out = new Uint8Array(total);
    all.forEach(function (c) { out.set(c, pos); pos += c.length; });
    return out;
  }
  function xlEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function xlCol(i) { var s = '', n = i + 1; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
  var XL_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="4"><font><sz val="11"/><name val="Microsoft YaHei"/></font>'
    + '<font><b/><sz val="20"/><name val="Microsoft YaHei"/></font>'
    + '<font><b/><sz val="13"/><name val="Microsoft YaHei"/></font>'
    + '<font><b/><sz val="11"/><name val="Microsoft YaHei"/></font></fonts>'
    + '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FF9DC3E6"/><bgColor indexed="64"/></patternFill></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FFF3F3F3"/><bgColor indexed="64"/></patternFill></fill></fills>'
    + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>'
    + '<border><left style="thin"><color rgb="FFB8B8B8"/></left><right style="thin"><color rgb="FFB8B8B8"/></right>'
    + '<top style="thin"><color rgb="FFB8B8B8"/></top><bottom style="thin"><color rgb="FFB8B8B8"/></bottom><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="6">'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
    + '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>'
    + '<xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
    + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  // 一张工作表只能有一种纸张方向，所以纵向页与横向跳高页各自成 sheet；
  // 每个 sheet 独立带 A4 pageSetup 与 rowBreaks，整本工作簿依次打印即与打印稿分页一致。
  function xlParts(n, names) {
    var ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>';
    var sheets = '', rels = '';
    for (var i = 1; i <= n; i++) {
      ct += '<Override PartName="/xl/worksheets/sheet' + i + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
      sheets += '<sheet name="' + xlEsc(names[i - 1] || ('检录单' + i)) + '" sheetId="' + i + '" r:id="rId' + i + '"/>';
      rels += '<Relationship Id="rId' + i + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + i + '.xml"/>';
    }
    ct += '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>';
    rels += '<Relationship Id="rId' + (n + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>';
    return {
      '[Content_Types].xml': ct,
      '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheets + '</sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels + '</Relationships>',
      'xl/styles.xml': XL_STYLES
    };
  }
  function checkinSheetXml(aoa) {
    var nc = aoa.__nc || XL_NC;
    var sm = aoa.__styles || [], ht = aoa.__heights || [], mgs = aoa.__merges || [], brks = aoa.__breaks || [], cw = aoa.__cols || [];
    var s = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'
      + '<dimension ref="A1:' + xlCol(nc - 1) + Math.max(1, aoa.length) + '"/>'
      + '<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>';
    for (var c = 0; c < nc; c++) s += '<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + (cw[c] != null ? cw[c] : 9) + '" customWidth="1"/>';
    s += '</cols><sheetData>';
    for (var r = 0; r < aoa.length; r++) {
      s += '<row r="' + (r + 1) + '" ht="' + (ht[r] || 22) + '" customHeight="1">';
      for (var cc = 0; cc < nc; cc++) {
        var v = (aoa[r][cc] == null ? '' : String(aoa[r][cc])), sty = (sm[r] && sm[r][cc]) || 0, ref = xlCol(cc) + (r + 1);
        s += v === '' ? '<c r="' + ref + '" s="' + sty + '"/>' : '<c r="' + ref + '" s="' + sty + '" t="inlineStr"><is><t xml:space="preserve">' + xlEsc(v) + '</t></is></c>';
      }
      s += '</row>';
    }
    s += '</sheetData>';
    if (mgs.length) {
      s += '<mergeCells count="' + mgs.length + '">';
      mgs.forEach(function (m) { s += '<mergeCell ref="' + xlCol(m.s.c) + (m.s.r + 1) + ':' + xlCol(m.e.c) + (m.e.r + 1) + '"/>'; });
      s += '</mergeCells>';
    }
    s += '<printOptions horizontalCentered="1"/><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
      + '<pageSetup paperSize="9" orientation="' + (aoa.__orientation === 'landscape' ? 'landscape' : 'portrait') + '" fitToWidth="1" fitToHeight="0"/>';
    if (brks.length) {
      s += '<rowBreaks count="' + brks.length + '" manualBreakCount="' + brks.length + '">';
      brks.forEach(function (id) { s += '<brk id="' + id + '" max="16383" man="1"/>'; });
      s += '</rowBreaks>';
    }
    return s + '</worksheet>';
  }
  function makeCheckinXlsxBytes(aoa) {
    var sheets = aoa.__sheets || [aoa];
    var parts = xlParts(sheets.length, sheets.map(function (sh, i) {
      return (sh.__orientation === 'landscape' ? '跳高(横)' : '检录单(竖)') + (sheets.length > 1 ? (i + 1) : '');
    }));
    var files = [];
    Object.keys(parts).forEach(function (n) { files.push({ name: n, data: u8(parts[n]) }); });
    sheets.forEach(function (sh, i) { files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: u8(checkinSheetXml(sh)) }); });
    return zipStored(files);
  }

  /* ============================================================
   * 分布式报名包写出（§6.52）
   * 与 checkinSheetXml 相互独立：报名包需要公式 / 数据验证 / 条件格式 / 隐藏规则页，
   * 故另写一份 worksheet XML 生成器，共用 u8 / crc32 / zipStored / xlEsc / xlCol。
   * 坐标约定必须与 Domain.parseRegistrationPack 严格一致。
   * ============================================================ */
  var PACK_ROWS = 20;          // 数据行数量（每队最多 20 名运动员；§6.57 由 60 调整为 20）
  var PACK_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="7">'
    + '<font><sz val="11"/><name val="Microsoft YaHei"/></font>'
    + '<font><b/><sz val="16"/><name val="Microsoft YaHei"/></font>'
    + '<font><b/><sz val="11"/><name val="Microsoft YaHei"/></font>'
    + '<font><sz val="10"/><color rgb="FF666666"/><name val="Microsoft YaHei"/></font>'
    + '<font><b/><sz val="11"/><color rgb="FF1B5E20"/><name val="Microsoft YaHei"/></font>'
    + '<font><b/><sz val="14"/><color rgb="FFFF0000"/><name val="Microsoft YaHei"/></font>'
    + '<font><b/><sz val="16"/><color rgb="FFFF0000"/><name val="Microsoft YaHei"/></font></fonts>'
    + '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FF9DC3E6"/><bgColor indexed="64"/></patternFill></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FFF3F3F3"/><bgColor indexed="64"/></patternFill></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FFFFF4CE"/><bgColor indexed="64"/></patternFill></fill></fills>'
    + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>'
    + '<border><left style="thin"><color rgb="FFB8B8B8"/></left><right style="thin"><color rgb="FFB8B8B8"/></right>'
    + '<top style="thin"><color rgb="FFB8B8B8"/></top><bottom style="thin"><color rgb="FFB8B8B8"/></bottom><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="11">'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + '<xf numFmtId="0" fontId="1" fillId="4" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
    + '<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>'
    + '<xf numFmtId="0" fontId="2" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
    + '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
    + '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
    + '<xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="6" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>'
    + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    + '<dxfs count="1"><dxf><font><b/><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf></dxfs>'
    + '</styleSheet>';

  // 单元格可为原始值，或 { f: 公式(不带=), v: 缓存值 }；styles/colWidths 按行列给索引。
  function packSheetXml(sh) {
    var aoa = sh.aoa, styles = sh.styles || [], heights = sh.heights || [], cw = sh.cols || [];
    var nc = sh.nc || 12, mgs = sh.merges || [], dvs = sh.validations || [], cfs = sh.formats || [];
    var s = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<dimension ref="A1:' + xlCol(nc - 1) + Math.max(1, aoa.length) + '"/>'
      + '<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>';
    for (var c = 0; c < nc; c++) s += '<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + (cw[c] != null ? cw[c] : 10) + '" customWidth="1"/>';
    s += '</cols><sheetData>';
    for (var r = 0; r < aoa.length; r++) {
      s += '<row r="' + (r + 1) + '"' + (heights[r] ? ' ht="' + heights[r] + '" customHeight="1"' : '') + '>';
      var row = aoa[r] || [];
      for (var cc = 0; cc < nc; cc++) {
        var raw = row[cc], sty = (styles[r] && styles[r][cc]) || 0, ref = xlCol(cc) + (r + 1);
        if (raw && typeof raw === 'object' && raw.f) {
          var tAttr = raw.t === 'str' ? ' t="str"' : '';
          var cached = raw.t === 'str' ? (raw.v == null ? '' : raw.v) : (raw.v == null ? 0 : raw.v);
          s += '<c r="' + ref + '" s="' + sty + '"' + tAttr + '><f>' + xlEsc(raw.f) + '</f><v>' + xlEsc(cached) + '</v></c>';
        } else {
          var v = (raw == null ? '' : String(raw));
          if (v === '') s += '<c r="' + ref + '" s="' + sty + '"/>';
          else if (/^-?\d+(\.\d+)?$/.test(v) && !sh.asText) s += '<c r="' + ref + '" s="' + sty + '"><v>' + v + '</v></c>';
          else s += '<c r="' + ref + '" s="' + sty + '" t="inlineStr"><is><t xml:space="preserve">' + xlEsc(v) + '</t></is></c>';
        }
      }
      s += '</row>';
    }
    s += '</sheetData>';
    if (mgs.length) {
      s += '<mergeCells count="' + mgs.length + '">';
      mgs.forEach(function (m) { s += '<mergeCell ref="' + m + '"/>'; });
      s += '</mergeCells>';
    }
    cfs.forEach(function (cf) {
      s += '<conditionalFormatting sqref="' + cf.sqref + '"><cfRule type="expression" dxfId="0" priority="1" stopIfTrue="0"><formula>' + xlEsc(cf.formula) + '</formula></cfRule></conditionalFormatting>';
    });
    if (dvs.length) {
      s += '<dataValidations count="' + dvs.length + '">';
      dvs.forEach(function (dv) {
        s += '<dataValidation type="' + dv.type + '"' + (dv.allowBlank === false ? ' allowBlank="0"' : ' allowBlank="1"')
          + ' showErrorMessage="1" errorStyle="stop" errorTitle="' + xlEsc(dv.title || '输入不符合规则') + '"'
          + ' error="' + xlEsc(dv.error || '请按规则填写') + '" sqref="' + dv.sqref + '">'
          + '<formula1>' + xlEsc(dv.formula) + '</formula1></dataValidation>';
      });
      s += '</dataValidations>';
    }
    s += '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>';
    return s + '</worksheet>';
  }

  // 下载模板（报名表模板）专用样式：白底、黑字加粗表头、黑色细边框（§6.67，照搬用户参考截图）。
  var TEMPLATE_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font>'
    + '<font><b/><sz val="11"/><name val="Microsoft YaHei"/></font></fonts>'
    + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>'
    + '<border><left style="thin"><color rgb="FF595959"/></left><right style="thin"><color rgb="FF595959"/></right>'
    + '<top style="thin"><color rgb="FF595959"/></top><bottom style="thin"><color rgb="FF595959"/></bottom><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="3">'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + '<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
    + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

  function packWorkbookParts(sheets, stylesXml) {
    var ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>';
    var shs = '', rels = '';
    sheets.forEach(function (sh, i) {
      ct += '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
      shs += '<sheet name="' + xlEsc(sh.name) + '" sheetId="' + (i + 1) + '"' + (sh.hidden ? ' state="hidden"' : '') + ' r:id="rId' + (i + 1) + '"/>';
      rels += '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
    });
    ct += '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>';
    rels += '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>';
    return {
      '[Content_Types].xml': ct,
      '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets>' + shs + '</sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rels + '</Relationships>',
      'xl/styles.xml': stylesXml || PACK_STYLES
    };
  }

  function packXlsxBytes(sheets) {
    var parts = packWorkbookParts(sheets), files = [];
    Object.keys(parts).forEach(function (n) { files.push({ name: n, data: u8(parts[n]) }); });
    sheets.forEach(function (sh, i) { files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: u8(packSheetXml(sh)) }); });
    return zipStored(files);
  }

  // 生成「报名表模板」xlsx（§6.67）：照搬用户参考截图的白底黑字加粗 + 黑色细边框样式。
  // 列：单位全称 / 简称 / 大组 / 组别 / 号码 / 姓名 / 项目1..N / 领队 / 教练；
  // 项目列数 N = max(3, 全赛会每人限报项数)（§6.91 由子组级上移为全局）。
  // 导入端 buildRoster 已兼容这些列名（单位全称 / 简称 / 大组 / 组别 / 项目N / 领队 / 教练），模板改动不影响导入。
  function makeTemplateXlsx(meet) {
    meet = meet || {};
    var groups = meet.groups || [], events = meet.events || [], sgs = [];
    groups.forEach(function (g) { (g.children || []).forEach(function (sg) { sgs.push(sg); }); });
    var nProj = Math.max(3, D.maxEventsPerAthlete(meet));
    var headers = ['单位全称', '简称', '大组', '组别', '号码', '姓名'];
    for (var i = 1; i <= nProj; i++) headers.push('项目' + i);
    headers.push('领队', '教练');
    var nc = headers.length;
    var g0 = groups[0], sg0 = sgs[0];
    var indEvs = events.filter(function (e) { return !D.packIsTeamEvent(e); });
    var ev0 = indEvs[0];
    var example = ['（示例）' + (g0 ? g0.name : '高一') + '1班', '示例1', g0 ? g0.name : '高一', sg0 ? sg0.name : '男子组', '', '张三', ev0 ? ev0.name : '50米'];
    for (var k = 2; k <= nProj; k++) example.push('');
    example.push('领队姓名', '教练姓名');
    var aoa = [headers, example];
    var styles = [headers.map(function () { return 1; }), example.map(function () { return 2; })];
    var heights = [26, 22], cw = [];
    for (var c = 0; c < nc; c++) cw.push(c === 0 ? 18 : 10);
    var sh = { name: '报名表', aoa: aoa, styles: styles, heights: heights, cols: cw, nc: nc, merges: [], validations: [], formats: [], asText: true };
    var parts = packWorkbookParts([sh], TEMPLATE_STYLES);
    var files = [];
    Object.keys(parts).forEach(function (n) { files.push({ name: n, data: u8(parts[n]) }); });
    files.push({ name: 'xl/worksheets/sheet1.xml', data: u8(packSheetXml(sh)) });
    return new Blob([zipStored(files)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  // 文件名净化：可选发放名单只用于命名，表内不预填任何队伍信息。
  function safeFileName(name) {
    return String(name || '队伍').replace(/[\\\/:*?"<>|\r\n]/g, '_').slice(0, 40) || '队伍';
  }

  // 生成一份报名包（一个代表队 / 一个大组）。表头坐标与 Domain.parseRegistrationPack 一一对应。
  function makeRegistrationPack(meet, teamName, shortName, leader, coach) {
    var rules = D.registrationRules(meet);
    var indEvs = (rules.events || []).filter(function (e) { return !e.isTeam; });
    var n = indEvs.length;
    if (!n) return null;
    // §6.56：队伍信息 + 教练/提交状态合并为一行，该行需 12 列（A~L），故 nc 下限提到 12；
    // 同时把「领队/教练」等字段留在 B/D/F/H/J 列，避免项目少于 3 个时 H 列被截断。
    // d0=4：标题(0)/合并信息行(1)/填写说明(2)/矩阵表头(3) 之后，数据从第 4 行起（项目以列头形式呈现，无需额外清单行）。
    var sumCol = 2 + n, limCol = 3 + n, stCol = 4 + n;
    // §6.98：隐藏辅助列固定放在所有可见列之后，装「子组 → 性别」映射（VLOOKUP 公式），供项目格按性别过滤计数。
    var gdCol = Math.max(12, 5 + n), nc = gdCol + 1;
    var d0 = 4, d1 = d0 + PACK_ROWS - 1, sumR = d1 + 1, maleR = d1 + 2, femaleR = d1 + 3, limR = d1 + 4; // 0-based
    var E0 = xlCol(2), EN = xlCol(1 + n), GD = xlCol(gdCol);
    var perTeam = Number(rules.entryLimitPerTeamEvent || 0) || 9999;
    var perPerson = Number(rules.maxEventsPerAthlete || 0) || 0; // §6.91：全赛会统一的每人限报项数
    var ppText = perPerson > 0 ? ('每人限报 ' + perPerson + ' 项') : '每人限报不限';
    var ptText = perTeam !== 9999 ? ('每队每项目限报 ' + perTeam + ' 人（男女分别计算）') : '每队每项目限报不限';

    function row(nc2) { var a = new Array(nc2 || nc); for (var i = 0; i < a.length; i++) a[i] = ''; return a; }
    function sty(nc2) { var a = new Array(nc2 || nc); for (var i = 0; i < a.length; i++) a[i] = 0; return a; }
    // §6.98：隐藏辅助列公式——用本行子组名去 _选项 页「子组 → 性别」映射表取性别。
    // MATCH 精确匹配，子组未填或查不到时留空（视为未分性别，不拦填报，由汇总端兜底）。
    function gdFormulaCell(arr, r) {
      arr[gdCol] = { f: 'IF($B' + (r + 1) + '="","",IFERROR(INDEX(\'_选项\'!$J$2:$J$300,MATCH($B' + (r + 1) + ',\'_选项\'!$I$2:$I$300,0)),""))', v: '', t: 'str' };
    }
    var aoa = [], styles = [], heights = [];

    // 行0：标题
    var r0 = row(); r0[0] = (rules.meetName || '运动会') + ' · 代表队报名表';
    var s0 = sty(); s0[0] = 1; aoa.push(r0); styles.push(s0); heights.push(34);
    // §6.56：把「代表队信息」与「教练 / 提交状态」两行合成一行（A~L 紧凑排布）。
    // 版本/指纹自 §6.55 起已不在抬头显示，真身存于隐藏 _规则 页；提交状态公式仍按绝对地址
    // 引用底部「合计/上限」行，所在列变化不影响计算。解析端改为按「教练」标签定位，兼容本版与旧表。
    var r1 = row(nc);
    r1[0] = '代表队全称*'; r1[1] = teamName; r1[2] = '简称*'; r1[3] = shortName || '';
    r1[4] = '所属大组*'; r1[5] = ''; r1[6] = '领队'; r1[7] = leader || '';
    r1[8] = '教练'; r1[9] = coach || ''; r1[10] = '提交状态';
    // §6.98：提交状态改按男女分别判断——男 / 女合计行各自与上限行比较，任一性别超额即拦截。
    r1[11] = { f: 'IF(OR('
      + 'SUMPRODUCT(--(' + E0 + (maleR + 1) + ':' + EN + (maleR + 1) + '>' + E0 + (limR + 1) + ':' + EN + (limR + 1) + '))>0,'
      + 'SUMPRODUCT(--(' + E0 + (femaleR + 1) + ':' + EN + (femaleR + 1) + '>' + E0 + (limR + 1) + ':' + EN + (limR + 1) + '))>0,'
      + 'SUMPRODUCT(--(' + xlCol(sumCol) + (d0 + 1) + ':' + xlCol(sumCol) + (d1 + 1) + '>' + xlCol(limCol) + (d0 + 1) + ':' + xlCol(limCol) + (d1 + 1) + '),'
      + '--(' + xlCol(limCol) + (d0 + 1) + ':' + xlCol(limCol) + (d1 + 1) + '>0))>0),"❌ 存在超额，暂不可提交","✅ 校验通过，可提交")', v: '', t: 'str' };
    var s1 = sty(nc); [0, 2, 4, 6, 8, 10].forEach(function (i) { s1[i] = 2; });
    [1, 3, 5, 7, 9].forEach(function (i) { s1[i] = 3; }); s1[11] = 8;
    aoa.push(r1); styles.push(s1); heights.push(28);
    // 行2：填写说明（§6.61：应「把这5条显示出来」恢复主表展示 ①~⑤ 每条一行；r2 已合并 A3:L3 占满整行宽，
    // 故每条通常一行即可容纳；行高调到装得下 6 行红字的紧凑值（130），避免 §6.59 的 320 过高把数据区挤出首屏。
    // 完整规则始终保留在「填写说明」工作表，主表只作醒目速览。style 9 = 14pt 红粗、已带 wrapText。）
    var readmeSum = [
      '① 简称不超过 ' + rules.shortNameMax + ' 字且各队不得重复',
      '② 在项目列填数字 1 表示报名，留空表示不报（' + ppText + '；每队每项目限报男女分开算）',
      '③ 超额时该格会被拒绝输入、并标红提示',
      '④ 请勿改动蓝色列头、删除合计 / 上限行或隐藏的规则页'
    ];
    var r2 = row(nc);
    r2[0] = '填写说明（完整版见「填写说明」工作表）：\n' + readmeSum.join('\n');
    var s2 = sty(nc); s2[0] = 9; aoa.push(r2); styles.push(s2); heights.push(130);
    // 矩阵表头（项目以列头形式呈现：E 列往后为各项目名；sumCol 必须是「已报项数」；
    // parseRegistrationPack 按「姓名*」标签定位此行，不依赖固定行号，故本行位置变化不影响导入）。
    var r3 = row(nc); r3[0] = '姓名*'; r3[1] = '子组*';
    indEvs.forEach(function (e, i) { r3[2 + i] = e.name; });
    r3[sumCol] = '已报项数'; r3[limCol] = '本行上限'; r3[stCol] = '本行状态';
    var s3 = sty(nc); for (var q = 0; q < nc; q++) s3[q] = 4;
    aoa.push(r3); styles.push(s3); heights.push(34);
    // 数据行（第 d0 行起，0-based）
    for (var r = d0; r <= d1; r++) {
      var rr = row(), sr = sty();
      sr[sumCol] = 6; sr[limCol] = 6; sr[stCol] = 5;
      rr[sumCol] = { f: 'COUNTIF(' + E0 + (r + 1) + ':' + EN + (r + 1) + ',1)', v: 0 };
      // §6.93：每人限报项已是「全赛会统一值」（§6.91），本行上限直接写全局 perPerson 数值，
      // 不再靠 "大组|子组" VLOOKUP 从 _选项 取值。旧写法在用户未填抬头「所属大组」时查不到 →
      // IFERROR 回退 0（不限），致按行校验 $G5=0 放行、提交状态误判通过（截图实测）。
      rr[limCol] = perPerson;
      rr[stCol] = { f: 'IF($B' + (r + 1) + '="","",IF(AND($' + xlCol(limCol) + (r + 1) + '>0,$' + xlCol(sumCol) + (r + 1) + '>$' + xlCol(limCol) + (r + 1) + ')),"❌ 超过每人限报项（上限 ' + perPerson + ' 项）","✅ 正常"))', v: '', t: 'str' };
      // §6.98：隐藏辅助列——按本行子组查 _选项 的性别映射（男/女），空子组留空。
      gdFormulaCell(rr, r);
      for (var q2 = 0; q2 < nc; q2++) if (!sr[q2]) sr[q2] = 5;
      aoa.push(rr); styles.push(sr); heights.push(22);
    }
    // §6.98：合计行拆成「本队合计(总) / 男子合计 / 女子合计」，上限仍单行（男女各套用同一个数字）。
    // 男/女合计用 SUMIF 按隐藏辅助列的性别过滤，仅统计填 1 的格子。
    var rs = row(); rs[0] = '本队合计';
    var ss = sty(); ss[0] = 2; for (var q3 = 0; q3 < nc; q3++) if (!ss[q3]) ss[q3] = 6;
    for (var i2 = 0; i2 < n; i2++) rs[2 + i2] = { f: 'COUNTIF(' + xlCol(2 + i2) + (d0 + 1) + ':' + xlCol(2 + i2) + (d1 + 1) + ',1)', v: 0 };
    aoa.push(rs); styles.push(ss); heights.push(24);
    [['男子合计', maleR, '男'], ['女子合计', femaleR, '女']].forEach(function (spec) {
      var rrow = row(); rrow[0] = spec[0];
      var rsty = sty(); rsty[0] = 2; for (var q = 0; q < nc; q++) if (!rsty[q]) rsty[q] = 6;
      for (var i = 0; i < n; i++) {
        var col = xlCol(2 + i);
        rrow[2 + i] = { f: 'COUNTIFS(' + col + (d0 + 1) + ':' + col + (d1 + 1) + ',1,' + GD + (d0 + 1) + ':' + GD + (d1 + 1) + ',"' + spec[2] + '")', v: 0 };
      }
      aoa.push(rrow); styles.push(rsty); heights.push(24);
    });
    var rl = row(); rl[0] = '每队上限' + (rules.entryLimitPerTeamEvent > 0 ? '（男女各）' : '（不限）');
    var sl = sty(); sl[0] = 2; for (var q4 = 0; q4 < nc; q4++) if (!sl[q4]) sl[q4] = 6;
    for (var i3 = 0; i3 < n; i3++) rl[2 + i3] = perTeam;
    aoa.push(rl); styles.push(sl); heights.push(24);

    var cw = []; for (var q5 = 0; q5 < nc; q5++) cw.push(q5 === 0 ? 16 : (q5 === 1 ? 14 : (q5 >= sumCol ? 14 : 12)));
    cw[sumCol] = 12; cw[limCol] = 12; cw[stCol] = 20; cw[gdCol] = 2; // §6.98：性别辅助列收窄（实际可隐藏）
    var main = {
      name: '报名表', aoa: aoa, styles: styles, heights: heights, cols: cw, nc: nc,
      // §6.65：矩阵表头行（第 4 行，0-based 第 3 行）承载各列标题（姓名*/子组*/各项目/已报项数/本行上限/本行状态），
      // 必须逐列显示，故此处只合并标题行与填写说明行，绝不可再整行合并矩阵表头（此前误合并导致除姓名*外全列头被清空）。
      merges: ['A1:' + xlCol(nc - 1) + '1', 'A3:' + xlCol(nc - 1) + '3'],
      validations: [
        { type: 'custom', sqref: 'B2', allowBlank: false, title: '代表队全称必填', error: '请填写代表队全称（校际比赛建议用学校全名）', formula: 'LEN($B$2)>0' },
        { type: 'custom', sqref: 'D2', allowBlank: false, title: '简称不符合要求', error: '简称为必填，且不超过 ' + rules.shortNameMax + ' 个字（分组表与成绩录入表会用简称）', formula: 'AND(LEN($D$2)>0,LEN($D$2)<=' + rules.shortNameMax + ')' },
        { type: 'list', sqref: 'F2', title: '请选择大组', error: '大组名称必须取自初始设置中的大组', formula: "'_选项'!$A$2:$A$" + Math.max(2, rules.groups.length + 1) },
        { type: 'list', sqref: 'B' + (d0 + 1) + ':B' + (d1 + 1), title: '请选择子组', error: '子组名称必须取自初始设置，且须属于抬头所选大组', formula: "'_选项'!$B$2:$B$300" },
        // §6.93：原两条 custom 验证 sqref 都是项目区（C5:E24），WPS/Excel 对同一区域只执行一条
        // ——实测执行了「填1或留空」那条，「每人限报项」被忽略，导致填 1 超额不报错、填 2 却报错。
        // 现合并为一条：AND(填1或留空, 每队每项目限报[按列], 每人限报项[按行])，三个限制同时生效。
        // 上限=0 表示不限；未填姓名/子组时不误拦空行。错误文案区分「填值格式」与「超额」两件事。
        { type: 'custom', sqref: E0 + (d0 + 1) + ':' + EN + (d1 + 1),
          title: '报名填写不符合要求',
          error: '项目格只能填数字 1（报名）或留空（不报）；不得超过每队每项目限报人数（男女分别计算）与每人限报项数（每人上限 '
            + (perPerson > 0 ? perPerson + ' 项' : '不限') + '）',
          // §6.98：按列限报改为按「本行性别」过滤计数——同队同项目，男、女各用一份名额。
          formula: 'AND(OR(' + E0 + (d0 + 1) + '=1,' + E0 + (d0 + 1) + '=""),'
            + 'COUNTIFS(' + E0 + '$' + (d0 + 1) + ':' + E0 + '$' + (d1 + 1) + ',1,'
            + '$' + GD + '$' + (d0 + 1) + ':$' + GD + '$' + (d1 + 1) + ',$' + GD + (d0 + 1) + ')<=' + E0 + '$' + (limR + 1) + ','
            + 'OR($B' + (d0 + 1) + '="",$' + xlCol(limCol) + (d0 + 1) + '=0,'
            + 'COUNTIF($' + E0 + (d0 + 1) + ':$' + EN + (d0 + 1) + ',1)<=$' + xlCol(limCol) + (d0 + 1) + '))' },
      ],
      formats: [
        { sqref: E0 + (sumR + 1) + ':' + EN + (sumR + 1), formula: E0 + (sumR + 1) + '>' + E0 + '$' + (limR + 1) },
        // §6.98：男 / 女合计行各自超额标红，便于填报时发现某一性别单独超限。
        { sqref: E0 + (maleR + 1) + ':' + EN + (maleR + 1), formula: E0 + (maleR + 1) + '>' + E0 + '$' + (limR + 1) },
        { sqref: E0 + (femaleR + 1) + ':' + EN + (femaleR + 1), formula: E0 + (femaleR + 1) + '>' + E0 + '$' + (limR + 1) },
        { sqref: xlCol(sumCol) + (d0 + 1) + ':' + xlCol(stCol) + (d1 + 1), formula: 'AND($' + xlCol(limCol) + (d0 + 1) + '>0,$' + xlCol(sumCol) + (d0 + 1) + '>$' + xlCol(limCol) + (d0 + 1) + ')' }
      ]
    };

    // 隐藏规则页：A1 存 JSON 规则快照（parseRegistrationPack 读取）
    var cfgAoa = [[JSON.stringify(rules)]];
    var cfg = { name: '_规则', aoa: cfgAoa, nc: 1, hidden: true, asText: true, cols: [120], styles: [[0]] };
    // 隐藏选项页：A/B/C 列是三个下拉的纯净来源；E~H 列是「大组+子组 → 每人限报项」映射。
    var bigNames = rules.groups.map(function (g) { return g.name; });
    var subSeen = {}, subNames = [];
    rules.groups.forEach(function (g) {
      (g.subGroups || []).forEach(function (sg) {
        if (!subSeen[sg.name]) { subSeen[sg.name] = true; subNames.push(sg.name); }
      });
    });
    var evNames = indEvs.map(function (e) { return e.name; });
    var pairs = [];
    rules.groups.forEach(function (g) {
      (g.subGroups || []).forEach(function (sg) {
        pairs.push({ big: g.name, sub: sg.name, max: perPerson });
      });
    });
    var optRows = Math.max(bigNames.length, subNames.length, evNames.length, pairs.length, 1) + 1;
    var opt = [];
    for (var o = 0; o < optRows; o++) opt.push(['', '', '', '', '', '', '', '', '', '']);
    opt[0] = ['大组', '子组', '个人项目', '', '大组', '子组', '组合键(大组|子组)', '每人限报项', '子组', '性别'];
    bigNames.forEach(function (nm, i) { opt[i + 1][0] = nm; });
    subNames.forEach(function (nm, i) { opt[i + 1][1] = nm; });
    evNames.forEach(function (nm, i) { opt[i + 1][2] = nm; });
    pairs.forEach(function (p, i) {
      opt[i + 1][4] = p.big; opt[i + 1][5] = p.sub;
      opt[i + 1][6] = p.big + '|' + p.sub; opt[i + 1][7] = p.max;
    });
    // §6.98：I/J 列「子组 → 性别」映射，主表隐藏辅助列据此取性别做男女分别计数。
    // 按子组名去重后写入规则快照里的 gender（男/女，旧数据缺失时 domain 已按名称兜底或留空）。
    var subGender = {};
    rules.groups.forEach(function (g) {
      (g.subGroups || []).forEach(function (sg) { if (!subGender[sg.name]) subGender[sg.name] = sg.gender || ''; });
    });
    subNames.forEach(function (nm, i) {
      opt[i + 1][8] = nm; opt[i + 1][9] = subGender[nm] || '';
    });
    // E~H 列「大组|子组 → 每人限报项」映射自 §6.93 起已不被本行上限使用（上限改为直接写全局数值），
    // 保留仅为兼容旧解析/备查。asText 仍必须去掉：H 列是数字，写成 inlineStr 文本会让任何按数值比较失效。
    // A/B/C/G/I/J 列均为中文名/组合键，本就走 inlineStr，不受影响。
    var optSheet = { name: '_选项', aoa: opt, nc: 10, hidden: true, cols: [16, 16, 16, 3, 16, 16, 26, 14, 16, 8] };

    // §6.54：不再打 ZIP / 附 txt，把填写说明做成工作簿里的可见 sheet（微信手机端可直接看）。
    // 必须排在「报名表」之后；parseRegistrationPack 也已改为显式按名字认主表，双保险。
    // §6.58：在 §6.57 的 ①-⑦ 基础上去掉第①、③条并重排为 ①-⑤；标题「填写说明」用 16pt 红色粗体（style 10），逐条 14pt 红色粗体（style 9）、每条一行。
    // §6.62：在「填写说明」工作表追加「本届项目」清单（黑色正文 style 0，每条一行），方便各队确认可报项目；主表布局不变。
    var indCount = indEvs.length;
    var readmeRows = [
      { t: '填写说明', s: 10, h: 40 },
      { t: '① 简称必填、不超过 ' + rules.shortNameMax + ' 字，且各队不得重复；竞赛分组表与成绩录入表会用简称。', s: 9, h: 60 },
      { t: '② 在项目列填数字 1 表示报名，留空表示不报（' + ppText + '；' + ptText + '，男女各占一份名额、分开计数，超过上限格子会被拒绝输入）。', s: 9, h: 60 },
      { t: '③ 请勿改动蓝色列头、删除合计 / 上限行，或删除隐藏的「_规则」「_选项」工作表；填完直接保存本文件回传。', s: 9, h: 60 },
      { t: '④ 回传时建议把文件名改成「队名_大组_报名表.xlsx」方便核对；文件名不影响导入识别。', s: 9, h: 60 },
      { t: '本届项目（共 ' + indCount + ' 项个人项目，须从中选报）：', s: 0, h: 30 }
    ];
    indEvs.forEach(function (e) { readmeRows.push({ t: '· ' + e.name, s: 0, h: 24 }); });
    var readmeSheet = {
      name: '填写说明', aoa: readmeRows.map(function (r) { return [r.t]; }), nc: 1, asText: true,
      styles: readmeRows.map(function (r) { return [r.s]; }),
      heights: readmeRows.map(function (r) { return r.h; }), cols: [200]
    };
    return packXlsxBytes([main, readmeSheet, cfg, optSheet]);
  }

  /* ---------- 模态框 ---------- */
  function modal(title, bodyHtml, actions) {
    var root = $('#modal-root');
    var m = h('<div class="modal-bg"><div class="modal"><h3>' + esc(title) + '</h3><div class="modal-body">' + bodyHtml + '</div><div class="modal-actions"></div></div></div>');
    var box = m.querySelector('.modal');
    var x = h('<button class="modal-x" title="关闭" aria-label="关闭">×</button>');
    x.onclick = closeModal;
    box.appendChild(x);
    var act = $('.modal-actions', m);
    (actions || []).forEach(function (b) {
      var btn = h('<button class="' + (b.cls || '') + '">' + esc(b.label) + '</button>');
      var handler = b.onClick || closeModal;
      btn.onclick = function () { handler(m); };
      act.appendChild(btn);
    });
    root.innerHTML = ''; root.appendChild(m);
    m.onclick = function (e) { if (e.target === m) closeModal(); };
    return m;
  }
  function closeModal() { $('#modal-root').innerHTML = ''; }

  /* ---------- 动作委托 ---------- */
  var actions = {};
  function on(action, fn) { actions[action] = fn; }
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]');
    if (!el) return;
    var a = el.dataset.action;
    if (!a || !actions[a]) return;
    if (el.tagName === 'SELECT') return; // 下拉框交给 change 事件处理，避免拦截原生展开
    e.preventDefault(); actions[a](e, el);
  });
  // 下拉框（如「第 X 组」分组选择）用 change 事件触发 data-action
  document.addEventListener('change', function (e) {
    var el = e.target.closest('[data-action]');
    if (!el) return;
    var a = el.dataset.action;
    if (!a || !actions[a]) return;
    if (e.target.tagName !== 'SELECT') return; // 仅处理下拉框的 data-action
    actions[a](e, el);
  });

  var pendingImport = null; // 电计成绩导入：解析后的暂存结果

  // §6.128（云端同步）：往届纪录的「比赛单位」下拉选项。团建项目以大组为单位（无子组、不分男女），
  // 大组 id 直接作子组键，与 heat/score 的虚拟键一致；接力/个人仍用真实子组。
  // 录入与切换项目联动共用此函数，保证口径一致。
  function histUnitOptions(m, evId) {
    var ev = (m && m.events || []).filter(function (e) { return e.id === evId; })[0];
    if (D.isTeamBuild(ev)) {
      var gids = D.teamBuildGroupIds(m, ev) || [];
      return {
        label: '大组',
        opts: gids.map(function (gid) {
          var g = (m.groups || []).filter(function (x) { return x.id === gid; })[0];
          return { id: gid, name: g ? g.name : gid };
        })
      };
    }
    return { label: '子组', opts: D.allSubGroups(m).map(function (s) { return { id: s.id, name: s.name }; }) };
  }

  /* ============================ 初始设置 ============================ */
  // 项目性质（个人 / 团体）独立于「竞赛类别」：category 会被项目名 / 类型自动派生覆盖，
  // 而历史数据又用 category==='接力' 表示团体，故以可选字段 teamEvent 为准、缺省回退旧语义。
  // 下游 20 余处仍按 category==='接力' 判定接力编组/统计，因此团体项目的 category 必须保持不被冲掉。
  function isTeamEv(ev) {
    if (!ev) return false;
    if (typeof ev.teamEvent === 'boolean') return ev.teamEvent;
    return (ev.category || '') === '接力';
  }
  function renderMeet() {
    if (!workMeet) {
      workMeet = S.getMeet() ? JSON.parse(JSON.stringify(S.getMeet())) : D.emptyMeet();
      // §6.124：只把本运动会名称的往届纪录带进编辑区，其它运动会的纪录不显示也不被重建覆盖。
      if (workMeet && !workMeet._histRecords) workMeet._histRecords = (S.getRecords() || []).filter(function (r) { return !r.isCurrent && D.recordForMeet(r, workMeet.name); }).map(function (r) { return { eventId: r.eventId, subGroupId: r.subGroupId, value: r.value, holder: r.holder, meetName: r.meetName, year: r.year }; });
      if (workMeet) {
        workMeet.teamScore = workMeet.teamScore || { enabled: true, mode: 'combined', categories: [] };
        workMeet.relays = workMeet.relays || {};
        (workMeet.events || []).forEach(function (e) { e.coefficient = (e.coefficient == null ? 1 : e.coefficient); e.category = e.category || ''; });
      }
      // §6.53：基线改用与 workMeetDirty() 相同的规范化口径，避免 records / scoringRule 等
      // 派生字段让「刚打开、什么都没改」被误判成有未保存改动（顶栏高亮会因此恒亮）。
      workMeetBaseline = JSON.stringify(stripIds(normalizeMeetForCompare()));
    }
    var m = workMeet;
    var sgOptions = D.allSubGroups(m).map(function (s) { return '<option value="' + s.id + '">' + esc(s.name) + '</option>'; }).join('');
    var html = '<h2 class="page-title">运动会初始设置</h2><p class="page-sub">先完成本届运动会的基础配置；改完后点页面<b>顶部的「保存设置」</b>即可留存，下次打开无需重选。完成后进入「名单管理」。顶部的「原始数据清除」会清空本届全部数据且不可恢复，建议先到「导出中心」备份。<b>下方 8 项已折叠，点标题展开（一次只展开一项）；输入内容自动暂存，切换不会丢失。</b></p>';

    html += '<div class="card setup-card" data-setup-step="01"><h3 data-step="01" data-action="toggleSetup" role="button" tabindex="0" title="点击展开/收起">基本信息</h3><div class="grid g2">'
      + fld('比赛名称', 'meet-name', m.name, null, 'name') + fld('比赛地点', 'meet-loc', m.location, null, 'location')
      + fld('开始日期', 'meet-start', m.startDate, 'date', 'startDate') + fld('结束日期', 'meet-end', m.endDate, 'date', 'endDate')
      + '</div>'
      + '<div class="sub-block setup-sub mt"><div class="setup-sub-h">场地设置（道次）</div><div class="grid g2 mt">'
      + fld('直道数量（道）', 'ml-straight', m.straightLanes, 'number', 'straightLanes') + fld('弯道数量（道）', 'ml-curve', m.curveLanes, 'number', 'curveLanes')
      + '</div><p class="small muted mt">直道数量用于 100 米及以内直道径赛的每组道次；弯道数量用于 200 米及以上弯道径赛、接力每组道次。将影响「赛程编排」中按报名人数估算的<b>组数</b>，以及实际生成的分组。</p></div>'
      + '<div class="sub-block setup-sub mt"><div class="setup-sub-h">计分设置（积分）</div><div class="grid g3 mt">'
      + fld('录取人数（前N名计分）', 'ml-scoreplaces', m.scorePlaces, 'number', 'scorePlaces')
      + fld('每人限报项数（0=不限）', 'ml-maxper', D.maxEventsPerAthlete(m), 'number', 'maxEventsPerAthlete')
      + fld('每队每项目限报人数（0=不限）', 'ml-entrylimit', m.entryLimitPerEvent, 'number', 'entryLimitPerEvent')
      + '</div><p class="small muted mt">记分规则由「录取人数」自动派生：第1名 = 录取人数+1，之后依次递减 1（如录取6人 → 7,5,4,3,2,1；录取8人 → 9,7,6,5,4,3,2,1）。<b>每人限报项数</b>是全赛会统一限制，按每名运动员累计所报项目数；<b>每队每项目限报人数</b>按「代表队 × 项目 × 性别」累计，男女各占一份名额、分开计算（如限报 3 人，则男队可报 3 人、女队也可报 3 人）。两者都会写进各队报名包并在填报时阻止超额、汇总导入时再次硬校验，也会体现在下载的报名表模板列数中。修改这些数值或子组性别后，已发出的报名包会判为过期，需重新生成分发。</p>'
      + '<div class="mt"><b class="small">当前记分规则：</b> <code>' + (D.scoringRuleFor(m).length ? D.scoringRuleFor(m).join('，') : '（请填写录取人数）') + '</code></div></div></div>';

    // 组别
    html += '<div class="card setup-card" data-setup-step="02"><h3 data-step="02" data-action="toggleSetup" role="button" tabindex="0" title="点击展开/收起">组别设置（大组 → 子组）</h3>';
    m.groups.forEach(function (g, gi) {
      var gNo = String.fromCharCode(65 + gi);
      html += '<div class="sub-block setup-sub" style="margin-bottom:10px">'
        + '<div class="grp-head"><span class="grp-no">' + gNo + '</span><b>' + gNo + ' 大组</b><span class="muted small">含 ' + (g.children || []).length + ' 个子组</span></div>'
        + '<div class="row"><label class="fld" style="flex:1"><span>大组名称</span><input data-m="groups" data-i="' + gi + '" data-k="name" value="' + esc(g.name) + '"></label>'
        + '<button class="danger" data-action="delGroup" data-i="' + gi + '">删除大组</button></div>'
        + '<div class="mt">';
      g.children.forEach(function (sg, si) {
        html += '<div class="row" style="margin-bottom:6px"><label class="fld" style="flex:1"><span>子组名称</span><input data-m="groups" data-i="' + gi + '" data-c="' + si + '" data-k="name" value="' + esc(sg.name) + '"></label>'
          + '<label class="fld" style="max-width:120px"><span>性别</span><select data-m="groups" data-i="' + gi + '" data-c="' + si + '" data-k="gender"><option value="男"' + (sg.gender === '男' ? ' selected' : '') + '>男</option><option value="女"' + (sg.gender === '女' ? ' selected' : '') + '>女</option></select></label>'
          + '<button class="danger" data-action="delSub" data-i="' + gi + '" data-j="' + si + '">删</button></div>';
      });
      html += '<button class="soft" data-action="addSub" data-i="' + gi + '">+ 添加子组</button></div></div>';
    });
    html += '<button class="ghost" data-action="addGroup">+ 添加大组</button></div>';

    // 项目（径赛按距离从小到大在前，田赛在后；带编号）
    function evDist(name) { var mm = name.match(/(\d+(?:\.\d+)?)\s*米/); return mm ? parseFloat(mm[1]) : Infinity; }
    var orderedEvs = m.events.map(function (ev, idx) { return { ev: ev, idx: idx }; });
    orderedEvs.sort(function (a, b) {
      // 分区：个人项目(0)在前、团体接力(1)在后
      var aTeam = isTeamEv(a.ev) ? 1 : 0;
      var bTeam = isTeamEv(b.ev) ? 1 : 0;
      if (aTeam !== bTeam) return aTeam - bTeam;
      // 通过「+ 添加项目」新增的项目（added=true）统一排到「本分区末尾」，方便查找
      var aa = a.ev.added ? 1 : 0, ab = b.ev.added ? 1 : 0;
      if (aa !== ab) return aa - ab;
      // 区内常规排序：径赛(0)在前、田赛(1)在后；径赛按距离从近到远
      var ta = a.ev.type === 'track' ? 0 : 1, tb = b.ev.type === 'track' ? 0 : 1;
      if (ta !== tb) return ta - tb;
      var da = evDist(a.ev.name), db = evDist(b.ev.name);
      if (da !== db && (isFinite(da) || isFinite(db))) return da - db;
      var nm = a.ev.name.localeCompare(b.ev.name, 'zh');
      if (nm !== 0) return nm;
      return a.idx - b.idx;
    });
    html += '<div class="card setup-card" data-setup-step="03"><h3 data-step="03" data-action="toggleSetup" role="button" tabindex="0" title="点击展开/收起">项目设置</h3><p class="small muted">项目已按「个人项目 / 团体项目（接力）」分开展示；径赛按距离（从近到远）排在前面，田赛在后，并自动编号。<b>赛次</b>（预赛/复赛/决赛）与录取人数已移至「赛程编排 → ① 报名人数统计」，可对照报名人数与建议分组随时安排。系统已为新运动会预置常用基础项目（含接力），可直接修改或删除，也可点下方「+ 添加项目」补充。</p>';
    // 项目卡片渲染（保留原始数组下标 item.idx，确保 data-i 指向正确的 events 索引）
    function evCard(item, no) {
      var ev = item.ev, ei = item.idx;
      return '<div class="sub-block setup-sub" style="margin-bottom:10px">'
        + '<div class="row"><span class="ev-no">' + (no + 1) + '</span>'
        + '<label class="fld" style="flex:1"><span>项目名称</span><input data-m="events" data-i="' + ei + '" data-k="name" value="' + esc(ev.name) + '"></label>'
        + '<label class="fld" style="max-width:130px"><span>类型</span><select data-m="events" data-i="' + ei + '" data-k="type"><option value="track"' + (ev.type === 'track' ? ' selected' : '') + '>径赛</option><option value="field"' + (ev.type === 'field' ? ' selected' : '') + '>田赛</option></select></label>'
        + '<label class="fld" style="max-width:130px"><span>成绩单位</span><select data-m="events" data-i="' + ei + '" data-k="unit"><option value="s"' + (ev.unit === 's' ? ' selected' : '') + '>秒/时间</option><option value="time"' + (ev.unit === 'time' ? ' selected' : '') + '>分秒</option><option value="m"' + (ev.unit === 'm' ? ' selected' : '') + '>米/距离</option><option value="次"' + (ev.unit === '次' ? ' selected' : '') + '>次数</option><option value="pts"' + (ev.unit === 'pts' ? ' selected' : '') + '>分数</option></select></label>'
        + '<label class="fld" style="max-width:90px"><span>系数</span><input type="number" step="0.1" data-m="events" data-i="' + ei + '" data-k="coefficient" value="' + esc(ev.coefficient != null ? ev.coefficient : 1) + '" placeholder="1"></label>'
        + '<label class="fld" style="max-width:130px"><span>竞赛类别</span><select data-m="events" data-i="' + ei + '" data-k="category"><option value="">（按类型）</option><option value="直道"' + (ev.category === '直道' ? ' selected' : '') + '>直道</option><option value="分道"' + (ev.category === '分道' ? ' selected' : '') + '>分道</option><option value="抢道"' + (ev.category === '抢道' ? ' selected' : '') + '>抢道</option><option value="接力"' + (ev.category === '接力' ? ' selected' : '') + '>接力</option><option value="远度"' + (ev.category === '远度' ? ' selected' : '') + '>远度</option><option value="高度"' + (ev.category === '高度' ? ' selected' : '') + '>高度</option><option value="个数"' + (ev.category === '个数' ? ' selected' : '') + '>个数</option><option value="其他"' + (ev.category === '其他' ? ' selected' : '') + '>其他</option></select></label>'
        + '<button class="danger" data-action="delEvent" data-i="' + ei + '">删除</button></div>'
        + (D.isTeamBuild(ev) ? '<div class="mt row" style="align-items:center;gap:8px;flex-wrap:wrap"><span class="small" style="color:var(--team-ink,#c2570a);font-weight:600">🏅 团建项目：按大组整队参赛，无子组、不分男女，计名次与加分。竞赛类别请保持「接力」。</span>'
            + '<label class="fld" style="max-width:150px"><span>赛次</span><select data-action="tbRounds" data-i="' + ei + '" title="团建项目赛次：可只设决赛，也可设预赛+决赛（晋级按赛程编排里的首轮晋级人数）">'
            + '<option value="final"' + ((ev.rounds || []).length <= 1 ? ' selected' : '') + '>仅决赛</option>'
            + '<option value="prefinal"' + ((ev.rounds || []).length > 1 ? ' selected' : '') + '>预赛+决赛</option>'
            + '</select></label></div>' : '')
        + ((isTeamEv(ev) && m.groups && m.groups.length)
            ? '<div class="mt row" style="align-items:center;flex-wrap:wrap;gap:6px"><span class="small muted">适用大组：</span>'
              + m.groups.map(function (g) {
                  var on = !ev.groupIds || !ev.groupIds.length || ev.groupIds.indexOf(g.id) >= 0;
                  return '<label class="pill"><input type="checkbox" data-m="events" data-i="' + ei + '" data-k="groupIds" data-gid="' + g.id + '"' + (on ? ' checked' : '') + '> ' + esc(g.name) + '</label>';
                }).join(' ')
              + '</div>'
              + '<div class="mt small muted">勾选要参赛的大组；全选 / 不选 = 适用于全部大组（兼容旧数据）。</div>'
            : '<div class="mt small muted">所有项目默认适用于全部子组（单位）；记分规则在「基本信息 → 计分设置」中按录取人数统一设置。</div>')
        + '</div>';
    }
    var individualEvs = orderedEvs.filter(function (it) { return !isTeamEv(it.ev); });
    var teamEvs = orderedEvs.filter(function (it) { return isTeamEv(it.ev); });
    html += '<div class="ev-sep-h"><b>个人项目</b><span class="muted small">（径赛 / 田赛，单人参赛）</span></div>';
    if (individualEvs.length) individualEvs.forEach(function (item, no) { html += evCard(item, no); });
    else html += '<p class="muted small">暂无个人项目，点击下方「+ 添加项目」添加。</p>';
    html += '<div class="ev-sep-h mt"><b>团体项目（接力 / 团建）</b><span class="muted small">（以代表队为单位组队参赛；接力按子组区分男女，团建按大组、不分男女）</span></div>';
    if (teamEvs.length) teamEvs.forEach(function (item, no) { html += evCard(item, no); });
    else html += '<p class="muted small">暂无团体 / 接力 / 团建项目，点击下方「+ 添加项目」添加。</p>';
    html += '<button class="ghost" data-action="addEvent">+ 添加项目</button></div>';

    // 场地
    html += '<div class="card setup-card" data-setup-step="04"><h3 data-step="04" data-action="toggleSetup" role="button" tabindex="0" title="点击展开/收起">场地设置</h3><div class="row">';
    m.venues.forEach(function (v, vi) { html += '<div class="row" style="margin-bottom:6px"><input data-m="venues" data-i="' + vi + '" data-k="name" value="' + esc(v.name) + '" placeholder="场地名"><button class="danger" data-action="delVenue" data-i="' + vi + '">×</button></div>'; });
    html += '</div><button class="soft" data-action="addVenue">+ 添加场地</button></div>';

    // 时间单元
    html += '<div class="card setup-card" data-setup-step="05"><h3 data-step="05" data-action="toggleSetup" role="button" tabindex="0" title="点击展开/收起">时间安排（单元）</h3>'
      + '<p class="small muted">比赛单元以「半天」为单位：第 1 单元=第 1 天上午，第 2 单元=第 1 天下午，第 3 单元=第 2 天上午，依此类推。</p>'
      + '<div class="row mb"><span class="muted small">按比赛天数批量生成单元：</span>'
      + '<input type="number" id="genDays" min="1" max="10" value="2" style="width:64px">'
      + '<button class="soft" data-action="genUnitsByDays">按天数生成单元</button>'
      + '<span class="muted xsmall">（每天=上午+下午两个单元，会覆盖当前已配置的单元）</span></div>'
      + '<div class="row">';
    m.timeUnits.forEach(function (t, ti) {
      html += '<div class="sub-block setup-sub" style="margin-bottom:8px;flex:1;min-width:260px">'
        + '<div class="row"><label class="fld" style="flex:1"><span>单元名称</span><input data-m="units" data-i="' + ti + '" data-k="name" value="' + esc(t.name) + '"></label><button class="danger" data-action="delUnit" data-i="' + ti + '">×</button></div>'
        + '<div class="row"><label class="fld"><span>日期</span><input type="date" data-m="units" data-i="' + ti + '" data-k="date" value="' + esc(t.date) + '"></label>'
        + '<label class="fld"><span>开始</span><input type="time" data-m="units" data-i="' + ti + '" data-k="startTime" value="' + esc(t.startTime) + '"></label>'
        + '<label class="fld"><span>结束</span><input type="time" data-m="units" data-i="' + ti + '" data-k="endTime" value="' + esc(t.endTime) + '"></label></div></div>';
    });
    html += '</div><button class="soft" data-action="addUnit">+ 添加时间单元</button></div>';

    // 破纪录加分
    html += '<div class="card setup-card" data-setup-step="06"><h3 data-step="06" data-action="toggleSetup" role="button" tabindex="0" title="点击展开/收起">破纪录加分设置</h3><div class="row"><label class="fld" style="max-width:200px"><span>启用破纪录加分</span><select data-m="bonus" data-k="enabled"><option value="1"' + (m.recordsBonus.enabled ? ' selected' : '') + '>启用</option><option value="0"' + (!m.recordsBonus.enabled ? ' selected' : '') + '>不启用</option></select></label>'
      + '<label class="fld" style="max-width:160px"><span>每次破纪录加分</span><input type="number" data-m="bonus" data-k="points" value="' + (m.recordsBonus.points || 0) + '"></label></div></div>';

    // 团体计分设置
    html += '<div class="card setup-card" data-setup-step="07"><h3 data-step="07" data-action="toggleSetup" role="button" tabindex="0" title="点击展开/收起">团体计分设置</h3>';
    html += '<div class="row"><label class="fld" style="max-width:240px"><span>男女计分方式</span><select data-m="teamscore" data-k="mode"><option value="combined"' + (m.teamScore.mode === 'combined' ? ' selected' : '') + '>男女合计（一张总榜）</option><option value="split"' + (m.teamScore.mode === 'split' ? ' selected' : '') + '>男女分计（按性别拆榜）</option></select></label>'
      + '<span class="muted small">分计时，每个类别自动拆为「·男子 / ·女子」两张榜</span></div>';
    html += '<div class="mt"><div class="row mb"><b>团体计分类别</b><button class="soft" data-action="addTeamCat">+ 添加类别</button><span class="muted small">不设置则默认「每个大组各出一张团体总分榜」（大组之间不比较，仅在组内排名）</span></div>';
    (m.teamScore.categories || []).forEach(function (cat, ci) {
      html += '<div class="sub-block setup-sub" style="margin-bottom:8px">'
        + '<div class="row"><label class="fld" style="flex:1"><span>类别名称</span><input data-m="teamcat" data-i="' + ci + '" data-k="name" value="' + esc(cat.name) + '"></label><button class="danger" data-action="delTeamCat" data-i="' + ci + '">删除</button></div>'
        + '<div class="mt small muted">含子组：</div><div class="row">' + D.allSubGroups(m).map(function (sg) { var on = (cat.subGroupIds || []).indexOf(sg.id) >= 0; return '<label class="pill"><input type="checkbox" data-m="teamcat" data-i="' + ci + '" data-sg="' + sg.id + '" ' + (on ? 'checked' : '') + '> ' + esc(sg.name) + '</label>'; }).join(' ') + '</div></div>';
    });
    html += '</div></div>';

    // 往届纪录
    html += '<div class="card setup-card" data-setup-step="08"><h3 data-step="08" data-action="toggleSetup" role="button" tabindex="0" title="点击展开/收起">往届纪录录入</h3><div class="row mb"><button class="soft" data-action="addHistRecord">+ 添加纪录</button><span class="muted small">项目/子组须与上面设置一致 · 仅显示「' + esc(m.name || '') + '」的纪录，其它运动会各自独立</span></div><div class="row">';
    (m._histRecords || []).forEach(function (r, ri) {
      if (!D.recordForMeet(r, m.name)) return; // §6.124：改名后原名称纪录仍保留在数据里，但不在当前名称下显示
      // §6.128（云端同步）：团建项目按大组录入（大组 id 即虚拟子组键），接力/个人仍按子组。
      var uo = histUnitOptions(m, r.eventId);
      html += '<div class="sub-block setup-sub" style="margin-bottom:6px;flex:1;min-width:300px">'
        + '<div class="row"><select data-m="hist" data-i="' + ri + '" data-k="eventId"><option value="">项目</option>' + m.events.map(function (e) { return '<option value="' + e.id + '"' + (r.eventId === e.id ? ' selected' : '') + '>' + esc(e.name) + '</option>'; }).join('') + '</select>'
        + '<select data-m="hist" data-i="' + ri + '" data-k="subGroupId"><option value="">' + uo.label + '</option>' + uo.opts.map(function (s) { return '<option value="' + s.id + '"' + (r.subGroupId === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('') + '</select>'
        + '<input data-m="hist" data-i="' + ri + '" data-k="value" value="' + esc(r.value) + '" placeholder="成绩" style="max-width:90px">'
        + '<input data-m="hist" data-i="' + ri + '" data-k="holder" value="' + esc(r.holder) + '" placeholder="保持者" style="max-width:90px">'
        + '<input data-m="hist" data-i="' + ri + '" data-k="meetName" value="' + esc(r.meetName) + '" placeholder="届次" style="max-width:80px">'
        + '<input data-m="hist" data-i="' + ri + '" data-k="year" value="' + esc(r.year) + '" placeholder="年份" style="max-width:70px">'
        + '<button class="danger" data-action="delHistRecord" data-i="' + ri + '">×</button></div></div>';
    });
    html += '</div></div>';

    // §6.53：「保存设置 / 原始数据清除」已移到顶栏（index.html 的 .topbar-right），
    // 在任意页面常驻；这里不再渲染底部操作条，避免两处重复且需要滚到页底才能保存。
    $('#page').innerHTML = '<div class="meet-setup">' + html + '</div>';
    applySetupCollapse(); // §6.122：增删项目/组别等操作会重渲染本页，重渲染后恢复当前展开项
    updateSaveBtn();
  }
  // §6.122：初始设置 01-08 手风琴。纯 DOM 切换、不重渲染，避免折叠时打断正在输入的内容；
  // 数据本身即时写入 workMeet（保存设置才落库），所以切换/折叠都不会丢失编辑。
  function applySetupCollapse() {
    $all('.meet-setup .setup-card[data-setup-step]').forEach(function (card) {
      var open = card.getAttribute('data-setup-step') === setupOpenStep;
      if (open) card.classList.remove('is-collapsed'); else card.classList.add('is-collapsed');
    });
  }
  function fld(label, id, val, type, mkey) { return '<label class="fld"><span>' + label + '</span><input id="' + id + '" value="' + esc(val || '') + '"' + (type ? ' type="' + type + '"' : '') + (mkey ? ' data-m="meet" data-k="' + mkey + '"' : '') + '></label>'; }
  // §6.77：赛次链按「项目 × 子组」独立设置，下面几个工具函数一律接收「该行生效的赛次链」。
  function roundModeOf(rounds) {
    var rs = rounds || [];
    if (rs.length <= 1) return 'final';
    if (rs.length === 2) return 'pre_final';
    return 'pre_re_final';
  }
  function relayRoundOptions(sel) {
    return ['<option value="final"' + (sel === 'final' ? ' selected' : '') + '>仅决赛</option>',
            '<option value="pre_final"' + (sel === 'pre_final' ? ' selected' : '') + '>预赛+决赛</option>',
            '<option value="pre_re_final"' + (sel === 'pre_re_final' ? ' selected' : '') + '>预赛+复赛+决赛</option>'].join('');
  }
  // 按赛次模式生成赛次链，保留首轮已设置的录取人数
  function roundsForMode(mode, q0) {
    if (mode === 'final') return [{ kind: '决赛' }];
    if (mode === 'pre_final') return [{ kind: '预赛', qualifierCount: q0 }, { kind: '决赛' }];
    return [{ kind: '预赛', qualifierCount: q0 }, { kind: '复赛', qualifierCount: q0 }, { kind: '决赛' }];
  }
  // 赛程编排页把赛次链直接写回 Store，而初始设置页用的是「未保存的工作副本」workMeet。
  // 两边必须同步，否则用户回到初始设置点「保存设置」时，旧副本会把新赛次覆盖回去。
  // §6.77：同步整个项目的默认链 + 按子组覆盖表，不再只同步一条 rounds。
  function syncWorkMeetEvent(evId) {
    if (!workMeet || !workMeet.events) return;
    var src = (S.getMeet().events || []).filter(function (x) { return x.id === evId; })[0];
    if (!src) return;
    workMeet.events.forEach(function (e) {
      if (e.id !== evId) return;
      e.rounds = JSON.parse(JSON.stringify(src.rounds || []));
      if (src.roundsBySubGroup && Object.keys(src.roundsBySubGroup).length) e.roundsBySubGroup = JSON.parse(JSON.stringify(src.roundsBySubGroup));
      else delete e.roundsBySubGroup;
    });
  }
  // 赛次链缩短后，删掉该子组已不存在的编排条目，避免「表上只剩决赛、分组仍生成预赛」的错位。
  // sgId 传 null 表示清理该项目全部子组（用于「应用全部」）。
  function pruneAssignments(evId, sgId, len) {
    var s = S.getSession();
    s.assignments = (s.assignments || []).filter(function (a) {
      if (a.eventId !== evId) return true;
      if (sgId != null && a.subGroupId != null && (a.subGroupId || '') !== sgId) return true;
      var ri = (a.roundIndex != null) ? a.roundIndex : 0;
      return ri < len;
    });
    S.setSession(s);
  }

  // 初始设置输入绑定
  document.addEventListener('input', function (e) {
    var t = e.target; if (!t.dataset || !t.dataset.m || current !== 'meet') return;
    var m = workMeet; var i = parseInt(t.dataset.i, 10), j = t.dataset.j ? parseInt(t.dataset.j, 10) : null, c = t.dataset.c ? parseInt(t.dataset.c, 10) : null, r = t.dataset.r != null ? parseInt(t.dataset.r, 10) : null, k = t.dataset.k, sg = t.dataset.sg, val = t.value;
    if (t.type === 'checkbox') val = t.checked;
    if (t.dataset.m === 'meet') { if (k === 'straightLanes' || k === 'curveLanes' || k === 'scorePlaces' || k === 'maxEventsPerAthlete' || k === 'entryLimitPerEvent') m[k] = (Number(val) || 0); else m[k] = val; return; }
    if (t.dataset.m === 'bonus') { if (k === 'enabled') m.recordsBonus.enabled = (val === true || val === '1'); else m.recordsBonus.points = Number(val) || 0; return; }
    if (t.dataset.m === 'hist') {
      m._histRecords = m._histRecords || []; m._histRecords[i][k] = val;
      // §6.128（云端同步）：切换项目时刷新同行的比赛单位下拉（团建=大组，接力/个人=子组），并清空旧单位值
      if (k === 'eventId') {
        m._histRecords[i].subGroupId = '';
        var uo = histUnitOptions(m, val);
        var row = t.parentNode;
        var uSel = row ? row.querySelector('[data-k="subGroupId"]') : null;
        if (uSel) uSel.innerHTML = '<option value="">' + uo.label + '</option>' + uo.opts.map(function (s) { return '<option value="' + s.id + '">' + esc(s.name) + '</option>'; }).join('');
      }
      return;
    }
    if (t.dataset.m === 'units') { m.timeUnits[i][k] = val; return; }
    if (t.dataset.m === 'venues') { m.venues[i][k] = val; return; }
    if (t.dataset.m === 'groups') {
      if (c != null) m.groups[i].children[c][k] = val; else m.groups[i][k] = val; return;
    }
    if (t.dataset.m === 'events') {
      if (k === 'coefficient') { m.events[i].coefficient = (val === '' ? 1 : Number(val) || 1); return; }
      if (k === 'groupIds') {
        var gid = t.dataset.gid; if (!gid) return;
        var allGids = (m.groups || []).map(function (g) { return g.id; });
        var arr = m.events[i].groupIds || [];
        if (arr.length === 0) {
          // 当前为「全部大组」：反选某一项时，应变为「除该项外的全部」（否则从空数组删不出东西）
          if (!val) arr = allGids.filter(function (x) { return x !== gid; });
        } else {
          if (val) { if (arr.indexOf(gid) < 0) arr.push(gid); }
          else { arr = arr.filter(function (x) { return x !== gid; }); }
        }
        // 全部勾满 → 归一为空（语义：适用于全部大组，兼容旧数据）
        if (arr.length === allGids.length) arr = [];
        m.events[i].groupIds = arr; return;
      }
      m.events[i][k] = val;
      // 手动选「竞赛类别」时同步项目性质，使分区与下游接力判定保持一致（也是历史误归类项目的纠错入口）。
      if (k === 'category') {
        m.events[i].teamEvent = (val === '接力');
        // §6.81：团建必须保持 category='接力'（业务层 23 处硬编码判定靠它）；
        // 手动改成其它类别时清掉 teamKind，避免留下「团建标记 + 个人类别」的错乱状态。
        if (val !== '接力' && m.events[i].teamKind === 'team') delete m.events[i].teamKind;
        return;
      }
      // 竞赛类别随「项目名称 / 类型」自动派生，免去每次手动选；
      // 但团体项目例外：category 是接力编组/统计的唯一依据，改名或改类型不得把它冲掉，
      // 否则团体项目会从「团体项目（接力）」分区掉进「个人项目」分区（§6.51 修复）。
      var evn = m.events[i], team = isTeamEv(evn);
      if (k === 'name') {
        var det = D.detectEventType(evn.name);
        evn.type = det.type; evn.unit = det.unit;
        if (!team) { evn.category = det.category; evn.teamEvent = (det.category === '接力'); }
        else { evn.category = '接力'; evn.teamEvent = true; }
        var tsel = document.querySelector('select[data-m="events"][data-i="' + i + '"][data-k="type"]'); if (tsel) tsel.value = evn.type;
        var usel = document.querySelector('select[data-m="events"][data-i="' + i + '"][data-k="unit"]'); if (usel) usel.value = evn.unit;
      } else if (k === 'type') {
        if (!team) { evn.category = D.defaultCategoryFor(evn.name, evn.type); evn.teamEvent = (evn.category === '接力'); }
        else { evn.category = '接力'; evn.teamEvent = true; }
      }
      if (k === 'name' || k === 'type') {
        var csel = document.querySelector('select[data-m="events"][data-i="' + i + '"][data-k="category"]'); if (csel) csel.value = evn.category;
      }
      return;
    }
    if (t.dataset.m === 'teamscore') { m.teamScore = m.teamScore || { mode: 'combined', categories: [] }; if (k === 'mode') m.teamScore.mode = val; return; }
    if (t.dataset.m === 'teamcat') {
      m.teamScore = m.teamScore || { mode: 'combined', categories: [] };
      if (sg != null) { var cids = m.teamScore.categories[i].subGroupIds || []; if (val) { if (cids.indexOf(sg) < 0) cids.push(sg); } else { m.teamScore.categories[i].subGroupIds = cids.filter(function (x) { return x !== sg; }); } m.teamScore.categories[i].subGroupIds = m.teamScore.categories[i].subGroupIds; return; }
      m.teamScore.categories[i][k] = val; return;
    }
  });

  // §6.122：点标题展开该项并收起其它项；再点当前项则全部收起。
  on('toggleSetup', function (e, el) {
    var card = el.closest ? el.closest('.setup-card[data-setup-step]') : null;
    if (!card) return;
    var step = card.getAttribute('data-setup-step');
    setupOpenStep = (setupOpenStep === step) ? null : step;
    applySetupCollapse();
  });
  document.addEventListener('keydown', function (e) {
    var el = e.target;
    if (!el || !el.dataset || (el.dataset.action !== 'toggleSetup' && el.dataset.action !== 'toggleSchedStep')) return;
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); el.click(); }
  });
  on('addGroup', function () { workMeet.groups.push({ id: D.uid('g'), name: '新大组', children: [{ id: D.uid('sg'), name: '男子子组', gender: '男' }] }); renderMeet(); });
  on('delGroup', function (e, el) { workMeet.groups.splice(+el.dataset.i, 1); renderMeet(); });
  on('addSub', function (e, el) { workMeet.groups[+el.dataset.i].children.push({ id: D.uid('sg'), name: '女子子组', gender: '女' }); renderMeet(); });
  on('delSub', function (e, el) { workMeet.groups[+el.dataset.i].children.splice(+el.dataset.j, 1); renderMeet(); });
  // 添加项目：先让用户选择「个人项目 / 团体项目（接力） / 团建项目」。
  // 团体 / 团建都写入 category='接力'（业务层据此判定、显示「适用大组」选择器）；
  // §6.81 团建额外写 teamKind='team'：按大组为单位、无子组不分男女、整队参赛、仅决赛。
  on('addEvent', function () {
    var dlg = modal('添加项目',
      '<p class="small muted">请选择要添加的项目性质：</p>'
      + '<div class="row" style="gap:10px;flex-wrap:wrap;margin-top:8px">'
      + '<button type="button" class="primary add-kind" data-kind="individual" style="flex:1;min-width:190px;padding:12px 14px;text-align:left">👤 个人项目<small class="muted" style="display:block;font-weight:normal;margin-top:4px">单人参赛（径赛 / 田赛），不设「适用大组」</small></button>'
      + '<button type="button" class="soft add-kind" data-kind="relay" style="flex:1;min-width:190px;padding:12px 14px;text-align:left">🤝 团体项目（接力）<small class="muted" style="display:block;font-weight:normal;margin-top:4px">以代表队组队参赛，按子组区分男女，可勾选「适用大组」</small></button>'
      + '<button type="button" class="soft add-kind" data-kind="team" style="flex:1;min-width:190px;padding:12px 14px;text-align:left">🏅 团建项目<small class="muted" style="display:block;font-weight:normal;margin-top:4px">按大组整队参赛，无子组、不分男女，赛次可选仅决赛或预赛+决赛，计名次与加分</small></button>'
      + '</div>',
      [{ label: '取消', onClick: closeModal }]
    );
    $all('.add-kind', dlg).forEach(function (b) {
      b.onclick = function () { closeModal(); addEventByKind(b.dataset.kind); };
    });
  });
  function addEventByKind(kind) {
    var isRelay = kind === 'relay', isTB = kind === 'team';
    workMeet.events.push({
      id: D.uid('ev'),
      name: isTB ? '新团建项目' : isRelay ? '新接力项目' : '新项目',
      type: 'track',
      unit: 's',
      coefficient: 1,
      category: (isRelay || isTB) ? '接力' : '',
      teamEvent: isRelay || isTB,
      teamKind: isTB ? 'team' : undefined,
      groupIds: [],
      added: true,
      rounds: isTB ? [{ kind: '决赛' }] : [{ kind: '预赛', qualifierCount: 8 }, { kind: '决赛' }]
    });
    renderMeet();
  }
  // 团建赛次切换（§6.95）：仅决赛 ↔ 预赛+决赛。赛程/分组/录分/晋级/计分均按 ev.rounds 解析，
  // 团建以大组 id 为虚拟子组键，全套链路沿用通用 roundsFor，无需另行迁移。
  on('tbRounds', function (e, el) {
    var ev = workMeet.events[+el.dataset.i]; if (!ev || !D.isTeamBuild(ev)) return;
    ev.rounds = el.value === 'prefinal'
      ? [{ kind: '预赛', qualifierCount: 8 }, { kind: '决赛' }]
      : [{ kind: '决赛' }];
    renderMeet();
  });
  on('delEvent', function (e, el) { workMeet.events.splice(+el.dataset.i, 1); renderMeet(); });
  on('addVenue', function () { workMeet.venues.push({ id: D.uid('v'), name: '第1场地' }); renderMeet(); });
  on('delVenue', function (e, el) { workMeet.venues.splice(+el.dataset.i, 1); renderMeet(); });
  on('addUnit', function () { workMeet.timeUnits.push({ id: D.uid('tu'), name: '第1天 上午', date: '', startTime: '08:00', endTime: '12:00' }); renderMeet(); });
  on('delUnit', function (e, el) { workMeet.timeUnits.splice(+el.dataset.i, 1); renderMeet(); });
  on('genUnitsByDays', function () {
    var inp = $('#genDays'); var days = inp ? (parseInt(inp.value, 10) || 2) : 2;
    if (days < 1) days = 1; if (days > 10) days = 10;
    var units = [];
    for (var d = 1; d <= days; d++) {
      units.push({ id: D.uid('tu'), name: '第' + d + '天 上午', date: '', startTime: '08:00', endTime: '12:00' });
      units.push({ id: D.uid('tu'), name: '第' + d + '天 下午', date: '', startTime: '14:00', endTime: '18:00' });
    }
    workMeet.timeUnits = units;
    renderMeet();
  });
  on('addHistRecord', function () { workMeet._histRecords = workMeet._histRecords || []; workMeet._histRecords.push({ eventId: '', subGroupId: '', value: '', holder: '', meetName: '', year: '' }); renderMeet(); });
  on('addTeamCat', function () { workMeet.teamScore = workMeet.teamScore || { mode: 'combined', categories: [] }; workMeet.teamScore.categories.push({ id: D.uid('cat'), name: '新类别', subGroupIds: [] }); renderMeet(); });
  on('delTeamCat', function (e, el) { workMeet.teamScore.categories.splice(+el.dataset.i, 1); renderMeet(); });
  on('delHistRecord', function (e, el) { workMeet._histRecords.splice(+el.dataset.i, 1); renderMeet(); });

  // §6.53：顶栏「保存设置 / 原始数据清除」常驻任意页面。原页底操作条上那句
  // 「完成配置」提示随按钮一起移走，改用按钮自身的「有未保存改动」高亮来反馈状态。
  function updateSaveBtn() {
    var b = document.getElementById('btnSaveMeet');
    if (!b) return;
    var dirty = current === 'meet' && workMeetDirty();
    b.classList.toggle('has-changes', dirty);
    b.title = dirty ? '「初始设置」有未保存的修改，点击保存' : '保存「初始设置」中的修改';
  }
  // 输入 / 勾选时即时刷新高亮；只在初始设置页生效，不影响其它页的既有监听。
  ['input', 'change'].forEach(function (evt) {
    document.addEventListener(evt, function (e) {
      if (current === 'meet' && e.target && e.target.dataset && e.target.dataset.m) updateSaveBtn();
    });
  });

  on('saveMeet', function () {
    if (!workMeet) { flash('请先进入「初始设置」页再保存'); return; }
    // 顶栏常驻后其它页面也能点到：若无未保存改动，不做无意义的整份写回，
    // 避免用旧工作副本覆盖其它页面（赛程编排 / 录取设置等）已直接落库的设置变更。
    if (current !== 'meet' && !workMeetDirty()) { flash('当前没有未保存的初始设置改动'); return; }
    var m = JSON.parse(JSON.stringify(workMeet));
    var hist = (m._histRecords || []).filter(function (r) { return r.eventId && r.subGroupId && r.value; });
    delete m._histRecords;
    m.records = hist.map(function (r) { return { id: D.uid('rc'), eventId: r.eventId, subGroupId: r.subGroupId, value: r.value, holder: r.holder, teamId: null, meetName: r.meetName, year: r.year, isCurrent: false }; });
    var v = D.validateMeet(m);
    if (!v.ok) { modal('配置不完整', '<div class="banner bad">' + v.errors.map(esc).join('<br>') + '</div>', [{ label: '知道了' }]); return; }
    // 事件 scoringRule 数字
    m.events.forEach(function (e) { e.scoringRule = (e.scoringRule || []).map(function (x) { return Number(x) || 0; }); });
    S.setMeet(m);
    workMeetBaseline = JSON.stringify(stripIds(m));
    // 保存时以编辑区为准重建往届纪录，并保留本届已破纪录
    // §6.124：只重建本名称的往届纪录；其它运动会的纪录（含其本届纪录）与本名称本届纪录原样保留。
    var allRecs = S.getRecords();
    var keepOther = allRecs.filter(function (r) { return !D.recordForMeet(r, m.name); });
    var keepCurrent = allRecs.filter(function (r) { return r.isCurrent && D.recordForMeet(r, m.name); });
    S.setRecords(m.records.concat(keepOther, keepCurrent));
    flash('已保存初始设置'); renderHeader(); updateSaveBtn();
  });

  // —— 未保存改动的检测 / 自动落库（导出、恢复、合并前确保「初始设置」完整进入备份）——
  // 初始设置页用 workMeet 工作副本，只有「保存设置」才写回 Store；其余入口读的是已保存版，
  // 若用户改了初始设置却没点保存就去备份，JSON 里的 meet 就会缺这些改动。下面这套逻辑在导出/恢复前兜底。
  function normalizeMeetForCompare() {
    var m = JSON.parse(JSON.stringify(workMeet));
    var hist = (m._histRecords || []).filter(function (r) { return r.eventId && r.subGroupId && r.value; });
    delete m._histRecords;
    m.records = hist.map(function (r) {
      return { id: D.uid('rc'), eventId: r.eventId, subGroupId: r.subGroupId, value: r.value, holder: r.holder, teamId: null, meetName: r.meetName, year: r.year, isCurrent: false };
    });
    (m.events || []).forEach(function (e) { e.scoringRule = (e.scoringRule || []).map(function (x) { return Number(x) || 0; }); });
    return m;
  }
  function stripIds(o) {
    if (Array.isArray(o)) return o.map(stripIds);
    if (o && typeof o === 'object') { var r = {}; for (var k in o) { if (k === 'id') continue; r[k] = stripIds(o[k]); } return r; }
    return o;
  }
  // 初始设置工作副本相对「已加载/已保存基线」是否有未保存改动（忽略每次保存都会重新生成的记录 id）
  function workMeetDirty() {
    if (!workMeet || !workMeetBaseline) return false;
    var m = normalizeMeetForCompare();
    return JSON.stringify(stripIds(m)) !== workMeetBaseline;
  }
  // 尝试把未保存的初始设置改动落库；校验不通过时返回 {ok:false,errors}
  function flushWorkMeet() {
    var m = normalizeMeetForCompare();
    var v = D.validateMeet(m);
    if (!v.ok) return { ok: false, errors: v.errors };
    S.setMeet(m);
    workMeetBaseline = JSON.stringify(stripIds(m)); // 落库后闭合脏标记，与 saveMeet 保持一致
    // §6.124：只重建本名称的往届纪录；其它运动会的纪录（含其本届纪录）与本名称本届纪录原样保留。
    var allRecs = S.getRecords();
    var keepOther = allRecs.filter(function (r) { return !D.recordForMeet(r, m.name); });
    var keepCurrent = allRecs.filter(function (r) { return r.isCurrent && D.recordForMeet(r, m.name); });
    S.setRecords(m.records.concat(keepOther, keepCurrent));
    updateSaveBtn(); // 自动落库后脏标记应随之闭合
    return { ok: true };
  }
  function doExportJson() { download('运动会数据备份.json', JSON.stringify(S.snapshot(), null, 2), 'application/json'); }

  on('resetData', function () {
    modal('清除全部数据', '<div class="banner warn">此操作将清除本届比赛的所有数据（名单、日程、成绩、本届纪录），<b>不可恢复</b>。建议先到「导出中心」备份。<br>可勾选保留往届纪录以便下届复用。</div><label class="fld mt" style="max-width:260px"><span>保留往届纪录</span><input type="checkbox" id="keepRec" checked></label>', [
      { label: '取消' }, { label: '确认清除', cls: 'danger', onClick: function () { var keep = $('#keepRec').checked; S.resetAll(keep); workMeet = null; flash('已清除，可重新初始化'); renderHeader(); go('meet'); } }
    ]);
  });

  /* ============================ 名单管理 ============================ */
  function renderRoster() {
    var m = S.getMeet();
    if (!m) { $('#page').innerHTML = '<div class="empty">请先在「初始设置」完成运动会配置。</div>'; return; }
    var teams = S.getTeams(), athletes = S.getAthletes();
    var locked = S.getHeats().length > 0; // 编排后只锁定会改变分组结构的操作（报名项目 / 所属队 / 删除）
    var sgMap = {}; D.allSubGroups(m).forEach(function (s) { sgMap[s.id] = s; });
    var evMap = {}; m.events.forEach(function (e) { evMap[e.id] = e; });
    var teamMap = {}; teams.forEach(function (t) { teamMap[t.id] = t; });

    var numConf = D.detectNumberConflicts(athletes);

    var html = '<h2 class="page-title">代表队名单管理</h2><p class="page-sub">支持 Excel/CSV 批量导入，也可手动录入；每支代表队的简称、领队、教练均可在此直接编辑（领队/教练会随报名表打印输出）。' + (locked ? '<span class="tag warn">已编排赛程：报名项目 / 姓名 / 号码 / 备注均可直接编辑并即时保存；所属队与删除已锁定。注意：改动报名项目不会自动重排已编排分组，如需同步请到「赛程编排」重新编排。</span>' : '<span class="tag ok">尚未编排：可自由编辑（报名项目改动即时保存）</span>') + '</p>';
    if (numConf.length) html += '<div class="banner bad">检测到重复的运动员号码：' + numConf.map(function (d) { return esc(d.number) + '（' + d.names.join('、') + '）'; }).join('；') + '，请修正以保证唯一。</div>';
    html += '<div class="card"><div class="row"><button data-action="dlTplCsv">下载模板(CSV)</button><button data-action="dlTplXlsx">下载模板(Excel)</button>'
      + '<button class="primary" data-action="genRegPack">生成报名表</button>'
      + '<button class="ghost" data-action="autoNumber">自动编排号码</button>'
      + '<button class="ghost" data-action="quickNumber" title="按代表队顺序从 1 连续编号，覆盖全部已有号码">一键自动编号</button>'
      + '<button class="soft" data-action="addTeam">+ 代表队</button>'
      + '<span class="muted small">共 ' + teams.length + ' 队 / ' + athletes.length + ' 人</span></div>';
    // 每个大组分别有几个代表队（§6.52：优先读各队自填并落库的显式大组，旧数据回退按队名猜）
    var bgCounts = {};
    teams.forEach(function (t) { D.teamGroupNames(t).forEach(function (k) { bgCounts[k] = (bgCounts[k] || 0) + 1; }); });
    var bgKeys = Object.keys(bgCounts).sort(function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); });
    html += '<div class="row mt"><span class="muted small">按大组统计代表队：' + bgKeys.map(function (k) { return esc(k) + ' <b>' + bgCounts[k] + '</b> 队'; }).join(' · ') + '</span></div>'
      + '<p class="muted small mt" style="margin-bottom:0">「生成报名表」<b>不需要先录队伍名单</b>：只填份数即可生成若干份内容相同的空白 Excel（直接 .xlsx、不打包 ZIP），队名 / 简称 / 大组由各队自己填；大组/子组/项目均取自初始设置，超额会被拒绝输入并标红。各队填完回传后，在下方一次性选多个文件导入即可汇总。</p></div>';

    html += '<div class="card import-card">'
      + '<div class="import-head"><div><h3 style="margin:0">电子报名表导入</h3><p class="muted small" style="margin:4px 0 0">从 Excel / CSV 批量导入运动员名单，自动识别代表队、子组与报名项目。<b>默认替换</b>现有名单（以本次导入为准）；如需保留旧名单并在此基础上增加，可选「追加」。<br><b>报名包</b>会自动识别并做阻断式校验（简称、大组、模板版本、超额等），有错须按「退回修改清单」改好后再导入。</p></div>'
      + '<div class="imp-mode"><label class="radio"><input type="radio" name="irMode" value="single" checked> 单个文件（含全部数据，可含多工作表）</label><label class="radio"><input type="radio" name="irMode" value="multi"> 每队一个文件</label></div></div>'
      + '<div class="import-drop" id="irDrop"><label class="filebox ghost block"><span id="irLabel">点击选择文件，或将文件拖拽到此处</span><input type="file" id="irFiles" accept=".csv,.xlsx,.xls"></label></div>'
      + '<label class="chk" style="margin:8px 0"><input type="checkbox" id="irSheetAsTeam"> 工作表中未填写「代表队」列时，以<b>工作表名称</b>作为代表队</label>'
      + '<label class="chk" style="margin:2px 0"><input type="checkbox" id="irAutoConfig" checked> 报名表里的项目/组别若在设置中缺失，<b>自动补建</b>进运动会设置（推荐）</label>'
      + '<div class="chk" style="margin:2px 0"><b>导入方式：</b>'
      + '<label class="radio"><input type="radio" name="irMergeMode" value="replace" checked> 替换现有名单</label>'
      + '<label class="radio"><input type="radio" name="irMergeMode" value="append"> 追加到现有名单</label></div>'
      + '<div id="irPreview" class="imp-box muted small">尚未选择文件。</div>'
      + '</div>';

    if (teams.length === 0) { html += '<div class="empty">暂无代表队，请导入报名表或手动添加。</div>'; }
    teams.forEach(function (t) {
      var members = athletes.filter(function (a) { return a.teamId === t.id; });
      html += '<div class="card"><div class="row" style="justify-content:space-between"><h3 style="margin:0">' + esc(t.name) + ' <span class="muted small">(' + members.length + '人)</span></h3>'
        + '<div class="row team-meta">'
        + '<label class="fld" style="margin:0"><span class="muted small">简称</span><input class="tshort" data-t="' + t.id + '" data-tk="shortName" value="' + esc(t.shortName || '') + '" placeholder="必填，不超过4字" style="width:120px"></label>'
        + '<label class="fld" style="margin:0"><span class="muted small">领队</span><input class="tstaff" data-t="' + t.id + '" data-tk="leader" value="' + esc(t.leader || '') + '" placeholder="姓名，可留空" style="width:140px"></label>'
        + '<label class="fld" style="margin:0"><span class="muted small">教练</span><input class="tstaff" data-t="' + t.id + '" data-tk="coach" value="' + esc(t.coach || '') + '" placeholder="姓名，可留空" style="width:140px"></label>'
        + '<button class="soft" data-action="addAth" data-team="' + t.id + '">+ 运动员</button></div></div>'
        + '<table><thead><tr><th>号码</th><th>姓名</th><th>子组</th><th>报名项目</th><th>备注</th><th></th></tr></thead><tbody>';
      // §6.99：报名项目改为始终可编辑（含编排后），输入即时写回 Store；分组不会自动重排，需手动重新编排。
      // 姓名 / 号码 / 备注同样即时写回；仅「所属队（子组）」与删除仍锁定（删除会让成绩失去引用）。
      members.forEach(function (a) {
        html += '<tr data-aid="' + a.id + '">'
          + '<td><input class="anum" data-a="' + a.id + '" data-k="number" value="' + esc(a.number) + '" style="width:70px"></td>'
          + '<td><input class="aname" data-a="' + a.id + '" data-k="name" value="' + esc(a.name) + '" style="width:90px"></td>'
          + '<td>' + (sgMap[a.subGroupId] ? esc(sgMap[a.subGroupId].name) : '?') + '</td>'
          + '<td><input class="aevents" data-a="' + a.id + '" data-k="registeredEventIds" value="' + esc(a.registeredEventIds.map(function (eid) { return evMap[eid] ? evMap[eid].name : ''; }).filter(function (n) { return n; }).join(';')) + '" placeholder="项目名;项目名" style="width:220px"></td>'
          + '<td><input class="anote" data-a="' + a.id + '" data-k="notes" value="' + esc(a.notes) + '" style="width:120px"></td>'
          + '<td>' + (locked ? '' : '<button class="danger" data-action="delAth" data-a="' + a.id + '">删</button>') + '</td></tr>';
      });
      html += '</tbody></table></div>';
    });
    $('#page').innerHTML = html;
    initInlineImport(m);
  }

  var lastRosterBooks = null; // 最近一次解析的报名簿，供切换「导入方式」时即时刷新预览
  var lastPackMeta = null;    // 最近一次报名包识别与阻断校验结果
  var lastPackProblems = [];  // 供「下载退回修改清单」使用

  // 确认导入（普通报名表与报名包共用）；抽成函数后切换导入方式重渲染预览也能继续确认。
  function confirmRosterImport(built, replaceExisting) {
    if ((built.addedEvents && built.addedEvents.length) || (built.addedSubGroups && built.addedSubGroups.length)) {
      var cur = S.getMeet();
      cur.events = built.events;
      cur.groups = built.groups;
      S.setMeet(cur);
    }
    // 替换模式下名单整体变更，旧的分组/成绩/编排引用已失效，一并清空避免脏数据
    if (replaceExisting) {
      S.setSession({ assignments: [] });
      S.setHeats([]);
      S.setScores([]);
    }
    S.setTeams(built.teams);
    // §6.100：导入号码完全以报名单为准——有号码就用该号码，没有就留空，不再自动编号。
    // 需要号码时由名单管理页「一键自动编号」按钮按需生成（覆盖全部）。
    S.setAthletes(built.athletes);
    var extra = '';
    if (built.addedEvents && built.addedEvents.length) extra += '，自动补建 ' + built.addedEvents.length + ' 个项目';
    if (built.addedSubGroups && built.addedSubGroups.length) extra += '、' + built.addedSubGroups.length + ' 个组别';
    flash('已导入 ' + built.athletes.length + ' 名运动员' + (replaceExisting ? '（已替换旧名单）' : '（已追加到现有名单）') + extra);
    renderRoster();
  }

  function initInlineImport(m) {
    var drop = $('#irDrop'), fileInput = $('#irFiles'), preview = $('#irPreview'), label = $('#irLabel');
    if (!drop || !fileInput) return;
    function syncMode() {
      var mode = document.querySelector('input[name="irMode"]:checked');
      var multi = mode && mode.value === 'multi';
      fileInput.multiple = multi;
      label.textContent = (multi ? '点击选择多个文件，或将文件拖拽到此处' : '点击选择文件，或将文件拖拽到此处');
    }
    function refreshPreviewIfReady() {
      if (!lastRosterBooks) return;
      var sheetCb = document.getElementById('irSheetAsTeam');
      var autoCb = document.getElementById('irAutoConfig');
      var mergeEl = document.querySelector('input[name="irMergeMode"]:checked');
      var replaceExisting = !mergeEl || mergeEl.value !== 'append';
      renderRosterPreview(preview, lastRosterBooks, m, {
        useSheetName: sheetCb ? sheetCb.checked : false,
        autoConfig: autoCb ? autoCb.checked : true,
        replaceExisting: replaceExisting,
        isPack: lastPackMeta ? lastPackMeta.isPack : false,
        packCount: lastPackMeta ? lastPackMeta.count : 0,
        packProblems: lastPackMeta ? lastPackMeta.problems : [],
        onConfirm: function (built) { confirmRosterImport(built, replaceExisting); }
      });
    }
    document.querySelectorAll('input[name="irMode"]').forEach(function (r) { r.onchange = syncMode; });
    document.querySelectorAll('input[name="irMergeMode"]').forEach(function (r) { r.onchange = refreshPreviewIfReady; });
    syncMode();
    fileInput.onchange = function () { handleRosterFiles(Array.prototype.slice.call(this.files), preview, m); };
    ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('drag'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('drag'); }); });
    drop.addEventListener('drop', function (e) {
      var files = Array.prototype.slice.call(e.dataTransfer.files || []);
      handleRosterFiles(files, preview, m);
    });
  }

  function handleRosterFiles(files, container, m) {
    if (!files.length) { container.innerHTML = '尚未选择文件。'; return; }
    container.innerHTML = '正在解析 ' + files.length + ' 个文件…';
    Promise.all(files.map(function (f) { return D.readRosterWorkbook(f); })).then(function (books) {
      // 报名包识别：勾选矩阵不是「首行表头」结构，先转成 buildRoster 认识的标准行，
      // 再做汇总端硬校验（文件内的数据验证可被粘贴覆盖 / 删公式 / 旧模板绕过）。
      var isPack = false, packInfos = [], convErrors = [];
      books.forEach(function (bk) {
        if (!D.isRegistrationPack || !D.isRegistrationPack(bk)) return;
        isPack = true;
        var conv = D.parseRegistrationPack(bk, m);
        if (!conv.ok) {
          (conv.errors || []).forEach(function (e) {
            convErrors.push({ team: '', file: bk.fileName || '', message: e, hint: '文件结构不符合报名包格式，请使用本系统生成的报名包' });
          });
          bk.sheets = [{ name: '报名表', rows: [] }];
          return;
        }
        packInfos.push(conv.info);
        bk.sheets = [{ name: '报名表', rows: conv.rows }];
      });
      var problems = isPack ? D.validateRegistrationPacks(packInfos, m).concat(convErrors) : [];
      lastPackMeta = { isPack: isPack, count: packInfos.length, problems: problems };
      lastPackProblems = problems;
      lastRosterBooks = books;
      var sheetCb = document.getElementById('irSheetAsTeam');
      var autoCb = document.getElementById('irAutoConfig');
      var mergeEl = document.querySelector('input[name="irMergeMode"]:checked');
      var replaceExisting = !mergeEl || mergeEl.value !== 'append';
      renderRosterPreview(container, books, m, {
        // 报名包的代表队来自抬头，不能让「工作表名当队名」或「自动补建」改写它
        useSheetName: isPack ? false : (sheetCb ? sheetCb.checked : false),
        autoConfig: isPack ? false : (autoCb ? autoCb.checked : true),
        replaceExisting: replaceExisting,
        isPack: isPack,
        packCount: packInfos.length,
        packProblems: problems,
        onConfirm: function (built) { confirmRosterImport(built, replaceExisting); }
      });
    }).catch(function (err) { container.innerHTML = '<span class="bad">解析失败：' + esc(err.message) + '</span>'; });
  }

  function renderRosterPreview(container, books, m, opts) {
    var useSheetName = !!(opts && opts.useSheetName);
    var autoConfig = !!(opts && opts.autoConfig);
    var replaceExisting = !opts || opts.replaceExisting !== false;
    var prevTeams = S.getTeams(), prevAthletes = S.getAthletes();
    var prevTeamCount = prevTeams.length, prevAthleteCount = prevAthletes.length;
    var hasHeats = S.getHeats().length > 0, hasScores = S.getScores().length > 0;
    var built = D.buildRosterFromWorkbooks(books, m, replaceExisting ? [] : prevTeams, replaceExisting ? [] : prevAthletes, { useSheetName: useSheetName, autoConfig: autoConfig });
    var html = '';
    // 报名包：汇总端硬校验不通过时直接阻断，不挂「确认导入」按钮，只给退回修改清单。
    if (opts && opts.isPack) {
      if (opts.packProblems && opts.packProblems.length) {
        var ps = opts.packProblems;
        html += '<div class="banner bad"><b>报名包校验未通过，已阻止导入</b><br>共 <b>' + ps.length + '</b> 处问题。文件内的校验可能被粘贴覆盖、删公式或用旧模板绕过，这里是最后一道闸门；请按清单退回各队修改后重新回传。</div>'
          + '<ul class="imp-err">' + ps.slice(0, 40).map(function (p) {
            return '<li><b>' + esc(p.team || p.file || '未知队伍') + '</b>：' + esc(p.message) + (p.hint ? '<span class="muted"> — ' + esc(p.hint) + '</span>' : '') + '</li>';
          }).join('') + (ps.length > 40 ? '<li>…其余 ' + (ps.length - 40) + ' 条见清单文件</li>' : '') + '</ul>'
          + '<div class="row mt"><button class="soft" data-action="dlReturnList">下载退回修改清单(Excel)</button><span class="muted small">按「代表队」列筛选后可分别发回对应队伍</span></div>';
        container.innerHTML = html;
        return built;
      }
      html += '<div class="banner ok">已识别 <b>' + (opts.packCount || 0) + '</b> 份报名包：简称（必填 / ≤4 字 / 不重复）、大组与子组从属、模板版本与规则指纹、报名人数与超额均已校验通过，可确认导入。</div>';
    }
    html += '<div class="imp-sum"><span>共识别 <b>' + built.teams.length + '</b> 队 / <b>' + built.athletes.length + '</b> 人</span><span class="muted">（来源：' + built.sources.length + ' 个工作表）</span></div>';
    if (replaceExisting && prevAthleteCount > 0) {
      var w = '⚠️ <b>替换模式</b>：确认后将清除现有 <b>' + prevTeamCount + '</b> 队 / <b>' + prevAthleteCount + '</b> 名运动员，替换为本次导入的 ' + built.teams.length + ' 队 / ' + built.athletes.length + ' 人。';
      if (hasHeats || hasScores) {
        var parts = [];
        if (hasHeats) parts.push(S.getHeats().length + ' 个竞赛分组');
        if (hasScores) parts.push(S.getScores().length + ' 条成绩');
        w += ' 已生成的 ' + parts.join(' 与 ') + ' 也会一并清空（名单已变更，旧引用失效）。';
      }
      html += '<div class="banner warn">' + w + '</div>';
    }
    if (built.errors.length) {
      var warn = (opts && opts.isPack)
        ? '报名包明细里还有 ' + built.errors.length + ' 处问题（多为漏填 / 限报），这些行会被跳过，请核对后再确认导入。'
        : (autoConfig
          ? '预览发现 ' + built.errors.length + ' 处问题，多为号码/限报等数据问题；缺失的项目与组别已自动补建，确认后将导入有效数据。'
          : '预览发现 ' + built.errors.length + ' 处问题，含设置中缺失的项目/组别，确认后将仅导入有效数据。建议先在「初始设置」补齐，或勾选「自动补建」。');
      html += '<div class="banner warn">' + warn + '</div>'
        + '<ul class="imp-err">' + built.errors.slice(0, 12).map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('') + (built.errors.length > 12 ? '<li>…</li>' : '') + '</ul>';
    }
    if (built.addedEvents && built.addedEvents.length) {
      html += '<div class="banner ok">将自动补建 <b>' + built.addedEvents.length + '</b> 个项目：' + built.addedEvents.map(function (e) { return esc(e.name); }).join('、') + '</div>';
    }
    if (built.addedSubGroups && built.addedSubGroups.length) {
      html += '<div class="banner ok">将自动补建 <b>' + built.addedSubGroups.length + '</b> 个组别：' + built.addedSubGroups.map(function (s) { return esc(s.name); }).join('、') + '</div>';
    }
    html += '<details class="imp-src"><summary>查看来源明细（' + built.sources.length + '）</summary><table><thead><tr><th>来源</th><th>识别代表队</th><th>行数</th></tr></thead><tbody>'
      + built.sources.map(function (s) { return '<tr><td>' + esc(s.label) + '</td><td>' + esc(s.team) + '</td><td>' + s.count + '</td></tr>'; }).join('') + '</tbody></table></details>';
    container.innerHTML = html;
    if (built.athletes.length && opts && typeof opts.onConfirm === 'function') {
      var okBtn = h('<button class="primary block" id="impConfirm">确认导入 ' + built.athletes.length + ' 人</button>');
      okBtn.onclick = function () { opts.onConfirm(built); };
      container.appendChild(okBtn);
    }
    return built;
  }

  // 分布式报名表（§6.52 引入，§6.54 简化）：
  // 主办方不需要先录队伍名单——只填「份数 N」即可生成 N 份内容相同的空白 xlsx，
  // 队名 / 简称 / 大组 / 领队 / 教练全部由各队自己在抬头填写；不再打包 ZIP，直接逐个下载。
  function emitRegPacks(m, count, names, single) {
    var bytes = makeRegistrationPack(m, '', '', '', '');
    if (!bytes) { flash('生成失败：未产生报名表'); return; }
    var mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    var used = {}, i, seq, fn;
    for (i = 0; i < count; i++) {
      seq = ('0' + (i + 1)).slice(-2);
      fn = single ? '代表队报名表_通用.xlsx'
        : (names[i] ? safeFileName(names[i]) + '_报名表.xlsx' : seq + '_报名表.xlsx');
      if (used[fn]) fn = seq + '_' + fn;
      used[fn] = 1;
      (function (name, delay) {
        setTimeout(function () { download(name, new Blob([bytes], { type: mime })); }, delay);
      })(fn, i * 160);
    }
    closeModal();
    flash('已生成 ' + count + ' 份报名表（直接是 xlsx，未打包）'
      + (count > 1 ? '；浏览器若提示「允许下载多个文件」请选择允许' : '；可复制分发，各队自行填写抬头'));
  }
  on('genRegPack', function () {
    var m = S.getMeet();
    if (!m) { flash('请先完成「初始设置」'); return; }
    var rules = D.registrationRules(m);
    var indCount = (rules.events || []).filter(function (e) { return !e.isTeam; }).length;
    if (!indCount || !rules.groups.length) {
      modal('无法生成报名表', '<div class="banner warn">初始设置里需要至少有 <b>1 个大组</b>和 <b>1 个个人项目</b>才能生成报名表。团体项目（接力）由各队整队参赛，不进入个人勾选矩阵。</div>', [{ label: '关闭' }]);
      return;
    }
    var teams = S.getTeams();
    var defN = Math.max(1, (teams && teams.length) || 1);
    var body = '<p class="muted small">不需要先录入队伍名单：每份报名表内容相同、抬头留空，队名 / 简称 / 大组 / 领队 / 教练由各队自己填。'
      + '按<b>份数</b>生成编号文件（01、02…）便于催报；<b>不再打包 ZIP</b>，直接下载 .xlsx，微信 / QQ 手机端可直接打开，填写说明已放进工作簿里的「填写说明」工作表。<br>'
      + '本届规则指纹 <b>' + esc(rules.fingerprint) + '</b>（版本 ' + esc(rules.version) + '），共 <b>' + indCount + '</b> 个个人项目、<b>' + rules.groups.length + '</b> 个大组；每人限报 <b>' + (rules.maxEventsPerAthlete > 0 ? rules.maxEventsPerAthlete + ' 项' : '不限') + '</b>，每队每项目限报 <b>' + (rules.entryLimitPerTeamEvent > 0 ? rules.entryLimitPerTeamEvent + ' 人（男女分别计算）' : '不限') + '</b>，简称必填且不超过 ' + rules.shortNameMax + ' 字。这两项限报已写入报名表（本行上限列 / 拒绝超额输入），各队填报时会即时拦截。</p>'
      + '<label class="fld"><span>报名表份数（1–120）</span><input id="packCount" type="number" min="1" max="120" step="1" value="' + defN + '" style="width:140px"></label>'
      + '<label class="fld"><span>可选：发放名单（一行一个，<b>只用于给文件命名</b>，可留空）</span><textarea id="packNames" rows="4" placeholder="留空则文件名为 01_报名表.xlsx、02_报名表.xlsx…" style="width:100%;box-sizing:border-box"></textarea></label>'
      + '<div class="banner warn" style="margin-top:8px">发放名单只影响<b>文件名</b>，不会写进表内、也不校验队名写法；各队自填抬头即可。'
      + '份数大于 1 时浏览器会连续下载多个文件，若弹出「允许此网站下载多个文件」请选择允许；只想发一个文件让各队自行复制，请点「只下载 1 份通用表」。'
      + '跨大组参赛的学校自行复制一份、抬头改选大组后分别回传，队伍信息保持一致，导入时会归到同一代表队。每队只拿到自己那一份，看不到别队数据。</div>';
    modal('生成代表队报名表', body, [
      { label: '取消' },
      { label: '只下载 1 份通用表', onClick: function () { emitRegPacks(m, 1, [], true); } },
      { label: '生成 N 份并下载', cls: 'primary', onClick: function () {
        var n = parseInt($('#packCount') ? $('#packCount').value : '', 10);
        if (!n || n < 1 || n > 120) { flash('请填写 1–120 之间的份数'); return; }
        var names = ($('#packNames') ? $('#packNames').value : '').split('\n').map(function (x) { return x.trim(); }).filter(function (x) { return x; });
        emitRegPacks(m, n, names, false);
      } }
    ]);
  });
  on('dlReturnList', function () {
    if (!lastPackProblems.length) { flash('暂无退回清单'); return; }
    downloadXlsx('报名退回修改清单.xlsx', D.registrationReturnRows(lastPackProblems), '退回修改清单',
      { cols: [{ wch: 22 }, { wch: 30 }, { wch: 52 }, { wch: 46 }] });
  });
  // 完整报名表：明细（表头与导入模板同构，可整理后回灌）＋ 按队分表 ＋ 人数汇总
  on('expFullRoster', function () {
    var sheets = D.fullRosterExportSheets(S0());
    D.loadXlsx().then(function (XLSX) {
      var wb = XLSX.utils.book_new();
      sheets.forEach(function (sh) {
        var ws = XLSX.utils.aoa_to_sheet(sh.aoa), cols = [];
        (sh.aoa[0] || []).forEach(function (_, i) {
          var w = 10;
          sh.aoa.forEach(function (r) {
            if (r && r[i] != null) { var l = String(r[i]).replace(/[^\x00-\xff]/g, 'xx').length; if (l > w) w = l; }
          });
          cols.push({ wch: Math.min(w + 2, 40) });
        });
        ws['!cols'] = cols;
        XLSX.utils.book_append_sheet(wb, ws, sh.name.slice(0, 31));
      });
      download('完整报名表.xlsx', new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], { type: 'application/octet-stream' }));
      flash('已导出完整报名表（' + sheets.length + ' 张工作表）');
    }).catch(function (e) { flash((e && e.message) || '导出失败'); });
  });
  on('dlTplCsv', function () { download('报名表模板.csv', '﻿' + D.rosterTemplateCSV(S.getMeet())); });
  on('dlTplXlsx', function () { download('报名表模板.xlsx', makeTemplateXlsx(S.getMeet())); });
  on('autoNumber', function () {
    var m = S.getMeet(); if (!m) return;
    modal('自动编排号码', '<label class="fld" style="max-width:260px"><span>方案</span><select id="numScheme"><option value="perTeamContinuous" selected>按单位依次连续编号（1起，单位间连续）</option><option value="perTeamPrefix">按代表队分配号段(101起)</option><option value="globalSequence">全赛会连续编号</option></select></label><label class="fld mt" style="max-width:240px"><span><input type="checkbox" id="numOver"> 覆盖已手动号码</span></label>', [
      { label: '取消' }, { label: '确定编排', onClick: function () { var out = D.autoAssignNumbers(S.getAthletes(), S.getTeams(), { scheme: $('#numScheme').value, overwrite: $('#numOver').checked }); S.setAthletes(out); flash('号码已编排'); renderRoster(); } }
    ]);
  });
  // §6.100：一键自动编号——全赛会按代表队顺序连续编号、覆盖全部已有号码，无需弹窗。
  on('quickNumber', function () {
    var m = S.getMeet(); if (!m) return;
    var athletes = S.getAthletes();
    if (!athletes.length) { flash('名单为空，无需编号'); return; }
    var out = D.autoAssignNumbers(athletes, S.getTeams(), { scheme: 'perTeamContinuous', overwrite: true });
    S.setAthletes(out);
    flash('已按代表队顺序一键编号（覆盖全部 ' + out.length + ' 人）');
    renderRoster();
  });
  on('addTeam', function () { modal('添加代表队', '<label class="fld"><span>队名</span><input id="newTeamName"></label><label class="fld"><span>简称<br><i class="muted small">（分组表 / 成绩录入表用，必填且不超过 4 字）</i></span><input id="newTeamShort" placeholder="必填，不超过4字"></label><label class="fld"><span>领队<br><i class="muted small">（随报名表打印，可留空）</i></span><input id="newTeamLeader" placeholder="姓名"></label><label class="fld"><span>教练<br><i class="muted small">（随报名表打印，可留空）</i></span><input id="newTeamCoach" placeholder="姓名"></label>', [{ label: '取消' }, { label: '添加', onClick: function () { var n = $('#newTeamName').value.trim(); if (!n) return; var le = $('#newTeamLeader'), co = $('#newTeamCoach'); var teams = S.getTeams(); teams.push({ id: D.uid('tm'), name: n, shortName: $('#newTeamShort').value.trim(), leader: le ? le.value.trim() : '', coach: co ? co.value.trim() : '' }); S.setTeams(teams); renderRoster(); } }]); });
  on('addAth', function (e, el) { var teamId = el.dataset.team; modal('添加运动员', '<label class="fld"><span>姓名</span><input id="newAthName"></label><label class="fld"><span>子组</span><select id="newAthSg">' + D.allSubGroups(S.getMeet()).map(function (s) { return '<option value="' + s.id + '">' + esc(s.name) + '</option>'; }).join('') + '</select></label><label class="fld"><span>报名项目(分号分隔)</span><input id="newAthEv" placeholder="100米;跳远"></label>', [{ label: '取消' }, { label: '添加', onClick: function () { var m = S.getMeet(); var name = $('#newAthName').value.trim(); if (!name) return; var sgId = $('#newAthSg').value; var evMap = {}; m.events.forEach(function (e) { evMap[e.name.trim()] = e; }); var evs = $('#newAthEv').value.split(';').map(function (x) { return x.trim(); }).filter(function (x) { return evMap[x]; }).map(function (x) { return evMap[x].id; }); var athletes = S.getAthletes(); athletes.push({ id: D.uid('at'), teamId: teamId, name: name, number: '', subGroupId: sgId, registeredEventIds: evs, notes: '' }); S.setAthletes(athletes); renderRoster(); } }]); });

  // 代表队级可编辑字段（名单管理卡片头部）：简称 / 领队 / 教练。
  // 输入即时写回 Store，change 再兜底一次；值未变化时不重复写入。
  var TEAM_META_FIELDS = { shortName: 1, leader: 1, coach: 1 };
  function saveTeamMeta(t) {
    if (!t || !t.dataset || !t.dataset.t || current !== 'roster') return false;
    var tk = t.dataset.tk || 'shortName';
    if (!TEAM_META_FIELDS[tk]) return false;
    var teams = S.getTeams(), tt = null;
    teams.forEach(function (x) { if (x.id === t.dataset.t) tt = x; });
    if (!tt) return false;
    var v = String(t.value == null ? '' : t.value).trim();
    if (tt[tk] === v) return true;
    tt[tk] = v; S.setTeams(teams);
    return true;
  }
  // 运动员展示字段：姓名 / 号码 / 备注不参与 athleteId 关联，编排后也允许随时修改。
  // 与队级字段一样输入即时写回，避免改完直接切页时丢失。
  var ATHLETE_LIVE_FIELDS = { name: 1, number: 1, notes: 1 };
  function saveAthleteLiveField(t) {
    if (!t || !t.dataset || !t.dataset.a || current !== 'roster') return false;
    var k = t.dataset.k;
    if (!ATHLETE_LIVE_FIELDS[k]) return false;
    var athletes = S.getAthletes(), a = null;
    athletes.forEach(function (x) { if (x.id === t.dataset.a) a = x; });
    if (!a) return false;
    var v = String(t.value == null ? '' : t.value).trim();
    if (a[k] === v) return true;
    a[k] = v; S.setAthletes(athletes);
    return true;
  }
  // §6.99：报名项目（registeredEventIds）改为输入即时写回，编排后也可编辑。
  // 分号分隔项目名 → 项目 id；过滤设置中不存在的非法名、去重、保留输入顺序。
  // 只写 Store、不重渲染 DOM（避免打断光标）；分组不自动重排。
  function saveRegistrationEvents(t) {
    if (!t || !t.dataset || !t.dataset.a || current !== 'roster') return false;
    if (t.dataset.k !== 'registeredEventIds') return false;
    var athletes = S.getAthletes(), a = null;
    athletes.forEach(function (x) { if (x.id === t.dataset.a) a = x; });
    if (!a) return false;
    var m = S.getMeet(), evMap = {}, val = String(t.value == null ? '' : t.value);
    (m ? m.events : []).forEach(function (e) { evMap[String(e.name).trim()] = e; });
    var ids = [], seen = {};
    val.split(';').forEach(function (x) {
      var nm = x.trim(), ev = evMap[nm];
      if (ev && !seen[ev.id]) { seen[ev.id] = 1; ids.push(ev.id); }
    });
    if (a.registeredEventIds.join(';') === ids.join(';')) return true;
    a.registeredEventIds = ids; S.setAthletes(athletes);
    return true;
  }
  document.addEventListener('input', function (e) { saveTeamMeta(e.target); saveAthleteLiveField(e.target); saveRegistrationEvents(e.target); });
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!t.dataset || current !== 'roster') return;
    if (t.dataset.t) { saveTeamMeta(t); return; }
    if (!t.dataset.a) return;
    if (saveAthleteLiveField(t)) return;
    if (saveRegistrationEvents(t)) return;
  });
  on('delAth', function (e, el) { var id = el.dataset.a; S.setAthletes(S.getAthletes().filter(function (a) { return a.id !== id; })); renderRoster(); });

  /* ============================ 赛程编排 ============================ */
  function renderSchedule() {
    var m = S.getMeet(); if (!m) { $('#page').innerHTML = '<div class="empty">请先完成初始设置。</div>'; return; }
    var athletes = S.getAthletes();
    var ready = D.validateScheduleReadiness(m, athletes);
    var evMap = {}; m.events.forEach(function (e) { evMap[e.id] = e; });
    var unitMap = {}; m.timeUnits.forEach(function (t) { unitMap[t.id] = t; });
    var sgMap = {}; D.allSubGroups(m).forEach(function (s) { sgMap[s.id] = s; });
    var session = S.getSession();
    // 数据迁移：将旧版（无 subGroupId）的编排条目，按「有报名的子组」拆分为独立条目，使各小组可单独排程
    var hasLegacy = session.assignments.some(function (a) { return a.subGroupId == null; });
    if (hasLegacy) {
      var migrated = [];
      session.assignments.forEach(function (a) {
        if (a.subGroupId == null) {
          var mev = evMap[a.eventId]; if (!mev) { migrated.push(a); return; }
          var sgs = D.allSubGroups(m).map(function (s) { return s.id; }).filter(function (sgId) {
            return ready.counts[a.eventId] && ready.counts[a.eventId].bySubGroup && ready.counts[a.eventId].bySubGroup[sgId] > 0;
          });
          if (!sgs.length) { migrated.push(a); return; }
          sgs.forEach(function (sgId) { migrated.push({ eventId: a.eventId, subGroupId: sgId, roundIndex: (a.roundIndex || 0), timeUnitId: a.timeUnitId || '', order: a.order || 0 }); });
        } else migrated.push(a);
      });
      session.assignments = migrated;
      S.setSession(session);
    }

    // 「类型」列着色规则（§6.69）：田赛标绿，径赛保持默认黑字。
    // 报名人数统计表与日程安排表共用，后续增加类型配色只需改这一处。
    function typeCell(t) { return t === 'track' ? '径赛' : '<span class="type-field">田赛</span>'; }
    // 行标记（§6.70 建）：§6.71 起田赛行用于「整行文字标绿」，§6.72 起径赛行用于「整行文字标蓝」；两处表格共用。
    // §6.73 起团体项目优先判为 row-team「整行文字标橙」，作为与田赛绿 / 径赛蓝并列的第三类；
    // 判定复用本文件既有的 isTeamEv（teamEvent 显式标记优先，缺省回退 category==='接力'），
    // 与项目设置页「个人 / 团体」分区口径一致；旧数据无 teamEvent 字段也能正确判定，无需迁移。
    // 决赛黄标由 CSS 单独留例外，三类行都保持黄色。
    function typeRowCls(ev) {
      if (isTeamEv(ev)) return 'row-team';
      return ev && ev.type === 'track' ? 'row-track' : 'row-field';
    }

    var html = '<h2 class="page-title">赛程编排</h2><p class="page-sub">先校验各项目人数，再手动安排到时间单元，然后自动生成竞赛分组。<b>下方各步骤已折叠，点标题展开（一次只展开一项）；填写即时保存，切换不会丢失。</b></p>';

    // 人数统计（仅展示，已取消「不足三人禁止编排」限制，所有项目均可直接编排）
    html += '<div class="card sched-card" data-sched-step="01"><h3 data-step="01" data-action="toggleSchedStep" role="button" tabindex="0" title="点击展开/收起">报名人数统计</h3>';
    var under = Domain.findUnderEnrolled(ready.counts, 3);
    if (under.length > 0) html += '<div class="banner info">以下 ' + under.length + ' 个项目报名不足 3 人，现已允许直接编排（人数不足时将自动合并赛次/分组，不再禁止）：' + under.map(function (eid) { return esc(evMap[eid] ? evMap[eid].name : eid); }).join('、') + '。</div>';
    else html += '<div class="banner ok">所有项目报名人数 ≥ 3，可以进行编排。</div>';
    // 子组 -> 大组序号 / 性别 映射：用于按大组升序、先女后男排序（报名统计与日程共用）
    // §6.76：性别值改用与「按单元自动编排顺序」同一口径的 genderRank（女 0 / 男 1 / 混合或未标注 2），
    // 旧数据缺 gender 字段时按子组名称含「女 / 男」兜底推断，无需数据迁移。
    var sgMeta = {};
    m.groups.forEach(function (g, gi) { (g.children || []).forEach(function (sg) { sgMeta[sg.id] = { gi: gi, gender: genderRank(sg) }; }); });
    var statRows = [];
    m.events.forEach(function (e, ei) {
      // §6.81 团建：比赛单位 = 适用大组（虚拟子组键 = 大组 id），不出男 / 女子组行
      if (D.isTeamBuild(e)) {
        (D.teamBuildGroupIds(m, e) || []).forEach(function (gid) {
          var cnt = (ready.counts[e.id] && ready.counts[e.id].bySubGroup && ready.counts[e.id].bySubGroup[gid]) || 0;
          if (cnt <= 0) return;
          var gi = m.groups.findIndex(function (g) { return g.id === gid; });
          statRows.push({ e: e, sg: { id: gid, name: D.unitNameOf(m, gid) }, ei: ei, cnt: cnt, gi: gi < 0 ? 0 : gi, gender: 2, isTB: true });
        });
        return;
      }
      D.allSubGroups(m).forEach(function (sg) {
        var sgId = sg.id;
        var cnt = (ready.counts[e.id] && ready.counts[e.id].bySubGroup && ready.counts[e.id].bySubGroup[sgId]) || 0;
        if (cnt <= 0) return; // 只列出有报名的子组，项目与子组分别统计
        var meta = sgMeta[sgId] || { gi: 0, gender: 2 };
        statRows.push({ e: e, sg: sg, ei: ei, cnt: cnt, gi: meta.gi, gender: meta.gender });
      });
    });
    statRows.sort(function (a, b) {
      if (a.gi !== b.gi) return a.gi - b.gi;                  // 大组升序：高一/高二/高三 或 甲/乙/丙
      if (a.gender !== b.gender) return a.gender - b.gender;  // 先女后男
      return a.ei - b.ei;                                    // 项目保持原顺序
    });
    html += '<p class="small muted">「<b>赛次</b>」列紧随建议分组：对照报名人数与组数直接增删赛次、调整首轮晋级人数。<b>赛次按「项目 × 子组」各自独立设置</b>——例如高一女子 400 米设「预赛+决赛」、高一男子 400 米设「仅决赛」，改一行不会影响同项目其它子组；<b>未单独改过的子组沿用项目默认链</b>（旧数据无需迁移）。改动即时保存并同步刷新下方「② 日程安排」；标有「独立」的行表示已单独设置。点某行的「应用全部」可把该行赛次统一到该项目全部子组（会清除该项目的其它单独设置）。「晋级前 N 名」同样按子组单独保存，决定现场晋级名单；日程表里的决赛人数另按「基本信息 → 计分设置 → 录取人数」估算。</p>';
    html += '<div class="table-wrap"><table><thead><tr><th class="center">序号</th><th>项目 · 子组</th><th>类型</th><th>报名人数</th><th>建议分组</th><th>赛次</th><th>状态</th></tr></thead><tbody>';
    statRows.forEach(function (row, i) {
      var grp = D.suggestGroupCount(m, row.e, row.cnt);
      var bad = row.cnt < 3;
      var evId = esc(row.e.id), sgId = esc(row.sg.id);
      var rd = D.roundsFor(row.e, row.sg.id);
      var custom = !!(row.e.roundsBySubGroup && row.e.roundsBySubGroup[row.sg.id] && row.e.roundsBySubGroup[row.sg.id].length);
      html += '<tr class="' + typeRowCls(row.e) + '" data-stat-ev="' + evId + '" data-stat-sg="' + sgId + '"><td class="center">' + (i + 1) + '</td><td>' + esc(row.sg.name + row.e.name) + '</td><td>' + typeCell(row.e.type) + '</td><td>' + row.cnt + '</td><td class="small">' + (grp ? grp + '组' : '—') + '</td>'
        + '<td><div class="stat-round">'
        + '<select class="rplan" data-rndev="' + evId + '" data-rnsg="' + sgId + '" data-k="roundMode" title="本行（项目 × 子组）的赛次链，只对本行生效">' + relayRoundOptions(roundModeOf(rd)) + '</select>'
        + (custom ? '<span class="tag soft" title="该子组已单独设置赛次，不再跟随项目默认链">独立</span>' : '')
        + (rd.length > 1 ? '<span class="rq-label">晋级前</span><input type="number" min="1" data-rndev="' + evId + '" data-rnsg="' + sgId + '" data-k="qualifier0" value="' + (rd[0].qualifierCount || 8) + '" title="本行首轮晋级人数：只对该子组生效；决定「晋级下一赛次」产生的名单"><span class="rq-label">名</span>' : '')
        + '<button type="button" class="soft sm" data-action="applyRoundsAll" data-rndev="' + evId + '" data-rnsg="' + sgId + '" title="把本行赛次统一应用到该项目的全部子组">应用全部</button>'
        + '</div></td>'
        + '<td>' + (bad ? '<span class="tag bad">不足3人</span>' : '<span class="tag ok">可编排</span>') + '</td></tr>';
    });
    html += '</tbody></table></div><div class="muted xsmall mt">共 ' + statRows.length + ' 项（按大组升序、先女后男排列）</div></div>';

    // 日程安排：每个项目 × 子组 × 赛次 单独成行；可切换「按单元/顺序排序」把同单元的集中起来编排
    html += '<div class="card sched-card" data-sched-step="02"><h3 data-step="02" data-action="toggleSchedStep" role="button" tabindex="0" title="点击展开/收起">日程安排（手动）'
      + '<span class="seg" style="margin-left:10px">'
      + '<button class="seg-btn' + (schedSortMode === 'event' ? ' on' : '') + '" data-action="setSchedSort" data-mode="event">按项目分组</button>'
      + '<button class="seg-btn' + (schedSortMode === 'type' ? ' on' : '') + '" data-action="setSchedSort" data-mode="type">按项目类型</button>'
      + '<button class="seg-btn' + (schedSortMode === 'unit' ? ' on' : '') + '" data-action="setSchedSort" data-mode="unit">按单元排序</button>'
      + '<button class="seg-btn' + (schedSortMode === 'order' ? ' on' : '') + '" data-action="setSchedSort" data-mode="order">按比赛顺序排序</button>'
      + '</span>'
      + '<button class="btn small" data-action="autoOrder" style="margin-left:10px">按单元自动编排顺序</button>'
      + '</h3>'
      + '<p class="small muted">每个项目的<b>每个子组</b>（如高一男子、高一女子）<b>每个赛次</b>（预赛、决赛）单独成行，可分别填写 <b>比赛单元</b>（以半天为一单元：1=第1天上午、2=第1天下午、3=第2天上午……，对应初始设置里的时间单元，留空即不排入）与 <b>比赛顺序</b>（该单元内的先后次序）。<b>人数</b>与<b>组数</b>按各赛次分别估算：预赛按报名总人数，决赛按<b>录取人数</b>（前 N 名）估算，因此决赛人数与组数通常远少于预赛（如 50 米预赛 66 人 8 组，决赛取前 8 名即 8 人 1 组）。<b>组数</b>= 人数 ÷ 每组道次，向上取整；田赛统一为 1 组比赛。<b>比赛顺序号是「每个单元内、分类型」的</b>：同一单元里径赛编 1~N、田赛编 1~M，所以<b>顺序号会跨类型、跨单元重复，属正常</b>（仅在「同单元 + 同类型」内不重复）。可点 <b>按单元自动编排顺序</b> 一键给每个单元的径赛/田赛各自从 1 开始编号。四种排序：<b>按项目类型</b>为默认（先按类型归并、再按单元归并，径赛按距离<b>短→长</b>、之后田赛，同距离仍按大组升序、先女后男）；<b>按项目分组</b>按大组升序、先女后男；<b>按单元排序</b>先把同单元项目集中，再于单元内按<b>径赛→田赛</b>归并、按比赛顺序排列；<b>按比赛顺序排序</b>按单元归并后，于单元内按比赛顺序号从小到大排列。<b>提示：</b>填写「比赛单元」「比赛顺序」时本行会即时保存并显示对应日期，但<b>不会立刻重排</b>；可先把所有行填完，再点上方「按单元排序 / 按比赛顺序排序」等按钮统一排序。</p>';
    html += '<div class="table-wrap"><table class="sched-table"><thead><tr><th class="center">序号</th><th>比赛单元</th><th>类型</th><th>比赛顺序</th><th>项目 · 子组 · 赛次</th><th>人数</th><th>组数</th><th>状态</th></tr></thead><tbody>';
    // 收集所有行（项目×子组×赛次），仅列出有报名的子组，便于分别排程
    // 解析径赛距离（用于「按项目类型」排序：短→长）；田赛/无距离记极大值排在最后
    function evDist(name) { var mm = /(\d+)\s*米/.exec(name || ''); return mm ? Number(mm[1]) : 1e9; }
    // 赛次标签着色规则（§6.68 建，§6.73 扩展）：径赛决赛标黄；§6.73 起团体项目决赛也标黄
    // （团体可能是田赛型，不能只靠 type==='track' 判定），其余赛次保持默认蓝色。
    // 三类整行换色时，黄标都由 CSS 的 .final-track 例外保住。后续规则集中在此扩展。
    function roundTagCls(row) {
      var isFinal = row.roundKind === '决赛';
      return 'tag' + (isFinal && (row.type === 'track' || row.isTeam) ? ' final-track' : '');
    }
    var schedRows = [];
    m.events.forEach(function (e, ei) {
      // §6.81 团建：按适用大组出赛次行（虚拟键 = 大组 id），不按子组展开
      var unitIds = D.isTeamBuild(e) ? (D.teamBuildGroupIds(m, e) || []) : null;
      var sgs = unitIds ? unitIds.filter(function (gid) {
        return ready.counts[e.id] && ready.counts[e.id].bySubGroup && (ready.counts[e.id].bySubGroup[gid] > 0);
      }) : D.allSubGroups(m).filter(function (sg) {
        return ready.counts[e.id] && ready.counts[e.id].bySubGroup && (ready.counts[e.id].bySubGroup[sg.id] > 0);
      }).map(function (sg) { return sg.id; });
      // §6.77：赛次链按「项目 × 子组」解析——高一女子可两轮、高一男子可只一轮，行数各自独立。
      // 团建只有决赛（创建时即如此），若旧数据被手改成多轮同样按大组虚拟键解析。
      sgs.forEach(function (sgId) {
        D.roundsFor(e, sgId).forEach(function (r, ri) {
          var a = session.assignments.filter(function (x) { return x.eventId === e.id && (x.subGroupId || '') === sgId && ((x.roundIndex === ri) || (x.roundIndex == null && ri === 0)); })[0];
          var unitNum = a ? (m.timeUnits.findIndex(function (t) { return t.id === a.timeUnitId; }) + 1) : 0;
          var c = (ready.counts[e.id] && ready.counts[e.id].bySubGroup && ready.counts[e.id].bySubGroup[sgId]) || 0;
          var p = D.roundParticipantCount(m, e, ri, c, sgId); // 按该子组自己的赛次链估算：预赛=总人数，决赛=录取人数
          var gm = sgMeta[sgId] || { gi: 0, gender: 2 };
          var isTB = D.isTeamBuild(e);
          if (isTB) { var gi = m.groups.findIndex(function (g) { return g.id === sgId; }); gm = { gi: gi < 0 ? 0 : gi, gender: 2 }; }
          schedRows.push({ evId: e.id, evName: e.name, type: e.type, ei: ei, sgId: sgId, sgName: isTB ? D.unitNameOf(m, sgId) : (sgMap[sgId] ? sgMap[sgId].name : sgId), ri: ri, roundKind: r.kind, unitNum: unitNum, order: a ? a.order : 0, c: c, p: p, grp: D.suggestGroupCount(m, e, p), gi: gm.gi, gender: gm.gender, dist: (e.type === 'track' ? evDist(e.name) : 1e9), isRelay: (e.category === '接力'), isTeam: isTeamEv(e), isTB: isTB });
        });
      });
    });
    // 排序模式：按单元/顺序 集中展示，方便先挑出同单元项目再排顺序
    if (schedSortMode === 'unit') {
      // 多键排序（单元号 → 类型 → 比赛顺序号）：
      // 1) 比赛单元优先（单元号升序，未排入排最后）；
      // 2) 单元内类型优先（径赛 track 在前、田赛 field 在后）；
      // 3) 同单元同类型内再按「比赛顺序」号升序（未填顺序号排到本单元末尾）
      schedRows.sort(function (x, y) {
        var ux = x.unitNum > 0 ? x.unitNum : 9999, uy = y.unitNum > 0 ? y.unitNum : 9999;
        if (ux !== uy) return ux - uy;
        var tx = x.type === 'track' ? 0 : 1, ty = y.type === 'track' ? 0 : 1;
        if (tx !== ty) return tx - ty;
        var ox = x.order > 0 ? x.order : 9999, oy = y.order > 0 ? y.order : 9999;
        if (ox !== oy) return ox - oy;
        if (x.evName !== y.evName) return x.evName < y.evName ? -1 : 1;
        if (x.gender !== y.gender) return x.gender - y.gender;  // §6.76：同项目兜底也先女后男
        return x.sgName < y.sgName ? -1 : 1;
      });
    } else if (schedSortMode === 'order') {
      // 按比赛顺序数字从小到大排序；因顺序号是「每单元内、分类型」的（会重复），
      // 必须先把同单元项目归并（单元升序），再于单元内按顺序号升序、同号按类型归并，
      // 否则不同单元/类型的同名顺序号会交错，失去意义。
      schedRows.sort(function (x, y) {
        var ux = x.unitNum > 0 ? x.unitNum : 9999, uy = y.unitNum > 0 ? y.unitNum : 9999;
        if (ux !== uy) return ux - uy;
        var ox = x.order > 0 ? x.order : 9999, oy = y.order > 0 ? y.order : 9999;
        if (ox !== oy) return ox - oy;
        var tx = x.type === 'track' ? 0 : 1, ty = y.type === 'track' ? 0 : 1;
        if (tx !== ty) return tx - ty;
        if (x.evName !== y.evName) return x.evName < y.evName ? -1 : 1;
        if (x.gender !== y.gender) return x.gender - y.gender;  // §6.76：同项目兜底也先女后男
        return x.sgName < y.sgName ? -1 : 1;
      });
    } else if (schedSortMode === 'type') {
      // 按项目类型：先按类型（径赛在前、田赛在后），再按单元归并（单元升序，避免跨单元穿插），
      // 之后径赛按距离短→长、田赛按距离；同距离内仍按大组升序、先女后男、预赛先于决赛
      schedRows.sort(function (x, y) {
        var tx = x.type === 'track' ? 0 : 1, ty = y.type === 'track' ? 0 : 1;
        if (tx !== ty) return tx - ty;
        var ux = x.unitNum > 0 ? x.unitNum : 9999, uy = y.unitNum > 0 ? y.unitNum : 9999;
        if (ux !== uy) return ux - uy;
        if (x.dist !== y.dist) return x.dist - y.dist;
        if (x.gi !== y.gi) return x.gi - y.gi;
        if (x.gender !== y.gender) return x.gender - y.gender;
        if (x.ri !== y.ri) return x.ri - y.ri;
        if (x.evName !== y.evName) return x.evName < y.evName ? -1 : 1;
        return x.sgName < y.sgName ? -1 : 1;
      });
    } else {
      // 默认「按项目分组」：先按大组升序、先女后男，再按项目与赛次顺序排列
      schedRows.sort(function (x, y) {
        if (x.gi !== y.gi) return x.gi - y.gi;
        if (x.gender !== y.gender) return x.gender - y.gender;
        if (x.ei !== y.ei) return x.ei - y.ei;
        return x.ri - y.ri;
      });
    }
    // 统计每个单元包含的项目数（用于排序模式下的分组分隔行）
    var unitCounts = {};
    schedRows.forEach(function (r) { if (r.unitNum > 0) unitCounts[r.unitNum] = (unitCounts[r.unitNum] || 0) + 1; });
    var lastUnit = null;
    schedRows.forEach(function (row, idx) {
      // 排序模式下，按单元插入分组分隔行，便于逐单元安排顺序
      if (schedSortMode === 'unit') {
        if (row.unitNum > 0) {
          if (row.unitNum !== lastUnit) {
            var tu = m.timeUnits[row.unitNum - 1];
            html += '<tr class="unit-sep"><td colspan="8"><span class="unit-badge">第 ' + row.unitNum + ' 单元</span> ' + esc(D.unitDateLabel(tu, row.unitNum - 1, m.startDate)) + ' <span class="muted xsmall">（本单元 ' + (unitCounts[row.unitNum] || 0) + ' 项）</span></td></tr>';
            lastUnit = row.unitNum;
          }
        } else if (lastUnit !== '_none') {
          html += '<tr class="unit-sep"><td colspan="8"><span class="unit-badge warn">未排入</span> 以下项目尚未选择比赛单元</td></tr>';
          lastUnit = '_none';
        }
      }
      var e = evMap[row.evId];
      var a = session.assignments.filter(function (x) { return x.eventId === row.evId && (x.subGroupId || '') === row.sgId && ((x.roundIndex === row.ri) || (x.roundIndex == null && row.ri === 0)); })[0];
      var hint = (row.unitNum > 0 && m.timeUnits[row.unitNum - 1]) ? D.unitDateLabel(m.timeUnits[row.unitNum - 1], row.unitNum - 1, m.startDate) : '未排入';
      html += '<tr class="' + typeRowCls(e) + '" data-rd-ev="' + row.evId + '" data-rd-sg="' + row.sgId + '" data-rd-ri="' + row.ri + '" data-rd-c="' + row.c + '" data-rd-relay="' + (row.isRelay ? '1' : '0') + '">'
        + '<td class="center">' + (idx + 1) + '</td>'
        + '<td><input type="number" class="sched-num" data-sched="' + row.evId + '|' + row.sgId + '|' + row.ri + '" data-k="unitNum" min="1" placeholder="—" value="' + (row.unitNum || '') + '"><div class="muted xsmall">' + esc(hint) + '</div></td>'
        + '<td>' + typeCell(row.type) + '</td>'
        + '<td><input type="number" class="sched-num" data-sched="' + row.evId + '|' + row.sgId + '|' + row.ri + '" data-k="order" min="0" placeholder="—" value="' + (row.order || '') + '"></td>'
        + '<td><b>' + esc(row.evName) + '</b> <span class="tag soft">' + esc(row.sgName) + '</span> <span class="' + roundTagCls(row) + '">' + esc(row.roundKind) + '</span></td>'
        + '<td class="rd-p">' + row.p + (row.isRelay ? '队' : '') + '</td>'
        + '<td class="center rd-g"><b>' + (row.grp > 0 ? row.grp : '—') + '</b></td>'
        + '<td>' + (a ? '<span class="tag ok">已安排</span>' : '<span class="tag gray">未安排</span>') + '</td>'
        + '</tr>';
    });
    html += '</tbody></table></div>';
    html += '<button data-action="genHeats" class="primary">③ 按日程自动生成竞赛分组</button></div>';

    // 已生成分组预览
    var heats = S.getHeats();
    if (heats.length > 0) {
      html += '<div class="card sched-card" data-sched-step="04"><h3 data-step="04" data-action="toggleSchedStep" role="button" tabindex="0" title="点击展开/收起">竞赛分组结果</h3><div class="row mb"><button class="soft" data-action="printRoster">打印代表队名单</button><button class="soft" data-action="printSchedule">打印日程表</button><button class="soft" data-action="printGrouping">打印竞赛分组</button><button class="soft" data-action="printCheckin">打印竞赛检录单</button><span class="muted small">（前三者组合即秩序册）</span></div>';
      var grouped = {};
      heats.forEach(function (hh) { var key = (unitMap[hh.timeUnitId] ? unitMap[hh.timeUnitId].name : '?') + '|' + (evMap[hh.eventId] ? evMap[hh.eventId].name : '?') + '|' + D.unitNameOf(m, hh.subGroupId) + '|' + hh.roundKind; (grouped[key] = grouped[key] || []).push(hh); });
      Object.keys(grouped).forEach(function (key) {
        var p = key.split('|'); html += '<div class="sub-block" style="margin-bottom:8px"><b>' + esc(p[0]) + ' · ' + esc(p[1]) + ' · ' + esc(p[2]) + ' · ' + esc(p[3]) + '</b><div class="lanebox mt">';
        grouped[key].forEach(function (hh, i) {
          if (hh.entries.length === 0 && (hh.roundIndex || 0) > 0) html += '<div class="tag warn">第' + (i + 1) + '组（待晋级，录完上一赛次后点「晋级下一赛次」自动生成）</div>';
          else {
            var evh = evMap[hh.eventId];
            var isRelay = !!(evh && evh.category === '接力');
            var cnt = (hh.relayEntries && hh.relayEntries.length) || hh.entries.length;
            html += '<div class="tag gray">第' + (i + 1) + '组 (' + cnt + (isRelay ? '队' : '人') + ')</div>';
          }
        });
        html += '</div></div>';
      });
      html += '</div>';
    }
    // ⑤ 撞场检测
    var conflicts = D.detectScheduleConflicts(S0());
    html += '<div class="card sched-card" data-sched-step="05"><h3 data-step="05" data-action="toggleSchedStep" role="button" tabindex="0" title="点击展开/收起">撞场检测（同一运动员同一时间单元兼多项）</h3>';
    if (conflicts.length === 0) html += '<div class="banner ok">未检测到撞场冲突。</div>';
    else {
      html += '<div class="banner bad">检测到 ' + conflicts.length + ' 处撞场（同一运动员被安排在同一时间单元参加多个项目，无法同时参赛）：</div><ul class="conf-list">';
      conflicts.forEach(function (c) { html += '<li>' + esc(c.athleteName) + '（' + esc(c.teamName) + '）在【' + esc(c.unitName) + '】同时参加：' + c.events.map(esc).join('、') + '</li>'; });
      html += '</ul>';
    }
    html += '</div>';

    // ⑥ 兼项冲突矩阵
    var matrix = D.buildConflictMatrix(S0());
    html += '<div class="card sched-card" data-sched-step="06"><h3 data-step="06" data-action="toggleSchedStep" role="button" tabindex="0" title="点击展开/收起">兼项冲突矩阵（兼报多项目运动员 × 项目）</h3>';
    if (matrix.multiCount === 0) html += '<div class="banner ok">无兼报多项目的运动员，无需关注兼项冲突。</div>';
    else {
      html += '<p class="small muted">共 ' + matrix.multiCount + ' 名兼项运动员，其中 ' + matrix.conflictCount + ' 名存在同单元撞场（详见⑤）。红格=同时间单元撞场，绿格=可错开。</p>';
      html += '<div class="matrix-wrap"><table class="matrix"><thead><tr><th>运动员</th><th>代表队</th>' + matrix.events.map(function (e) { return '<th>' + esc(e.name) + '</th>'; }).join('') + '</tr></thead><tbody>';
      matrix.athletes.forEach(function (a) {
        html += '<tr><td>' + esc(a.name) + '</td><td class="small">' + esc(a.team) + '</td>';
        matrix.events.forEach(function (e) {
          var cell = matrix.cells[a.id] && matrix.cells[a.id][e.id];
          html += cell ? '<td class="' + (cell.conflict ? 'cell-conflict' : 'cell-ok') + '">' + cell.units.join('、') + '</td>' : '<td class="cell-empty"></td>';
        });
        html += '</tr>';
      });
      html += '</tbody></table></div>';
    }
    html += '</div>';

    // ⑦ 接力棒次表
    var relayEvents = m.events.filter(function (e) { return e.category === '接力' && !D.isTeamBuild(e); });
    if (relayEvents.length > 0) {
      html += '<div class="card sched-card" data-sched-step="07"><h3 data-step="07" data-action="toggleSchedStep" role="button" tabindex="0" title="点击展开/收起">接力棒次表 <span class="tag">可选</span></h3><p class="small muted">只要某队有报名接力的队员，即默认参加该接力项目，无需填写棒次表也能正常编组与比赛。填写棒次表可指定具体 4 名队员及各棒顺序（用于现场播报与记录），可填可不填。</p>';
      relayEvents.forEach(function (ev) {
        D.allSubGroups(m).forEach(function (sg) { var sgId = sg.id;
          var sgm = sgMap[sgId];
          var candidates = D.relayCandidates(m, S.getTeams(), S.getAthletes(), ev.id, sgId);
          var saved = D.relayTeamsOf(m, ev.id, sgId);
          var savedMap = {}; saved.forEach(function (rt) { savedMap[rt.teamId] = rt.runners; });
          html += '<div class="sub-block" style="border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:8px"><b>' + esc(ev.name) + ' · ' + esc(sgm ? sgm.name : '') + '</b>';
          if (candidates.length === 0) html += '<div class="muted small mt">该子组暂无报名接力队员</div>';
          candidates.forEach(function (c) {
            var runners = savedMap[c.teamId] || [];
            var isDefault = runners.length === 0;
            html += '<div class="row mt" style="align-items:center"><b style="min-width:80px">' + esc(c.teamName) + '</b>';
            if (isDefault) html += '<span class="tag warn" style="margin-right:6px">默认参赛 · 未指定棒次</span>';
            for (var leg = 1; leg <= 4; leg++) {
              html += '<label class="fld" style="max-width:160px"><span>第' + leg + '棒</span><select data-relay="' + ev.id + '" data-sg="' + sgId + '" data-team="' + c.teamId + '" data-leg="' + leg + '"><option value="">—</option>' + c.runners.map(function (r) { return '<option value="' + r.id + '"' + (runners[leg - 1] === r.id ? ' selected' : '') + '>' + esc(r.name) + (r.number ? ('(' + r.number + ')') : '') + '</option>'; }).join('') + '</select></label>';
            }
            html += '</div>';
          });
          html += '</div>';
        });
      });
      html += '<button class="primary" data-action="saveRelays">保存接力棒次表</button></div>';
    }

    $('#page').innerHTML = '<div class="schedule-page">' + html + '</div>';
    applyScheduleCollapse(); // §6.123：排序/生成分组等操作会重渲染本页，重渲染后恢复当前展开项
  }
  // §6.123：赛程编排手风琴，与初始设置页相互独立；纯 DOM 切换、不重渲染，避免打断输入。
  function applyScheduleCollapse() {
    $all('.schedule-page .sched-card[data-sched-step]').forEach(function (card) {
      var open = card.getAttribute('data-sched-step') === schedOpenStep;
      if (open) card.classList.remove('is-collapsed'); else card.classList.add('is-collapsed');
    });
  }
  // §6.123：点标题展开该项并收起其它项；再点当前项则全部收起。
  // ② 标题内的排序按钮自带 data-action，closest 会先命中按钮，不会误触发折叠。
  on('toggleSchedStep', function (e, el) {
    var card = el.closest ? el.closest('.sched-card[data-sched-step]') : null;
    if (!card) return;
    var step = card.getAttribute('data-sched-step');
    schedOpenStep = (schedOpenStep === step) ? null : step;
    applyScheduleCollapse();
  });

  // 单元/顺序号输入后，仅就地刷新本行提示与状态，避免整表重排（输入期间保持行序稳定，待点排序按钮再统一排序）
  function syncSchedRow(inputEl, hintText, assigned) {
    var hint = inputEl.nextElementSibling;
    if (hint && typeof hintText === 'string') hint.textContent = hintText;
    var tr = inputEl.closest ? inputEl.closest('tr') : null;
    if (tr && tr.lastElementChild) {
      tr.lastElementChild.innerHTML = assigned
        ? '<span class="tag ok">已安排</span>'
        : '<span class="tag gray">未安排</span>';
    }
  }

  // ① 报名人数统计里改「首轮录取人数」：只就地刷新 ② 日程安排本子组的「人数 / 组数」，
  // 不整表重绘，避免用户接着去点赛次下拉时因 DOM 被替换而点空。
  // §6.77：录取人数按「项目 × 子组」独立保存，只写本行覆盖链。
  function applyStatQualifier(evId, sgId, val) {
    var mm = S.getMeet();
    var ev = (mm.events || []).filter(function (x) { return x.id === evId; })[0];
    var rd = D.roundsFor(ev, sgId);
    if (!rd.length) return;
    var q = Math.max(1, Number(val) || 0);
    // 没有单独链时先复制项目默认链成为该子组的覆盖链，避免改一行连带改掉其它子组。
    ev.roundsBySubGroup = ev.roundsBySubGroup || {};
    if (!ev.roundsBySubGroup[sgId]) ev.roundsBySubGroup[sgId] = JSON.parse(JSON.stringify(rd));
    ev.roundsBySubGroup[sgId][0].qualifierCount = q;
    S.setMeet(mm);
    syncWorkMeetEvent(evId);
    $all('input[data-k="qualifier0"][data-rndev]').forEach(function (inp) { if (inp.dataset.rndev === evId && inp.dataset.rnsg === sgId) inp.value = q; });
    $all('tr[data-rd-ev]').forEach(function (tr) {
      if (tr.dataset.rdEv !== evId || tr.dataset.rdSg !== sgId) return;
      var ri = parseInt(tr.dataset.rdRi, 10) || 0, c = parseInt(tr.dataset.rdC, 10) || 0;
      var p = D.roundParticipantCount(mm, ev, ri, c, sgId), g = D.suggestGroupCount(mm, ev, p);
      var pc = tr.querySelector ? tr.querySelector('.rd-p') : null;
      var gc = tr.querySelector ? tr.querySelector('.rd-g') : null;
      if (pc) pc.textContent = p + (tr.dataset.rdRelay === '1' ? '队' : '');
      if (gc) gc.innerHTML = '<b>' + (g > 0 ? g : '—') + '</b>';
    });
  }

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (!t.dataset || current !== 'schedule') return;
    // ① 报名人数统计：赛次链 / 首轮录取人数（按「项目 × 子组」写回运动会设置，立即生效）
    if (t.dataset.rndev) {
      var mm = S.getMeet(), evId = t.dataset.rndev, sgId = t.dataset.rnsg || '';
      var ev0 = (mm.events || []).filter(function (x) { return x.id === evId; })[0];
      if (!ev0) return;
      if (t.dataset.k === 'qualifier0') { applyStatQualifier(evId, sgId, t.value); return; }
      if (t.dataset.k === 'roundMode') {
        // §6.77：只写本子组的覆盖链；项目默认链 ev0.rounds 保持不变，其它子组不受影响。
        var cur = D.roundsFor(ev0, sgId);
        var q0 = (cur[0] && cur[0].qualifierCount) || 8;
        var newRounds = roundsForMode(t.value, q0);
        ev0.roundsBySubGroup = ev0.roundsBySubGroup || {};
        ev0.roundsBySubGroup[sgId] = newRounds;
        S.setMeet(mm);
        syncWorkMeetEvent(evId);
        pruneAssignments(evId, sgId, newRounds.length);  // 删掉本子组已不存在的赛次编排
        renderSchedule();   // 赛次增减会改变 ② 日程安排的行数，必须整体重绘
        flash('本子组赛次已调整：请在「② 日程安排」确认该子组各赛次的单元与顺序；如已生成分组，请重新生成');
      }
      return;
    }
    if (!t.dataset.sched) return;
    // data-sched 形如 "eventId|subGroupId|roundIndex"：每个 项目×子组×赛次 独立成行，分别记录单元/顺序
    var sParts = t.dataset.sched.split('|');
    var eid = sParts[0], sgId = sParts[1], ri = parseInt(sParts[2], 10) || 0;
    var k = t.dataset.k, val = t.value;
    var session = S.getSession();
    var ex = session.assignments.filter(function (x) { return x.eventId === eid && (x.subGroupId || '') === sgId && (x.roundIndex || 0) === ri; })[0];
    if (k === 'unitNum') {
      var n = parseInt(val, 10);
      if (!n || n < 1) {
        // 清空单元：仅移除该行记录并就地刷新状态，不触发整表重排（输入期间保持行序稳定）
        session.assignments = session.assignments.filter(function (x) { return !(x.eventId === eid && (x.subGroupId || '') === sgId && (x.roundIndex || 0) === ri); });
        S.setSession(session);
        syncSchedRow(t, '未排入', false);
        return;
      }
      var m0 = S.getMeet();
      var tuId = D.ensureTimeUnitByNumber(m0, n);
      S.setMeet(m0);
      if (!ex) { ex = { eventId: eid, subGroupId: sgId, roundIndex: ri, timeUnitId: tuId, order: 0 }; session.assignments.push(ex); }
      else ex.timeUnitId = tuId;
      S.setSession(session);
      // 仅就地刷新本行提示与状态，不整表重排；全部填完后再点「按单元排序」统一排序
      var hu = (n > 0 && m0.timeUnits[n - 1]) ? D.unitDateLabel(m0.timeUnits[n - 1], n - 1, m0.startDate) : '未排入';
      syncSchedRow(t, hu, true);
      return;
    }
    if (!ex) { ex = { eventId: eid, subGroupId: sgId, roundIndex: ri, timeUnitId: '', order: 0 }; session.assignments.push(ex); }
    if (k === 'order') ex.order = Number(val) || 0;
    S.setSession(session);
    // 顺序号同样仅就地刷新状态，不触发整表重排
    syncSchedRow(t, null, true);
  });
  on('unassign', function (e, el) { var s = S.getSession(); s.assignments = s.assignments.filter(function (x) { return x.eventId !== el.dataset.eid; }); S.setSession(s); renderSchedule(); });
  on('genHeats', function () {
    var m = S.getMeet(), session = S.getSession();
    var v = D.validateSessionPlan(session, m.events.map(function (e) { return e.id; }), m.timeUnits, m, S.getAthletes());
    if (!v.ok) { modal('日程未完成', '<div class="banner bad">' + v.errors.map(esc).join('<br>') + '</div>', [{ label: '知道了' }]); return; }
    var stale = D.validateSessionRounds(m, session);
    if (stale.length) {
      var msg = '<div class="banner warn">以下项目的赛次已在本页「① 报名人数统计」中调整，原排定的赛次已不存在，生成时将自动回退到该项目的末轮（决赛）：</div>'
        + '<ul class="imp-err">' + stale.map(function (s) { return '<li>' + esc(s.eventName) + '（原选「' + esc(s.had) + '」）</li>'; }).join('') + '</ul>'
        + '<div class="muted small">建议：先到「① 报名人数统计」重新确认赛次，并在「② 日程安排」补齐各赛次的单元与顺序后再生成。</div>';
      modal('赛次已变更', msg, [{ label: '仍要生成', cls: 'primary', onClick: function () { doGenHeats(m, session); } }, { label: '取消' }]);
      return;
    }
    doGenHeats(m, session);
  });
  function doGenHeats(m, session) {
    var heats = D.generateHeats(m, S.getAthletes(), session);
    // 只保留「未排进日程」的下游赛次分组（如未预排、仅靠晋级产生的轮次）；
    // 已排进日程的各赛次（含预赛、决赛）一律按日程重新生成，避免重复。键含子组以区分各小组。
    var scheduled = {};
    session.assignments.forEach(function (a) { scheduled[a.eventId + '|' + (a.subGroupId || '') + '|' + (a.roundIndex || 0)] = true; });
    var keep = S.getHeats().filter(function (h) { return !scheduled[h.eventId + '|' + (h.subGroupId || '') + '|' + (h.roundIndex || 0)]; });
    S.setHeats(keep.concat(heats));
    flash('已生成 ' + heats.length + ' 个分组（含各赛次）'); renderSchedule();
  }
  // §6.77：「应用全部」= 把本行赛次写成项目默认链，并清除该项目所有子组的单独设置。
  // 这是显式的一键统一操作；默认状态下各行依旧彼此独立。
  on('applyRoundsAll', function (e, el) {
    var mm = S.getMeet(), evId = el.dataset.rndev, sgId = el.dataset.rnsg || '';
    var ev = (mm.events || []).filter(function (x) { return x.id === evId; })[0];
    if (!ev) return;
    var rd = D.roundsFor(ev, sgId);
    if (!rd.length) return;
    ev.rounds = JSON.parse(JSON.stringify(rd));
    delete ev.roundsBySubGroup;
    S.setMeet(mm);
    syncWorkMeetEvent(evId);
    pruneAssignments(evId, null, rd.length);
    renderSchedule();
    flash('已把本行赛次应用到该项目全部子组（已清除该项目的单独设置）；如已生成分组，请重新生成');
  });
  on('setSchedSort', function (e, el) { var md = el.dataset.mode; schedSortMode = (md === 'unit' || md === 'order' || md === 'type') ? md : 'event'; renderSchedule(); });
  // 组别名称的默认序号规则（§6.74，仅用于「按单元自动编排顺序」）：
  // · 名称含数字（阿拉伯或中文，如「高一」「2组」「十二年级」）→ 按数值从小到大；
  // · 名称含天干（甲乙丙丁…）→ 反方向排，从丁到甲（天干序降序）；
  // · 都不含 → 最后一档，按名称字典序兜底。
  // §6.75 在名称序号之下追加「先女后男」次键：名称序号仍为最高优先，女子不跨名称档抢位。
  // §6.76：性别口径（genderRank）扩展到页面默认行顺序 —— 「① 报名人数统计」与日程表四种排序
  // 的性别次键统一为「女 0 / 男 1 / 混合或未标注 2」，与自动编排顺序号一致；
  // 名称序号规则仍只作用于 autoOrder，页面行序的其它主键（类型 / 单元 / 距离 / 大组序号）不变。
  // 性别优先取子组的 gender 字段；旧数据缺该字段时按子组名称里的「女 / 男」兜底推断；
  // 混合 / 未标注归最后一档，排在男女之后，无需数据迁移。
  function genderRank(sg) {
    if (!sg) return 2;
    if (sg.gender === '女') return 0;
    if (sg.gender === '男') return 1;
    var n = String(sg.name || '');
    if (n.indexOf('女') >= 0) return 0;
    if (n.indexOf('男') >= 0) return 1;
    return 2;
  }
  var SEQ_CN = { 零:0, 〇:0, 一:1, 二:2, 两:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9 };
  var SEQ_GAN = '甲乙丙丁戊己庚辛壬癸';
  function groupNameSeq(name) {
    var s = String(name || '');
    // 天干优先：如「丁组3班」归入天干档，不被班级号带偏
    for (var i = 0; i < s.length; i++) {
      var g = SEQ_GAN.indexOf(s.charAt(i));
      if (g >= 0) return { k: 1, v: g + 1 };
    }
    var ar = /(\d+)/.exec(s);
    if (ar) return { k: 0, v: Number(ar[1]) };
    var t = s.indexOf('十');
    if (t >= 0) {
      var pv = SEQ_CN[s.charAt(t - 1)], nx = SEQ_CN[s.charAt(t + 1)];
      if (pv != null && nx != null) return { k: 0, v: pv * 10 + nx }; // 二十一
      if (nx != null) return { k: 0, v: 10 + nx };                     // 十一
      if (pv != null) return { k: 0, v: pv * 10 };                     // 二十
      return { k: 0, v: 10 };
    }
    for (var j = 0; j < s.length; j++) {
      if (SEQ_CN[s.charAt(j)] != null) return { k: 0, v: SEQ_CN[s.charAt(j)] };
    }
    return { k: 2, v: 0 };
  }
  function groupSeqCmp(a, b) {
    if (a.k !== b.k) return a.k - b.k;  // 数字档在前、天干档次之、无序号最后
    if (a.k === 0) return a.v - b.v;    // 数字：从小到大
    if (a.k === 1) return b.v - a.v;    // 天干：从丁到甲
    return 0;
  }
  on('autoOrder', function () {
    // 每个单元的比赛顺序按「类型」分别连续编号：径赛 1..N、田赛 1..M（顺序号在单元内、分类型会重复，属正常）。
    // §6.74：同单元同类型内，先按大组 / 子组名称的默认序号规则排（数字升序 / 天干降序 / 无序号按名称兜底）。
    // §6.75：名称序号并列时先女后男（女 0 / 男 1 / 混合或未标注 2）；性别不跨名称档抢位，
    // 即「高一女子」仍排在「高二男子」之前。其后依次保留：无序号档名称兜底、已填顺序号的人工微调
    // （现只在同名称档同性别内生效）、项目名、赛次；§6.76 起页面默认行顺序的性别次键也同步
    // 改为先女后男，但名称序号规则仍只作用于本按钮，页面行序的其它主键不变。
    var m = S.getMeet(), session = S.getSession();
    var evType = {}; m.events.forEach(function (e) { evType[e.id] = e.type; });
    var sgInfo = {};
    (m.groups || []).forEach(function (g) {
      (g.children || []).forEach(function (sg) {
        sgInfo[sg.id] = { g: g.name || '', sg: sg.name || '', gdr: genderRank(sg) };
      });
    });
    function autoSeqKey(a) {
      var it = sgInfo[a.subGroupId] || { g: '', sg: '', gdr: 2 };
      var kg = groupNameSeq(it.g), ks = groupNameSeq(it.sg);
      var use = kg.k < 2 ? kg : ks; // 大组名带序号时以大组为准，否则退回子组名
      return { k: use.k, v: use.v, n: it.g + '|' + it.sg, gdr: it.gdr };
    }
    var byUnit = {};
    session.assignments.forEach(function (a) {
      var n = a.timeUnitId ? (m.timeUnits.findIndex(function (t) { return t.id === a.timeUnitId; }) + 1) : 0;
      if (n <= 0) return;
      var tp = evType[a.eventId] === 'field' ? 'field' : 'track';
      (byUnit[n] = byUnit[n] || { track: [], field: [] })[tp].push(a);
    });
    Object.keys(byUnit).forEach(function (n) {
      ['track', 'field'].forEach(function (tp) {
        var list = byUnit[n][tp];
        if (!list.length) return;
        list.sort(function (x, y) {
          var kx = autoSeqKey(x), ky = autoSeqKey(y);
          var d = groupSeqCmp(kx, ky);
          if (d) return d;
          if (kx.gdr !== ky.gdr) return kx.gdr - ky.gdr;  // §6.75：名称序号并列时先女后男
          if (kx.k === 2 && kx.n !== ky.n) return kx.n < ky.n ? -1 : 1;
          var ox = x.order > 0 ? x.order : 1e9, oy = y.order > 0 ? y.order : 1e9;
          if (ox !== oy) return ox - oy;
          var ex = m.events.filter(function (e) { return e.id === x.eventId; })[0];
          var ey = m.events.filter(function (e) { return e.id === y.eventId; })[0];
          var nm = (ex ? ex.name : '').localeCompare(ey ? ey.name : '', 'zh');
          if (nm) return nm;
          return (x.roundIndex || 0) - (y.roundIndex || 0);
        });
        list.forEach(function (a, i) { a.order = i + 1; });
      });
    });
    S.setSession(session);
    renderSchedule();
    flash('已按单元自动编排比赛顺序（数字组别从小到大、甲乙丙丁从丁到甲；同组别先女后男；每单元径赛 / 田赛各自从 1 开始编号）');
  });
  on('printRoster', function () { openPrint('代表队名单', D.buildTeamRosterPrint(S0()), 'roster'); });
  on('saveRelays', function () {
    var m = S.getMeet(); if (!m) return;
    m.relays = m.relays || {};
    var selects = $all('[data-relay]');
    var byKey = {}; // evId|sgId|teamId -> {leg:athId}
    selects.forEach(function (s) { var k = s.dataset.relay + '|' + s.dataset.sg + '|' + s.dataset.team; (byKey[k] = byKey[k] || {}); byKey[k][s.dataset.leg] = s.value; });
    Object.keys(byKey).forEach(function (k) {
      var parts = k.split('|'); var evId = parts[0], sgId = parts[1], teamId = parts[2];
      var legs = byKey[k], runners = [];
      for (var l = 1; l <= 4; l++) { if (legs[l]) runners.push(legs[l]); }
      if (runners.length === 0) return;
      m.relays[evId] = m.relays[evId] || {};
      var list = m.relays[evId][sgId] || [];
      var ex = list.filter(function (rt) { return rt.teamId === teamId; })[0];
      if (ex) ex.runners = runners; else list.push({ id: D.uid('rt'), teamId: teamId, runners: runners });
      m.relays[evId][sgId] = list;
    });
    S.setMeet(m);
    flash('已保存接力棒次表'); renderSchedule();
  });
  on('printSchedule', function () { openPrint('日程表', D.buildSchedulePrint(S0()), 'schedule'); });
  on('printGrouping', function () { openPrint('竞赛分组', D.buildGroupingPrint(S0()), 'grouping'); });
  on('printCheckin', function () { openPrint('竞赛检录单', D.buildCheckinPrint(S0()), 'checkin'); });

  /* ============================ 现场录分 ============================ */
  function statusOptions(cur) {
    // 备注选项：去掉「未检录/已检录」（无意义），默认「无」
    var opts = ['无', '弃权', '取消', '犯规', '破纪录已加分'];
    return opts.map(function (o) { return '<option value="' + o + '"' + (o === (cur || '无') ? ' selected' : '') + '>' + o + '</option>'; }).join('');
  }
  function heatOrdinals(heats) {
    var map = {}, counters = {};
    heats.forEach(function (h) { var k = h.eventId + '|' + h.subGroupId; counters[k] = (counters[k] || 0) + 1; map[h.id] = counters[k]; });
    return map;
  }
  function applyHeatFilter(heats) {
    var f = window.__heatFilter || {};
    var m = S.getMeet();
    var evMap = {}; (m.events || []).forEach(function (e) { evMap[e.id] = e; });
    var sgMap = {}; D.allSubGroups(m).forEach(function (s) { sgMap[s.id] = s; });
    var sc = {}; S.getScores().forEach(function (s) { if (s.value !== '') sc[s.heatId] = true; });
    return heats.filter(function (h) {
      if (f.eventId && h.eventId !== f.eventId) return false;
      if (f.subGroupId && h.subGroupId !== f.subGroupId) return false;
      if (f.roundKind && h.roundKind !== f.roundKind) return false;
      if (f.onlyUnscored && sc[h.id]) return false;
      if (f.q) { var ev = evMap[h.eventId], sg = sgMap[h.subGroupId]; var hay = (ev ? ev.name : '') + ' ' + (sg ? sg.name : '') + ' ' + h.roundKind; if (hay.indexOf(f.q) < 0) return false; }
      return true;
    });
  }
  function scoringSelLabel(heat) {
    if (!heat) return '';
    var m = S.getMeet(); var evMap = {}; m.events.forEach(function (e) { evMap[e.id] = e; });
    var sgMap = {}; D.allSubGroups(m).forEach(function (s) { sgMap[s.id] = s; });
    return (evMap[heat.eventId] ? evMap[heat.eventId].name : '') + '·' + D.unitNameOf(m, heat.subGroupId) + '·' + heat.roundKind;
  }
  function renderScoring() {
    var m = S.getMeet(); if (!m) { $('#page').innerHTML = '<div class="empty">请先完成初始设置。</div>'; return; }
    var heats = S.getHeats();
    if (heats.length === 0) { $('#page').innerHTML = '<div class="empty">尚无竞赛分组，请先到「赛程编排」生成分组。</div>'; return; }
    if (!window.__selHeat || !heats.some(function (h) { return h.id === window.__selHeat; })) window.__selHeat = heats[0].id;
    window.__heatFilter = window.__heatFilter || { eventId: '', subGroupId: '', roundKind: '', q: '', onlyUnscored: false };
    window.__live = window.__live || { evkey: null, heatId: null, lens: 'all', q: '' };
    // 防御：__live 可能由外部（如旧备份/手动赋值）带入残缺对象，补齐缺失字段，避免后续 .trim() 等崩溃
    if (window.__live.lens == null) window.__live.lens = 'all';
    if (window.__live.q == null) window.__live.q = '';
    if (!window.__live.heatId && window.__live.evkey) {
      var hs0 = heats.filter(function (h) { return h.eventId + '|' + h.subGroupId + '|' + h.roundIndex === window.__live.evkey; });
      window.__live.heatId = hs0.length ? hs0[0].id : null;
    }
    var html = '<h2 class="page-title">比赛现场成绩录入</h2><p class="page-sub">左侧按「日期·单元」分组、单元内再按「径赛 / 田赛」分段列出全部项目（含赛次），顺序与「② 日程安排」的比赛单元、比赛顺序号一致（改了编排即时生效），右侧按道次成列录入；失焦自动保存、回车跳下一格、边录边排名次。</p>';
    html += '<div class="live-wrap"><div class="live-side" id="liveSide"></div><div class="live-splitter" id="liveSplitter" title="拖拽调整左右区域宽度"></div><div class="live-main" id="liveEntry"></div></div>';
    $('#page').innerHTML = html;
    applyLiveSideWidth();
    renderLiveSidebar();
    renderLiveEntry();
  }
  // §6.95：现场录分左右区域宽度可拖拽，存 localStorage，范围 180~560px。
  var LIVE_W_KEY = 'smm_liveSideW', LIVE_W_MIN = 180, LIVE_W_MAX = 560;
  function applyLiveSideWidth() {
    var side = $('#liveSide'), wrap = $('.live-wrap'); if (!side || !wrap) return;
    var w = Number(localStorage.getItem(LIVE_W_KEY)) || 280;
    w = Math.max(LIVE_W_MIN, Math.min(LIVE_W_MAX, w));
    side.style.width = w + 'px'; side.style.flexBasis = w + 'px';
  }
  document.addEventListener('pointerdown', function (e) {
    var sp = e.target.closest && e.target.closest('#liveSplitter'); if (!sp) return;
    var wrap = sp.parentNode, side = wrap && wrap.querySelector('#liveSide'); if (!side) return;
    e.preventDefault();
    wrap.classList.add('dragging');
    function move(ev) {
      var r = wrap.getBoundingClientRect();
      var w = Math.max(LIVE_W_MIN, Math.min(LIVE_W_MAX, ev.clientX - r.left));
      side.style.width = w + 'px'; side.style.flexBasis = w + 'px';
    }
    function up() {
      wrap.classList.remove('dragging');
      var w = parseFloat(side.style.width) || 280;
      localStorage.setItem(LIVE_W_KEY, String(w));
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
    }
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  });
  function liveUnitLabel(meet, unit, index) {
    if (!unit) return '未排单元';
    return D.unitDateLabel(unit, index, meet.startDate);
  }
  // §6.78：现场录分与「② 日程安排」共用同一顺序源。
  // 顺序 = 比赛单元 → 类型（径赛在前、田赛在后）→ 比赛顺序号 → 项目名 → 子组 → 赛次 → 生成次序，
  // 与 domain.js generateHeats 的排序口径一致。单元与顺序号优先取 session.assignments 的最新值
  // （改了日程编排无需重新生成分组即可生效）；取不到时回退到生成分组时快照的 timeUnitId / order，
  // 旧数据无需迁移。返回 { rows: 排序后的元信息数组, meta: 按 heat.id 索引的元信息 }。
  function liveScheduleOrder(m, heats) {
    var unitNum = {}; (m.timeUnits || []).forEach(function (u, i) { unitNum[u.id] = i + 1; });
    var evMap = {}; (m.events || []).forEach(function (e) { evMap[e.id] = e; });
    var assigns = (S.getSession().assignments || []);
    // 找最匹配该分组的编排条目：旧数据的 assignment 可能不带 subGroupId / roundIndex（表示整项目）
    function assignOf(h) {
      var hit = null, hitOrd = 9999;
      assigns.forEach(function (a) {
        if (a.eventId !== h.eventId) return;
        if (a.subGroupId != null && (a.subGroupId || '') !== (h.subGroupId || '')) return;
        if (a.roundIndex != null && a.roundIndex !== (h.roundIndex || 0)) return;
        var o = a.order > 0 ? a.order : 9999;
        if (!hit || o < hitOrd) { hit = a; hitOrd = o; }
      });
      return hit;
    }
    var meta = {}, rows = [];
    heats.forEach(function (h, i) {
      var a = assignOf(h);
      var tu = a ? (a.timeUnitId || '') : (h.timeUnitId || '');
      var o = a ? (a.order > 0 ? a.order : 0) : (h.order > 0 ? h.order : 0);
      var ev = evMap[h.eventId];
      var row = { h: h, tu: tu, un: unitNum[tu] || 9999, type: (ev && ev.type === 'field') ? 1 : 0,
                  order: o, name: ev ? ev.name : '', sg: h.subGroupId || '', ri: h.roundIndex || 0, i: i };
      meta[h.id] = row; rows.push(row);
    });
    rows.sort(function (x, y) {
      if (x.un !== y.un) return x.un - y.un;
      if (x.type !== y.type) return x.type - y.type;
      var ox = x.order > 0 ? x.order : 9999, oy = y.order > 0 ? y.order : 9999;
      if (ox !== oy) return ox - oy;                       // 未填顺序号排到本单元末尾
      if (x.name !== y.name) return x.name < y.name ? -1 : 1;
      if (x.sg !== y.sg) return x.sg < y.sg ? -1 : 1;
      if (x.ri !== y.ri) return x.ri - y.ri;
      return x.i - y.i;                                   // 同一项目多组保持生成次序
    });
    return { rows: rows, meta: meta };
  }
  // 「上一组 / 下一组」与分组 chip 共用的筛选后顺序（返回 heat.id 数组）
  function liveHeatNavList() {
    var m = S.getMeet(); if (!m) return [];
    var heats = S.getHeats();
    var allowed = {}; applyHeatFilter(heats).forEach(function (h) { allowed[h.id] = true; });
    return liveScheduleOrder(m, heats).rows.filter(function (r) { return allowed[r.h.id]; })
      .map(function (r) { return r.h.id; });
  }
  function liveSidebarGroups() {
    var m = S.getMeet();
    var heats = S.getHeats();
    var evMap = {}; m.events.forEach(function (e) { evMap[e.id] = e; });
    var sgMap = {}; D.allSubGroups(m).forEach(function (s) { sgMap[s.id] = s; });
    // §6.81：团建以大组 id 为虚拟子组键，补进 sgMap（只用 name），使侧栏标题、搜索、录分头都显示大组名
    (m.groups || []).forEach(function (g) { if (!sgMap[g.id]) sgMap[g.id] = { id: g.id, name: g.name, gender: '' }; });
    var counts = D.countParticipants(S.getAthletes(), m);
    var sc = {}; S.getScores().forEach(function (s) { if (s.value !== '') sc[s.heatId] = true; });
    var unitOrder = {}; (m.timeUnits || []).forEach(function (u, i) { unitOrder[u.id] = i; });
    // §6.78：按统一顺序源遍历，单元归属与组内先后都跟随「② 日程安排」，不再按名称字典序重排。
    var byUnit = {};
    liveScheduleOrder(m, heats).rows.forEach(function (r) {
      var uk = r.tu || ''; (byUnit[uk] = byUnit[uk] || []).push(r.h);
    });
    var unitIds = Object.keys(byUnit).sort(function (a, b) { if (a === '') return 1; if (b === '') return -1; return (unitOrder[a] || 0) - (unitOrder[b] || 0); });
    var groups = unitIds.map(function (uk) {
      var unit = uk ? (m.timeUnits || []).filter(function (u) { return u.id === uk; })[0] : null;
      var seen = {}, items = [];
      byUnit[uk].forEach(function (h) {
        var k = h.eventId + '|' + h.subGroupId + '|' + h.roundIndex;
        if (!seen[k]) { seen[k] = { evkey: k, eventId: h.eventId, subGroupId: h.subGroupId, roundIndex: h.roundIndex, roundKind: h.roundKind, heats: [], scored: 0 }; items.push(seen[k]); }
        seen[k].heats.push(h); if (sc[h.id]) seen[k].scored++;
      });
      // 顺序已由 liveScheduleOrder 保证；此处只做「项目 × 子组 × 赛次」合并，不再二次排序。
      return { unit: unit, label: liveUnitLabel(m, unit, unitOrder[uk]), items: items };
    });
    return { groups: groups, counts: counts, evMap: evMap, sgMap: sgMap };
  }
  function renderLiveSidebar() {
    var box = $('#liveSide'); if (!box) return;
    var data = liveSidebarGroups();
    var lensOpts = '<option value="all"' + (window.__live.lens === 'all' ? ' selected' : '') + '>全能总成绩</option>'
      + '<option value="track"' + (window.__live.lens === 'track' ? ' selected' : '') + '>径赛</option>'
      + '<option value="field"' + (window.__live.lens === 'field' ? ' selected' : '') + '>田赛</option>'
      + '<option value="relay"' + (window.__live.lens === 'relay' ? ' selected' : '') + '>接力</option>';
    var html = '<div class="live-side-top"><select id="liveLens" data-livelens>' + lensOpts + '</select><button data-action="livePrintAll" class="soft sm">打印</button></div>';
    html += '<input id="liveSearch" class="live-search" data-liveq placeholder="搜索项目 / 子组" value="' + esc(window.__live.q) + '">';
    var q = window.__live.q.trim();
    var shown = 0;
    data.groups.forEach(function (g) {
      var items = g.items.filter(function (it) {
        var ev = data.evMap[it.eventId];
        if (window.__live.lens === 'track' && !(ev.type === 'track' && ev.category !== '接力')) return false;
        if (window.__live.lens === 'field' && ev.type !== 'field') return false;
        if (window.__live.lens === 'relay' && ev.category !== '接力') return false;
        if (q) { var hay = (ev ? ev.name : '') + ' ' + (data.sgMap[it.subGroupId] ? data.sgMap[it.subGroupId].name : '') + ' ' + it.roundKind; if (hay.indexOf(q) < 0) return false; }
        return true;
      });
      if (!items.length) return;
      shown += items.length;
      html += '<div class="live-group-h">' + esc(g.label) + '</div>';
      // §6.79：单元内再按「径赛 / 田赛」分段，各带一个轻量小标题，便于现场一眼定位。
      // 只按类型分流、不重排 —— 段内先后仍由 §6.78 的 liveScheduleOrder（比赛顺序号）决定；
      // 镜头 / 搜索筛选后为空的一段不渲染标题，避免出现空段标题。
      [{ key: 'track', label: '径赛' }, { key: 'field', label: '田赛' }].forEach(function (seg) {
        var segItems = items.filter(function (it) {
          var ev = data.evMap[it.eventId];
          return (ev && ev.type === 'field' ? 'field' : 'track') === seg.key;
        });
        if (!segItems.length) return;
        html += '<div class="live-type-h live-type-' + seg.key + '"><i class="live-type-dot"></i>' + seg.label + '</div><div class="live-ev-list">';
        segItems.forEach(function (it) {
          var ev = data.evMap[it.eventId], sg = data.sgMap[it.subGroupId];
          var active = (window.__live.evkey === it.evkey);
          html += '<button class="live-ev' + (active ? ' active' : '') + '" data-action="selLiveEvent" data-evkey="' + it.evkey + '">'
            + '<span class="live-ev-name">' + esc((sg ? sg.name : '') + ' ' + (ev ? ev.name : '')) + '</span>'
            + '<span class="live-ev-meta">' + esc(it.roundKind) + ' · ' + it.heats.length + '组' + (it.scored ? ' ✓' : '') + '</span></button>';
        });
        html += '</div>';
      });
    });
    if (!shown) html += '<div class="muted small" style="padding:10px">无匹配项目</div>';
    box.innerHTML = html;
  }
  function renderLiveEntry() {
    var m = S.getMeet(); var heats = S.getHeats();
    var box = $('#liveEntry'); if (!box) return;
    if (!window.__live.evkey || !window.__live.heatId) { box.innerHTML = '<div class="empty">请选择左侧项目开始录入</div>'; return; }
    var heat = heats.filter(function (h) { return h.id === window.__live.heatId; })[0];
    if (!heat) { box.innerHTML = '<div class="empty">请选择左侧项目开始录入</div>'; return; }
    window.__selHeat = heat.id; // 供电计导入定位当前分组
    var ev = null; m.events.forEach(function (e) { if (e.id === heat.eventId) ev = e; });
    var sg = null; D.allSubGroups(m).forEach(function (s) { if (s.id === heat.subGroupId) sg = s; });
    if (!sg && heat.subGroupId) { var tbG = (m.groups || []).filter(function (g) { return g.id === heat.subGroupId; })[0]; if (tbG) sg = { id: tbG.id, name: tbG.name }; }
    var athMap = {}; S.getAthletes().forEach(function (a) { athMap[a.id] = a; });
    var teamMap = {}; S.getTeams().forEach(function (t) { teamMap[t.id] = t; });
    var isRelay = heat.relayEntries && heat.relayEntries.length;
    var sameHeats = heats.filter(function (h) { return h.eventId === heat.eventId && h.subGroupId === heat.subGroupId && h.roundIndex === heat.roundIndex; });
    var ordMap = {}; sameHeats.forEach(function (h, i) { ordMap[h.id] = i + 1; });
    var counts = D.countParticipants(S.getAthletes(), m);
    var ppl = (counts[heat.eventId] && counts[heat.eventId].bySubGroup[heat.subGroupId]) || 0;
    var unitHint = ev ? ('（单位：' + ev.unit + '，' + (ev.unit === 's' || ev.unit === 'time' ? '越小越好' : '越大越好') + '）') : '';
    var evRounds = D.roundsFor(ev, heat.subGroupId); // §6.77：按该分组所属子组的赛次链判定是否决赛
    var isFinal = !!(evRounds.length && evRounds[evRounds.length - 1].kind === heat.roundKind);
    var showPts = isFinal && (m.scorePlaces > 0); // 决赛且已配置录取计分名次时显示「加分」行
    var html = '<div class="card"><div class="live-hd"><div class="live-hd-info"><b>' + esc((sg ? sg.name : '') + ' ' + (ev ? ev.name : '')) + '</b> &nbsp;' + esc(heat.roundKind) + '&nbsp; <span class="muted">' + ppl + '人 ' + sameHeats.length + '组' + unitHint + '</span></div>';
    var groupOpts = sameHeats.map(function (h) { return '<option value="' + h.id + '"' + (h.id === heat.id ? ' selected' : '') + '>第' + ordMap[h.id] + '组</option>'; }).join('');
    html += '<div class="live-hd-ctrl"><span>第</span><select id="liveHeatSel" data-action="selLiveHeat">' + groupOpts + '</select><span>组</span>'
      + '<button data-action="liveNotice" class="danger sm">重要提示</button>'
      + '<button data-action="livePrint" class="soft sm">打印</button>'
      + '<button data-action="openOcrImport" class="soft sm">📷 图片识别</button>'
      + '<button data-action="openImport" class="soft sm">电计导入</button>'
      + '</div></div>';
    var isField = !!(ev && ev.type === 'field');
    var cols = (isRelay ? heat.relayEntries.slice() : heat.entries.slice());
    cols.sort(function (a, b) { return (a.lane || 0) - (b.lane || 0); });
    var isTrackLane = !!(ev && ev.type === 'track' && !D.isNonLaneEvent(ev));
    if (isField) {
      // 田赛：转置为竖排——每位运动员一行，字段为列，可一次看全全部选手，无需横向滚动
      html += '<div class="live-tbl-wrap"><table class="score-tbl live-tbl live-tbl-v"><thead><tr>'
        + '<th class="seq-h">序</th><th>号码</th><th>姓名</th><th>单位</th><th>成绩</th><th>名次</th>'
        + (showPts ? '<th>加分</th>' : '')
        + '<th>纪录</th><th>备注</th></tr></thead><tbody>';
      cols.forEach(function (c, i) {
        var a = athMap[c.athleteId];
        var sc = S.getScores().filter(function (s) { return s.heatId === heat.id && s.athleteId === c.athleteId; })[0];
        html += '<tr>'
          + '<td class="seq">' + (i + 1) + '</td>'
          + '<td>' + (a ? esc(a.number) : '') + '</td>'
          + '<td>' + (a ? esc(a.name) : '?') + '</td>'
          + '<td>' + (a && teamMap[a.teamId] ? esc(D.teamShort(teamMap[a.teamId])) : '') + '</td>'
          + '<td><input class="score-input" data-score="' + heat.id + '" data-ath="' + c.athleteId + '" value="' + (sc ? esc(sc.value) : '') + '" placeholder="如 12.34"></td>'
        + '<td class="rankcell" id="rank-' + c.athleteId + '"></td>'
        + (showPts ? '<td class="ptscell"><input id="pts-' + c.athleteId + '" class="pts-input" type="number" step="any" data-ptscore="' + heat.id + '" data-ptath="' + c.athleteId + '" value=""></td>' : '')
        + '<td class="reccell" id="rec-' + c.athleteId + '"></td>'
          + '<td><select class="status-sel" data-status="' + heat.id + '" data-ath="' + c.athleteId + '">' + statusOptions(c.status) + '</select></td>'
          + '</tr>';
      });
      html += '</tbody></table></div>';
    } else {
      // 径赛 / 接力：保持横向（运动员为列）
      var colHeads = cols.map(function (c) { return '<th>' + (isTrackLane ? '第' + c.lane + '道' : '第' + c.lane + '位') + '</th>'; }).join('');
      html += '<div class="live-tbl-wrap"><table class="score-tbl live-tbl"><thead><tr><th></th>' + colHeads + '</tr></thead><tbody>';
      if (isRelay) {
        // 接力等团体项目的「代表队」行同样用报名单登记的代表队简称（用户 2026-11-09 反馈）：
        // 每列宽度只够一个队名，全称如「高一、二十五班」会折成两行；title 保留全称便于悬停核对。
        var teamCells = cols.map(function (c) { var tm = teamMap[c.teamId]; return '<td' + (tm ? ' title="' + esc(tm.name) + '"' : '') + '><b>' + (tm ? esc(D.teamShort(tm)) : '?') + '</b></td>'; }).join('');
        html += '<tr><th>代表队</th>' + teamCells + '</tr>';
      } else {
        var numCells = cols.map(function (c) { var a = athMap[c.athleteId]; return '<td>' + (a ? esc(a.number) : '') + '</td>'; }).join('');
        var nameCells = cols.map(function (c) { var a = athMap[c.athleteId]; return '<td>' + (a ? esc(a.name) : '?') + '</td>'; }).join('');
        // 单位行用报名单登记的「代表队简称」（未登记时自动压缩全称）：
        // 列宽有限，全称如「高一、二十五班」会折成两行、把整行撑高（用户 2026-11-09 反馈）。
        var unitCells = cols.map(function (c) { var a = athMap[c.athleteId], tm = a && teamMap[a.teamId]; return '<td' + (tm ? ' title="' + esc(tm.name) + '"' : '') + '>' + (tm ? esc(D.teamShort(tm)) : '') + '</td>'; }).join('');
        html += '<tr><th>号码</th>' + numCells + '</tr>';
        html += '<tr><th>姓名</th>' + nameCells + '</tr>';
        html += '<tr><th>单位</th>' + unitCells + '</tr>';
      }
      var scoreCells = cols.map(function (c) {
        if (isRelay) { var rsc = S.getScores().filter(function (s) { return s.heatId === heat.id && s.relayTeamId === c.id; })[0]; return '<td><input class="score-input" data-relayscore="' + heat.id + '" data-rt="' + c.id + '" data-team="' + c.teamId + '" value="' + (rsc ? esc(rsc.value) : '') + '" placeholder="如 50.00"></td>'; }
        var sc = S.getScores().filter(function (s) { return s.heatId === heat.id && s.athleteId === c.athleteId; })[0];
        return '<td><input class="score-input" data-score="' + heat.id + '" data-ath="' + c.athleteId + '" value="' + (sc ? esc(sc.value) : '') + '" placeholder="如 12.34"></td>';
      }).join('');
      html += '<tr><th>成绩</th>' + scoreCells + '</tr>';
      var rankCells = cols.map(function (c) { return '<td class="rankcell" id="rank-' + (isRelay ? c.id : c.athleteId) + '"></td>'; }).join('');
      html += '<tr><th>名次</th>' + rankCells + '</tr>';
      var recCells = cols.map(function (c) { return '<td class="reccell" id="rec-' + (isRelay ? c.id : c.athleteId) + '"></td>'; }).join('');
      html += '<tr><th>纪录</th>' + recCells + '</tr>';
      if (showPts) {
        var ptsCells = cols.map(function (c) {
          var k = isRelay ? c.id : c.athleteId;
          return '<td class="ptscell"><input id="pts-' + k + '" class="pts-input" type="number" step="any" data-ptscore="' + heat.id + '" ' + (isRelay ? 'data-ptrelayrt="' + c.id + '"' : 'data-ptath="' + c.athleteId + '"') + ' value=""></td>';
        }).join('');
        html += '<tr class="pts-row"><th>加分</th>' + ptsCells + '</tr>';
      }
      var noteCells = cols.map(function (c) {
        if (isRelay) return '<td><select class="status-sel" data-status="' + heat.id + '" data-relayrt="' + c.id + '">' + statusOptions(c.status) + '</select></td>';
        return '<td><select class="status-sel" data-status="' + heat.id + '" data-ath="' + c.athleteId + '">' + statusOptions(c.status) + '</select></td>';
      }).join('');
      html += '<tr><th>备注</th>' + noteCells + '</tr>';
      html += '</tbody></table></div>';
    }
    html += '<div class="row mt"><span id="saveState" class="save-state saved">已保存</span>'
      + '<span class="spacer"></span>'
      + '<button data-action="liveQualSetting" class="soft">录取设置</button>'
      + '<button data-action="liveQualPreview" class="soft">录取预览</button>'
      + '<button data-action="liveConfirm" class="primary">录入确认</button>'
      + '<button data-action="liveBack" class="ghost">返回</button>'
      + '<button data-action="liveAddAthlete" class="danger">添加运动员</button></div>';
    html += '</div>';
    box.innerHTML = html;
    recomputeRanksInPlace(heat);
  }
  function renderHeatSelector() {
    var m = S.getMeet(); if (!m) return;
    var heats = S.getHeats();
    var f = window.__heatFilter;
    var evOpts = '<option value="">全部项目</option>' + m.events.map(function (e) { return '<option value="' + e.id + '"' + (f.eventId === e.id ? ' selected' : '') + '>' + esc(e.name) + '</option>'; }).join('');
    var sgOpts = '<option value="">全部子组</option>' + D.allSubGroups(m).map(function (s) { return '<option value="' + s.id + '"' + (f.subGroupId === s.id ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('');
    var kinds = []; heats.forEach(function (h) { if (kinds.indexOf(h.roundKind) < 0) kinds.push(h.roundKind); });
    var kindOpts = '<option value="">全部赛次</option>' + kinds.map(function (k) { return '<option value="' + k + '"' + (f.roundKind === k ? ' selected' : '') + '>' + esc(k) + '</option>'; }).join('');
    var bar = '<div class="row tight mb-sm"><input id="heatSearch" class="heat-search" data-q placeholder="搜索项目 / 子组" value="' + esc(f.q) + '">'
      + '<select data-fkey="eventId">' + evOpts + '</select>'
      + '<select data-fkey="subGroupId">' + sgOpts + '</select>'
      + '<select data-fkey="roundKind">' + kindOpts + '</select>'
      + '<label class="pill"><input type="checkbox" data-fkey="onlyUnscored"' + (f.onlyUnscored ? ' checked' : '') + '> 只看未录</label></div>';
    var fb = $('#heatFilterBar'); if (fb) fb.innerHTML = bar;
    renderHeatGrid();
    updateHeatProgress();
  }
  function renderHeatGrid() {
    var m = S.getMeet(); var heats = S.getHeats();
    var evMap = {}; m.events.forEach(function (e) { evMap[e.id] = e; });
    var sgMap = {}; D.allSubGroups(m).forEach(function (s) { sgMap[s.id] = s; });
    var ord = heatOrdinals(heats);
    var sc = {}; S.getScores().forEach(function (s) { if (s.value !== '') sc[s.heatId] = true; });
    var byHeat = {}; heats.forEach(function (h) { byHeat[h.id] = h; });
    var list = liveHeatNavList().map(function (id) { return byHeat[id]; }).filter(Boolean); // §6.78 统一顺序源
    var grid = $('#heatGrid'); if (!grid) return;
    if (list.length === 0) { grid.innerHTML = '<div class="muted small">无匹配分组</div>'; return; }
    grid.innerHTML = list.map(function (h) {
      var ev = evMap[h.eventId], sgName = D.unitNameOf(m, h.subGroupId);
      var scored = !!sc[h.id], active = (h.id === window.__selHeat);
      return '<button class="' + (active ? 'ghost' : 'soft') + ' heat-chip' + (scored ? ' scored' : '') + '" data-action="selHeat" data-id="' + h.id + '">' + esc(ev ? ev.name : '') + '·' + esc(sgName) + '·' + esc(h.roundKind) + '·第' + ord[h.id] + '组' + (scored ? ' ✓' : '') + '</button>';
    }).join('');
  }
  function updateHeatProgress() {
    var heats = S.getHeats(); var sc = {}; S.getScores().forEach(function (s) { if (s.value !== '') sc[s.heatId] = true; });
    var scored = 0; heats.forEach(function (h) { if (sc[h.id]) scored++; });
    var el = $('#heatProgress'); if (el) el.innerHTML = '共 <b>' + heats.length + '</b> 组，已录 <b>' + scored + '</b> 组';
  }
  function renderHeatEditor(scrollTo) {
    var m = S.getMeet(); var heats = S.getHeats();
    var evMap = {}; m.events.forEach(function (e) { evMap[e.id] = e; });
    var sgMap = {}; D.allSubGroups(m).forEach(function (s) { sgMap[s.id] = s; });
    var athMap = {}; S.getAthletes().forEach(function (a) { athMap[a.id] = a; });
    var teamMap = {}; S.getTeams().forEach(function (t) { teamMap[t.id] = t; });
    var heat = heats.filter(function (x) { return x.id === window.__selHeat; })[0];
    var box = $('#heatEditor'); if (!box) return;
    if (!heat) { box.innerHTML = '<div class="empty">请选择上方分组开始录入。</div>'; return; }
    var ev = evMap[heat.eventId]; var isRelay = heat.relayEntries && heat.relayEntries.length;
    var ord = heatOrdinals(heats)[heat.id];
    var filtered = liveHeatNavList(); var idx = filtered.indexOf(heat.id); // §6.78：id 数组，不再拿对象数组查字符串
    var navInfo = filtered.length ? ('第 ' + (idx + 1) + ' / ' + filtered.length + ' 组（筛选后）') : '';
    var unitHint = ev ? ('（单位：' + ev.unit + '，' + (ev.unit === 's' || ev.unit === 'time' ? '越小越好' : '越大越好') + '）') : '';
    var html = '<div class="card"><h3>' + esc(ev ? ev.name : '') + ' · ' + esc(D.unitNameOf(m, heat.subGroupId)) + ' · ' + esc(heat.roundKind) + ' · 第' + ord + '组 <span class="muted small">' + unitHint + '</span></h3>';
    html += '<div class="row tight mb-sm"><span id="saveState" class="save-state saved">已保存</span><span class="muted small">' + navInfo + '</span></div>';
    var scores = S.getScores().filter(function (s) { return s.heatId === heat.id; });
    if (isRelay) {
      html += '<table class="score-tbl"><thead><tr><th>道次</th><th>代表队</th><th>棒次队员</th><th>成绩</th><th class="rank-col">临时名次</th><th>纪录</th></tr></thead><tbody>';
      heat.relayEntries.forEach(function (rt, idx2) {
        var tm = teamMap[rt.teamId];
        var runnerNames = (rt.runners || []).map(function (aid, li) { var a = athMap[aid]; return '第' + (li + 1) + '棒 ' + (a ? a.name : '?'); }).join(' / ');
        var sc = scores.filter(function (s) { return s.relayTeamId === rt.id; })[0];
        html += '<tr><td>第' + (idx2 + 1) + '道</td><td' + (tm ? ' title="' + esc(tm.name) + '"' : '') + '><b>' + (tm ? esc(D.teamShort(tm)) : '?') + '</b></td><td class="small">' + esc(runnerNames) + '</td>'
          + '<td><input class="score-input" data-relayscore="' + heat.id + '" data-rt="' + rt.id + '" data-team="' + rt.teamId + '" value="' + (sc ? esc(sc.value) : '') + '" placeholder="如 50.00"></td>'
          + '<td class="rankcell" id="rank-' + rt.id + '"></td>'
          + '<td class="reccell" id="rec-' + rt.id + '"></td></tr>';
      });
      html += '</tbody></table>';
    } else {
      html += '<table class="score-tbl"><thead><tr><th>道次/序</th><th>号码</th><th>姓名</th><th>代表队</th><th>成绩</th><th class="rank-col">临时名次</th><th>状态</th><th>纪录</th></tr></thead><tbody>';
      heat.entries.forEach(function (en) {
        var a = athMap[en.athleteId]; var sc = scores.filter(function (s) { return s.athleteId === en.athleteId; })[0];
        var outCls = (en.status === '弃权' || en.status === '取消') ? ' class="row-out"' : '';
        var tm2 = a && teamMap[a.teamId];
        html += '<tr' + outCls + '><td>' + (en.lane != null ? '第' + en.lane + '道' : (heat.entries.indexOf(en) + 1)) + '</td><td>' + (a ? esc(a.number) : '') + '</td><td>' + (a ? esc(a.name) : '?') + '</td><td' + (tm2 ? ' title="' + esc(tm2.name) + '"' : '') + '>' + (tm2 ? esc(D.teamShort(tm2)) : '') + '</td>'
          + '<td><input class="score-input" data-score="' + heat.id + '" data-ath="' + en.athleteId + '" value="' + (sc ? esc(sc.value) : '') + '" placeholder="如 12.34"></td>'
          + '<td class="rankcell" id="rank-' + en.athleteId + '"></td>'
          + '<td><select data-status="' + heat.id + '" data-ath="' + en.athleteId + '" class="status-sel">' + statusOptions(en.status) + '</select></td>'
          + '<td class="reccell" id="rec-' + en.athleteId + '"></td></tr>';
      });
      html += '</tbody></table>';
    }
    html += '<div class="row mt">'
      + '<button data-action="prevHeat" class="soft">‹ 上一组</button>'
      + '<button data-action="nextHeat" class="soft">下一组 ›</button>'
      + '<span class="spacer"></span>'
      + '<button data-action="saveScores" data-id="' + heat.id + '" class="primary">保存成绩</button>'
      + '<button data-action="printResult" data-id="' + heat.id + '" class="soft">打印本组成绩单</button>'
      + '<button data-action="advance" data-id="' + heat.id + '" class="ghost">晋级下一赛次</button></div></div>';
    box.innerHTML = html;
    if (scrollTo) { if (box.scrollIntoView) box.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    recomputeRanksInPlace(heat);
  }
  function recomputeRanksInPlace(heat) {
    var m = S.getMeet(); var ev = null; m.events.forEach(function (e) { if (e.id === heat.eventId) ev = e; });
    var lower = !!(ev && (ev.unit === 's' || ev.unit === 'time'));
    var list = [];
    if (heat.relayEntries && heat.relayEntries.length) {
      heat.relayEntries.forEach(function (rt) { var inp = $('[data-relayscore="' + heat.id + '"][data-rt="' + rt.id + '"]'); var v = inp ? inp.value.trim() : ''; list.push({ key: rt.id, val: v, ex: false, status: rt.status }); });
    } else {
      heat.entries.forEach(function (en) { var inp = $('[data-score="' + heat.id + '"][data-ath="' + en.athleteId + '"]'); var v = inp ? inp.value.trim() : ''; list.push({ key: en.athleteId, val: v, ex: (en.status === '弃权' || en.status === '取消'), status: en.status }); });
    }
    var valid = list.filter(function (x) { return !x.ex && x.val !== ''; });
    valid.sort(function (a, b) { var na = D.valueToNumber(a.val, ev ? ev.unit : ''), nb = D.valueToNumber(b.val, ev ? ev.unit : ''); if (na == null) return 1; if (nb == null) return -1; return lower ? na - nb : nb - na; });
    // 名次：并列排名（竞争排名）—— 成绩相同者并列，下一不同成绩跳过并列所占名次（如 1/2/3/3/5…）
    var ranked = valid.filter(function (x) { return D.valueToNumber(x.val, ev ? ev.unit : '') != null; });
    var rankMap = {};
    var prevNum = null; var curRank = 0;
    ranked.forEach(function (x, i) {
      var num = D.valueToNumber(x.val, ev ? ev.unit : '');
      if (i === 0) curRank = 1;
      else if (prevNum != null && num === prevNum) { /* 并列：沿用 curRank */ }
      else curRank = i + 1;
      rankMap[x.key] = curRank;
      prevNum = num;
    });
    // 加分：并列名次的分值相加后除以并列人数（如并列第3名2人：(第3名分+第4名分)/2）
    var rule = D.scoringRuleFor(m); // 名次→加分（由 meet.scorePlaces 派生，长度=scorePlaces）
    var byRank = {}; ranked.forEach(function (x) { var rk = rankMap[x.key]; (byRank[rk] = byRank[rk] || []).push(x.key); });
    var ptsMap = {};
    Object.keys(byRank).forEach(function (rkStr) {
      var rk = Number(rkStr); var keys = byRank[rkStr]; var k = keys.length;
      var sum = 0, anyScored = false;
      for (var j = 0; j < k; j++) { var idx = rk - 1 + j; var pt = (rule[idx] != null ? rule[idx] : 0); sum += pt; if (rule[idx] != null) anyScored = true; }
      var avg = anyScored ? sum / k : null;
      keys.forEach(function (key) { ptsMap[key] = avg; });
    });
    var records = S.getRecords() || [];
    // 基准纪录：往届纪录(isCurrent:false) + 本届已更新纪录(isCurrent:true) 的最优值作为当前基准；
    // 本届纪录随前面分组破纪录滚动更新，故第二组及以后要破这个新纪录才算（与 detectRecords 口径一致）
    var recsForEv = records.filter(function (r) { return D.recordForMeet(r, m.name) && r.eventId === heat.eventId && r.subGroupId === heat.subGroupId; });
    var best = null; recsForEv.forEach(function (r) { if (!best) { best = r; return; } var n = D.valueToNumber(r.value, ev ? ev.unit : ''), b = D.valueToNumber(best.value, ev ? ev.unit : ''); if (n != null && (b == null || (lower ? n < b : n > b))) best = r; });
    var rbEnabled = !!(m.recordsBonus && m.recordsBonus.enabled);
    var rbPts = rbEnabled ? (m.recordsBonus.points || 0) : 0;
    var scoresAll = S.getScores() || [];
    var isRelayHeat = !!(heat.relayEntries && heat.relayEntries.length);
    list.forEach(function (x) {
      var rc = $('#rank-' + x.key); if (rc) rc.innerHTML = x.ex ? '<span class="muted">—</span>' : (rankMap[x.key] != null ? String(rankMap[x.key]) : '');
      // 破纪录判定：成绩严格优于当前基准纪录才算；§6.121 平纪录（成绩与纪录相同）不算破纪录、不加破纪录分。
      var beats = !x.ex && x.val !== '' && best;
      if (beats) { var n = D.valueToNumber(x.val, ev ? ev.unit : ''), b = D.valueToNumber(best.value, ev ? ev.unit : ''); beats = (n != null && b != null && (lower ? n < b : n > b)); }
      // §6.121：手动备注不再凌驾于成绩判定——有纪录基线时也必须严格优于才算破纪录；
      // 仅在无往届/本届纪录可比对时允许人工断言（与 detectRecords.manualCandidates 口径一致）。
      var manualOn = (x.status === '破纪录' || x.status === '破纪录已加分') && (!best || beats);
      // §6.120：没有成绩就不再显示破纪录标签与破纪录加分，避免删除成绩后界面残留。
      var recOn = x.val !== '' && (beats || manualOn);
      // §6.118：破纪录加分在「现场录分即时预览」与「成绩公告」一律显示（含预赛/决赛各次破纪录），
      // 让加分栏与团体总分里的破纪录加分列口径一致；团体总分仍按 §6.117 只计首次一次，不重复加分。
      var bonusOn = recOn && rbEnabled;
      // 加分栏：默认可改写。优先取手动改写值（score.manualPoints），否则自动算（名次均分 + 破纪录分）
      var pc = $('#pts-' + x.key); if (pc) {
        if (document.activeElement !== pc) { // 正在编辑该格时不打断
          var manual = null;
          for (var si = 0; si < scoresAll.length; si++) { var scm = scoresAll[si]; if (scm.heatId === heat.id && (scm.athleteId === x.key || scm.relayTeamId === x.key) && scm.manualPoints != null) { manual = scm.manualPoints; break; } }
          var avg = ptsMap[x.key];
          var disp;
          if (manual != null) disp = manual; // 手动改写优先，作为该运动员最终加分（不再叠加自动破纪录分，避免重复）
          else if (avg == null && !bonusOn) disp = '';
          else { var total = (avg != null ? avg : 0) + (bonusOn ? rbPts : 0); disp = total; }
          pc.value = (disp === '' ? '' : (Number.isInteger(disp) ? String(disp) : String(Math.round(disp * 10) / 10)));
        }
      }
      var rec = $('#rec-' + x.key); if (rec) { rec.innerHTML = recOn ? '<span class="tag ok">破纪录</span>' : ''; }
    });
  }
  // 打印用的单组转置数据模型：列=运动员（按道次/顺序），行=号码/姓名/单位/成绩/名次/纪录/加分
  // 排名、并列均分、破纪录、手动改写加分口径与 recomputeRanksInPlace 保持一致
  function buildHeatPrintModel(heat) {
    var m = S.getMeet();
    var ev = null; m.events.forEach(function (e) { if (e.id === heat.eventId) ev = e; });
    var lower = !!(ev && (ev.unit === 's' || ev.unit === 'time'));
    var athMap = {}; S.getAthletes().forEach(function (a) { athMap[a.id] = a; });
    var teamMap = {}; S.getTeams().forEach(function (t) { teamMap[t.id] = t; });
    var isRelay = !!(heat.relayEntries && heat.relayEntries.length);
    var evRounds = D.roundsFor(ev, heat.subGroupId); // §6.77：按该分组所属子组的赛次链判定是否决赛
    var isFinal = !!(evRounds.length && evRounds[evRounds.length - 1].kind === heat.roundKind);
    var heats = S.getHeats();
    var nr = evRounds.length ? D.nextRoundDef(m, ev.id, heat.roundIndex, heat.subGroupId) : null;
    // 预赛（且有下一赛次）→ 竞赛检录单；决赛（或末轮）→ 成绩公告
    var mode = (!isFinal && nr) ? 'checkin' : 'result';
    var showPts = isFinal && (m.scorePlaces > 0);
    var scoresAll = S.getScores() || [];
    var sameHeats = heats.filter(function (h) { return h.eventId === heat.eventId && h.subGroupId === heat.subGroupId && h.roundIndex === heat.roundIndex; });
    var groupNo = sameHeats.indexOf(heat) + 1;
    function keyOf(c) { return isRelay ? c.id : c.athleteId; }
    function readValFor(hid, key, relayTeamId) {
      var inp = relayTeamId ? document.querySelector('[data-relayscore="' + hid + '"][data-rt="' + relayTeamId + '"]') : document.querySelector('[data-score="' + hid + '"][data-ath="' + key + '"]');
      if (inp && inp.value.trim() !== '') return inp.value.trim();
      var sc = scoresAll.filter(function (s) { return s.heatId === hid && (relayTeamId ? s.relayTeamId === relayTeamId : s.athleteId === key); })[0];
      return sc ? sc.value : '';
    }
    // —— 排名 / 破纪录 / 加分 计算（成绩公告与晋级择优共用）——
    var baseCols = (isRelay ? heat.relayEntries.slice() : heat.entries.slice());
    var list = baseCols.map(function (c) {
      var key = keyOf(c);
      var status = c.status || '无';
      var val = readValFor(heat.id, key, isRelay ? c.id : null);
      var ex = (status === '弃权' || status === '取消');
      return { key: key, lane: c.lane, val: val, ex: ex, status: status, teamId: isRelay ? c.teamId : (athMap[key] ? athMap[key].teamId : null) };
    });
    var valid = list.filter(function (x) { return !x.ex && x.val !== ''; });
    valid.sort(function (a, b) { var na = D.valueToNumber(a.val, ev ? ev.unit : ''), nb = D.valueToNumber(b.val, ev ? ev.unit : ''); if (na == null) return 1; if (nb == null) return -1; return lower ? na - nb : nb - na; });
    var ranked = valid.filter(function (x) { return D.valueToNumber(x.val, ev ? ev.unit : '') != null; });
    var rankMap = {}; var prevNum = null; var curRank = 0;
    ranked.forEach(function (x, i) { var num = D.valueToNumber(x.val, ev ? ev.unit : ''); if (i === 0) curRank = 1; else if (prevNum != null && num === prevNum) { /* 并列 */ } else curRank = i + 1; rankMap[x.key] = curRank; prevNum = num; });
    var rule = D.scoringRuleFor(m);
    var byRank = {}; ranked.forEach(function (x) { var rk = rankMap[x.key]; (byRank[rk] = byRank[rk] || []).push(x.key); });
    var ptsMap = {};
    Object.keys(byRank).forEach(function (rkStr) {
      var rk = Number(rkStr); var keys = byRank[rkStr]; var k = keys.length;
      var sum = 0, anyScored = false;
      for (var j = 0; j < k; j++) { var idx = rk - 1 + j; var pt = (rule[idx] != null ? rule[idx] : 0); sum += pt; if (rule[idx] != null) anyScored = true; }
      var avg = anyScored ? sum / k : null; keys.forEach(function (key) { ptsMap[key] = avg; });
    });
    var records = S.getRecords() || [];
    // 当前基准 = 往届纪录 + 本届已更新纪录的最优值（本届纪录随分组滚动更新）
    var recsForEv = records.filter(function (r) { return D.recordForMeet(r, m.name) && r.eventId === heat.eventId && r.subGroupId === heat.subGroupId; });
    var best = null; recsForEv.forEach(function (r) { if (!best) { best = r; return; } var n = D.valueToNumber(r.value, ev ? ev.unit : ''), b = D.valueToNumber(best.value, ev ? ev.unit : ''); if (n != null && (b == null || (lower ? n < b : n > b))) best = r; });
    var rbEnabled = !!(m.recordsBonus && m.recordsBonus.enabled);
    var rbPts = rbEnabled ? (m.recordsBonus.points || 0) : 0;
    function recPtsFor(x, key) {
      var beats = !x.ex && x.val !== '' && best;
      if (beats) { var n = D.valueToNumber(x.val, ev ? ev.unit : ''), b = D.valueToNumber(best.value, ev ? ev.unit : ''); beats = (n != null && b != null && (lower ? n < b : n > b)); }
      // §6.121：平纪录不算破纪录；手动备注仅在无纪录基线时允许断言，与现场预览同口径。
      var manualOn = (x.status === '破纪录' || x.status === '破纪录已加分') && (!best || beats);
      var recOn = !!x.val && (beats || manualOn);
      // §6.118：成绩公告的加分栏一律显示本组成绩的破纪录分（含决赛再破），
      // 与团体总分「破纪录加分」列口径一致；团体总分仍按 §6.117 只计首次一次，不重复加分。
      var bonusOn = recOn && rbEnabled;
      var manual = null;
      for (var si = 0; si < scoresAll.length; si++) { var scm = scoresAll[si]; if (scm.heatId === heat.id && (scm.athleteId === key || scm.relayTeamId === key) && scm.manualPoints != null) { manual = scm.manualPoints; break; } }
      var pts;
      if (manual != null) pts = manual;
      else if (ptsMap[key] == null && !bonusOn) pts = '';
      else { var total = (ptsMap[key] != null ? ptsMap[key] : 0) + (bonusOn ? rbPts : 0); pts = total; }
      var ptsStr = (pts === '' || pts == null) ? '' : (Number.isInteger(pts) ? String(pts) : String(Math.round(pts * 10) / 10));
      return { recOn: recOn, pts: ptsStr };
    }
    var subGroupName = D.unitNameOf(m, heat.subGroupId);
    var dispCols, title, subtitle, cornerLabel;
    if (mode === 'checkin') {
      // —— 竞赛检录单：晋级名单 + 下一步决赛道次 ——
      var nextHeats = heats.filter(function (h) { return h.eventId === ev.id && h.subGroupId === heat.subGroupId && h.roundIndex === heat.roundIndex + 1; });
      var adv = [], groupCount = 1;
      var hasNext = nextHeats.length && nextHeats.some(function (h) { return (h.entries && h.entries.length) || (h.relayEntries && h.relayEntries.length); });
      if (hasNext) {
        // 已晋级：直接用下一赛次（决赛）分组里的真实名单与道次
        nextHeats.forEach(function (h) {
          if (isRelay) (h.relayEntries || []).forEach(function (rt) { adv.push({ key: rt.id, lane: rt.lane, teamId: rt.teamId }); });
          else (h.entries || []).forEach(function (e) { if (e.athleteId) adv.push({ key: e.athleteId, lane: e.lane, teamId: (athMap[e.athleteId] ? athMap[e.athleteId].teamId : null) }); });
        });
        groupCount = nextHeats.length;
      } else {
        // 尚未晋级：按本赛次（跨同轮分组）名次择优，决赛道次规则推算
        var hRounds = D.roundsFor(ev, heat.subGroupId); // §6.77：晋级人数按本子组的赛次链取
        var qn = (hRounds[heat.roundIndex] && hRounds[heat.roundIndex].qualifierCount) || 8;
        var merged = [];
        sameHeats.forEach(function (h) {
          (isRelay ? (h.relayEntries || []) : (h.entries || [])).forEach(function (c) {
            var k2 = isRelay ? c.id : c.athleteId;
            var v = readValFor(h.id, k2, isRelay ? c.id : null);
            var ex = ((c.status || '无') === '弃权' || (c.status || '无') === '取消');
            merged.push({ key: k2, val: v, ex: ex, teamId: isRelay ? c.teamId : (athMap[k2] ? athMap[k2].teamId : null) });
          });
        });
        var mv = merged.filter(function (x) { return !x.ex && x.val !== ''; });
        mv.sort(function (a, b) { var na = D.valueToNumber(a.val, ev ? ev.unit : ''), nb = D.valueToNumber(b.val, ev ? ev.unit : ''); if (na == null) return 1; if (nb == null) return -1; return lower ? na - nb : nb - na; });
        var mr = mv.filter(function (x) { return D.valueToNumber(x.val, ev ? ev.unit : '') != null; });
        var mRank = {}; var pN = null, cR = 0;
        mr.forEach(function (x, i) { var num = D.valueToNumber(x.val, ev ? ev.unit : ''); if (i === 0) cR = 1; else if (pN != null && num === pN) {} else cR = i + 1; mRank[x.key] = cR; pN = num; });
        var picked = mr.slice(0, qn);
        adv = picked.map(function (x, i) { return { key: x.key, lane: D.finalLaneByRank(i), teamId: x.teamId }; });
        var laneCap = D.lanesForEvent(m, ev) || 8;
        groupCount = Math.max(1, Math.ceil(adv.length / laneCap));
      }
      adv.sort(function (a, b) { return (a.lane || 0) - (b.lane || 0); });
      dispCols = adv.map(function (a) {
        var team = isRelay ? (teamMap[a.teamId] ? D.teamShort(teamMap[a.teamId]) : '?') : (athMap[a.key] && teamMap[athMap[a.key].teamId] ? D.teamShort(teamMap[athMap[a.key].teamId]) : '');
        return { laneLabel: (a.lane != null ? '第' + a.lane + '道' : ''), number: isRelay ? '' : (athMap[a.key] ? athMap[a.key].number : ''), name: isRelay ? '' : (athMap[a.key] ? athMap[a.key].name : '?'), team: team, value: '', rank: null, recOn: false, pts: '' };
      });
      // 与「竞赛检录单（全部分组）」一致：没有人的道次也排版出来、空着即可，保证上下对齐。
      var hLaneCap = D.isNonLaneEvent(ev) ? 0 : (D.lanesForEvent(m, ev) || 8);
      if (hLaneCap > 0) {
        var hByLane = {}, hMax = hLaneCap;
        adv.forEach(function (a, i) { var l = Number(a.lane); if (l > hMax) hMax = l; if (l >= 1 && !hByLane[l]) hByLane[l] = dispCols[i]; });
        var hPadded = [];
        for (var hL = 1; hL <= hMax; hL++) hPadded.push(hByLane[hL] || { laneLabel: '第' + hL + '道', number: '', name: '', team: '', value: '', rank: null, recOn: false, pts: '' });
        dispCols = hPadded;
      }
      title = '竞赛检录单';
      cornerLabel = '道次';
      var subKind = nr ? nr.def.kind : heat.roundKind;
      subtitle = subGroupName + '　' + (ev ? ev.name : '') + '　' + subKind + '　' + groupCount + '组' + adv.length + '人';
    } else {
      // —— 成绩公告：按名次排序，表头用名次（不显道次）；并列同名次保持原始顺序 ——
      var ordered = baseCols.map(function (c, i) {
        var k = keyOf(c);
        return { c: c, i: i, rank: rankMap[k] != null ? rankMap[k] : 9999 };
      }).sort(function (a, b) { if (a.rank !== b.rank) return a.rank - b.rank; return a.i - b.i; }).map(function (o) { return o.c; });
      dispCols = ordered.map(function (c) {
        var key = keyOf(c);
        var x = null; for (var li = 0; li < list.length; li++) { if (list[li].key === key) { x = list[li]; break; } }
        var a = isRelay ? null : athMap[key];
        var team = isRelay ? (teamMap[c.teamId] ? D.teamShort(teamMap[c.teamId]) : '?') : (a && teamMap[a.teamId] ? D.teamShort(teamMap[a.teamId]) : '');
        var rank = rankMap[key] != null ? rankMap[key] : null; if (x && x.ex) rank = null;
        var rp = recPtsFor(x, key);
        return { laneLabel: (rank != null ? String(rank) : '—'), number: isRelay ? '' : (a ? a.number : ''), name: isRelay ? '' : (a ? a.name : '?'), team: team, value: x ? x.val : '', rank: rank, recOn: rp.recOn, pts: rp.pts };
      });
      title = '成绩公告';
      cornerLabel = '名次';
      subtitle = subGroupName + '　' + (ev ? ev.name : '') + '　' + heat.roundKind + (groupNo > 1 ? '　第' + groupNo + '组' : '');
    }
    return { meet: m, eventName: ev ? ev.name : '', subGroupName: subGroupName, roundKind: heat.roundKind, groupNo: groupNo, unit: ev ? ev.unit : '', lower: lower, isRelay: isRelay, isFinal: isFinal, showPts: showPts, mode: mode, title: title, subtitle: subtitle, cornerLabel: cornerLabel, cols: dispCols };
  }
  // §6.116：只同步页面上的备注下拉值，不重建 DOM（避免成绩输入失焦后丢焦点/打断录入节奏）
  function syncStatusSelects() {
    var box = $('#liveEntry'); if (!box || typeof current === 'undefined' || current !== 'scoring') return;
    var byId = {}; S.getHeats().forEach(function (hh) { byId[hh.id] = hh; });
    $all('.status-sel', box).forEach(function (sel) {
      var h = byId[sel.dataset.status]; if (!h) return;
      var v = '无';
      if (sel.dataset.ath) {
        var en = (h.entries || []).filter(function (e) { return e.athleteId === sel.dataset.ath; })[0];
        if (en) v = en.status || '无';
      } else if (sel.dataset.relayrt) {
        var rt = (h.relayEntries || []).filter(function (e) { return e.id === sel.dataset.relayrt; })[0];
        if (rt) v = rt.status || '无';
      }
      if (sel.value !== v) sel.value = v;
    });
  }
  // §6.116：破纪录闭环落库。旧版只有进入「名次统计」页才 detectRecords，
  // 现场录分页的「破纪录」标签只是即时预览，备注 / 纪录表 / 团体加分都不会更新。
  // 这里从往届基线完整重算（先清本届纪录与 isRecord 快照，避免改慢成绩后旧纪录与加分残留），
  // 再把纪录表、isRecord、备注「破纪录已加分」与团体加分一次性落库。
  function applyRecordClosure() {
    var st = S0();
    if (!st.meet || !(st.heats || []).length) return { count: 0, total: 0, brokenList: [], records: st.records || [] };
    // §6.120：成绩全部删除后也要清掉本届纪录。原实现在 scores 为空时直接返回，
    // 只录一个项目测试时删掉唯一成绩会让本届纪录残留在纪录表里（与积分表不一致）。
    if (!(st.scores || []).length) {
      var remain = (st.records || []).filter(function (r) { return !r.isCurrent || !D.recordForMeet(r, st.meet.name); });
      S.setRecords(remain);
      return { count: 0, total: 0, brokenList: [], records: remain };
    }
    function sk(s) { return s.heatId + '|' + (s.athleteId || s.relayTeamId || ''); }
    var oldScores = S.getScores() || [], oldIs = {};
    oldScores.forEach(function (s) { var k = sk(s); oldIs[k] = oldIs[k] || !!s.isRecord; });
    // 快照清本届纪录与 isRecord：引擎只把往届纪录当基线，重新跑一遍即可得到当前真实纪录
    st.records = (st.records || []).filter(function (r) { return !r.isCurrent || !D.recordForMeet(r, st.meet.name); });
    st.scores = oldScores.map(function (s0) {
      var c = {}; Object.keys(s0).forEach(function (k) { c[k] = s0[k]; });
      c.isRecord = false;
      return c;
    });
    var det = D.detectRecords(st) || {};
    var upMap = {};
    (det.scoreUpdates || []).forEach(function (u) { upMap[u.scoreId] = true; });
    var newScores = oldScores.map(function (s0) {
      var c = {}; Object.keys(s0).forEach(function (k) { c[k] = s0[k]; });
      c.isRecord = !!upMap[c.id];
      // §6.119：不要在此提前删 recordNoteAuto——它要留给下方「备注同步」用来判断
      // 成绩改慢后是否把自动挂的「破纪录已加分」清回「无」（旧版在这里提前删导致清不掉）。
      return c;
    });
    var count = 0;
    newScores.forEach(function (c) { if (c.isRecord && !oldIs[sk(c)]) count++; });

    // 备注同步：破纪录者自动挂「破纪录已加分」；系统自动挂的备注在成绩改慢后清回「无」
    var heats = (S.getHeats() || []).map(function (h0) {
      var hh = {}; Object.keys(h0).forEach(function (k) { hh[k] = h0[k]; });
      hh.entries = (h0.entries || []).map(function (e0) { var e = {}; Object.keys(e0).forEach(function (k) { e[k] = e0[k]; }); return e; });
      hh.relayEntries = (h0.relayEntries || []).map(function (e0) { var e = {}; Object.keys(e0).forEach(function (k) { e[k] = e0[k]; }); return e; });
      return hh;
    });
    var byHeat = {};
    newScores.forEach(function (c) { (byHeat[c.heatId] = byHeat[c.heatId] || []).push(c); });
    heats.forEach(function (hh) {
      (byHeat[hh.id] || []).forEach(function (c) {
        if (c.relayTeamId) {
          (hh.relayEntries || []).forEach(function (rt) {
            if (rt.id !== c.relayTeamId) return;
            if (c.isRecord && (!rt.status || rt.status === '无' || rt.status === '破纪录')) { rt.status = '破纪录已加分'; c.recordNoteAuto = true; }
            // §6.121：非破纪录（含平纪录/更慢）一律清回「无」，不再依赖 recordNoteAuto 标记——
            // 手动选择的备注或标记在多轮重算中丢失时，原条件清不掉，界面会长期残留。
            else if (!c.isRecord && (rt.status === '破纪录已加分' || rt.status === '破纪录')) { rt.status = '无'; delete c.recordNoteAuto; }
          });
        } else {
          (hh.entries || []).forEach(function (en) {
            if (en.athleteId !== c.athleteId) return;
            if (c.isRecord && (!en.status || en.status === '无' || en.status === '破纪录')) { en.status = '破纪录已加分'; c.recordNoteAuto = true; }
            // §6.121：非破纪录（含平纪录/更慢）一律清回「无」，不再依赖 recordNoteAuto 标记。
            else if (!c.isRecord && (en.status === '破纪录已加分' || en.status === '破纪录')) { en.status = '无'; delete c.recordNoteAuto; }
          });
        }
      });
    });
    // §6.119 兜底：已不再破纪录的成绩，清掉自动备注标记（即使对应备注已被手动改成其它值）。
    newScores.forEach(function (c) { if (!c.isRecord && c.recordNoteAuto) delete c.recordNoteAuto; });
    S.setScores(newScores);
    S.setRecords(det.records || []);
    S.setHeats(heats);
    syncStatusSelects();
    return { count: count, total: (det.brokenList || []).length, brokenList: det.brokenList || [], records: det.records || [] };
  }
  function upsertScore(heatId, athleteId, relayTeamId, value, teamId) {
    var heat = S.getHeats().filter(function (h) { return h.id === heatId; })[0]; if (!heat) return;
    var all = S.getScores();
    var old = all.filter(function (s) { return s.heatId === heatId && (athleteId ? s.athleteId === athleteId : s.relayTeamId === relayTeamId); })[0];
    var scores = all.filter(function (s) { return s !== old; });
    if (value !== '' && value != null) {
      var sc = { id: old ? old.id : D.uid('sc'), athleteId: athleteId || null, relayTeamId: relayTeamId || null, teamId: teamId || null, eventId: heat.eventId, subGroupId: heat.subGroupId, roundKind: heat.roundKind, heatId: heatId, value: value, rank: null, isRecord: old ? !!old.isRecord : false };
      if (old && old.manualPoints != null) sc.manualPoints = old.manualPoints;
      if (old && old.recordNoteAuto) sc.recordNoteAuto = true;
      scores.push(sc);
    } else if (old) {
      // §6.121：删除成绩时无条件清掉该条目的「破纪录已加分」备注（含手动选择的旧备注）。
      // 原实现限定 old.recordNoteAuto，手动挂的备注或标记丢失时清不掉，界面长期残留。
      var heatsNow = S.getHeats();
      var hh = heatsNow.filter(function (h) { return h.id === heatId; })[0];
      if (hh) {
        var entries = relayTeamId ? (hh.relayEntries || []) : (hh.entries || []);
        var keyField = relayTeamId ? 'id' : 'athleteId';
        var keyVal = relayTeamId || athleteId;
        entries.forEach(function (en) {
          if (en[keyField] === keyVal && (en.status === '破纪录已加分' || en.status === '破纪录')) { en.status = '无'; delete old.recordNoteAuto; }
        });
        S.setHeats(heatsNow);
        syncStatusSelects(); // 同步页面上的备注下拉，不重建 DOM
      }
    }
    S.setScores(scores);
  }
  function collectAndSave(heatId) {
    var heat = S.getHeats().filter(function (h) { return h.id === heatId; })[0]; if (!heat) return;
    if (heat.relayEntries && heat.relayEntries.length) {
      heat.relayEntries.forEach(function (rt) { var inp = $('[data-relayscore="' + heat.id + '"][data-rt="' + rt.id + '"]'); if (inp) upsertScore(heat.id, null, rt.id, inp.value.trim(), rt.teamId); });
    } else {
      heat.entries.forEach(function (en) { var inp = $('[data-score="' + heat.id + '"][data-ath="' + en.athleteId + '"]'); if (inp) upsertScore(heat.id, en.athleteId, null, inp.value.trim(), null); });
    }
    updateHeatProgress(); renderHeatGrid();
    var ss = $('#saveState'); if (ss) { ss.className = 'save-state saved'; ss.textContent = '已保存'; }
  }
  function setUnsaved() { var ss = $('#saveState'); if (ss) { ss.className = 'save-state unsaved'; ss.textContent = '● 未保存'; } }
  function setSaved() { var ss = $('#saveState'); if (ss) { ss.className = 'save-state saved'; ss.textContent = '已保存'; } }

  // 现场录分：筛选/搜索监听（仅刷新分组网格，不重建筛选条，避免输入时丢焦点）
  document.addEventListener('input', function (e) {
    var t = e.target; if (!t.dataset || !t.dataset.q || current !== 'scoring') return;
    window.__heatFilter.q = t.value.trim(); renderHeatGrid();
  });
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t.dataset || !t.dataset.fkey || current !== 'scoring') return;
    var k = t.dataset.fkey; window.__heatFilter[k] = (k === 'onlyUnscored') ? t.checked : t.value;
    renderHeatGrid(); updateHeatProgress();
  });
  // 现场录分：成绩输入（失焦只暂存草稿 + 即时名次预览 / 回车跳下一格）
  // §6.119：失焦不再写破纪录备注/纪录表/团体加分，也不重排下一赛次——这些统一推迟到「录入确认」，
  // 避免输错一个数就立刻污染纪录表；成绩本身仍即时暂存、名次/加分栏即时预览。
  document.addEventListener('focusout', function (e) {
    var t = e.target; if (!t.dataset || current !== 'scoring') return;
    if (t.dataset.score !== undefined || t.dataset.relayscore !== undefined) {
      var heatId = t.dataset.score || t.dataset.relayscore;
      var athleteId = t.dataset.ath || null, relayTeamId = t.dataset.rt || null, teamId = t.dataset.team || null;
      upsertScore(heatId, athleteId, relayTeamId, t.value.trim(), teamId);
      var heat = S.getHeats().filter(function (h) { return h.id === heatId; })[0]; if (heat) recomputeRanksInPlace(heat);
      updateHeatProgress(); renderHeatGrid();
      var ss = $('#saveState'); if (ss) { ss.className = 'save-state unsaved'; ss.textContent = '● 成绩已暂存，待录入确认'; }
    }
  });
  document.addEventListener('input', function (e) {
    var t = e.target; if (!t.dataset || current !== 'scoring') return;
    if (t.dataset.score !== undefined || t.dataset.relayscore !== undefined) {
      setUnsaved();
      var heatId = t.dataset.score || t.dataset.relayscore;
      var heat = S.getHeats().filter(function (h) { return h.id === heatId; })[0]; if (heat) recomputeRanksInPlace(heat);
    }
  });
  document.addEventListener('keydown', function (e) {
    if (current !== 'scoring' || e.key !== 'Enter' || !e.target.dataset) return;
    var t = e.target; if (t.dataset.score === undefined && t.dataset.relayscore === undefined) return;
    e.preventDefault();
    var all = $all('.score-input', $('#liveEntry')); var i = all.indexOf(t); if (i >= 0 && i < all.length - 1) all[i + 1].focus();
  });
  // 现场录分（新版）：左侧搜索 / 镜头切换（仅刷新侧栏，输入时不丢焦点）
  // §6.78：data-liveq / data-livelens 是无值属性，dataset 取到空字符串；
  // 旧写法用 !t.dataset.xxx 判空会把合法控件判成假值，导致搜索与「全能总成绩」下拉一直不生效。
  document.addEventListener('input', function (e) {
    var t = e.target; if (!t.dataset || t.dataset.liveq === undefined || current !== 'scoring') return;
    window.__live.q = t.value.trim(); renderLiveSidebar();
  });
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t.dataset || t.dataset.livelens === undefined || current !== 'scoring') return;
    window.__live.lens = t.value; renderLiveSidebar();
  });
  on('selLiveEvent', function (e, el) {
    var evkey = el.dataset.evkey;
    var heats = S.getHeats();
    var hs = heats.filter(function (h) { return h.eventId + '|' + h.subGroupId + '|' + h.roundIndex === evkey; });
    window.__live.evkey = evkey;
    window.__live.heatId = hs.length ? hs[0].id : null;
    renderLiveSidebar(); renderLiveEntry();
  });
  on('selLiveHeat', function (e, el) { window.__live.heatId = el.value; renderLiveEntry(); });
  on('liveBack', function () { window.__live.evkey = null; window.__live.heatId = null; renderScoring(); });
  on('liveNotice', function () {
    modal('重要提示', '<div class="banner warn"><b>录入须知</b><br>1. 在「成绩」格内输入成绩，移开焦点只暂存草稿并即时预览名次，<b>不写入纪录表</b>；按回车跳到下一格。<br>2. 「备注」一栏默认「无」；标记 弃权 / 取消 / 犯规 者不计入名次，选「破纪录」可手动挂纪录标签。<br>3. 「加分」栏默认按名次自动算，可直接点进去改写为最终分值（改写后该分值即作为该运动员的团体贡献分）。<br>4. 同一项目有多组时，用右上角「第 X 组」下拉切换。<br>5. 录完本组请点「<b>录入确认</b>」——破纪录、团体加分与下一赛次名单/道次均在此刻才写入；确认前发现输错可直接改，不会污染纪录表。<br>6. 批量填入电计时成绩请点「电计导入」；晋级下一赛次请在「录取预览」中确认。</div>', [{ label: '知道了' }]);
  });
  on('livePrint', function () { var heat = S.getHeats().filter(function (h) { return h.id === window.__live.heatId; })[0]; if (heat) { var md = buildHeatPrintModel(heat); openPrint(md.title, md, 'heatresult'); } });
  on('livePrintAll', function () {
    var data = D.buildResultsBulletin(S0());
    if (!data.length) { flash('暂无已录决赛成绩，无法打印成绩册'); return; }
    openPrint('成绩公告', data, 'bulletin');
  });
  on('liveConfirm', function () {
    var heatId = window.__live.heatId; if (!heatId) return;
    collectAndSave(heatId);
    var heats = S.getHeats(); var h = heats.filter(function (x) { return x.id === heatId; })[0];
    if (h) { h.status = 'confirmed'; S.setHeats(heats); }
    var rec = applyRecordClosure(); // §6.116
    var rr = refreshNextRoundAfterEdit(heatId); // §6.115
    var ss = $('#saveState'); if (ss) { ss.className = 'save-state saved'; ss.textContent = '已确认'; }
    flash((rec.count > 0 ? ('🏆 ' + rec.count + ' 项破纪录已同步；') : '')
      + (rr.changed ? ('本组成绩已确认，决赛名单/道次已按最新成绩更新（' + rr.count + ' 组）')
      : (rr.reason === 'locked' ? '本组成绩已确认；决赛已录成绩，未自动改动决赛名单' : '本组成绩已确认保存')));
  });
  on('liveQualSetting', function () {
    var heat = S.getHeats().filter(function (h) { return h.id === window.__live.heatId; })[0]; if (!heat) return;
    var m = S.getMeet(); var ev = null; m.events.forEach(function (e) { if (e.id === heat.eventId) ev = e; });
    // §6.77：按该分组所属子组的赛次链判断与写入，不连带改其它子组。
    var rd = D.roundsFor(ev, heat.subGroupId);
    if (!ev || !rd.length || heat.roundIndex >= rd.length - 1) { modal('录取设置', '<div class="banner warn">该项目已是决赛，无下一赛次可设置录取人数。</div>', [{ label: '知道了' }]); return; }
    ev.roundsBySubGroup = ev.roundsBySubGroup || {};
    if (!ev.roundsBySubGroup[heat.subGroupId]) ev.roundsBySubGroup[heat.subGroupId] = JSON.parse(JSON.stringify(rd));
    var rdef = ev.roundsBySubGroup[heat.subGroupId][heat.roundIndex];
    var nextKind = ev.roundsBySubGroup[heat.subGroupId][heat.roundIndex + 1].kind;
    var body = '<p class="muted small">设置「' + esc((ev.name || '') + ' · ' + heat.roundKind) + '」进入下一赛次（' + esc(nextKind) + '）的录取人数（取前 N 名）。</p>'
      + '<label class="fld"><span>录取人数 N</span><input type="number" id="qualN" min="1" value="' + (rdef.qualifierCount || 8) + '"></label>';
    modal('录取设置', body, [{ label: '保存', cls: 'primary', onClick: function (mm) { var n = parseInt(mm.querySelector('#qualN').value, 10) || 0; rdef.qualifierCount = n; S.setMeet(m); syncWorkMeetEvent(ev.id); closeModal(); flash('已保存录取人数：前 ' + n + ' 名晋级'); } }, { label: '取消', onClick: closeModal }]);
  });
  on('liveQualPreview', function () {
    var heat = S.getHeats().filter(function (h) { return h.id === window.__live.heatId; })[0]; if (!heat) return;
    var m = S.getMeet(); var ev = null; m.events.forEach(function (e) { if (e.id === heat.eventId) ev = e; });
    var rd = D.roundsFor(ev, heat.subGroupId); // §6.77：按本子组赛次链预览
    if (!ev || !rd.length || heat.roundIndex >= rd.length - 1) { modal('录取预览', '<div class="banner warn">该项目已是决赛，无后续赛次。</div>', [{ label: '知道了' }]); return; }
    var sameHeats = S.getHeats().filter(function (h) { return h.eventId === heat.eventId && h.subGroupId === heat.subGroupId && h.roundIndex === heat.roundIndex; });
    var heatIds = sameHeats.map(function (h) { return h.id; });
    var excl = {}; S.getHeats().forEach(function (h) { (h.entries || []).forEach(function (en) { if (en.status === '弃权' || en.status === '取消') { excl[h.id] = excl[h.id] || {}; excl[h.id][en.athleteId] = true; } }); });
    var sc = S.getScores().filter(function (s) { return heatIds.indexOf(s.heatId) >= 0 && s.value !== '' && s.value != null && !(excl[s.heatId] && excl[s.heatId][s.athleteId]); });
    var lower = !!(ev && (ev.unit === 's' || ev.unit === 'time'));
    sc.sort(function (a, b) { var na = D.valueToNumber(a.value, ev.unit), nb = D.valueToNumber(b.value, ev.unit); if (na == null) return 1; if (nb == null) return -1; return lower ? na - nb : nb - na; });
    var rdef = rd[heat.roundIndex] || {};
    var n = (rdef.qualifierBySubGroup && rdef.qualifierBySubGroup[heat.subGroupId]) || rdef.qualifierCount || sc.length;
    var picked = sc.slice(0, n);
    var athMap = {}; S.getAthletes().forEach(function (a) { athMap[a.id] = a; });
    var teamMap = {}; S.getTeams().forEach(function (t) { teamMap[t.id] = t; });
    var body = '<p class="muted small">按当前已录成绩，以下运动员晋级「' + esc((rd[heat.roundIndex + 1] || {}).kind || '决赛') + '」（前 ' + n + ' 名，共 ' + picked.length + ' 人）：</p>';
    if (picked.length) {
      body += '<div class="table-wrap"><table class="imp-preview"><thead><tr><th>名次</th><th>号码</th><th>姓名</th><th>单位</th><th>成绩</th></tr></thead><tbody>'
        + picked.map(function (s, i) { var a = athMap[s.athleteId], tm2 = a && teamMap[a.teamId]; return '<tr><td>' + (i + 1) + '</td><td>' + (a ? esc(a.number) : '') + '</td><td>' + (a ? esc(a.name) : '?') + '</td><td' + (tm2 ? ' title="' + esc(tm2.name) + '"' : '') + '>' + (tm2 ? esc(D.teamShort(tm2)) : '') + '</td><td>' + esc(s.value) + '</td></tr>'; }).join('') + '</tbody></table></div>';
    } else body += '<div class="banner warn">该轮尚无足够已录成绩，无法预览晋级名单。</div>';
    var acts = [];
    if (picked.length) acts.push({ label: '确认晋级', cls: 'primary', onClick: function () { doAdvance(heat.id); } });
    acts.push({ label: '关闭', onClick: closeModal });
    modal('录取预览', body, acts);
  });
  on('liveAddAthlete', function () {
    var heat = S.getHeats().filter(function (h) { return h.id === window.__live.heatId; })[0]; if (!heat) return;
    var isRelay = heat.relayEntries && heat.relayEntries.length;
    var candidates;
    if (isRelay) {
      var inHeat = {}; heat.relayEntries.forEach(function (rt) { inHeat[rt.teamId] = true; });
      var teamIds = [];
      var evAdd = S.getMeet().events.filter(function (e) { return e.id === heat.eventId; })[0];
      // §6.82 团建：热量 subGroupId 是大组 id，须展开该大组全部子组取代表队；接力仍按单一子组。
      if (evAdd && D.isTeamBuild(evAdd)) {
        teamIds = (D.teamBuildTeamIds(S.getMeet(), S.getAthletes(), heat.subGroupId) || []).filter(function (tid) { return !inHeat[tid]; });
      } else {
        S.getAthletes().forEach(function (a) { if (a.subGroupId === heat.subGroupId && a.teamId && teamIds.indexOf(a.teamId) < 0 && !inHeat[a.teamId]) teamIds.push(a.teamId); });
      }
      var teamMap = {}; S.getTeams().forEach(function (t) { teamMap[t.id] = t; });
      candidates = teamIds.map(function (tid) { return { id: tid, label: (teamMap[tid] ? teamMap[tid].name : tid) }; });
    } else {
      var inHeat2 = {}; heat.entries.forEach(function (en) { inHeat2[en.athleteId] = true; });
      candidates = S.getAthletes().filter(function (a) { return a.subGroupId === heat.subGroupId && a.registeredEventIds.indexOf(heat.eventId) >= 0 && !inHeat2[a.id]; })
        .map(function (a) { return { id: a.id, label: a.number + ' ' + a.name }; });
    }
    if (!candidates.length) { modal('添加运动员', '<div class="banner warn">该子组中已无可添加的人（均已在本组或未报此项目）。</div>', [{ label: '知道了' }]); return; }
    var opts = candidates.map(function (c) { return '<option value="' + c.id + '">' + esc(c.label) + '</option>'; }).join('');
    var body = '<p class="muted small">' + (isRelay ? '选择要加入本组接力赛的代表队：' : '选择要加入本组的运动员（限本子组且已报本项目）：') + '</p><select id="addAth">' + opts + '</select>';
    modal('添加运动员', body, [{ label: '添加', cls: 'primary', onClick: function (mm) {
      var id = mm.querySelector('#addAth').value; var heats = S.getHeats(); var h = heats.filter(function (x) { return x.id === heat.id; })[0];
      var maxLane = 0; (h.entries || []).concat(h.relayEntries || []).forEach(function (e) { if (e.lane > maxLane) maxLane = e.lane; });
      if (isRelay) { h.relayEntries.push({ id: D.uid('rt'), teamId: id, runners: [], lane: maxLane + 1 }); }
      else { h.entries.push({ athleteId: id, lane: maxLane + 1 }); }
      S.setHeats(heats); closeModal(); renderLiveEntry(); flash('已添加到本组');
    } }, { label: '取消', onClick: closeModal }]);
  });
  function doAdvance(heatId) {
    collectAndSave(heatId);
    applyRecordClosure(); // §6.116：确认晋级前先把破纪录闭环落库
    // §6.115：已排定下一赛次时按当前成绩整体重排（旧逻辑只会 append 旧名单）
    var rr = refreshNextRoundAfterEdit(heatId);
    if (rr.changed) {
      flash('已按最新成绩重排下一赛次分组（' + rr.count + ' 组）');
      closeModal(); renderLiveSidebar(); renderLiveEntry(); return;
    }
    var res = D.qualifyNextRound(S.getMeet(), S.getAthletes(), S.getHeats(), S.getScores());
    var newHeats = [], removeIds = {};
    res.forEach(function (r) { newHeats = newHeats.concat(r.newHeats || []); (r.removeIds || []).forEach(function (id) { removeIds[id] = true; }); });
    if (!newHeats.length) { modal('无法晋级', '<div class="banner warn">未找到可晋级的赛次（可能已是决赛，或该组尚未录入成绩）。</div>', [{ label: '知道了' }]); return; }
    var all = S.getHeats().filter(function (h) { return !removeIds[h.id]; }).concat(newHeats);
    S.setHeats(all);
    flash('已生成下一赛次分组（' + newHeats.length + ' 组），请在左侧选择继续录分');
    closeModal();
    renderLiveSidebar(); renderLiveEntry();
  }
  // §6.115：预赛成绩改动后，同步重排已生成的下一赛次（决赛）名单与道次。
  // 旧晋级引擎在「下一赛次已排好」时只把新晋级者 append 进旧名单，改成绩不会换人；
  // 这里只把当前轮的分组喂给引擎、强制走「无 existingNext」分支，再整体替换下一赛次分组，
  // 于是名单与道次都按最新成绩重算，同时保留原决赛的比赛单元与顺序号。
  // 返回 { changed, reason, count, promoted }；reason: final/not-arranged/locked/no-scores。
  function refreshNextRoundAfterEdit(heatId) {
    var heats = S.getHeats();
    var heat = heats.filter(function (h) { return h.id === heatId; })[0];
    if (!heat) return { changed: false, reason: 'no-heat' };
    var m = S.getMeet();
    var ev = null; (m.events || []).forEach(function (e) { if (e.id === heat.eventId) ev = e; });
    if (!ev) return { changed: false, reason: 'no-event' };
    var rounds = D.roundsFor(ev, heat.subGroupId);
    var ri = heat.roundIndex || 0, nextIdx = ri + 1;
    if (nextIdx >= rounds.length) return { changed: false, reason: 'final' };
    function sameRound(h, idx) { return h.eventId === heat.eventId && h.subGroupId === heat.subGroupId && (h.roundIndex || 0) === idx; }
    var nextHeats = heats.filter(function (h) { return sameRound(h, nextIdx); });
    if (!nextHeats.length) return { changed: false, reason: 'not-arranged' };
    var nextIds = {}; nextHeats.forEach(function (h) { nextIds[h.id] = true; });
    var scores = S.getScores() || [];
    // 决赛一旦已录成绩或已确认，就不再自动改动，避免覆盖现场已录数据；此时需人工处理。
    var locked = nextHeats.some(function (h) { return h.status === 'confirmed'; })
      || scores.some(function (s) { return nextIds[s.heatId] && s.value !== '' && s.value != null; });
    if (locked) return { changed: false, reason: 'locked' };
    // 附一个空的下一赛次外壳，迫使引擎走与「首次晋级（日程已排决赛空壳）」相同的分支：
    // 这样每组道次都按组内名次映射，超过 8 人拆组时也不会从 9 道起排，前后口径一致。
    var shell = {
      id: D.uid('ht'), eventId: heat.eventId, subGroupId: heat.subGroupId,
      roundIndex: nextIdx, roundKind: rounds[nextIdx].kind,
      timeUnitId: nextHeats[0].timeUnitId, order: nextHeats[0].order,
      entries: [], relayEntries: [], status: 'pending'
    };
    var scoped = heats.filter(function (h) { return sameRound(h, ri); }).concat([shell]);
    var res = D.qualifyNextRound(m, S.getAthletes(), scoped, scores);
    var fresh = [];
    res.forEach(function (r) {
      if (r.eventId === heat.eventId && r.subGroupId === heat.subGroupId) fresh = fresh.concat(r.newHeats || []);
    });
    if (!fresh.length) return { changed: false, reason: 'no-scores' };
    var keep = nextHeats[0];
    fresh.forEach(function (h) { h.timeUnitId = keep.timeUnitId; h.order = keep.order; h.status = 'pending'; });
    S.setHeats(heats.filter(function (h) { return !nextIds[h.id]; }).concat(fresh));
    // 选择指针若指向被替换的旧决赛分组，纠正到当前编辑的预赛组，避免界面空白
    if (window.__selHeat && nextIds[window.__selHeat]) window.__selHeat = heat.id;
    if (window.__live && nextIds[window.__live.heatId]) window.__live.heatId = heat.id;
    return { changed: true, count: fresh.length, promoted: res[0] ? res[0].promoted : 0 };
  }

  on('openImport', function () {
    pendingImport = null;
    var m = modal('导入电计成绩',
      '<p class="muted small">粘贴电计系统导出的成绩文本，或选择 .csv/.txt 文件。' + (window.__selHeat ? '将导入到当前选中的分组。' : '将按「项目」列匹配各项目决赛分组。') + '</p>'
      + '<textarea id="impText" rows="8" style="width:100%;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--panel-2);color:var(--text)" placeholder="号码,成绩\n1001,12.34\n1002,12.50"></textarea>'
      + '<div class="mt"><input type="file" id="impFile" accept=".csv,.txt"></div>',
      [{ label: '解析预览', cls: 'primary', onClick: parseImport }, { label: '取消', onClick: closeModal }]
    );
    var fileInput = m.querySelector('#impFile');
    if (fileInput) fileInput.onchange = function () {
      var f = fileInput.files && fileInput.files[0]; if (!f) return;
      var rd = new FileReader();
      rd.onload = function () { var ta = m.querySelector('#impText'); if (ta) ta.value = rd.result; };
      rd.onerror = function () { flash('文件读取失败'); };
      rd.readAsText(f);
    };
  });
  function parseImport(m) {
    var ta = m.querySelector('#impText');
    var text = ta ? ta.value : '';
    var res = D.importElectronicResults(S.getMeet(), S.getAthletes(), S.getHeats(), S.getScores(), { text: text, selectedHeatId: window.__selHeat || null });
    pendingImport = res;
    var okRows = res.rows.filter(function (r) { return r.ok; });
    var badRows = res.rows.filter(function (r) { return !r.ok; });
    var body = '<p class="muted small">解析结果：成功 <b>' + okRows.length + '</b> 条，无法匹配 <b>' + badRows.length + '</b> 条。</p>';
    if (okRows.length) {
      body += '<div class="table-wrap"><table class="imp-preview"><thead><tr><th>项目·赛次</th><th>号码</th><th>姓名</th><th>成绩</th></tr></thead><tbody>'
        + okRows.map(function (r) { return '<tr><td>' + esc(r.heatLabel) + '</td><td>' + esc(r.number) + '</td><td>' + esc(r.athleteName) + '</td><td>' + esc(r.value) + '</td></tr>'; }).join('') + '</tbody></table></div>';
    }
    if (badRows.length) {
      body += '<h4 class="mt">未匹配明细</h4><div class="table-wrap"><table class="imp-preview"><thead><tr><th>原行</th><th>原因</th></tr></thead><tbody>'
        + badRows.map(function (r) { return '<tr class="row-out"><td>' + esc(r.raw) + '</td><td>' + esc(r.reason) + '</td></tr>'; }).join('') + '</tbody></table></div>';
    }
    if (!res.rows.length) body += '<div class="banner warn">未解析到任何数据行，请检查格式。</div>';
    var bodyEl = m.querySelector('.modal-body'); if (bodyEl) bodyEl.innerHTML = body;
    var actEl = m.querySelector('.modal-actions'); if (actEl) actEl.innerHTML = '';
    if (okRows.length) {
      var btn = h('<button class="primary" data-action="confirmImport">确认导入 ' + okRows.length + ' 条</button>');
      btn.onclick = function () { confirmImport(); };
      if (actEl) actEl.appendChild(btn);
    }
    var cancel = h('<button>取消</button>'); cancel.onclick = closeModal; if (actEl) actEl.appendChild(cancel);
  }
  function confirmImport() {
    if (!pendingImport || !pendingImport.assignments.length) { closeModal(); return; }
    var scores = S.getScores().filter(function (s) {
      return pendingImport.assignments.every(function (a) { return !(a.heatId === s.heatId && a.athleteId === s.athleteId); });
    });
    pendingImport.assignments.forEach(function (a) {
      var heat = S.getHeats().filter(function (hh) { return hh.id === a.heatId; })[0];
      if (!heat) return;
      scores.push({ id: D.uid('sc'), athleteId: a.athleteId, eventId: heat.eventId, subGroupId: heat.subGroupId, roundKind: heat.roundKind, heatId: a.heatId, value: a.value, rank: null, isRecord: false });
    });
    S.setScores(scores);
    applyRecordClosure(); // §6.116：电计导入后同步破纪录闭环
    var touched = {}; pendingImport.assignments.forEach(function (a) { touched[a.heatId] = true; });
    Object.keys(touched).forEach(function (hid) { refreshNextRoundAfterEdit(hid); }); // §6.115
    var n = pendingImport.assignments.length;
    pendingImport = null;
    closeModal();
    flash('已导入 ' + n + ' 条电计成绩'); if (current === 'scoring') renderLiveEntry();
  }
  /* ============================ §6.84 图片识别成绩工作台 ============================
   * 纯本地 file:// 页面没有手写 OCR 能力，故做成「双通道」：
   *   A 默认（零联网）：图片只在本地以 dataURL 显示 → 复制识别提示词 → 把任意 AI 给出的
   *     「号码,成绩」贴回来 → 按号码匹配姓名/道次 → 可疑值高亮 → 人工确认才写库。
   *   B 可选（全自动）：导出中心配置视觉模型 API 后，本工作台才出现「自动识别」按钮；
   *     点击时把图片 base64 发到用户自己填的地址，返回文本回填同一预览链路。
   * 隐私边界：A 通道全程不发起任何网络请求；apiKey 只存本机 localStorage、不进 JSON 备份。
   * 两条通道共用同一份预览与确认写入逻辑，识别结果绝不静默落库。
   * ============================================================================= */
  var OCR_PROMPT = '你在帮运动会录入一张手写成绩检录单。请仔细看图片：\n'
    + '1. 表头（如「高一女子组100米 预赛 共4组 第1组」）只用于确认项目与组别，不要输出。\n'
    + '2. 「号码」行是印刷体号码，必须原样保留前导 0（044 不要写成 44）；「成绩」行是手写数字，逐道次读取并保留其小数位数（如 13.54、12.5）。姓名/单位行只用于核对，不要输出。\n'
    + '3. 只输出纯文本，每行一条，格式严格为「号码,成绩」，不要表头、编号、解释、Markdown 代码块或多余空行。\n'
    + '4. 笔画模糊的数字按最可能的值输出；若某格完全无法辨认，成绩写 ? 并在该行末尾加 #存疑。';

  var ocrState = { dataUrl: '', res: null };

  function ocrCfg() { return S.getOcr(); }
  function ocrEnabled() { var c = ocrCfg(); return !!(c.enabled && c.endpoint && c.model && c.apiKey); }

  // 唯一联网点：构造 OpenAI 兼容 vision 请求体（纯函数，便于断言请求内容与隐私边界）
  function ocrVisionBody(model, dataUrl) {
    return {
      model: model, temperature: 0, max_tokens: 1200,
      messages: [{ role: 'user', content: [
        { type: 'text', text: OCR_PROMPT },
        { type: 'image_url', image_url: { url: dataUrl } }
      ] }]
    };
  }
  // 从视觉接口返回 JSON 中提取文本，并剥掉模型常带的 ``` 围栏（纯函数）
  function ocrVisionText(json) {
    var t = '';
    try {
      var c = json && json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
      if (typeof c === 'string') t = c;
      else if (c && c.length) { for (var i = 0; i < c.length; i++) { if (c[i] && c[i].type === 'text') t += c[i].text; } }
    } catch (e) { t = ''; }
    return String(t).replace(/^\s*```[a-zA-Z]*\s*/, '').replace(/\s*```\s*$/, '').trim();
  }
  function ocrCallVision(cfg, dataUrl, done, fail) {
    var ctl = null, timer = null;
    try { ctl = new AbortController(); timer = setTimeout(function () { ctl.abort(); }, 30000); } catch (e) {}
    var opt = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + cfg.apiKey },
      body: JSON.stringify(ocrVisionBody(cfg.model, dataUrl))
    };
    if (ctl) opt.signal = ctl.signal;
    window.fetch(cfg.endpoint, opt).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) {
      if (timer) clearTimeout(timer);
      var t = ocrVisionText(j);
      if (!t) throw new Error('接口未返回识别文本');
      done(t);
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      fail(err && err.message ? err.message : '识别失败');
    });
  }

  // 可疑值检查（纯函数）：小数位数不齐、成绩越界、重复号码、无法解析、存疑标记
  function ocrSanity(rows, ev) {
    var flags = {}, notices = [], seen = {}, decs = {}, ok = rows.filter(function (r) { return r.ok; });
    ok.forEach(function (r, i) {
      var v = String(r.value || '').trim(), f = [];
      var m = v.match(/^\d+(?:[:.]\d+)?$/);
      if (!m) f.push('成绩格式可疑');
      else {
        var dot = v.indexOf('.');
        var dec = dot >= 0 ? v.length - dot - 1 : 0;
        decs[dec] = (decs[dec] || 0) + 1;
        var n = D.valueToNumber(v, ev ? ev.unit : 's');
        if (n != null) {
          var unit = ev ? String(ev.unit || '') : '';
          var lo = (unit === 'm' || unit === '米' || unit === 'cm') ? 0.1 : 1;
          var hi = (unit === 'm' || unit === '米' || unit === 'cm') ? 200 : 300;
          if (n < lo || n > hi) f.push('成绩超出常见范围');
        }
      }
      if (v.indexOf('?') >= 0 || /存疑/.test(v)) f.push('识别存疑');
      var key = String(r.number || '').trim();
      if (seen[key]) f.push('号码重复'); else seen[key] = true;
      if (f.length) flags[i] = f;
    });
    var dk = Object.keys(decs);
    if (dk.length > 1) notices.push('同一组成绩小数位不一致（' + dk.map(function (k) { return k + '位×' + decs[k]; }).join('、') + '），请核对是否手写漏位');
    return { flags: flags, notices: notices };
  }

  // 前导零兜底：检录单打印 3 位补零号码，系统里可能登记成不带零，自动补成可匹配的行
  function ocrLooseFix(res, athletes, heats, selectedHeatId) {
    var heat = null;
    (heats || []).forEach(function (h) { if (h.id === selectedHeatId) heat = h; });
    if (!heat || !heat.id) return { fixed: 0, assignments: res.assignments.slice() };
    var inHeat = {};
    (heat.entries || []).forEach(function (en) { inHeat[en.athleteId] = en.lane || 0; });
    var byLoose = {};
    (athletes || []).forEach(function (a) {
      if (a.number == null) return;
      var raw = String(a.number).trim();
      var loose = /^\d+$/.test(raw) ? String(parseInt(raw, 10)) : raw;
      if (!byLoose[loose]) byLoose[loose] = a;
    });
    var fixed = 0;
    // 按检录单原始行顺序重建 assignments：去零补匹配的成绩插回它原本的道次位置，
    // 而不是追加到末尾（写入顺序与预览表、纸质检录单一致）。
    var orig = res.assignments.slice(), origIdx = 0, ordered = [];
    res.rows.forEach(function (r) {
      if (r.ok) { if (orig[origIdx]) ordered.push(orig[origIdx]); origIdx++; return; }
      var raw = String(r.number || '').trim();
      if (!/^0+\d+$/.test(raw)) return;
      var a = byLoose[String(parseInt(raw, 10))];
      if (!a || inHeat[a.id] == null) return;
      var v = String(r.value || '').trim();
      if (!v || v.indexOf('?') >= 0) return;
      r.ok = true; r.looseFixed = true; r.reason = '';
      r.athleteId = a.id; r.athleteName = a.name; r.heatId = heat.id;
      r.heatLabel = r.heatLabel || (heat.roundKind || '');
      ordered.push({ heatId: heat.id, athleteId: a.id, value: v });
      fixed++;
    });
    return { fixed: fixed, assignments: ordered };
  }

  function ocrLaneOf(heats, heatId, athleteId) {
    var heat = null; (heats || []).forEach(function (h) { if (h.id === heatId) heat = h; });
    if (!heat) return '';
    var lane = '';
    (heat.entries || []).forEach(function (en) { if (en.athleteId === athleteId) lane = en.lane || ''; });
    return lane;
  }

  function ocrHeatTitle(heats, meet, heatId) {
    var heat = null; (heats || []).forEach(function (h) { if (h.id === heatId) heat = h; });
    if (!heat) return '未选中分组';
    var ev = null; (meet.events || []).forEach(function (e) { if (e.id === heat.eventId) ev = e; });
    var sg = D.allSubGroups(meet).filter(function (s) { return s.id === heat.subGroupId; })[0];
    return (sg ? sg.name : D.unitNameOf(meet, heat.subGroupId)) + ' ' + (ev ? ev.name : '') + ' · ' + heat.roundKind;
  }

  /* ---------- 工作台弹窗 ---------- */
  function openOcrImport() {
    ocrState.dataUrl = ''; ocrState.res = null;
    var cfg = ocrCfg();
    var autoBtn = ocrEnabled()
      ? '<button type="button" class="primary sm" id="ocrAuto">自动识别（调用已配置的模型）</button>'
      : '<span class="muted small">未启用自动识别：可在「导出中心 → 图片识别设置」里配置视觉模型后开启；本页默认完全不联网。</span>';
    var body = '<div class="banner">把纸质检录单拍照/截图后贴到下面，图片<b>只在本机显示</b>，不会自动上传。'
      + '识别结果须经下方「解析预览」逐条核对、点「确认导入」才会写入成绩。</div>'
      + '<div class="ocr-wrap">'
      + '<div class="ocr-left"><div class="ocr-drop" id="ocrDrop">'
      + '<div id="ocrImgBox" class="ocr-imgbox"><span class="muted">点击选择图片，或直接按 ⌘V / Ctrl+V 粘贴截图</span></div>'
      + '<input type="file" id="ocrFile" accept="image/*" class="hidden-file"></div>'
      + '<div class="row mt"><button type="button" class="soft sm" id="ocrPick">选择图片</button>'
      + '<button type="button" class="ghost sm" id="ocrCopyPrompt">复制识别提示词</button></div>'
      + '<div class="row mt">' + autoBtn + '</div>'
      + '<textarea id="ocrPromptBox" class="ocr-prompt" readonly rows="5">' + esc(OCR_PROMPT) + '</textarea>'
      + '<p class="muted xsmall mt">把图片和这段提示词一起发给任意 AI，它会回一段「号码,成绩」文本；贴到右边即可。</p></div>'
      + '<div class="ocr-right"><label class="fld"><span>识别结果（每行「号码,成绩」）</span>'
      + '<textarea id="ocrText" rows="12" placeholder="（灰色文字只是格式示例，不是已输入内容）\n请把识别结果粘贴到这里，每行「号码,成绩」：\n305,13.54\n044,15.20\n277,17.10"></textarea></label>'
      + '<div class="row mt"><span class="muted small" id="ocrHeatLabel"></span></div>'
      + '<div id="ocrPreview" class="mt"></div></div></div>';
    var m = modal('图片识别成绩', body, [
      { label: '解析预览', cls: 'primary', onClick: ocrParse },
      { label: '关闭', onClick: closeModal }
    ]);
    var $ = function (id) { return m.querySelector('#' + id); };
    $('ocrHeatLabel').textContent = '当前分组：' + ocrHeatTitle(S.getHeats(), S.getMeet() || {}, window.__selHeat || '');
    function loadFile(f) {
      if (!f || !/^image\//.test(f.type)) return;
      var rd = new FileReader();
      rd.onload = function () {
        ocrState.dataUrl = String(rd.result);
        $('ocrImgBox').innerHTML = '<img src="' + ocrState.dataUrl + '" alt="检录单照片">';
      };
      rd.readAsDataURL(f);
    }
    $('ocrPick').onclick = function () { $('ocrFile').click(); };
    $('ocrFile').onchange = function () { loadFile(this.files && this.files[0]); };
    $('ocrDrop').onclick = function (e) { if (e.target.id === 'ocrDrop' || e.target.id === 'ocrImgBox') $('ocrFile').click(); };
    $('ocrDrop').ondragover = function (e) { e.preventDefault(); };
    $('ocrDrop').ondrop = function (e) { e.preventDefault(); if (e.dataTransfer && e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]); };
    m.addEventListener('paste', function (e) {
      var items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image/') === 0) { loadFile(items[i].getAsFile()); e.preventDefault(); return; }
      }
    });
    $('ocrCopyPrompt').onclick = function () {
      var ta = $('ocrPromptBox');
      function fallback() { ta.select(); try { document.execCommand('copy'); } catch (e2) {} }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(OCR_PROMPT).then(function () { flash('识别提示词已复制'); }, fallback);
      } else { fallback(); flash('识别提示词已复制'); }
    };
    if ($('ocrAuto')) $('ocrAuto').onclick = function () {
      if (!ocrState.dataUrl) { modal('无法识别', '<div class="banner warn">请先选择或粘贴一张检录单照片。</div>', [{ label: '知道了' }]); return; }
      var btn = $('ocrAuto'); btn.disabled = true; btn.textContent = '识别中…';
      ocrCallVision(cfg, ocrState.dataUrl, function (text) {
        $('ocrText').value = text;
        btn.disabled = false; btn.textContent = '自动识别（调用已配置的模型）';
        ocrParse(m);
      }, function (msg) {
        btn.disabled = false; btn.textContent = '自动识别（调用已配置的模型）';
        $('ocrPreview').innerHTML = '<div class="banner bad">识别失败：' + esc(msg) + '。可改用左侧「复制识别提示词」的人工通道。</div>';
      });
    };
  }
  on('openOcrImport', openOcrImport);

  function ocrParse(m) {
    var ta = m.querySelector('#ocrText');
    var text = ta ? ta.value : '';
    var meet = S.getMeet() || {}, heats = S.getHeats(), athletes = S.getAthletes();
    var res = D.importElectronicResults(meet, athletes, heats, S.getScores(), { text: text, selectedHeatId: window.__selHeat || null });
    var lf = ocrLooseFix(res, athletes, heats, window.__selHeat || null);
    var heat = null; heats.forEach(function (h) { if (h.id === (window.__selHeat || '')) heat = h; });
    var ev = null; if (heat) (meet.events || []).forEach(function (e) { if (e.id === heat.eventId) ev = e; });
    var san = ocrSanity(res.rows, ev);
    ocrState.res = { res: res, assignments: lf.assignments, fixed: lf.fixed };
    var okRows = res.rows.filter(function (r) { return r.ok; });
    var badRows = res.rows.filter(function (r) { return !r.ok; });
    var html = '<p class="muted small">解析结果：可导入 <b>' + okRows.length + '</b> 条，无法匹配 <b>' + badRows.length + '</b> 条'
      + (lf.fixed ? '（其中 ' + lf.fixed + ' 条按「号码去前导零」自动补匹配）' : '') + '。</p>';
    san.notices.forEach(function (n) { html += '<div class="banner warn">' + esc(n) + '</div>'; });
    if (okRows.length) {
      html += '<div class="table-wrap"><table class="imp-preview ocr-preview"><thead><tr><th>道次</th><th>号码</th><th>姓名</th><th>成绩</th><th>核对</th></tr></thead><tbody>';
      var oi = -1;
      res.rows.forEach(function (r) {
        if (!r.ok) return; oi++;
        var f = san.flags[oi] || [];
        if (r.looseFixed) f = f.concat(['已去零匹配，请确认号码']);
        html += '<tr' + (f.length ? ' class="ocr-warn"' : '') + '><td>' + esc(String(ocrLaneOf(heats, r.heatId, r.athleteId))) + '</td>'
          + '<td>' + esc(r.number) + '</td><td>' + esc(r.athleteName || '') + '</td><td>' + esc(r.value) + '</td>'
          + '<td>' + (f.length ? esc(f.join('；')) : '<span class="muted">正常</span>') + '</td></tr>';
      });
      html += '</tbody></table></div>';
      var oldCount = 0;
      var scores = S.getScores();
      lf.assignments.forEach(function (a) {
        scores.forEach(function (s) { if (s.heatId === a.heatId && s.athleteId === a.athleteId && String(s.value) !== '') oldCount++; });
      });
      if (oldCount) html += '<div class="banner warn">其中 <b>' + oldCount + '</b> 条已有成绩，确认导入后会被本次识别结果覆盖。</div>';
    }
    if (badRows.length) {
      html += '<h4 class="mt">未匹配明细</h4><div class="table-wrap"><table class="imp-preview"><thead><tr><th>原行</th><th>原因</th></tr></thead><tbody>'
        + badRows.map(function (r) { return '<tr class="row-out"><td>' + esc(r.raw) + '</td><td>' + esc(r.reason) + '</td></tr>'; }).join('') + '</tbody></table></div>';
    }
    if (!res.rows.length) html += '<div class="banner warn">未解析到任何数据行：上方文本框里还没有真实内容（灰色示例文字不算），请先把识别结果粘贴进去，每行「号码,成绩」。</div>';
    // 只替换预览容器：不重建弹窗，避免 textarea 里用户粘贴的识别结果 / 已选图片丢失
    var pv = m.querySelector('#ocrPreview'); if (pv) pv.innerHTML = html;
    var actEl = m.querySelector('.modal-actions'); if (actEl) actEl.innerHTML = '';
    if (lf.assignments.length) {
      var btn = h('<button class="primary">确认导入 ' + lf.assignments.length + ' 条</button>');
      btn.onclick = function () { ocrConfirm(m); };
      actEl.appendChild(btn);
    }
    var cancel = h('<button>取消</button>'); cancel.onclick = closeModal; actEl.appendChild(cancel);
  }

  function ocrConfirm(m) {
    if (!ocrState.res || !ocrState.res.assignments.length) { closeModal(); return; }
    var as = ocrState.res.assignments;
    var scores = S.getScores().filter(function (s) {
      return as.every(function (a) { return !(a.heatId === s.heatId && a.athleteId === s.athleteId); });
    });
    as.forEach(function (a) {
      var heat = S.getHeats().filter(function (hh) { return hh.id === a.heatId; })[0];
      if (!heat) return;
      scores.push({ id: D.uid('sc'), athleteId: a.athleteId, eventId: heat.eventId, subGroupId: heat.subGroupId, roundKind: heat.roundKind, heatId: a.heatId, value: a.value, rank: null, isRecord: false });
    });
    S.setScores(scores);
    applyRecordClosure(); // §6.116：图片识别导入后同步破纪录闭环
    var touchedOcr = {}; as.forEach(function (a) { touchedOcr[a.heatId] = true; });
    Object.keys(touchedOcr).forEach(function (hid) { refreshNextRoundAfterEdit(hid); }); // §6.115
    var n = as.length; ocrState.res = null;
    closeModal();
    flash('已通过图片识别导入 ' + n + ' 条成绩');
    if (current === 'scoring') renderLiveEntry();
  }

  // 导出中心：图片识别设置（默认关闭；密钥不进备份）
  on('saveOcrCfg', function (e, el) {
    var root = el.closest('.card') || document;
    var g = function (id) { var x = root.querySelector('#' + id); return x ? x.value : ''; };
    S.setOcr({ enabled: g('ocrEnabled') === '1', endpoint: g('ocrEndpoint').trim(), model: g('ocrModel').trim(), apiKey: g('ocrKey').trim() });
    flash('图片识别设置已保存到本机');
    renderExport();
  });
  on('selHeat', function (e, el) { window.__selHeat = el.dataset.id; renderHeatSelector(); renderHeatEditor(true); });
  on('prevHeat', function () {
    var list = liveHeatNavList(); if (!list.length) return;
    var i = list.indexOf(window.__selHeat); if (i < 0) i = 0; i = (i - 1 + list.length) % list.length;
    window.__selHeat = list[i]; renderHeatSelector(); renderHeatEditor(true);
  });
  on('nextHeat', function () {
    var list = liveHeatNavList(); if (!list.length) return;
    var i = list.indexOf(window.__selHeat); if (i < 0) i = -1; i = (i + 1) % list.length;
    window.__selHeat = list[i]; renderHeatSelector(); renderHeatEditor(true);
  });
  on('saveScores', function (e, el) {
    collectAndSave(el.dataset.id);
    var rec = applyRecordClosure(); // §6.116
    refreshNextRoundAfterEdit(el.dataset.id); // §6.115
    flash(rec.count > 0 ? ('成绩已保存，' + rec.count + ' 项破纪录已同步加分') : '成绩已保存');
  });
  on('printResult', function (e, el) { var heat = S.getHeats().filter(function (h) { return h.id === el.dataset.id; })[0]; if (heat) { var md = buildHeatPrintModel(heat); openPrint(md.title, md, 'heatresult'); } });
  on('advance', function (e, el) {
    var heatId = el.dataset.id;
    collectAndSave(heatId); // 晋级前先自动保存当前组，杜绝「录了没存就晋级丢数据」
    var res = D.qualifyNextRound(S.getMeet(), S.getAthletes(), S.getHeats(), S.getScores());
    var newHeats = []; var removeIds = {};
    res.forEach(function (r) { newHeats = newHeats.concat(r.newHeats); (r.removeIds || []).forEach(function (id) { removeIds[id] = true; }); });
    if (newHeats.length === 0) { modal('无法晋级', '<div class="banner warn">未找到可晋级的赛次（可能已是决赛，或该组尚未录入成绩）。</div>', [{ label: '知道了' }]); return; }
    // 若下一赛次已预排在日程中，晋级引擎会返回 removeIds（旧的空壳分组），这里先剔除再并入新分组，避免重复
    var all = S.getHeats().filter(function (h) { return !removeIds[h.id]; }).concat(newHeats);
    S.setHeats(all);
    // 自动跳到第一个新生成分组
    window.__selHeat = newHeats[0].id;
    flash('已生成下一赛次分组（' + newHeats.length + ' 组），请继续录分'); renderHeatSelector(); renderHeatEditor(true);
  });
  on('saveTiming', function () { S.setTiming({ type: $('#timingType').value }); flash('已保存计时方式'); });

  // 临场状态（检录/弃权/取消/犯规）变更：写入对应 heat.entry.status，计分与排名自动排除弃权/取消
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t.dataset || !t.dataset.status || current !== 'scoring') return;
    var heats = S.getHeats(); var h = heats.filter(function (x) { return x.id === t.dataset.status; })[0]; if (!h) return;
    if (t.dataset.ath) { h.entries.forEach(function (en) { if (en.athleteId === t.dataset.ath) en.status = t.value; }); }
    else if (t.dataset.relayrt) { (h.relayEntries || []).forEach(function (rt) { if (rt.id === t.dataset.relayrt) rt.status = t.value; }); }
    S.setHeats(heats);
    var rec = applyRecordClosure(); // §6.116：备注改动即时重算破纪录（弃权/取消会撤销其加分）
    if (rec.count > 0) flash('🏆 检测到 ' + rec.count + ' 项破纪录，备注、纪录表与团体加分已同步');
    refreshNextRoundAfterEdit(t.dataset.status); // §6.115：弃权/取消也会改变晋级名单
    renderLiveEntry();
  });

  // 加分栏手动改写：写入对应 score.manualPoints（清空前回退为自动算分）
  document.addEventListener('change', function (e) {
    var t = e.target; if (!t.dataset || !t.dataset.ptscore || current !== 'scoring') return;
    var heatId = t.dataset.ptscore, athleteId = t.dataset.ptath || null, relayTeamId = t.dataset.ptrelayrt || null;
    var v = (t.value || '').trim();
    var scores = S.getScores().slice();
    var sc = scores.filter(function (s) { return s.heatId === heatId && (athleteId ? s.athleteId === athleteId : s.relayTeamId === relayTeamId); })[0];
    if (sc) {
      if (v === '') { delete sc.manualPoints; }
      else { var num = Number(v); sc.manualPoints = isFinite(num) ? num : 0; }
      S.setScores(scores);
    }
  });

  /* ============================ 实时积分 ============================ */
  function renderStandings() {
    var st = S0();
    if (!st.meet) { $('#page').innerHTML = '<div class="empty">请先完成初始设置。</div>'; return; }
    var ctx = resolveBoards(st), gname = boardGroupName(ctx.key);
    var html = '<h2 class="page-title">实时积分榜</h2><p class="page-sub">按已录入的决赛成绩实时计算（未比项目暂不计入）。点击大组按钮，整页只显示该大组的团体总分、名次人数与奖牌榜。</p>';
    html += '<div class="row mb"><button class="soft" data-action="printTeamScores">打印 / 导出当前大组（' + esc(gname || '全部') + '）</button>'
      + '<button class="ghost" data-action="printTeamScoresAll">打印 / 导出全部大组</button>'
      + '<span class="muted small">预览页可打印，或导出 Word / Excel</span></div>';
    html += boardScopeHint(gname);
    // §6.95：团体总分排序（与名次统计页共用同一全局状态）
    html += '<div class="row" style="align-items:center;flex-wrap:wrap;gap:8px;margin:10px 0">'
      + '<span class="small muted">团体总分排序：</span><span class="seg">'
      + '<button class="seg-btn' + (teamSortMode === 'points' ? ' on' : '') + '" data-action="setTeamSort" data-mode="points">按积分</button>'
      + '<button class="seg-btn' + (teamSortMode === 'team' ? ' on' : '') + '" data-action="setTeamSort" data-mode="team">按代表队顺序</button>'
      + '</span></div>';
    html += teamBoardsHtml(st, ctx);
    html += '<h3 class="section-h">奖牌榜（实时）· ' + esc(gname || '全部') + '</h3>';
    html += medalBoardsHtml(st, { key: ctx.key });
    $('#page').innerHTML = html;
  }
  function scoreboardHtml(list) {
    var html = '<div class="card"><table><thead><tr><th>排名</th><th>代表队</th><th>总分</th><th>其中破纪录加分</th></tr></thead><tbody>';
    list.forEach(function (t, i) { html += '<tr><td>' + (i + 1) + '</td><td><b>' + esc(t.teamName) + '</b></td><td><b>' + fmtPoints(t.points) + '</b></td><td>' + fmtPoints(t.recordBonus || 0) + '</td></tr>'; });
    if (list.length === 0) html += '<tr><td colspan="4" class="center muted">暂无成绩</td></tr>';
    html += '</tbody></table></div>'; return html;
  }

  // 一次解析出「全部榜单 + 当前选中 key」，整页各区块共用同一个 ctx，避免多处各自改写状态
  function resolveBoards(state) {
    var boards = D.computeTeamScores(state);
    if (!boards.length) { standingsBoardKey = null; return { boards: [], key: null }; }
    var key = standingsBoardKey;
    if (!key || !boards.some(function (b) { return b.category === key; })) key = boards[0].category;
    standingsBoardKey = key; saveBoardKey(key);
    return { boards: boards, key: key };
  }
  // 榜单类别名形如「高一·团体总分」/「高一·男子」→ 取出大组名「高一」
  function boardGroupName(key) { return String(key || '').split('·')[0]; }
  // 当前选中大组包含哪些子组 id；自定义类别匹配不到时回退为全部子组
  function currentSubGroupIds(meet, key) {
    var gname = boardGroupName(key), ids = {}, all = {};
    ((meet && meet.groups) || []).forEach(function (g) {
      (g.children || []).forEach(function (sg) { all[sg.id] = true; if (g.name === gname) ids[sg.id] = true; });
    });
    return Object.keys(ids).length ? ids : all;
  }
  function pickBoard(boards, key) {
    return boards.filter(function (b) { return b.category === key; })[0] || boards[0] || null;
  }
  // 分类别团体总分榜（合并或男女分计）
  // 多张榜时改为「每个大组/类别一个按钮」并排，点击切换只显示当前榜；只有一张榜则直接展示。
  function teamBoardsHtml(state, ctx) {
    ctx = ctx || resolveBoards(state);
    var boards = ctx.boards, key = ctx.key, tabs = '';
    if (!boards.length) return '<div class="muted small">暂无团体总分榜（请先在初始设置配置组别与团体计分类别）</div>';
    if (boards.length > 1) {
      tabs = '<div class="board-tabs">';
      boards.forEach(function (b) {
        var k = b.category;
        tabs += '<button class="board-tab' + (k === key ? ' active' : '') + '" data-action="selBoard" data-key="' + esc(k) + '">' + esc(cleanBoardLabel(k)) + '</button>';
      });
      tabs += '</div>';
    }
    return tabs + singleTeamBoard(pickBoard(boards, key));
  }
  // 打印/导出用：onlyKey 非空时只出该大组，否则列出全部（不出现切换按钮）
  function teamBoardsAllHtml(state, onlyKey) {
    var boards = D.computeTeamScores(state);
    if (onlyKey) boards = boards.filter(function (b) { return b.category === onlyKey; });
    if (!boards.length) return '<div class="muted small">暂无团体总分榜</div>';
    return boards.map(singleTeamBoard).join('');
  }
  // 按钮文案：默认类别形如「高一·团体总分」→「高一团体总分」；分性别「·男子」→「（男）」
  function cleanBoardLabel(name) {
    return name.replace('·团体总分', '团体总分').replace('·男子', '（男）').replace('·女子', '（女）');
  }
  // 当前大组提示条：让「切换到哪个组」在页面上始终可见，不再靠猜
  function boardScopeHint(gname) {
    if (!gname) return '';
    return '<div class="board-scope">当前查看：<b>' + esc(gname) + '</b><span class="muted small">（仅显示本大组代表队，其它大组不再混入；打印 / Word / Excel 同样只出该大组）</span></div>';
  }
  // 并列名次平分会产生 9.333333333333334 这类浮点尾巴；仅显示/导出时保留两位（计算与排序仍用原值）
  function roundPoints(v) { var n = Number(v); return isFinite(n) ? Math.round(n * 100) / 100 : 0; }
  function fmtPoints(v) { return String(roundPoints(v)); }
  function singleTeamBoard(b) {
    var rankOf = {}; b.rows.forEach(function (t, i) { rankOf[t.teamId] = i + 1; }); // 积分名次映射，排序切换后仍显示真实名次
    var html = '<div class="card"><h3>' + esc(b.category) + '</h3><table><thead><tr><th>排名</th><th>代表队</th><th>总分</th><th>破纪录加分</th><th>违规扣分</th></tr></thead><tbody>';
    sortedTeamRows(b.rows).forEach(function (t) { html += '<tr><td>' + (rankOf[t.teamId] || '') + '</td><td><b>' + esc(t.teamName) + '</b></td><td><b>' + fmtPoints(t.points) + '</b></td><td>' + fmtPoints(t.recordBonus || 0) + '</td><td>' + (t.penalty ? ('<span class="bad">-' + fmtPoints(t.penalty) + '</span>') : '0') + '</td></tr>'; });
    if (b.rows.length === 0) html += '<tr><td colspan="5" class="center muted">暂无成绩</td></tr>';
    html += '</tbody></table>';
    html += teamEventMatrixHtml(b);
    html += '</div>';
    return html;
  }
  // 「各项目名次人数」矩阵：独立成表（行=代表队、列=项目、格=人数），项目多时横向滚动，不撑主表
  function teamEventMatrixHtml(b) {
    var names = b.eventNames || [];
    if (!names.length) return '<div class="mt small muted">各项目名次人数：暂未产生名次</div>';
    var html = '<div class="ev-matrix-h">各项目名次人数（按项目统计取得名次的人数）</div>'
      + '<div class="ev-matrix-wrap"><table class="ev-matrix"><thead><tr><th class="ev-m-team">代表队</th>';
    names.forEach(function (n) { html += '<th>' + esc(n) + '</th>'; });
    html += '<th class="ev-m-total">合计</th></tr></thead><tbody>';
    sortedTeamRows(b.rows).forEach(function (t) {
      var ec = t.eventCounts || {}, total = 0;
      html += '<tr><td class="ev-m-team"><b>' + esc(t.teamName) + '</b></td>';
      names.forEach(function (n) { var c = ec[n] || 0; total += c; html += '<td' + (c ? '' : ' class="ev-m-zero"') + '>' + c + '</td>'; });
      html += '<td class="ev-m-total"><b>' + total + '</b></td></tr>';
    });
    html += '</tbody></table></div>';
    return html;
  }
  // 奖牌榜（金/银/铜/四~六）
  // opts.key 非空：只渲染该大组（屏幕端，以及「只导出当前大组」）；不传则渲染全部大组。
  function medalBoardsHtml(state, opts) {
    var boards = D.computeMedals(state);
    if (opts && opts.key) boards = boards.filter(function (b) { return b.category === opts.key; });
    if (!boards.length) return '<div class="muted small">暂无奖牌榜</div>';
    var html = '';
    boards.forEach(function (b) {
      html += '<div class="card"><h3>' + esc(b.category) + ' · 奖牌榜</h3><table class="medal"><thead><tr><th>排名</th><th>代表队</th><th>🥇金</th><th>🥈银</th><th>🥉铜</th><th>四~六</th><th>合计</th></tr></thead><tbody>';
      b.rows.forEach(function (t, i) { var tot = t.gold + t.silver + t.bronze + t.fourToSix; html += '<tr><td>' + (i + 1) + '</td><td><b>' + esc(t.teamName) + '</b></td><td class="gold">' + t.gold + '</td><td class="silver">' + t.silver + '</td><td class="bronze">' + t.bronze + '</td><td>' + t.fourToSix + '</td><td><b>' + tot + '</b></td></tr>'; });
      if (b.rows.length === 0) html += '<tr><td colspan="7" class="center muted">暂无成绩</td></tr>';
      html += '</tbody></table></div>';
    });
    return html;
  }
  // 违规扣分管理卡片
  function penaltyCardHtml(st) {
    var teams = st.teams, penalties = st.penalties || [];
    var html = '<div class="card"><h3>团体加减分（违规扣分）</h3><div class="row mb"><button class="soft" data-action="addPenalty">+ 添加扣分</button><span class="muted small">在团体总分中扣减指定代表队分数（如抢跑、违规）</span></div>';
    if (penalties.length === 0) html += '<div class="muted small">暂无扣分记录</div>';
    else {
      html += '<table><thead><tr><th>代表队</th><th>扣分</th><th>原因</th><th></th></tr></thead><tbody>';
      penalties.forEach(function (p, i) { var tm = teams.filter(function (t) { return t.id === p.teamId; })[0]; html += '<tr><td>' + (tm ? esc(tm.name) : '?') + '</td><td class="bad">-' + esc(p.points) + '</td><td>' + esc(p.reason || '') + '</td><td><button class="danger" data-action="delPenalty" data-i="' + i + '">删</button></td></tr>'; });
      html += '</tbody></table>';
    }
    html += '</div>';
    return html;
  }

  /* ============================ 名次统计 ============================ */
  function renderResults() {
    var rec = applyRecordClosure(); // §6.116：统一闭环；现场录分已落库时 count=0，不重复弹提示
    var st = S0();
    if (!st.meet) { $('#page').innerHTML = '<div class="empty">请先完成初始设置。</div>'; return; }
    if (rec.count > 0) {
      // §6.118：提示文案与成绩公告加分栏一致——破纪录均显示加分；
      // 团体总分仍按 §6.117 只计首次一次（明细见「破纪录加分」列），不会重复累加。
      var msgs = rec.brokenList.map(function (b) {
        var ev = st.meet.events.filter(function (e) { return e.id === b.eventId; })[0]; var sg = D.allSubGroups(st.meet).filter(function (s) { return s.id === b.subGroupId; })[0];
        var add = '';
        if (st.meet.recordsBonus && st.meet.recordsBonus.enabled) {
          add = '，已为 ' + (st.teams.filter(function (t) { return t.id === b.teamId; })[0] || {}).name + ' 加 ' + st.meet.recordsBonus.points + ' 分（本项目破纪录分只计一次）';
        }
        return '🏆 破纪录：' + (ev ? ev.name : '') + ' ' + (sg ? sg.name : '') + ' 新成绩 ' + b.value + '（' + b.holder + '）' + add;
      });
      modal('破纪录提示', '<div class="banner ok">' + msgs.map(esc).join('<br>') + '</div>', [{ label: '知道了' }]);
    }
    // 团体总分（分类别）+ 奖牌榜
    var ctx = resolveBoards(st), gname = boardGroupName(ctx.key);
    var sgIds = currentSubGroupIds(st.meet, ctx.key); // 当前大组的子组，用于过滤项目名次与纪录榜
    var html = '<h2 class="page-title">名次统计</h2><p class="page-sub">各项目决赛名次、分类别团体总分（含破纪录加分与违规扣分）与奖牌榜；点击大组按钮，整页只显示该大组。</p>';
    html += boardScopeHint(gname);
    // §6.95：团体总分排序 + 打印 / 导出（与当前选中大组、当前排序一致）
    html += '<div class="row" style="align-items:center;flex-wrap:wrap;gap:8px;margin:10px 0">'
      + '<span class="small muted">团体总分排序：</span>'
      + '<span class="seg">'
      + '<button class="seg-btn' + (teamSortMode === 'points' ? ' on' : '') + '" data-action="setTeamSort" data-mode="points">按积分</button>'
      + '<button class="seg-btn' + (teamSortMode === 'team' ? ' on' : '') + '" data-action="setTeamSort" data-mode="team">按代表队顺序</button>'
      + '</span>'
      + '<span class="seg" style="margin-left:10px">'
      + '<button class="soft sm" data-action="printTeamScores">打印团体总分</button>'
      + '<button class="soft sm" data-action="expTeamScoresWord">导出 Word</button>'
      + '<button class="soft sm" data-action="expTeamScoresXlsx">导出 Excel</button>'
      + '</span></div>';
    html += teamBoardsHtml(st, ctx);
    html += '<h3 class="section-h">奖牌榜 · ' + esc(gname || '全部') + '</h3>';
    html += medalBoardsHtml(st, { key: ctx.key });
    html += penaltyCardHtml(st);
    html += '<div class="row mt"><button class="soft" data-action="genCert">生成团体奖状</button><button class="soft" data-action="printBulletin">打印成绩公告</button></div>';
    // 各项目名次明细
    html += '<div class="card"><h3>各项目名次 · ' + esc(gname || '全部') + '</h3>';
    st.meet.events.forEach(function (ev) {
      var frs = D.roundsFor(ev), fk = frs.length ? frs[frs.length - 1].kind : '决赛';
      var finalHeats = st.heats.filter(function (h) { return h.eventId === ev.id && h.roundKind === fk && (!h.subGroupId || sgIds[h.subGroupId]); });
      var fids = finalHeats.map(function (h) { return h.id; });
      var sc = st.scores.filter(function (s) { return s.eventId === ev.id && s.roundKind === fk && fids.indexOf(s.heatId) >= 0 && (!s.subGroupId || sgIds[s.subGroupId]); });
      if (sc.length === 0) { html += '<div class="mt"><b>' + esc(ev.name) + '</b> <span class="tag gray">未录决赛</span></div>'; return; }
      var athMap = {}; st.athletes.forEach(function (a) { athMap[a.id] = a; }); var teamMap = {}; st.teams.forEach(function (t) { teamMap[t.id] = t; });
      var lower = D.valueToNumber ? (ev.unit === 's' || ev.unit === 'time') : false;
      var ranked = sc.slice().filter(function (s) { return s.value !== ''; }).sort(function (x, y) { var a = D.valueToNumber(x.value, ev.unit), b = D.valueToNumber(y.value, ev.unit); if (a == null) return 1; if (b == null) return -1; return lower ? a - b : b - a; });
      html += '<div class="mt"><b>' + esc(ev.name) + '</b><table class="mt"><thead><tr><th>名次</th><th>姓名</th><th>代表队</th><th>成绩</th></tr></thead><tbody>';
      ranked.forEach(function (s, i) { var a = athMap[s.athleteId]; html += '<tr><td>' + (i + 1) + '</td><td>' + (a ? esc(a.name) : '?') + (s.isRecord ? ' 🏆' : '') + '</td><td>' + (a && teamMap[a.teamId] ? esc(teamMap[a.teamId].name) : '') + '</td><td>' + esc(s.value) + '</td></tr>'; });
      html += '</tbody></table></div>';
    });
    html += '</div>';

    // 纪录榜
    html += '<div class="card"><h3>纪录榜（本届已更新）· ' + esc(gname || '全部') + '</h3><table><thead><tr><th>项目</th><th>子组</th><th>成绩</th><th>保持者</th><th>代表队</th><th>届次</th><th>年份</th></tr></thead><tbody>';
    var cur = st.records.filter(function (r) { return r.isCurrent && D.recordForMeet(r, st.meet.name) && (!r.subGroupId || sgIds[r.subGroupId]); });
    if (cur.length === 0) html += '<tr><td colspan="7" class="center muted">本届暂无破纪录</td></tr>';
    cur.forEach(function (r) { var ev = st.meet.events.filter(function (e) { return e.id === r.eventId; })[0]; var sg = D.allSubGroups(st.meet).filter(function (s) { return s.id === r.subGroupId; })[0]; var tm = st.teams.filter(function (t) { return t.id === r.teamId; })[0]; html += '<tr><td>' + (ev ? esc(ev.name) : '') + '</td><td>' + (sg ? esc(sg.name) : '') + '</td><td><b>' + esc(r.value) + '</b></td><td>' + esc(r.holder) + '</td><td>' + (tm ? esc(tm.name) : '') + '</td><td>' + esc(r.meetName) + '</td><td>' + esc(r.year) + '</td></tr>'; });
    html += '</tbody></table></div>';
    $('#page').innerHTML = html;
  }

  on('addPenalty', function () {
    var teams = S.getTeams(); if (!teams.length) { flash('暂无代表队'); return; }
    modal('添加团体扣分', '<label class="fld"><span>代表队</span><select id="penTeam">' + teams.map(function (t) { return '<option value="' + t.id + '">' + esc(t.name) + '</option>'; }).join('') + '</select></label>'
      + '<label class="fld"><span>扣分（正数）</span><input id="penPts" type="number" value="5"></label>'
      + '<label class="fld"><span>原因</span><input id="penReason" placeholder="如 抢跑/违规"></label>', [
      { label: '取消' }, { label: '添加', cls: 'primary', onClick: function () { var ps = S.getPenalties(); ps.push({ id: D.uid('pen'), teamId: $('#penTeam').value, points: Number($('#penPts').value) || 0, reason: $('#penReason').value }); S.setPenalties(ps); flash('已添加扣分'); renderResults(); } }
    ]);
  });
  on('delPenalty', function (e, el) { var ps = S.getPenalties(); ps.splice(+el.dataset.i, 1); S.setPenalties(ps); renderResults(); });

  // 按大组/类别切换：保存选中状态并重渲染整页（实时积分榜、名次统计两页都生效）
  on('selBoard', function (e, el) {
    standingsBoardKey = el.dataset.key; saveBoardKey(standingsBoardKey);
    if (current === 'standings') renderStandings();
    else if (current === 'results') renderResults();
  });
  // 只导出当前选中的大组（打印 / Word / Excel 三端一致）
  on('printTeamScores', function () {
    var ctx = resolveBoards(S0()), gname = boardGroupName(ctx.key);
    openPrint('实时积分榜 · ' + (gname || '全部大组'), S0(), 'teamscores');
  });
  // 需要完整报表时：一键导出全部大组
  on('printTeamScoresAll', function () { openPrint('实时积分榜 · 全部大组', S0(), 'teamscoresAll'); });

  /* ============================ 纪录查询 ============================ */
  function renderRecords() {
    var st = S0(); if (!st.meet) { $('#page').innerHTML = '<div class="empty">请先完成初始设置。</div>'; return; }
    var m = st.meet;
    var html = '<h2 class="page-title">纪录查询</h2><p class="page-sub">仅显示本运动会（' + esc((S.getMeet() || {}).name || '') + '）的往届与本届纪录；其它运动会各自独立保存。支持多维筛选。</p>';
    html += '<div class="card"><div class="row">'
      + '<label class="fld"><span>项目</span><select id="qEv"><option value="">全部</option>' + m.events.map(function (e) { return '<option value="' + e.id + '">' + esc(e.name) + '</option>'; }).join('') + '</select></label>'
      + '<label class="fld"><span>比赛单位</span><select id="qSg"><option value="">全部</option>'
      // §6.128（云端同步）：团建纪录以大组 id 为虚拟子组键，筛选下拉补上大组，便于按大组查团建纪录
      + (m.groups || []).map(function (g) { return '<option value="' + g.id + '">' + esc(g.name) + '（大组·团建）</option>'; }).join('')
      + D.allSubGroups(m).map(function (s) { return '<option value="' + s.id + '">' + esc(s.name) + '</option>'; }).join('') + '</select></label>'
      + '<label class="fld"><span>类型</span><select id="qType"><option value="">全部</option><option value="track">径赛</option><option value="field">田赛</option></select></label>'
      + '<label class="fld"><span>保持者</span><input id="qHolder" placeholder="姓名关键字"></label>'
      + '<label class="fld"><span>年份</span><input id="qYear" placeholder="如 2025"></label>'
      + '<label class="fld"><span>范围</span><select id="qScope"><option value="all">全部(合并)</option><option value="historical">仅往届</option><option value="current">仅本届</option></select></label>'
      + '<button data-action="qSearch" class="soft">查询</button>'
      + '<button data-action="qExport" class="ghost">导出查询结果</button>'
      + '</div><div id="qResult" class="mt"></div></div>';
    $('#page').innerHTML = html;
    doQuery();
  }
  function doQuery() {
    var filters = { eventId: $('#qEv').value, subGroupId: $('#qSg').value, type: $('#qType').value, holder: $('#qHolder').value, year: $('#qYear').value, scope: $('#qScope').value };
    var rows = D.queryRecords(S0(), filters);
    var html = '<table><thead><tr><th>项目</th><th>类型</th><th>子组</th><th>成绩</th><th>保持者</th><th>代表队</th><th>届次</th><th>年份</th><th>状态</th></tr></thead><tbody>';
    rows.forEach(function (r) { html += '<tr><td>' + esc(r.eventName) + '</td><td>' + (r.type === 'track' ? '径赛' : '田赛') + '</td><td>' + esc(r.subGroupName) + '</td><td><b>' + esc(r.value) + '</b></td><td>' + esc(r.holder) + '</td><td>' + esc(r.teamName) + '</td><td>' + esc(r.meetName) + '</td><td>' + esc(r.year) + '</td><td>' + (r.isCurrent ? '<span class="tag ok">本届保持</span>' : (r.isBrokenByCurrent ? '<span class="tag bad">已被打破</span>' : '<span class="tag gray">保持中</span>')) + '</td></tr>'; });
    if (rows.length === 0) html += '<tr><td colspan="9" class="center muted">无匹配纪录</td></tr>';
    html += '</tbody></table><p class="muted small">共 ' + rows.length + ' 条</p>';
    var box = $('#qResult'); if (box) box.innerHTML = html;
  }
  on('qSearch', doQuery);
  on('qExport', function () { var rows = D.queryRecords(S0(), { eventId: $('#qEv').value, subGroupId: $('#qSg').value, type: $('#qType').value, holder: $('#qHolder').value, year: $('#qYear').value, scope: $('#qScope').value }); var aoa = [['项目', '类型', '子组', '成绩', '保持者', '代表队', '届次', '年份', '状态']]; rows.forEach(function (r) { aoa.push([r.eventName, r.type === 'track' ? '径赛' : '田赛', r.subGroupName, r.value, r.holder, r.teamName, r.meetName, r.year, r.isCurrent ? '本届保持' : (r.isBrokenByCurrent ? '已被打破' : '保持中')]); }); downloadXlsx('纪录查询结果.xlsx', aoa, '纪录'); });

  /* ============================ 导出中心 ============================ */
  function renderExport() {
    var st = S0();
    var html = '<h2 class="page-title">导出中心</h2><p class="page-sub">导出数据备份、新纪录表（下届可直接导入）、秩序册与各类成绩。</p>';
    var oc = S.getOcr();
    html += '<div class="card"><h3>图片识别设置（可选 · 默认关闭）</h3>'
      + '<p class="muted small">软件本身是纯本地页面，浏览器没有手写 OCR 能力。「④ 现场录分」里的「📷 图片识别」默认走<b>零联网通道</b>：照片只在本机显示，复制提示词交给任意 AI，把结果贴回逐条核对后导入。'
      + '若需在软件内<b>一键自动识别</b>，可在此配置一个 OpenAI 兼容的视觉模型接口；只有开启后、且在工作台点「自动识别」时才会联网，照片会发送到你填写的地址（含学生姓名与号码，请自行确认合规）。'
      + '密钥只保存在本机浏览器，<b>不会写进 JSON 备份</b>。</p>'
      + '<div class="row"><label class="fld" style="max-width:150px"><span>自动识别</span><select id="ocrEnabled"><option value="0"' + (!oc.enabled ? ' selected' : '') + '>关闭（零联网）</option><option value="1"' + (oc.enabled ? ' selected' : '') + '>开启</option></select></label>'
      + '<label class="fld" style="flex:1;min-width:220px"><span>接口地址 /v1/chat/completions</span><input id="ocrEndpoint" value="' + esc(oc.endpoint) + '" placeholder="https://.../v1/chat/completions"></label>'
      + '<label class="fld" style="max-width:180px"><span>模型名</span><input id="ocrModel" value="' + esc(oc.model) + '" placeholder="如 vision-model"></label>'
      + '<label class="fld" style="max-width:180px"><span>API Key</span><input id="ocrKey" type="password" value="' + esc(oc.apiKey) + '" placeholder="仅存本机"></label>'
      + '<button class="primary" data-action="saveOcrCfg">保存</button></div>'
      + '<div class="row mt"><button class="soft sm" data-action="openOcrImport">打开图片识别工作台</button>'
      + '<span class="muted xsmall">建议在「④ 现场录分」里先选中对应分组，识别结果才能按号码匹配到运动员。</span></div></div>';
    html += '<div class="card"><h3>数据备份（多终端汇总用）</h3><div class="row"><button data-action="expJson" class="soft">导出全部数据(JSON)</button><label class="ghost" style="padding:8px 14px;border-radius:8px;cursor:pointer">导入并合并数据<input type="file" id="impJson" class="hidden-file" accept=".json"></label><span class="muted small">多裁判各自录分后，用「导出→导入并合并」汇总</span></div></div>';
    html += '<div class="card"><h3>报名汇总表（分发与回收）</h3><div class="row">'
      + '<button class="soft" data-action="expFullRoster">导出完整报名表(Excel)</button>'
      + '<button class="ghost" data-action="genRegPack">生成报名表</button>'
      + '<span class="muted small">完整报名表含「报名明细 / 按队分表 / 人数汇总（超额标红）」；明细表头与导入模板一致，编辑整理后可直接回灌。「生成报名表」只填份数、直接下载 .xlsx，不需先录队伍名单。</span></div></div>';
    html += '<div class="card"><h3>新纪录表（赛后导出，下届可导入）</h3><div class="row"><button data-action="expRecords" class="soft">导出新纪录表(Excel)</button><button data-action="expRecordsCsv" class="soft">导出新纪录表(CSV)</button><p class="muted small">仅含本运动会名称的纪录（其它运动会互不混用）。格式与初始设置「往届纪录」一致，下届直接导入。</p></div></div>';
    html += '<div class="card"><h3>秩序册 / 成绩</h3><div class="row">'
      + '<button class="soft" data-action="pRoster">打印代表队名单</button>'
      + '<button class="soft" data-action="pSchedule">打印日程表</button>'
      + '<button class="soft" data-action="pGrouping">打印竞赛分组</button>'
      + '<button class="soft" data-action="printCheckin">打印竞赛检录单</button>'
      + '<button class="soft" data-action="pOrderbook">秩序册(打印/另存PDF)</button>'
      + '<button class="soft" data-action="genCert">生成团体奖状</button>'
      + '<button class="soft" data-action="printBulletin">打印成绩公告</button>'
      + '<button class="soft" data-action="expOrderXlsx">导出秩序册(Excel, A4)</button>'
      + '<button class="soft" data-action="expGroupingDoc">导出竞赛分组(Word, A4)</button>'
      + '<button class="soft" data-action="expResultXlsx">导出成绩公告(Excel)</button>'
      + '</div></div>';
    $('#page').innerHTML = html;

    var imp = $('#impJson'); if (imp) imp.onchange = function () {
      var f = imp.files && imp.files[0]; if (!f) return;
      var reader = new FileReader();
      reader.onload = function (e) {
        var snap;
        try { snap = JSON.parse(e.target.result); }
        catch (err) { modal('导入失败', '<div class="banner bad">文件不是有效的 JSON 备份：' + esc(err.message) + '</div>', [{ label: '关闭' }]); return; }
        function doMerge() {
          try {
            S.mergeSnapshot(snap);
            workMeet = null; // 合并后作废旧工作副本，回到初始设置页时从 Store 重新载入
            var tCount = (snap.teams || []).length, aCount = (snap.athletes || []).length, sCount = (snap.scores || []).length;
            flash('已合并导入：' + tCount + ' 队 / ' + aCount + ' 人 / ' + sCount + ' 条成绩');
            renderNav(); renderHeader(); if (current) go(current);
          } catch (err) { modal('导入失败', '<div class="banner bad">' + esc(err.message) + '</div>', [{ label: '关闭' }]); }
        }
        // 合并导入同样会覆盖初始设置；若有未保存改动，先提醒，避免静默丢失
        if (workMeetDirty()) {
          modal('合并将覆盖未保存的初始设置', '<div class="banner warn">你在「初始设置」里还有未保存的修改，合并导入会覆盖它们（这些修改不会进入备份）。确认仍要合并？</div>', [
            { label: '取消', onClick: function () { closeModal(); } },
            { label: '仍要合并', cls: 'primary', onClick: function () { closeModal(); doMerge(); } }
          ]);
          return;
        }
        doMerge();
      };
      reader.onerror = function () { modal('导入失败', '<div class="banner bad">读取文件失败，请重试。</div>', [{ label: '关闭' }]); };
      reader.readAsText(f);
    };
  }
  on('expJson', function () {
    // 导出前把未保存的初始设置改动自动落库，确保备份里的「初始设置」是完整的；
    // 若当前配置不完整（校验不通过）则给出提示，不让用户静默丢掉改动。
    if (workMeetDirty()) {
      var r = flushWorkMeet();
      if (!r.ok) {
        modal('备份前无法自动保存初始设置', '<div class="banner bad">你在「初始设置」里还有未保存的修改，但当前配置不完整，无法直接保存进备份：<br>' + r.errors.map(esc).join('<br>') + '</div><div class="muted small mt">请先点顶栏「保存设置」补全后再导出，以确保备份完整。</div>', [
          { label: '去保存设置', cls: 'primary', onClick: function () { closeModal(); go('meet'); } },
          { label: '仍要导出（不含未保存修改）', onClick: function () { closeModal(); doExportJson(); } }
        ]);
        return;
      }
      flash('已自动保存未保存的初始设置');
      renderHeader();
    }
    doExportJson();
  });
  on('expRecords', function () { var rows = D.buildRecordsExportRows(S0()); var aoa = [['项目', '子组', '成绩', '保持者', '代表队', '届次', '年份']]; rows.forEach(function (r) { aoa.push([r['项目'], r['子组'], r['成绩'], r['保持者'], r['代表队'], r['届次'], r['年份']]); }); downloadXlsx('新纪录表.xlsx', aoa, '纪录'); });
  on('expRecordsCsv', function () { var rows = D.buildRecordsExportRows(S0()); var head = ['项目', '子组', '成绩', '保持者', '代表队', '届次', '年份']; var csv = '﻿' + head.join(',') + '\n' + rows.map(function (r) { return head.map(function (k) { return '"' + (r[k] || '') + '"'; }).join(','); }).join('\n'); download('新纪录表.csv', csv); });
  on('pRoster', function () { openPrint('代表队名单', D.buildTeamRosterPrint(S0()), 'roster'); });
  on('pSchedule', function () { openPrint('日程表', D.buildSchedulePrint(S0()), 'schedule'); });
  on('pGrouping', function () { openPrint('竞赛分组', D.buildGroupingPrint(S0()), 'grouping'); });
  on('expOrderXlsx', function () {
    // §6.80：改用自建写出器，写真实 <rowBreaks> 三段分页 + 跨列合并的居中大字标题。
    // 顺带摆脱 SheetJS 依赖（社区版本就写不了分页符与单元格样式）。
    var bytes = makeOrderbookXlsxBytes(buildOrderbookSheet(S0()));
    download('秩序册(A4).xlsx', new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  });
  on('expGroupingDoc', function () {
    var st = S0(); var data = D.buildGroupingPrint(st);
    var body = '<h2 class="print-title">竞赛分组</h2>';
    data.forEach(function (u) {
      body += '<h1 class="ob-unit">' + esc(u.unitLabel || u.unit) + '</h1>';
      var seq = 0;
      u.categories.forEach(function (cat) {
        if (!cat.events.length) return;
        body += '<h2 class="ob-cat">' + esc(cat.label) + '</h2>';
        cat.events.forEach(function (e) {
          seq++;
          var headCount = e.isFinalShell ? e.qualifierCount : e.athleteCount;
          body += '<div class="ob-event">' + (seq < 10 ? '0' + seq : seq) + '、' + esc(e.title) + '　' + headCount + e.unitLabel + ' ' + e.groupCount + '组</div>';
          if (e.isFinalShell) return; // 仅标题，不渲染表格
          e.heats.forEach(function (hh) {
            if (e.isRelay) {
              // 接力：仅 道次 + 代表队（无 号码/姓名）
              var maxLane = e.laneCount || 8, laneMap = {};
              hh.entries.forEach(function (en) { if (en.lane != null) laneMap[en.lane] = en; });
              body += '<table class="lane"><caption>第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组</caption><thead><tr><th>道次</th>';
              for (var L = 1; L <= maxLane; L++) body += '<th>' + L + '</th>';
              body += '</tr></thead><tbody><tr><td class="lbl">代表队</td>';
              for (L = 1; L <= maxLane; L++) { var e1 = laneMap[L]; body += '<td>' + (e1 ? esc(e1.team) : '') + '</td>'; }
              body += '</tr></tbody></table>';
              return;
            }
            var noLane = e.noLane || cat.type === 'field'; // 田赛 或 抢道：顺序 1..N，按 8 列换行
            if (noLane) {
              var entries = hh.entries, n = entries.length;
              for (var c = 0; c < n; c += 8) {
                var chunk = entries.slice(c, c + 8), from = c + 1, to = c + chunk.length;
                body += '<table class="lane"><caption>第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组' + (n > 8 ? '（顺序' + from + '-' + to + '）' : '') + '</caption><thead><tr><th>顺序</th>';
                chunk.forEach(function (en, ci) { body += '<th>' + (from + ci) + '</th>'; });
                body += '</tr></thead><tbody>';
                body += '<tr><td class="lbl">号码</td>'; chunk.forEach(function (en) { body += '<td>' + (en ? esc(en.number) : '') + '</td>'; }); body += '</tr>';
                body += '<tr><td class="lbl">姓名</td>'; chunk.forEach(function (en) { body += '<td>' + (en ? esc(en.name) : '') + '</td>'; }); body += '</tr>';
                body += '<tr><td class="lbl">代表队</td>'; chunk.forEach(function (en) { body += '<td>' + (en ? esc(en.team) : '') + '</td>'; }); body += '</tr>';
                body += '</tbody></table>';
              }
            } else {
              var maxLane = e.laneCount || 8, laneMap = {};
              hh.entries.forEach(function (en) { if (en.lane != null) laneMap[en.lane] = en; });
              body += '<table class="lane"><caption>第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组</caption><thead><tr><th>道次</th>';
              for (var L = 1; L <= maxLane; L++) body += '<th>' + L + '</th>';
              body += '</tr></thead><tbody>';
              body += '<tr><td class="lbl">号码</td>';
              for (L = 1; L <= maxLane; L++) { var e1 = laneMap[L]; body += '<td>' + (e1 ? esc(e1.number) : '') + '</td>'; }
              body += '</tr><tr><td class="lbl">姓名</td>';
              for (L = 1; L <= maxLane; L++) { var e2 = laneMap[L]; body += '<td>' + (e2 ? esc(e2.name) : '') + '</td>'; }
              body += '</tr><tr><td class="lbl">代表队</td>';
              for (L = 1; L <= maxLane; L++) { var e3 = laneMap[L]; body += '<td>' + (e3 ? esc(e3.team) : '') + '</td>'; }
              body += '</tr></tbody></table>';
            }
          });
        });
      });
    });
    var html = '<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><title>竞赛分组</title>'
      + '<style>@page{size:A4;margin:14mm}body{font-family:"Microsoft YaHei","SimSun",sans-serif;color:#111;font-size:12px}'
      + 'table{border-collapse:collapse;margin:8px 0 14px;width:100%;table-layout:fixed}'
      + 'th,td{border:1px solid #999;padding:3px 6px;font-size:13px;text-align:center;vertical-align:middle;overflow:hidden}'
      + 'th{background:#f3f3f3}'
      + 'table.lane th:first-child,table.lane td:first-child{width:58px;background:#f7f7f7;font-weight:bold}'
      + 'table.lane caption{font-weight:bold;text-align:left;padding:3px 0;font-size:14px}'
      + '.ob-unit{font-size:26px;text-align:center;margin:16px 0 8px;font-weight:bold;letter-spacing:2px}'
      + '.ob-cat{font-size:24px;color:#b00;margin:14px 0 4px;font-weight:bold}'
      + '.ob-event{font-weight:bold;margin:10px 0 4px;font-size:18px}'
      + '.print-title{font-size:30px;text-align:center;font-weight:bold;margin:6px 0 16px;letter-spacing:2px}'
      + '</style></head><body>' + body + '</body></html>';
    download('竞赛分组(A4).doc', html, 'application/msword');
  });
  on('expResultXlsx', function () {
    var st = S0(); var rows = [['成绩公告'], []];
    st.heats.forEach(function (hh) { var r = D.buildResultPrint(st, hh); if (r.rows.length) { rows.push([r.event + ' ' + r.round + ' ' + r.subGroup]); rows.push(['名次', '号码', '姓名', '代表队', '成绩', '破纪录']); r.rows.forEach(function (x) { rows.push([x.rank, x.number, x.name, x.team, x.value, x.isRecord ? '是' : '']); }); rows.push([]); } });
    downloadXlsx('成绩公告.xlsx', rows, '成绩');
  });
  // §6.95：名次统计页团体分排序切换（持久化，屏幕/打印/Word/Excel 共用）
  on('setTeamSort', function (e, el) {
    teamSortMode = el.dataset.mode === 'team' ? 'team' : 'points';
    try { localStorage.setItem(TEAM_SORT_KEY, teamSortMode); } catch (err) {}
    if (current === 'results') renderResults();
    else if (current === 'standings') renderStandings();
  });
  // 团体总分导出 Word / Excel：只出当前选中的大组，与屏幕排序一致
  on('expTeamScoresWord', function () {
    var st = S0(), body = teamBoardsAllHtml(st, standingsBoardKey);
    downloadWord(body, '团体总分');
  });
  on('expTeamScoresXlsx', function () {
    var aoa = buildPrintXlsx('teamscores', S0());
    if (aoa) downloadXlsx('团体总分.xlsx', aoa, '团体总分');
  });

  /* ====================== 打印视图的 Excel / Word 导出 ====================== */
  // §6.80：秩序册三个单元的唯一标题来源。打印 / Word 用 HTML 的 .ob-part-title，
  // Excel 用同一组文字定位标题行并写分页符，三端标题与分页口径必须一致。
  var OB_PARTS = [
    { key: 'roster',   title: '代表队名单' },
    { key: 'schedule', title: '竞赛日程' },
    { key: 'grouping', title: '竞赛分组' }
  ];
  var OB_TITLES = OB_PARTS.map(function (p) { return p.title; });
  function buildOrderbookAoa(st) {
    var rows = [['运动会秩序册'], [st.meet ? st.meet.name : ''], []];
    rows.push([OB_PARTS[0].title]); D.buildTeamRosterPrint(st).forEach(function (t) { rows.push([t.team]); t.members.forEach(function (mm) { rows.push(['', mm.number, mm.name, mm.subGroup, mm.events]); }); rows.push([]); });
    rows.push([OB_PARTS[1].title]); D.buildSchedulePrint(st).forEach(function (u) {
      rows.push([u.unitLabel || u.unit.name]);
      u.events.forEach(function (e) { if (e.groupLabel) rows.push([e.groupLabel]); rows.push([e.seq, (e.subGroup ? e.subGroup + ' ' : '') + e.name + (e.participant ? ' ' + e.participant : ''), e.round]); });
      rows.push([]);
    });
    rows.push([OB_PARTS[2].title]);
    D.buildGroupingPrint(st).forEach(function (u) {
      rows.push([u.unitLabel || u.unit]);
      var seq = 0;
      u.categories.forEach(function (cat) {
        if (!cat.events.length) return;
        rows.push([cat.label]);
        cat.events.forEach(function (e) {
          seq++;
          var headCount = e.isFinalShell ? e.qualifierCount : e.athleteCount;
          rows.push([(seq < 10 ? '0' + seq : seq) + '、' + e.title + '　' + headCount + e.unitLabel + ' ' + e.groupCount + '组']);
          if (e.isFinalShell) return;
          e.heats.forEach(function (hh) {
            if (e.isRelay) {
              var maxLane = e.laneCount || 8, laneMap = {};
              hh.entries.forEach(function (en) { if (en.lane != null) laneMap[en.lane] = en; });
              var hr = ['道次']; for (var L = 1; L <= maxLane; L++) hr.push(L); rows.push(hr);
              var r1 = ['第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组']; for (L = 1; L <= maxLane; L++) { var e1 = laneMap[L]; r1.push(e1 ? e1.team : ''); } rows.push(r1);
              return;
            }
            var noLane = e.noLane || cat.type === 'field';
            if (noLane) {
              var entries = hh.entries, n = entries.length;
              for (var c = 0; c < n; c += 8) {
                var chunk = entries.slice(c, c + 8), from = c + 1, to = c + chunk.length;
                var hr2 = ['顺序']; for (var ci = 0; ci < chunk.length; ci++) hr2.push(from + ci); rows.push(hr2);
                var r1 = ['第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组' + (n > 8 ? '（' + from + '-' + to + '）' : '')]; chunk.forEach(function (en) { r1.push(en ? en.number : ''); }); rows.push(r1);
                var r2 = ['']; chunk.forEach(function (en) { r2.push(en ? en.name : ''); }); rows.push(r2);
                var r3 = ['']; chunk.forEach(function (en) { r3.push(en ? en.team : ''); }); rows.push(r3);
              }
            } else {
              var maxLane = e.laneCount || 8, laneMap = {};
              hh.entries.forEach(function (en) { if (en.lane != null) laneMap[en.lane] = en; });
              var hr = ['道次']; for (var L = 1; L <= maxLane; L++) hr.push(L); rows.push(hr);
              var r1 = ['第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组']; for (L = 1; L <= maxLane; L++) { var e1 = laneMap[L]; r1.push(e1 ? e1.number : ''); } rows.push(r1);
              var r2 = ['']; for (L = 1; L <= maxLane; L++) { var e2 = laneMap[L]; r2.push(e2 ? e2.name : ''); } rows.push(r2);
              var r3 = ['']; for (L = 1; L <= maxLane; L++) { var e3 = laneMap[L]; r3.push(e3 ? e3.team : ''); } rows.push(r3);
            }
          });
        });
      });
    });
    return rows;
  }

  /* §6.80 秩序册 Excel（A4）：社区版 SheetJS 不写分页符与单元格样式，
     故复用检录单的 zipStored / xlParts / checkinSheetXml 基建，写真实 <rowBreaks> +
     跨列合并的居中大字标题。三个单元各起一页，末尾不加分页以免多出空白页。 */
  var ORDERBOOK_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font>'
    + '<font><b/><sz val="26"/><color rgb="FF111111"/><name val="Microsoft YaHei"/></font></fonts>'
    + '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    + '<fill><patternFill patternType="solid"><fgColor rgb="FFF3F3F3"/><bgColor indexed="64"/></patternFill></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="2">'
    + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>'
    + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  function buildOrderbookSheet(st) {
    var aoa = buildOrderbookAoa(st), nc = 12, titleRows = [];
    aoa.forEach(function (r, i) {
      if (r.length === 1 && OB_TITLES.indexOf(String(r[0])) >= 0) titleRows.push(i);
    });
    var styles = [], heights = [], merges = [], breaks = [], cols = [];
    for (var c = 0; c < nc; c++) cols.push(c === 0 ? 22 : 11);
    aoa.forEach(function () {
      var row = []; for (var c2 = 0; c2 < nc; c2++) row.push(0);
      styles.push(row); heights.push(20);
    });
    titleRows.forEach(function (t) {
      styles[t][0] = 1;              // 26pt 粗体居中 + 灰底
      heights[t] = 42;
      merges.push({ s: { r: t, c: 0 }, e: { r: t, c: nc - 1 } });
      // <brk id="N"> 表示「第 N 行之后分页」；标题行 0-based 索引 t 恰是上一单元
      // 最后一行的 1-based 行号，故每个标题行前各插一个分页符（含封面后那一处）。
      breaks.push(t);
    });
    aoa.__styles = styles; aoa.__heights = heights; aoa.__merges = merges;
    aoa.__breaks = breaks; aoa.__cols = cols; aoa.__nc = nc; aoa.__orientation = 'portrait';
    return aoa;
  }
  // 秩序册专用 worksheet：与检录单共用底层 zip 基建，但不带 fitToPage——
  // Excel 在「适应页宽」模式下会忽略手动 <rowBreaks>，那样三段分页会失效。
  function orderbookSheetXml(aoa) {
    var nc = aoa.__nc || 12;
    var sm = aoa.__styles || [], ht = aoa.__heights || [], mgs = aoa.__merges || [],
        brks = aoa.__breaks || [], cw = aoa.__cols || [];
    var s = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<dimension ref="A1:' + xlCol(nc - 1) + Math.max(1, aoa.length) + '"/>'
      + '<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>';
    for (var c = 0; c < nc; c++) s += '<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + (cw[c] != null ? cw[c] : 10) + '" customWidth="1"/>';
    s += '</cols><sheetData>';
    for (var r = 0; r < aoa.length; r++) {
      s += '<row r="' + (r + 1) + '" ht="' + (ht[r] || 20) + '" customHeight="1">';
      for (var cc = 0; cc < nc; cc++) {
        var v = (aoa[r][cc] == null ? '' : String(aoa[r][cc])), sty = (sm[r] && sm[r][cc]) || 0, ref = xlCol(cc) + (r + 1);
        s += v === '' ? '<c r="' + ref + '" s="' + sty + '"/>' : '<c r="' + ref + '" s="' + sty + '" t="inlineStr"><is><t xml:space="preserve">' + xlEsc(v) + '</t></is></c>';
      }
      s += '</row>';
    }
    s += '</sheetData>';
    if (mgs.length) {
      s += '<mergeCells count="' + mgs.length + '">';
      mgs.forEach(function (m) { s += '<mergeCell ref="' + xlCol(m.s.c) + (m.s.r + 1) + ':' + xlCol(m.e.c) + (m.e.r + 1) + '"/>'; });
      s += '</mergeCells>';
    }
    s += '<printOptions horizontalCentered="1"/><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
      + '<pageSetup paperSize="9" orientation="portrait" scale="100"/>';
    if (brks.length) {
      s += '<rowBreaks count="' + brks.length + '" manualBreakCount="' + brks.length + '">';
      brks.forEach(function (id) { s += '<brk id="' + id + '" max="16383" man="1"/>'; });
      s += '</rowBreaks>';
    }
    return s + '</worksheet>';
  }
  function makeOrderbookXlsxBytes(aoa) {
    var parts = xlParts(1, ['秩序册']), files = [];
    parts['xl/styles.xml'] = ORDERBOOK_STYLES;
    Object.keys(parts).forEach(function (n) { files.push({ name: n, data: u8(parts[n]) }); });
    files.push({ name: 'xl/worksheets/sheet1.xml', data: u8(orderbookSheetXml(aoa)) });
    return zipStored(files);
  }

  /* §6.110：代表队名单 Excel 的居中/合并版式（竞赛分组已于 §6.111 回退到通用导出）。
     社区版 SheetJS 不写单元格样式，故复用检录单/秩序册的 zip 基建 + XL_STYLES，
     另写一个不带 fitToPage 的通用 worksheet XML（避免 Excel 忽略手动样式时缩放干扰）。
     XL_STYLES 样式索引：0默认 / 1大字居中 / 2左粗 / 3蓝底边框居中 / 4灰底边框居中 / 5白底边框居中。 */
  function plainSheetXml(aoa) {
    var nc = aoa.__nc || 12;
    var sm = aoa.__styles || [], ht = aoa.__heights || [], mgs = aoa.__merges || [], brks = aoa.__breaks || [], cw = aoa.__cols || [];
    var s = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<dimension ref="A1:' + xlCol(nc - 1) + Math.max(1, aoa.length) + '"/>'
      + '<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>';
    for (var c = 0; c < nc; c++) s += '<col min="' + (c + 1) + '" max="' + (c + 1) + '" width="' + (cw[c] != null ? cw[c] : 10) + '" customWidth="1"/>';
    s += '</cols><sheetData>';
    for (var r = 0; r < aoa.length; r++) {
      s += '<row r="' + (r + 1) + '" ht="' + (ht[r] || 22) + '" customHeight="1">';
      for (var cc = 0; cc < nc; cc++) {
        var v = (aoa[r][cc] == null ? '' : String(aoa[r][cc])), sty = (sm[r] && sm[r][cc]) || 0, ref = xlCol(cc) + (r + 1);
        s += v === '' ? '<c r="' + ref + '" s="' + sty + '"/>' : '<c r="' + ref + '" s="' + sty + '" t="inlineStr"><is><t xml:space="preserve">' + xlEsc(v) + '</t></is></c>';
      }
      s += '</row>';
    }
    s += '</sheetData>';
    if (mgs.length) {
      s += '<mergeCells count="' + mgs.length + '">';
      mgs.forEach(function (m) { s += '<mergeCell ref="' + xlCol(m.s.c) + (m.s.r + 1) + ':' + xlCol(m.e.c) + (m.e.r + 1) + '"/>'; });
      s += '</mergeCells>';
    }
    s += '<printOptions horizontalCentered="1"/><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
      + '<pageSetup paperSize="9" orientation="portrait" scale="100"/>';
    if (brks.length) {
      s += '<rowBreaks count="' + brks.length + '" manualBreakCount="' + brks.length + '">';
      brks.forEach(function (id) { s += '<brk id="' + id + '" max="16383" man="1"/>'; });
      s += '</rowBreaks>';
    }
    return s + '</worksheet>';
  }
  function makePrintSheetXlsxBytes(info) {
    var parts = xlParts(1, [info.name || 'Sheet1']), files = [];
    Object.keys(parts).forEach(function (n) { files.push({ name: n, data: u8(parts[n]) }); });
    files.push({ name: 'xl/worksheets/sheet1.xml', data: u8(plainSheetXml(info.aoa)) });
    return zipStored(files);
  }
  // §6.113 代表队名单 Excel：改为竖版——每人一行、窄 4 列（号码/姓名/子组/报名项目），
  // A4 竖版纸可完整打印；§6.110 的「一行2人 + 两列各宽40」总宽约114字符，右半截被裁掉。
  // 样式沿用 XL_STYLES：1大字标题 / 2左粗队名 / 3蓝底表头 / 4灰底分组 / 5白底数据（全部内容居中）。
  function buildRosterSheet(st) {
    var d = D.buildTeamRosterPrint(st), name = (st.meet && st.meet.name) || '代表队名单';
    var aoa = [], styles = [], heights = [], merges = [], NC = 4;
    function push(cells, sty, h) {
      var r = [], sr = [];
      for (var c = 0; c < NC; c++) { r.push(cells[c] == null ? '' : cells[c]); sr.push(sty[c] == null ? 5 : sty[c]); }
      aoa.push(r); styles.push(sr); heights.push(h || 22);
    }
    function fullRow(cells, sty, h) {
      push(cells, sty, h);
      merges.push({ s: { r: aoa.length - 1, c: 0 }, e: { r: aoa.length - 1, c: NC - 1 } });
    }
    fullRow([name], [1,1,1,1], 34);
    d.forEach(function (t) {
      fullRow([t.team + ((t.leader || t.coach) ? '（领队：' + (t.leader || '') + ' 教练：' + (t.coach || '') + '）' : '')], [2,2,2,2], 26);
      var segs = [['男子', t.members.filter(function (m) { return m.gender === '男'; })],
                  ['女子', t.members.filter(function (m) { return m.gender === '女'; })],
                  ['混合', t.members.filter(function (m) { return m.gender !== '男' && m.gender !== '女'; })]]
                 .filter(function (g) { return g[1].length > 0; });
      segs.forEach(function (g) {
        fullRow([g[0] + '（' + g[1].length + '人）'], [4,4,4,4], 22);
        push(['号码', '姓名', '子组', '报名项目'], [3,3,3,3], 22);
        g[1].forEach(function (m) { push([m.number, m.name, m.subGroup, m.events], [5,5,5,5], 22); });
      });
      push(['', '', '', ''], [5,5,5,5], 6);
    });
    aoa.__styles = styles; aoa.__heights = heights; aoa.__merges = merges; aoa.__nc = NC;
    aoa.__cols = [10, 12, 10, 34];
    return { aoa: aoa, styles: styles, merges: merges, name: '代表队名单' };
  }
  var PRINT_WORD_CSS = '@page{size:A4;margin:14mm}body{font-family:"Microsoft YaHei","SimSun",sans-serif;color:#111;font-size:13px}'
    + 'table{border-collapse:collapse;margin:8px 0 14px;width:100%}'
    + 'th,td{border:1px solid #999;padding:4px 7px;font-size:13px;text-align:center;vertical-align:middle}'
    + 'th{background:#f3f3f3}'
    + 'table.lane{width:100%;table-layout:fixed}'
    + 'table.lane th:first-child,table.lane td:first-child{width:58px;background:#f7f7f7;font-weight:bold}'
    + 'table.lane caption{font-weight:bold;text-align:left;padding:4px 0;font-size:14px}'
    + '.ob-sched-unit{font-size:22px;text-align:center;font-weight:bold;margin:16px 0 10px;letter-spacing:2px}'
    + '.ob-cover{text-align:center;padding:150pt 0 0}'
    + '.ob-cover-inner .ob-emblem{font-size:44px;color:#b00;line-height:1}'
    + '.ob-cover-inner h1{font-size:34px;margin:16px 0 4px;letter-spacing:3px}'
    + '.ob-sub{font-size:22px;letter-spacing:10px;margin:8px 0 16px}'
    + '.ob-meta{font-size:16px;color:#555}'
    + '.ob-note{margin-top:40px;font-size:13px;color:#888}'
    + '.ob-part-title{font-size:32px;line-height:1.3;text-align:center;font-weight:bold;letter-spacing:8px;color:#111;margin:0 0 20px;padding:10px 0 14px;border-bottom:3px double #b00;page-break-after:avoid}'
    + '.grp-row td{background:#eaf1ff;font-weight:bold;text-align:center;color:#1a4fa0;font-size:15px}'
    + '.ob-unit{font-size:26px;text-align:center;margin:18px 0 8px;font-weight:bold;letter-spacing:2px}'
    + '.ob-cat{font-size:24px;color:#b00;margin:14px 0 4px;font-weight:bold}'
    + '.ob-event{font-weight:bold;margin:10px 0 4px;font-size:18px}'
    + '.print-title{font-size:30px;text-align:center;font-weight:bold;margin:6px 0 16px;letter-spacing:2px}'
    + '.sg-cap{font-weight:bold;color:#b00;margin:10px 0 2px;font-size:14px}'
    + '.ob-team{font-size:18px;text-align:left;font-weight:bold;margin:8px 0 2px}'
    + '.ob-team-staff{text-align:left;font-size:13px;color:#444;margin:0 0 4px}'
    + '.roster-tbl{border-collapse:collapse;width:100%;margin:2px 0 6px}'
    + '.roster-tbl td{border:1px solid #999;padding:3px 8px;vertical-align:middle;font-size:13px}'
    + '.roster-sec{background:#f3f3f3;font-weight:bold;text-align:center;width:88px;white-space:nowrap}'
    + '.roster-cell{text-align:left}'
    + '.proj-cell{text-align:left}'
    + '.proj-meta{float:right;color:#888;white-space:nowrap;font-weight:normal;margin-left:18px}'
    + '.muted{color:#888}'
  // 以下为「竞赛检录单 / 成绩公告」打印专用样式，补齐后导出的 Word 与屏幕打印排版保持一致
  // Word 的 HTML 导入会把 CSS 像素放大、且忽略 mm 高度，所以检录单在 Word 里用一套更紧凑的字号/行高，
  // 否则一组就占掉大半页、两组排不开（用户 2026-11-08 截图反馈）。
  + '.hp-title{font-size:22px;text-align:center;font-weight:bold;margin:2px 0 6px;letter-spacing:2px}'
  + '.hp-sub{font-size:12px;text-align:right;font-weight:bold;color:#000;margin:0 0 4px}'
  + '.hp-unit{font-size:11px;color:#666;font-weight:normal}'
  + 'table.pt-heat{border-collapse:collapse;width:100%;table-layout:fixed;margin-top:3px}'
  + 'table.pt-heat th,table.pt-heat td{border:1px solid #b8b8b8;text-align:center;vertical-align:middle;padding:3px 2px;font-size:11px;word-break:break-word}'
  + 'table.pt-heat thead th{background:#e9eef5;color:#1a4fa0;font-weight:bold}'
  + 'table.pt-heat .hp-corner{background:#e9eef5;color:#1a4fa0;font-weight:bold;width:48px;line-height:1.2;font-size:10px}'
  + 'table.pt-heat .hp-rlabel{background:#f3f3f3;font-weight:bold;text-align:center;width:48px;white-space:nowrap;font-size:10px}'
  + 'table.pt-heat .hp-fill td{padding-top:8px;padding-bottom:8px}'
  + 'table.pt-heat .hp-box{background:#fff}'
  + 'table.pt-heat .hp-rank{color:#1a4fa0;font-weight:bold}'
  + '.pb{page-break-after:always}'
  + '.ck-block{margin:0}'
  + 'table.ck-field{border-collapse:collapse;width:100%;margin-top:4px;table-layout:fixed;line-height:1.15}'
  + 'table.ck-field th,table.ck-field td{border:1px solid #b8b8b8;text-align:center;vertical-align:middle;padding:3px 2px;font-size:11px;word-break:break-word}'
  + 'table.ck-field thead th{background:#e9eef5;color:#1a4fa0;font-weight:bold}'
  + 'table.ck-field thead tr:first-child th{border-bottom:2px solid #1a4fa0}'
  + 'table.ck-field .hp-rlabel{background:#f3f3f3;font-weight:bold;width:44px;white-space:nowrap}'
  + 'table.ck-field .ck-trial{height:24px;background:#fff}'
  + '.ck-note{text-align:center;color:#888;font-size:11px;margin:6px 0 0}'
  + ckHjCss(10, '2px 1px', 22, 10)
  + ckHjLandCss(16, 10, 10)
  + 'tr,table{page-break-inside:avoid}'
  // Word 的每个 WordSectionN 由 downloadWord 按「连续同方向的页」动态生成，
  // 这里不再写死 WordSection1，才能在同一份 .doc 里混排竖版与横版（跳高）。
  // A4 可用高度 = 841.9 - 39.7×2 = 762.5pt；页面表格取 700pt、每个 slot 350pt，留足余量。
  // 横版跳高页：A4 横向可用 595.3 - 39.7×2 = 515.9pt，页面表格取 470pt。
  + CHECKIN_LAYOUT_CSS.replace(/238mm/g, '700pt').replace(/119mm/g, '350pt').replace(/160mm/g, CK_LAND_WORD_H).replace(/14mm/g, '20pt')
  + '.ck-landwrap{page:auto}';   // Word 用 WordSectionN 分节，清掉浏览器命名页属性避免多切一节
  // 把「连续同方向的检录单页」合成一个 Word 节：竖版节 / 横版节各自对应 @page WordSectionN，
  // 这样一份 .doc 里只有跳高是横向，其余项目仍是纵向。
  function wordCheckinSections(html) {
    var chunks = String(html).split(/(?=<div class="ck-pgwrap)/);
    var prefix = chunks.shift() || '';
    var groups = [], cur = null;
    chunks.forEach(function (c) {
      var land = c.indexOf('ck-landwrap') >= 0;
      if (!cur || cur.land !== land) { cur = { land: land, parts: [c] }; groups.push(cur); }
      else cur.parts.push(c);
    });
    if (!groups.length) groups.push({ land: false, parts: [prefix] }), prefix = '';
    var css = '', body = '';
    groups.forEach(function (g, i) {
      var n = i + 1, size = g.land ? '841.9pt 595.3pt' : '595.3pt 841.9pt';
      css += '@page WordSection' + n + '{size:' + size + ';margin:39.7pt 39.7pt 39.7pt 39.7pt}div.WordSection' + n + '{page:WordSection' + n + '}';
      body += '<div class="WordSection' + n + '">' + g.parts.join('') + '</div>';
    });
    return { css: css, html: prefix + body };
  }
  // §6.80：拆出可独立验证的纯函数，打印视图与测试页共用同一份 Word 文档正文。
  function wordDocHtml(bodyHtml, title) {
    // Word 的 HTML 导入有两个坑：
    // ① 把无单位 height 属性当 **pt**（原 899pt 超过 A4 可用 762.5pt，一组就被拆到两页），
    //    且忽略 mm 的 CSS 高度 → 统一换算成 pt：页面 700pt / 每个 slot 350pt / slot 内边距 20pt。
    // ② 检录单的每个 ck-page 表格已固定 700pt，Word 会自然「一页一个表格」；
    //    此时再插独立分页段落反而会在表格之间多切一个空白页（Chrome 实测 4 页变 5 页）。
    //    故检录单删除独立分页符，靠页面表格高度分页；其它导出仍用带内容的 mso 分页段落
    //    （Word 会忽略空 div 上的分页属性）。
    var raw = String(bodyHtml || '');
    var isCheckin = raw.indexOf('class="ck-page') >= 0;
    var html = raw
      .replace(/<div class="pb[^"]*"><\/div>/g, isCheckin ? '' :
        '<p class="pb" style="page-break-after:always;mso-page-break-after:always;margin:0;height:1px;font-size:1px;line-height:1px">&nbsp;</p>')
      .replace(/height="899"/g, 'height="700"')
      .replace(/height="450"/g, 'height="350"')
      .replace(/height="605"/g, 'height="470"')
      .replace(/height:238mm/g, 'height:700pt')
      .replace(/height:119mm/g, 'height:350pt')
      .replace(/height:160mm/g, 'height:' + CK_LAND_WORD_H)
      .replace(/padding:14mm 0/g, 'padding:20pt 0');
    // 检录单：只有出现横版跳高页才需要分节；纯竖版仍保持原来的单节结构，避免任何回归。
    var sec = isCheckin
      ? wordCheckinSections(html)
      : { css: '@page WordSection1{size:595.3pt 841.9pt;margin:39.7pt 39.7pt 39.7pt 39.7pt}div.WordSection1{page:WordSection1}', html: '<div class="WordSection1">' + html + '</div>' };
    var doc = '<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><title>' + esc(title || '导出') + '</title><style>' + PRINT_WORD_CSS + sec.css + '</style></head><body>' + sec.html + '</body></html>';
    return doc;
  }
  function downloadWord(bodyHtml, title) {
    download((title || '导出') + '.doc', wordDocHtml(bodyHtml, title), 'application/msword');
  }
  function buildPrintXlsx(kind, st) {
    if (kind === 'certificates') return null;
    if (kind === 'teamscores' || kind === 'teamscoresAll') {
      var onlyKey = (kind === 'teamscores') ? standingsBoardKey : null;
      var boards = D.computeTeamScores(st), medals = D.computeMedals(st);
      if (onlyKey) {
        boards = boards.filter(function (b) { return b.category === onlyKey; });
        medals = medals.filter(function (b) { return b.category === onlyKey; });
      }
      var name = st.meet ? st.meet.name : '';
      var aoa = [[(name || '实时积分榜') + (onlyKey ? ' · ' + boardGroupName(onlyKey) : ' · 全部大组')]];
      boards.forEach(function (b) {
        aoa.push([b.category]);
        aoa.push(['排名', '代表队', '总分', '破纪录加分', '违规扣分']);
        var xRank = {}; b.rows.forEach(function (t, i) { xRank[t.teamId] = i + 1; });
        sortedTeamRows(b.rows).forEach(function (t) { aoa.push([xRank[t.teamId] || '', t.teamName, roundPoints(t.points), roundPoints(t.recordBonus || 0), t.penalty ? ('-' + roundPoints(t.penalty)) : 0]); });
        aoa.push([]);
        var names = b.eventNames || [];
        if (names.length) {
          aoa.push([b.category + ' · 各项目名次人数']);
          aoa.push(['代表队'].concat(names).concat(['合计']));
          sortedTeamRows(b.rows).forEach(function (t) {
            var ec = t.eventCounts || {}, total = 0, row = [t.teamName];
            names.forEach(function (n) { var c = ec[n] || 0; total += c; row.push(c); });
            row.push(total);
            aoa.push(row);
          });
          aoa.push([]);
        }
      });
      medals.forEach(function (b) {
        aoa.push([b.category + ' · 奖牌榜']);
        aoa.push(['排名', '代表队', '金牌', '银牌', '铜牌', '四~六', '合计']);
        b.rows.forEach(function (t, i) { aoa.push([i + 1, t.teamName, t.gold, t.silver, t.bronze, t.fourToSix, t.gold + t.silver + t.bronze + t.fourToSix]); });
        aoa.push([]);
      });
      return aoa;
    }
    var name = st.meet ? st.meet.name : '';
    if (kind === 'orderbook') return buildOrderbookSheet(st);  // §6.80：带三段分页与大标题样式
    if (kind === 'schedule') {
      var d = D.buildSchedulePrint(st), aoa = [[name || '日程表']];
      d.forEach(function (u) {
        aoa.push([u.unitLabel || u.unit.name]);
        aoa.push(['顺序', '项目', '赛次', '备注']);
        u.events.forEach(function (e) { aoa.push([e.seq, (e.subGroup ? e.subGroup + ' ' : '') + e.name + (e.participant ? ' ' + e.participant : ''), e.round, '']); });
        aoa.push([]);
      });
      return aoa;
    }
    if (kind === 'grouping') {
      var d = D.buildGroupingPrint(st), aoa = [[name || '竞赛分组']];
      d.forEach(function (u) {
        aoa.push([u.unitLabel || u.unit]);
        var seq = 0;
        u.categories.forEach(function (cat) {
          if (!cat.events.length) return;
          aoa.push([cat.label]);
          cat.events.forEach(function (e) {
            seq++;
            var head = e.isFinalShell ? e.qualifierCount : e.athleteCount;
            aoa.push([(seq < 10 ? '0' + seq : seq) + '、' + e.title + '　' + head + e.unitLabel + ' ' + e.groupCount + '组']);
            if (e.isFinalShell) return;
            e.heats.forEach(function (hh) {
              if (e.isRelay) {
                var maxLane = e.laneCount || 8, laneMap = {}; hh.entries.forEach(function (en) { if (en.lane != null) laneMap[en.lane] = en; });
                var hr = ['道次']; for (var L = 1; L <= maxLane; L++) hr.push(L); aoa.push(hr);
                var r1 = ['第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组']; for (L = 1; L <= maxLane; L++) { var e1 = laneMap[L]; r1.push(e1 ? e1.team : ''); } aoa.push(r1);
                return;
              }
              var noLane = e.noLane || cat.type === 'field';
              if (noLane) {
                var entries = hh.entries, n = entries.length;
                for (var c = 0; c < n; c += 8) {
                  var chunk = entries.slice(c, c + 8), from = c + 1, to = c + chunk.length;
                  var hr2 = ['顺序']; for (var ci = 0; ci < chunk.length; ci++) hr2.push(from + ci); aoa.push(hr2);
                  var r1 = ['第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组' + (n > 8 ? '（' + from + '-' + to + '）' : '')]; chunk.forEach(function (en) { r1.push(en ? en.number : ''); }); aoa.push(r1);
                  var r2 = ['']; chunk.forEach(function (en) { r2.push(en ? en.name : ''); }); aoa.push(r2);
                  var r3 = ['']; chunk.forEach(function (en) { r3.push(en ? en.team : ''); }); aoa.push(r3);
                }
              } else {
                var maxLane = e.laneCount || 8, laneMap = {}; hh.entries.forEach(function (en) { if (en.lane != null) laneMap[en.lane] = en; });
                var hr = ['道次']; for (var L = 1; L <= maxLane; L++) hr.push(L); aoa.push(hr);
                var r1 = ['第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组']; for (L = 1; L <= maxLane; L++) { var e1 = laneMap[L]; r1.push(e1 ? e1.number : ''); } aoa.push(r1);
                var r2 = ['']; for (L = 1; L <= maxLane; L++) { var e2 = laneMap[L]; r2.push(e2 ? e2.name : ''); } aoa.push(r2);
                var r3 = ['']; for (L = 1; L <= maxLane; L++) { var e3 = laneMap[L]; r3.push(e3 ? e3.team : ''); } aoa.push(r3);
              }
            });
          });
        });
      });
      return aoa;
    }
    if (kind === 'roster') {
      var d = D.buildTeamRosterPrint(st), aoa = [[name || '代表队名单']];
      d.forEach(function (t) {
        aoa.push([t.team]);
        var staff = [];
        if (t.leader) staff.push('领队：' + t.leader);
        if (t.coach) staff.push('教练：' + t.coach);
        if (staff.length) aoa.push([staff.join('  ')]);
        ['男', '女', '混合'].forEach(function (g) {
          var ms = t.members.filter(function (m) { return (g === '混合') ? (m.gender !== '男' && m.gender !== '女') : (m.gender === g); });
          if (!ms.length) return;
          aoa.push([g + '（' + ms.length + '人）']);
          aoa.push(['号码', '姓名', '子组', '报名项目']);
          ms.forEach(function (m) { aoa.push([m.number, m.name, m.subGroup, m.events]); });
        });
        aoa.push([]);
      });
      return aoa;
    }
    if (kind === 'bulletin') {
      var d = D.buildResultsBulletin(st), aoa = [[name || '成绩公告']];
      d.forEach(function (g) { aoa.push([g.eventName + ' ' + g.subGroupName]); aoa.push(['名次', '号码', '姓名', '代表队', '成绩', '破纪录']); g.rows.forEach(function (x) { aoa.push([x.rank, x.number, x.name, x.team, x.value, x.isRecord ? '★' : '']); }); aoa.push([]); });
      return aoa;
    }
    if (kind === 'checkin') {
      // Excel 与打印稿共用 planCheckinPages 的页规划，并额外把每页「填满」到固定高度：
      // 每页 720pt（A4 上下 0.5" 边距后可用约 770pt），两个半页各 360pt，
      // 每组内容在自己的半页里垂直居中 —— 与打印稿「两组上下平均分配一张 A4」完全一致。
      var d = D.buildCheckinPrint(st);
      // §6.89：竖版改为「一逻辑列 = 一物理列」，物理列数随本 sheet 的最大逻辑列数动态确定，
      // 每列等宽、合计约 100 列宽单位（A4 竖版可打印宽约 102 单位），使 fitToWidth 缩放回到 ~100%：
      // 字不再被缩到 56%、表格横向铺满纸宽、720pt 的两半页版式也不再被等比压成半页高。
      // 跳高横版仍是独立 sheet，§C.31 起为 40 列 xlColsLand（26 高度格单列 2.6），口径同步。
      // §C.31：跳高高度空白格 22→26，横版物理列数 36→40（前四列压缩）；
      // 前四列 [6,9,12,14] 合计 41（原 54），腾出的宽度给 36 个 2.6 窄列，总宽仍≈134 铺满 A4 横版。
      var HJ_HC = 26, NC = 4 + HJ_HC + 10, xlColsLand = [6, 9, 12, 14];
      for (var xc = 4; xc < NC; xc++) xlColsLand.push(2.6);
      // §6.90：WPS 打印预览显示 100 单位列宽被 fitToWidth 缩到 83% 才放得进 A4，
      // 反推一页实际可容纳约 83 列宽单位。把总宽设为 83 使缩放回到 ~100%，字不再被缩小；
      // 配合「按逻辑列数拆分 sheet」消除空列，表格恰好铺满纸宽、右侧不再大片留白。
      var XL_PORTRAIT_TOTAL = 83;    // 竖版所有列宽之和（列宽单位），≈WPS A4 单页可容纳宽度
      function portraitCols(n) {    // n 个等宽列，合计 XL_PORTRAIT_TOTAL
        var a = [], w = XL_PORTRAIT_TOTAL / n;
        for (var i = 0; i < n; i++) a.push(Math.round(w * 100) / 100);
        return a;
      }
      function unitLogCols(b) {     // 一个单元的逻辑列数
        if (b.kind === 'highjump') return 4 + (b.heightCols || 26) + 3;
        // §C.30：跳远类多一列「预赛最好成绩」→ 13 列；其余田赛仍 12 列。
        // §C.31：仰卧起坐只留一列「最终成绩」→ 6 列（顺序/号码/姓名/单位/最终成绩/名次）。
        if (b.kind === 'field') return b.singleScore ? 6 : (b.prelimBest ? 13 : 12);
        return 1 + (b.cols || []).length;   // track
      }
      // 两组在上下半页内各自「向外偏移」，加大中间空白便于打印后剪裁（§6.94）：
      // 上半组上移、下半组下移各 XL_GAP_BOOST pt，两组间隔增加 2×boost；
      // 半页总高仍 360、整页仍 720、rowBreaks 不变，只是把组内留白在半页内重新分配。
      // 偏移量按每组内容高度自动限幅，保证不越出半页、不与邻组重叠；空半页（无内容）不偏移。
      var XL_PAGE_H = 720, XL_HALF = 360, XL_GAP_BOOST = 26;
      // A4 横向可用高度 = 595.3 - 36×2 = 523pt，整页取 480pt；横向跳高行高相应压缩到 18pt，
      // 保证 20 人 + 表头 + 签字行仍落在同一页（与打印稿 20 人/页一致）。
      var XL_LAND_PAGE_H = 480, XL_HJ_LAND_ROW = 18;
      function C(v, s) { return { v: v == null ? '' : String(v), s: s || 0 }; }
      function mkRow(cells, ht, nc) {
        var vals = [], stys = [];
        for (var c = 0; c < nc; c++) { var x = cells[c] || C('', 0); vals.push(x.v); stys.push(x.s); }
        return { v: vals, s: stys, h: ht || 22 };
      }
      // 逻辑列 → 物理列区间；跨区间的列在 Excel 里用 mergeCells 合成一格。
      // 竖版：一逻辑列 = 一物理列（不再拆 4 窄列合并），列宽在 portraitCols 里按列数均分铺满页宽。
      // 跳高横版：§C.31 起 26 高度格单列 + 尾部 3 组合并，nc 相应为 40。
      function gridFor(b, nc) {
        var L = [[0, 0], [1, 1], [2, 2], [3, 3]];
        if (b.kind === 'highjump') {
          var HC = b.heightCols || 26;
          for (var i = 0; i < HC; i++) L.push([4 + i, 4 + i]);
          L.push([4 + HC, 4 + HC + 3], [4 + HC + 4, 4 + HC + 6], [4 + HC + 7, 4 + HC + 9]);
          L[L.length - 1][1] = nc - 1;
        } else {
          var n = unitLogCols(b);
          for (var j = 4; j < n; j++) L.push([j, j]);
        }
        return L;
      }
      function unitRows(u, land, nc) {
        var b = u.b, rows = [], mgs = [], G = gridFor(b, nc);
        var hjLand = !!(land && b.kind === 'highjump');
        // cells 用「逻辑列」书写，这里翻译成物理列并自动合并；xm 是显式的物理列跨列合并（表头分组等）。
        function add(cells, ht, xm) {
          var r = rows.length, covered = {}, cross = [];
          (xm || []).forEach(function (m) {
            cross.push([m[0], m[1]]);
            G.forEach(function (L, j) { if (L[0] >= m[0] && L[1] <= m[1]) covered[j] = true; });
          });
          var phys = [];
          for (var p = 0; p < nc; p++) phys.push(C('', 0));
          cells.forEach(function (cell, j) {
            if (!G[j]) return;
            var L = G[j], x = cell || C('', 0);
            phys[L[0]] = x;
            for (var q = L[0] + 1; q <= L[1]; q++) phys[q] = C('', x.s);
            if (L[1] > L[0] && !covered[j]) mgs.push({ r: r, c1: L[0], c2: L[1] });
          });
          cross.forEach(function (m) { mgs.push({ r: r, c1: m[0], c2: m[1] }); });
          rows.push({ v: phys.map(function (x) { return x.v; }), s: phys.map(function (x) { return x.s; }), h: ht || 22 });
        }
        var full = [[0, nc - 1]];
        add([C(b.title, 1)], hjLand ? 30 : 36, full);
        add([C(checkinUnitSub(u), 2)], hjLand ? 22 : 26, full);
        if (b.kind === 'track') {
          var head = [C(b.cornerLabel || '道次', 4)];
          (b.cols || []).forEach(function (c) { head.push(C(c.laneLabel, 3)); });
          add(head, 28);
          var lines = b.isRelay
            ? [['代表队', function (c) { return c.team; }]]
            : [['号码', function (c) { return c.number; }], ['姓名', function (c) { return c.name; }], ['单位', function (c) { return c.team; }]];
          lines.forEach(function (L) {
            var rr = [C(L[0], 4)];
            (b.cols || []).forEach(function (c) { rr.push(C(L[1](c), 5)); });
            add(rr, 30);
          });
          ['成绩', '名次', '备注'].forEach(function (label) {
            var rr = [C(label, 4)];
            (b.cols || []).forEach(function () { rr.push(C('', 5)); });
            add(rr, 36);
          });
        } else if (b.kind === 'field') {
          var tw = b.trialWord || '试跳', hasFinal = !!b.hasFinal;
          // §C.30：跳远类多一列「预赛最好成绩」，成绩列改称「最终成绩」。
          // §C.31：预赛最好成绩移到预赛试跳与决赛试跳之间；仰卧起坐只留一列「最终成绩」。
          var prelimBest = !!b.prelimBest, singleScore = !!b.singleScore;
          if (singleScore) {
            add([C('顺序', 4), C('号码', 3), C('姓名', 3), C('单位', 3), C('最终成绩', 3), C('名次', 3)], 30);
            add([C('', 4), C('', 3), C('', 3), C('', 3), C('', 3), C('', 3)], 26);
            var sEntries = b.entries || [], sCount = Math.max(u.to - u.from, u.rows || 0);
            for (var sfi = 0; sfi < sCount; sfi++) {
              var sen = sEntries[u.from + sfi];
              add([C(sen ? u.from + sfi + 1 : '', 5), C(sen ? sen.number : '', 5),
                C(sen ? sen.name : '', 5), C(sen ? sen.team : '', 5), C('', 5), C('', 5)], 28);
            }
          } else {
            var h1 = [C('顺序', 4), C('号码', 3), C('姓名', 3), C('单位', 3), C('预赛' + tw, 3), C('', 3), C('', 3)];
            var mg = [];
            if (prelimBest) h1.push(C('预赛最好成绩', 3));
            if (hasFinal) { h1.push(C('决赛' + tw, 3), C('', 3), C('', 3)); }
            h1.push(C(prelimBest ? '最终成绩' : '最好成绩', 3), C('名次', 3));
            // 合并段位置随插入列顺延：预赛=4..6；有预赛最好时决赛=8..10，否则=7..9。
            if (hasFinal) mg = prelimBest ? [[G[4][0], G[6][1]], [G[8][0], G[10][1]]] : [[G[4][0], G[6][1]], [G[7][0], G[9][1]]];
            else mg = [[G[4][0], G[6][1]]];
            add(h1, 30, mg);
            var h2 = [C('', 4), C('', 3), C('', 3), C('', 3), C('①', 3), C('②', 3), C('③', 3)];
            if (prelimBest) h2.push(C('', 3));
            if (hasFinal) h2.push(C('①', 3), C('②', 3), C('③', 3));
            h2.push(C('', 3), C('', 3));
            add(h2, 26);
            // 与打印稿一致：本页固定 20 行，人数不足时补带框空白行，表格线铺满整页。
            var fEntries = b.entries || [], fCount = Math.max(u.to - u.from, u.rows || 0);
            for (var fi = 0; fi < fCount; fi++) {
              var fen = fEntries[u.from + fi];
              var rr = [C(fen ? u.from + fi + 1 : '', 5), C(fen ? fen.number : '', 5),
                C(fen ? fen.name : '', 5), C(fen ? fen.team : '', 5)];
              if (prelimBest) rr.push(C('', 5));
              for (var t = 0; t < (hasFinal ? 6 : 3); t++) rr.push(C('', 5));
              rr.push(C('', 5), C('', 5));
              add(rr, 28);   // 固定 20 行，行高 28pt，手写空间与打印稿一致
            }
          }
        } else if (b.kind === 'highjump') {
          var HC = b.heightCols || 26;
          var hh = [C('序号', 4), C('号码', 3), C('姓名', 3), C('单位', 3)];
          for (var hhi = 0; hhi < HC; hhi++) hh.push(C('', 3));
          hh.push(C('成绩', 3), C('名次', 3), C('备注', 3));
          add(hh, hjLand ? 26 : 30);
          // 横版跳高同样固定 20 行：人数不足补带框空白行，行高按 20 行压到 18pt 保证一页放得下。
          var hEntries = b.entries || [], hCount = Math.max(u.to - u.from, u.rows || 0);
          for (var hi = 0; hi < hCount; hi++) {
            var hen = hEntries[u.from + hi];
            var rr = [C(hen ? u.from + hi + 1 : '', 5), C(hen ? hen.number : '', 5),
              C(hen ? hen.name : '', 5), C(hen ? hen.team : '', 5)];
            for (var hr = 0; hr < HC; hr++) rr.push(C('', 5));
            rr.push(C('', 5), C('', 5), C('', 5));
            add(rr, hjLand ? XL_HJ_LAND_ROW : 28);
          }
          // 底部签字行：左 / 中 / 右三处，与打印稿一致
          var sg = [];
          for (var si = 0; si < 4 + HC + 3; si++) sg.push(C('', 0));
          sg[0] = C('田赛裁判长：', 0);
          sg[4 + Math.floor(HC / 2)] = C('主裁判：', 0);
          sg[4 + HC - 1] = C('记录员：', 0);
          add(sg, hjLand ? 18 : 22);
        }
        var h = 0; rows.forEach(function (r) { h += r.h; });
        return { rows: rows, mgs: mgs, h: h };
      }
      // 一个 sheet = 连续若干张同方向的页；纵向页 720pt，横向跳高页 480pt。
      function buildSheet(pgs, land, forcedNC) {
        var aoa = [], xlSty = [], xlHt = [], xlMg = [], xlBrk = [];
        var pageH = land ? XL_LAND_PAGE_H : XL_PAGE_H;
        // §6.90：竖版 sheet 的列数由调用方按「逻辑列数分组」传入（forcedNC），
        // 保证同一 sheet 内所有单元列数一致——径赛9列自己一张、田赛12列自己一张，
        // 表格铺满整张纸宽、不再出现「9列表格塞进12列 sheet → 右边空3列」。
        // 一逻辑列一物理列、列宽均分铺满页宽；跳高横版固定 36 列。
        var sheetNC = NC;
        if (!land) {
          sheetNC = forcedNC || 0;
          if (!sheetNC) {
            pgs.forEach(function (pg) { (pg || []).forEach(function (u) { if (u) sheetNC = Math.max(sheetNC, unitLogCols(u.b)); }); });
          }
          if (sheetNC < 6) sheetNC = 6;
        }
        function pushRows(rs, mgs) {
          var base = aoa.length;
          rs.forEach(function (r) { aoa.push(r.v); xlSty.push(r.s); xlHt.push(r.h); });
          (mgs || []).forEach(function (m) { xlMg.push({ s: { r: base + m.r, c: m.c1 }, e: { r: base + m.r, c: m.c2 } }); });
        }
        // 单个行高上限 409pt；页数少、内容短的页需要补很多空白时拆成多行，保证整页仍填满
        function pad(h) {
          h = Math.round(h);
          while (h >= 1) { var chunk = Math.min(300, h); pushRows([mkRow([], chunk, sheetNC)], []); h -= chunk; }
        }
        pgs.forEach(function (pg, pi) {
          if (pg.length === 1 && pg[0].full) {
            // 田赛/跳高整页：顶部对齐（与打印稿 ck-full 一致），底部补足到整页高度
            var fu = unitRows(pg[0], land, sheetNC);
            pushRows(fu.rows, fu.mgs);
            pad(pageH - fu.h);
          } else {
            // 普通页固定两个半页（各 360pt）。§6.94：两组各向半页「外侧」偏移 XL_GAP_BOOST，
            // 中间留白 = 上组底部 pad + 下组顶部 pad，较居中时增加 2×boost，便于打印后剪裁。
            // 半页高度不变（top + 内容 + 底部 pad 恒 = 360），整页仍 720、rowBreaks 不变。
            for (var si = 0; si < 2; si++) {
              var uh = pg[si] ? unitRows(pg[si], land, sheetNC) : null;
              var ch = uh ? uh.h : 0, slack = Math.max(0, XL_HALF - ch);
              var base = slack / 2;                                             // 居中时的上/下留白
              var boost = uh ? Math.min(XL_GAP_BOOST, base) : 0;                 // 限幅：不越出半页、空半页不偏移
              var top = (si === 0) ? (base - boost) : (base + boost);             // 上半组上移、下半组下移
              pad(top);
              if (uh) pushRows(uh.rows, uh.mgs);
              pad(slack - top);
            }
          }
          if (pi < pgs.length - 1) xlBrk.push(aoa.length);   // 1-based 行号 = 本页最后一行
        });
        aoa.__styles = xlSty; aoa.__heights = xlHt; aoa.__merges = xlMg;
        aoa.__breaks = xlBrk; aoa.__cols = land ? xlColsLand : portraitCols(sheetNC); aoa.__nc = sheetNC;
        aoa.__orientation = land ? 'landscape' : 'portrait';
        return aoa;
      }
      // 方向变化时换一个 sheet（同一张工作表无法混用两种纸张方向），
      // sheet 顺序 = 打印页顺序，逐张打印即与打印稿一致。
      var xlPages = planCheckinPages(d), runs = [], cur = null;
      // §6.90：竖版 sheet 按「逻辑列数」再切分——径赛(1+道数) 与田赛(12) 列数不同，
      // 若混在同一 sheet，窄表只占前几列、右侧大片留白（用户截图反馈）。拆开后各自铺满纸宽。
      // 打印顺序不变：仍按页顺序依次成 sheet，逐张打印与打印稿一致。
      xlPages.forEach(function (pg) {
        var land = isCheckinLandPage(pg);
        var pgCols = 0;
        if (!land) (pg || []).forEach(function (u) { if (u) pgCols = Math.max(pgCols, unitLogCols(u.b)); });
        if (!cur || cur.land !== land || (!land && pgCols !== cur.cols)) {
          cur = { land: land, cols: pgCols, pages: [pg] }; runs.push(cur);
        } else cur.pages.push(pg);
      });
      var sheets = runs.map(function (r) { return buildSheet(r.pages, r.land, r.cols); });
      var first = sheets[0] || buildSheet([], false);
      first.__sheets = sheets.length ? sheets : [first];
      return first;
    }
    return null;
  }
  window.__printExportXlsx = function (kind) {
    try {
      var st = S0(), aoa = buildPrintXlsx(kind, st);
      if (!aoa) return;
      if (kind === 'checkin') {
        // 自带分页符的 xlsx：Excel 打印时与打印稿一致（一页两组、项目首组另起一页）
        download((st.meet ? st.meet.name : '竞赛检录单') + '.xlsx',
          new Blob([makeCheckinXlsxBytes(aoa)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
        return;
      }
      // §6.80：打印视图里的「导出 Excel」也要与导出中心一样带三段分页与大标题
      if (kind === 'orderbook') {
        download((st.meet ? st.meet.name : '秩序册') + '(A4).xlsx',
          new Blob([makeOrderbookXlsxBytes(aoa)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
        return;
      }
      // §6.112：代表队名单 Excel 走与 Word 同版式的自建写出器（每段合并 + 全居中，段间无分隔行）
      if (kind === 'roster') {
        download((st.meet ? st.meet.name : '代表队名单') + '.xlsx',
          new Blob([makePrintSheetXlsxBytes(buildRosterSheet(st))], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
        return;
      }
      // §6.111：竞赛分组 Excel 回退到 §6.110 之前的通用 SheetJS 导出路径（全居中版式导致打印预览列被压窄、内容截断）
      downloadXlsx((st.meet ? st.meet.name : '导出') + '.xlsx', aoa, 'Sheet1');
    } catch (e) { flash('导出Excel失败：' + e.message); }
  };
  window.__downloadWordFromPrint = function (bodyHtml, title) { try { downloadWord(bodyHtml, title); } catch (e) { flash('导出Word失败：' + e.message); } };

  on('genCert', function () { var list = D.buildCertificates(S0()); if (!list.length) { flash('暂无团体成绩，无法生成奖状'); return; } openPrint('团体奖状', list, 'certificates'); });
  on('printBulletin', function () { var data = D.buildResultsBulletin(S0()); if (!data.length) { flash('暂无决赛成绩'); return; } openPrint('成绩公告', data, 'bulletin'); });
  on('pOrderbook', function () { openPrint('秩序册', D.buildOrderbook(S0()), 'orderbook'); });

  /* ============================ 打印视图 ============================ */
  // §6.112：代表队名单打印/Word 版式——一个代表队的男/女/混合合为一张表，
  // 段间取消粗分隔行（§6.110 的 .roster-band 已去掉）让上下更紧凑，性别标签仍用 rowspan 纵跨本段。
  // 旧实现每段各自一张 <table>，段间两行边框叠在一起且列宽各自计算 → 分隔线上下错位。
  function buildRosterPrintHtml(d) {
    var s = '';
    d.forEach(function (t, ti) {
      s += '<h3 class="ob-team">' + (ti + 1) + '、 ' + esc(t.team) + '</h3>';
      var staff = [];
      if (t.leader) staff.push('领队：' + t.leader);
      if (t.coach) staff.push('教练：' + t.coach);
      if (staff.length) s += '<div class="ob-team-staff">' + esc(staff.join('　')) + '</div>';
      var segs = [['男', t.members.filter(function (m) { return m.gender === '男'; })],
                  ['女', t.members.filter(function (m) { return m.gender === '女'; })],
                  ['混合', t.members.filter(function (m) { return m.gender !== '男' && m.gender !== '女'; })]]
                 .filter(function (g) { return g[1].length > 0; });
      if (!segs.length) return;
      s += '<table class="roster-tbl" border="1" cellspacing="0" cellpadding="4" width="100%"><tbody>';
      segs.forEach(function (g) {
        var label = (g[0] === '男' ? '男子' : g[0] === '女' ? '女子' : '混合');
        var rows = Math.ceil(g[1].length / 2);
        for (var i = 0; i < g[1].length; i += 2) {
          s += '<tr>';
          if (i === 0) s += '<td class="roster-sec" rowspan="' + rows + '">' + esc(label) + '</td>';
          var a1 = g[1][i], a2 = g[1][i + 1];
          s += '<td class="roster-cell">' + (a1 ? (esc(a1.number) + '　' + esc(a1.name) + '　' + esc(a1.events)) : '') + '</td>';
          s += '<td class="roster-cell">' + (a2 ? (esc(a2.number) + '　' + esc(a2.name) + '　' + esc(a2.events)) : '') + '</td>';
          s += '</tr>';
        }
      });
      s += '</tbody></table>';
    });
    return s;
  }
  function openPrint(title, data, kind) {
    var st = S0();
    var exportable = (kind !== 'certificates' && kind !== 'heatresult');
    function section(k, d) {
      var s = '';
      if (k === 'roster') {
        s = buildRosterPrintHtml(d);
      } else if (k === 'schedule') {
        d.forEach(function (u) {
          s += '<h3 class="ob-sched-unit">' + esc(u.unitLabel || u.unit.name) + (u.unit && (u.unit.startTime || u.unit.endTime) ? ' ' + esc(u.unit.startTime || '') + '-' + esc(u.unit.endTime || '') : '') + '</h3>';
          s += '<table border="1" cellspacing="0" cellpadding="4" width="100%"><thead><tr><th>顺序</th><th>项目</th><th>赛次</th></tr></thead><tbody>';
          u.events.forEach(function (e) {
            if (e.groupLabel) s += '<tr class="grp-row"><td colspan="3"><b>' + esc(e.groupLabel) + '</b></td></tr>';
            s += '<tr><td>' + e.seq + '</td><td class="proj-cell">' + (e.subGroup ? esc(e.subGroup) + ' ' : '') + esc(e.name) + (e.participant ? ' <span class="proj-meta">' + esc(e.participant) + '</span>' : '') + '</td><td>' + esc(e.round) + '</td></tr>';
          });
          s += '</tbody></table>';
        });
      } else if (k === 'grouping') {
        d.forEach(function (u) {
          s += '<h2 class="ob-unit">' + esc(u.unitLabel || u.unit) + '</h2>';
          var seq = 0;
          u.categories.forEach(function (cat) {
            if (!cat.events.length) return;
            s += '<h3 class="ob-cat">' + esc(cat.label) + '</h3>';
            cat.events.forEach(function (e) {
              seq++;
              // 决赛/后续赛次空壳：显示上一轮录取队数/人数，不再显示「0人」和空表格
              var headCount = e.isFinalShell ? e.qualifierCount : e.athleteCount;
              s += '<div class="ob-event">' + (seq < 10 ? '0' + seq : seq) + '、' + esc(e.title) + '　' + headCount + e.unitLabel + ' ' + e.groupCount + '组</div>';
              if (e.isFinalShell) return; // 仅标题，不渲染表格
              e.heats.forEach(function (hh) {
                if (e.isRelay) {
                  // 接力：仅 道次 + 代表队（无 号码/姓名）
                  var maxLane = e.laneCount || 8, laneMap = {};
                  hh.entries.forEach(function (en) { if (en.lane != null) laneMap[en.lane] = en; });
                  s += '<table class="lane"><caption>第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组</caption><thead><tr><th>道次</th>';
                  for (var L = 1; L <= maxLane; L++) s += '<th>' + L + '</th>';
                  s += '</tr></thead><tbody><tr><td class="lbl">代表队</td>';
                  for (L = 1; L <= maxLane; L++) { var e1 = laneMap[L]; s += '<td>' + (e1 ? esc(e1.team) : '') + '</td>'; }
                  s += '</tr></tbody></table>';
                  return;
                }
                var noLane = e.noLane || cat.type === 'field'; // 田赛 或 抢道（不分道）：按 顺序 1..N 排列
                if (noLane) {
                  // 田赛/抢道：顺序 1..N，按 8 列一行换列为多个表，人多时不挤成一行
                  var entries = hh.entries, n = entries.length;
                  for (var c = 0; c < n; c += 8) {
                    var chunk = entries.slice(c, c + 8), from = c + 1, to = c + chunk.length;
                    s += '<table class="lane"><caption>第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组' + (n > 8 ? '（顺序' + from + '-' + to + '）' : '') + '</caption><thead><tr><th>顺序</th>';
                    chunk.forEach(function (en, ci) { s += '<th>' + (from + ci) + '</th>'; });
                    s += '</tr></thead><tbody>';
                    s += '<tr><td class="lbl">号码</td>'; chunk.forEach(function (en) { s += '<td>' + (en ? esc(en.number) : '') + '</td>'; }); s += '</tr>';
                    s += '<tr><td class="lbl">姓名</td>'; chunk.forEach(function (en) { s += '<td>' + (en ? esc(en.name) : '') + '</td>'; }); s += '</tr>';
                    s += '<tr><td class="lbl">代表队</td>'; chunk.forEach(function (en) { s += '<td>' + (en ? esc(en.team) : '') + '</td>'; }); s += '</tr>';
                    s += '</tbody></table>';
                  }
                } else {
                  // 带道次径赛：铺满全场道次（含空道），少人组也显示全部道次，上下对齐
                  var maxLane = e.laneCount || 8, laneMap = {};
                  hh.entries.forEach(function (en) { if (en.lane != null) laneMap[en.lane] = en; });
                  s += '<table class="lane"><caption>第' + (hh.no < 10 ? '0' + hh.no : hh.no) + '组</caption><thead><tr><th>道次</th>';
                  for (var L = 1; L <= maxLane; L++) s += '<th>' + L + '</th>';
                  s += '</tr></thead><tbody>';
                  s += '<tr><td class="lbl">号码</td>';
                  for (L = 1; L <= maxLane; L++) { var e1 = laneMap[L]; s += '<td>' + (e1 ? esc(e1.number) : '') + '</td>'; }
                  s += '</tr><tr><td class="lbl">姓名</td>';
                  for (L = 1; L <= maxLane; L++) { var e2 = laneMap[L]; s += '<td>' + (e2 ? esc(e2.name) : '') + '</td>'; }
                  s += '</tr><tr><td class="lbl">代表队</td>';
                  for (L = 1; L <= maxLane; L++) { var e3 = laneMap[L]; s += '<td>' + (e3 ? esc(e3.team) : '') + '</td>'; }
                  s += '</tr></tbody></table>';
                }
              });
            });
          });
        });
      } else if (k === 'result') {
        d.rows.forEach(function (x) { s += '<tr' + (x.rank <= 3 ? ' style="background:#fff7e6"' : '') + '><td>' + x.rank + '</td><td>' + esc(x.number) + '</td><td>' + esc(x.name) + '</td><td>' + esc(x.team) + '</td><td>' + esc(x.value) + '</td><td>' + (x.isRecord ? '★' : '') + '</td></tr>'; });
        s += '</tbody></table>';
      } else if (k === 'heatresult') {
        // 转置表：决赛→成绩公告（按名次排序，表头名次，不显道次）；预赛→竞赛检录单（晋级名单按决赛道次）
        var isCheckin = (d.mode === 'checkin');
        var rows = isCheckin
          ? (d.isRelay
              ? [['代表队', function (c) { return c.team; }, ''], ['成绩', function () { return ''; }, 'fill'], ['名次', function () { return ''; }, 'fill'], ['备注', function () { return ''; }, 'fill']]
              : [['号码', function (c) { return c.number; }, ''], ['姓名', function (c) { return c.name; }, ''], ['单位', function (c) { return c.team; }, ''], ['成绩', function () { return ''; }, 'fill'], ['名次', function () { return ''; }, 'fill'], ['备注', function () { return ''; }, 'fill']])
          : (d.isRelay
              ? [['代表队', function (c) { return c.team; }, ''], ['成绩', function (c) { return c.value; }, 'box'], ['纪录', function (c) { return c.recOn; }, 'rec'], ['加分', function (c) { return c.pts; }, 'pts']]
              : [['号码', function (c) { return c.number; }, ''], ['姓名', function (c) { return c.name; }, ''], ['单位', function (c) { return c.team; }, ''], ['成绩', function (c) { return c.value; }, 'box'], ['纪录', function (c) { return c.recOn; }, 'rec'], ['加分', function (c) { return c.pts; }, 'pts']]);
        if (!isCheckin) rows = rows.filter(function (r) { return r[0] !== '加分' || d.showPts; });
        s += '<div class="hp-title">' + esc(d.title) + '</div>';
        s += '<div class="hp-sub">' + esc(d.subtitle) + (d.unit && !isCheckin ? '　<span class="hp-unit">（单位：' + esc(d.unit) + (d.lower ? '，越小越好' : '，越大越好') + '）</span>' : '') + '</div>';
        s += '<table class="pt-heat"><thead><tr><th class="hp-corner">' + esc(d.cornerLabel) + '</th>';
        d.cols.forEach(function (c) { s += '<th>' + esc(c.laneLabel) + '</th>'; });
        s += '</tr></thead><tbody>';
        rows.forEach(function (r) {
          var label = r[0], get = r[1], cls = r[2];
          var trCls = (cls === 'pts' ? 'hp-row-pts' : (cls === 'fill' ? 'hp-fill' : ''));
          s += '<tr' + (trCls ? ' class="' + trCls + '"' : '') + '><th class="hp-rlabel">' + esc(label) + '</th>';
          d.cols.forEach(function (c) {
            var v = get(c);
            if (cls === 'box') s += '<td class="hp-box">' + esc(v) + '</td>';
            else if (cls === 'rank') s += '<td class="hp-rank">' + (v == null ? '<span class="muted">—</span>' : esc(String(v))) + '</td>';
            else if (cls === 'rec') s += '<td class="hp-rec">' + (v ? '<span class="tag ok">破纪录</span>' : '') + '</td>';
            else if (cls === 'pts') s += '<td class="hp-row-pts-cell"><span class="hp-pts-box">' + (v === '' || v == null ? '' : esc(String(v))) + '</span></td>';
            else s += '<td>' + esc(v == null ? '' : String(v)) + '</td>';
          });
          s += '</tr>';
        });
        s += '</tbody></table>';
      } else if (k === 'checkin') {
        // 竞赛检录单：按「页」排版。每页一张固定高度表格，两个 slot 各占 50% 且内容垂直居中，
        // 于是一张 A4 上的两组上下平均分配、组间间距加大；田赛按页容量排满第一页、放不下再顺延。
        // 同一份正文同时用于 Word / Excel，三者分页完全一致。
        var ckPages = planCheckinPages(data);
        ckPages.forEach(function (pg, pi) {
          // 竖版 ↔ 横版切换时，命名页本身就会强制分页，再插 .pb 会多出空白页；
          // 同方向相邻页仍用 .pb 明确断开。
          if (pi && isCheckinLandPage(ckPages[pi - 1]) === isCheckinLandPage(pg)) {
            // 两张连续横版页之间的分页符也必须属于横版命名页，否则 Chrome 会插入一张空白竖版页。
            s += '<div class="pb' + (isCheckinLandPage(pg) ? ' ck-landpb' : '') + '"></div>';
          }
          s += checkinPageHtml(pg);
        });
      } else if (k === 'bulletin') {
        d.forEach(function (g) {
          s += '<h3>' + esc(g.eventName) + ' · ' + esc(g.subGroupName) + '</h3><table border="1" cellspacing="0" cellpadding="4" width="100%"><thead><tr><th>名次</th><th>号码</th><th>姓名</th><th>代表队</th><th>成绩</th><th>破纪录</th></tr></thead><tbody>';
          g.rows.forEach(function (x) { s += '<tr' + (x.rank <= 3 ? ' style="background:#fff7e6"' : '') + '><td>' + x.rank + '</td><td>' + esc(x.number) + '</td><td>' + esc(x.name) + '</td><td>' + esc(x.team) + '</td><td>' + esc(x.value) + '</td><td>' + (x.isRecord ? '★' : '') + '</td></tr>'; });
          s += '</tbody></table>';
        });
      } else if (k === 'teamscores' || k === 'teamscoresAll') {
        var onlyKey = (k === 'teamscores') ? standingsBoardKey : null;
        s += teamBoardsAllHtml(d, onlyKey);
        s += '<h3 class="section-h">奖牌榜（实时）' + (onlyKey ? ' · ' + esc(boardGroupName(onlyKey)) : ' · 全部大组') + '</h3>';
        s += medalBoardsHtml(d, onlyKey ? { key: onlyKey } : null);
      } else if (k === 'certificates') {
        d.forEach(function (c) { s += '<div class="cert" style="border:3px double #c00;padding:24px;margin:12px 0;text-align:center;page-break-inside:avoid"><h2 style="margin:0 0 8px">' + esc(c.meetName) + '</h2><div style="font-size:20px;font-weight:bold;margin:8px 0">团 体 奖 状</div><div style="font-size:40px;color:#c00;margin:10px 0">第 ' + c.rank + ' 名</div><div style="font-size:24px;margin:8px 0"><b>' + esc(c.teamName) + '</b></div><div style="font-size:16px">团体总分 ' + c.points + ' 分</div><div style="margin-top:18px;font-size:13px;color:#666">特发此状，以资鼓励<br>' + esc(c.date) + '</div></div>'; });
      }
      return s;
    }
    var meetName = data && data.meet ? data.meet.name : title;
    var dateRange = '';
    if (data && data.meet) { var m = data.meet; var sd = m.startDate || '', ed = m.endDate || ''; dateRange = (sd && ed && sd !== ed) ? (sd + ' 至 ' + ed) : (sd || ed || ''); }
    var html = '<div class="print-only">';
    if (kind === 'orderbook') {
      // §6.80：三个单元各起一页，并在页首放居中大字标题。
      // 分页统一用显式的 <div class="pb">（而非 CSS page-break-before）：浏览器打印认 .pb，
      // 导出 Word 时 downloadWord 会把同样的 .pb 换成 mso 分页段落，三端才不会「打印分页、Word 不分页」。
      // 最后一个单元之后不加分页，避免末尾多出一张空白页。
      html += '<div class="ob-cover"><div class="ob-cover-inner"><div class="ob-emblem">★</div><h1>' + esc(meetName) + '</h1><div class="ob-sub">秩 序 册</div>' + (dateRange ? '<div class="ob-meta">' + esc(dateRange) + '</div>' : '') + '<div class="ob-note">各代表队留存 · 请勿遗失</div></div></div>';
      html += '<div class="pb"></div>';
      OB_PARTS.forEach(function (p, i) {
        html += '<div class="ob-section"><h1 class="ob-part-title">' + esc(p.title) + '</h1>' + section(p.key, data[p.key]) + '</div>';
        if (i < OB_PARTS.length - 1) html += '<div class="pb"></div>';
      });
    } else if (kind === 'heatresult' || kind === 'checkin') {
      // 转置表/竞赛检录单：标题由分组块自带（竞赛检录单 / 成绩公告），不再重复输出通用 print-title，避免预赛出现冗余的“成绩公告”行
      html += section(kind, data);
    } else {
      html += '<h2 class="print-title">' + esc(title) + '</h2>' + section(kind, data);
    }
    html += '</div>';
    var w = window.open('', '_blank'); if (!w) { flash('请允许弹出窗口以打印'); return; }
    w.document.write('<html><head><title>' + title + '</title><style>'
      + 'body{font-family:"Microsoft YaHei","PingFang SC","Hiragino Sans GB","Heiti SC",sans-serif;color:#111;font-size:14px}'
      + '.ob-cover{display:flex;align-items:center;justify-content:center;text-align:center;min-height:200mm}'
      + '.ob-cover-inner .ob-emblem{font-size:50px;color:#b00;line-height:1}'
      + '.ob-cover-inner h1{font-size:36px;margin:16px 0 4px;letter-spacing:3px}'
      + '.ob-sub{font-size:24px;letter-spacing:10px;margin:8px 0 16px}'
      + '.ob-meta{font-size:16px;color:#555}'
      + '.ob-note{margin-top:48px;font-size:14px;color:#888}'
      + '.ob-part-title{font-size:34px;line-height:1.3;text-align:center;font-weight:bold;letter-spacing:8px;color:#111;margin:0 0 22px;padding:10px 0 14px;border-bottom:3px double #b00;page-break-after:avoid}'
      + 'table{border-collapse:collapse;margin:10px 0 18px;width:100%}'
      + 'th,td{border:1px solid #999;padding:5px 8px;font-size:14px}'
      + 'th{background:#f3f3f3}'
      + '.grp-row td{background:#eaf1ff;font-weight:bold;text-align:center;color:#1a4fa0;font-size:16px}'
      + '.sg-cap{font-weight:bold;color:#b00;margin:10px 0 2px;font-size:14px}'
      + 'h3{margin:16px 0 4px;font-size:15px;border-left:4px solid #b00;padding-left:8px}'
      + '.ob-sched-unit{font-size:22px;text-align:center;font-weight:bold;margin:16px 0 10px;letter-spacing:2px;border:0;padding-left:0;color:#111}'
      + '.ob-team{font-size:20px;text-align:left;font-weight:bold;margin:8px 0 2px}'
      + '.ob-team-staff{text-align:left;font-size:14px;color:#444;margin:0 0 4px}'
      + '.roster-tbl{border-collapse:collapse;width:100%;margin:2px 0 6px}'
      + '.roster-tbl td{border:1px solid #999;padding:4px 10px;vertical-align:middle;font-size:14px}'
      + '.roster-sec{background:#f3f3f3;font-weight:bold;text-align:center;width:96px;white-space:nowrap}'
      + '.roster-cell{text-align:left}'
      + '.proj-cell{text-align:left}'
      + '.proj-meta{float:right;color:#888;white-space:nowrap;font-weight:normal;margin-left:18px}'
      + '.print-title{font-size:30px;text-align:center;font-weight:bold;margin:6px 0 16px;letter-spacing:2px}'
      + 'table.lane{width:100%;table-layout:fixed}'
      + 'table.lane th,table.lane td{text-align:center;vertical-align:middle;overflow:hidden}'
      + 'table.lane th:first-child,table.lane td:first-child{width:60px;background:#f7f7f7;font-weight:bold}'
      + 'table.lane caption{font-weight:bold;text-align:left;padding:4px 0;font-size:14px}'
      + 'table.lane td.lbl{background:#f2f2f2;font-weight:bold;white-space:nowrap;text-align:center}'
      + '.ob-unit{font-size:26px;text-align:center;margin:18px 0 8px;font-weight:bold;letter-spacing:2px}'
      + '.ob-cat{font-size:24px;color:#b00;margin:14px 0 4px;font-weight:bold}'
      + '.ob-event{font-weight:bold;margin:10px 0 4px;font-size:18px}'
      + 'tr,table{page-break-inside:avoid}'
      + '.cert{box-sizing:border-box}'
      + '@page{size:A4;margin:14mm}'
      + '@page{@bottom-center{content:counter(page)" / "counter(pages);font-size:11px;color:#666}}'
      + '.print-toolbar{position:sticky;top:0;z-index:99;background:#fff;border-bottom:1px solid #ddd;padding:10px 14px;display:flex;align-items:center;gap:10px;box-shadow:0 1px 4px rgba(0,0,0,.08)}'
      + '.print-toolbar .pt-title{font-weight:bold;font-size:15px}'
      + '.print-toolbar .pt-spacer{flex:1}'
      + '.print-toolbar .pt-btn{font-size:14px;padding:7px 14px;border:1px solid #cdd7e5;background:#fff;border-radius:7px;cursor:pointer}'
      + '.print-toolbar .pt-btn:hover{background:#eef3ff}'
      + '.pt-copies-lbl{font-size:14px;color:#333}'
      + '.pt-copies{font-size:14px;padding:5px 8px;border:1px solid #cdd7e5;border-radius:7px;background:#fff}'
      + '.hp-title{font-size:30px;text-align:center;font-weight:bold;margin:6px 0 14px;letter-spacing:2px}'
      + '.hp-sub{font-size:16px;text-align:right;font-weight:bold;color:#000;margin:0 0 10px}'
      + '.hp-unit{font-size:13px;color:#666;font-weight:normal}'
      + 'table.pt-heat{border-collapse:collapse;width:100%;table-layout:fixed;margin-top:4px}'
      + 'table.pt-heat th,table.pt-heat td{border:1px solid #b8b8b8;text-align:center;vertical-align:middle;padding:9px 4px;font-size:15px;word-break:break-word}'
      + 'table.pt-heat thead th{background:#e9eef5;color:#1a4fa0;font-weight:bold}'
      + 'table.pt-heat .hp-corner{background:#e9eef5;color:#1a4fa0;font-weight:bold;width:64px;line-height:1.25;font-size:13px}'
      + 'table.pt-heat .hp-rlabel{background:#f3f3f3;font-weight:bold;text-align:center;width:64px;white-space:nowrap;font-size:14px}'
      + 'table.pt-heat .hp-fill td{padding-top:18px;padding-bottom:18px}'
      + 'table.pt-heat .hp-box{background:#fff}'
      + 'table.pt-heat .hp-rank{color:#1a4fa0;font-weight:bold}'
      + 'table.pt-heat .hp-rec .tag.ok{display:inline-block;background:#e23b3b;color:#fff;border-radius:4px;padding:1px 6px;font-size:12px;font-weight:bold;white-space:nowrap}'
      + 'table.pt-heat .hp-row-pts{background:#e7f0ff}'
      + 'table.pt-heat .hp-row-pts-cell .hp-pts-box{display:inline-block;background:#fff;border:1px solid #aecbf5;border-radius:6px;color:#1a4fa0;font-weight:bold;min-width:30px;padding:2px 8px}'
      + '.pb{page-break-after:always}'
      + '.ck-block{margin:0}'
      + 'table.ck-field{border-collapse:collapse;width:100%;margin-top:6px;table-layout:fixed;line-height:1.25}'
      // 每页降到 20 人后，把行高/字号放大，留足手写空间（用户反馈 30 人/页太挤）。
      + 'table.ck-field th,table.ck-field td{border:1px solid #b8b8b8;text-align:center;vertical-align:middle;padding:5px 3px;font-size:14px;word-break:break-word}'
      + 'table.ck-field thead th{background:#e9eef5;color:#1a4fa0;font-weight:bold}'
      + 'table.ck-field thead tr:first-child th{border-bottom:2px solid #1a4fa0}'
      + 'table.ck-field .hp-rlabel{background:#f3f3f3;font-weight:bold;width:54px;white-space:nowrap}'
      + 'table.ck-field .ck-trial{height:34px;background:#fff}'
      + '.ck-note{text-align:center;color:#888;font-size:14px;margin:8px 0 0}'
      + ckHjCss(13, '4px 1px', 30, 13)
      + ckHjLandCss(24, 12, 12)
      + CHECKIN_LAYOUT_CSS
      + '@media print{.print-toolbar{display:none}body{margin:0}}'
      + '</style></head><body>'
      + '<div class="print-toolbar" data-title="' + esc(title) + '"><span class="pt-title">' + esc(title) + '</span><span class="pt-spacer"></span>'
      + '<label class="pt-copies-lbl">份数</label><select id="ptCopies" class="pt-copies">' + (function () { var o = ''; for (var ci = 1; ci <= 10; ci++) o += '<option value="' + ci + '">' + ci + '</option>'; return o; })() + '</select>'
      + '<button class="pt-btn" onclick="__doPrint()">打印</button>'
      + (exportable ? '<button class="pt-btn" onclick="window.opener.__printExportXlsx(\'' + kind + '\')">导出 Excel</button>' : '')
      + (exportable ? '<button class="pt-btn" onclick="window.opener.__downloadWordFromPrint(document.querySelector(\'.print-only\').innerHTML, document.querySelector(\'.print-toolbar\').getAttribute(\'data-title\'))">导出 Word</button>' : '')
      + '<button class="pt-btn" onclick="window.close()">关闭</button></div>'
      + html
      + '<' + 'script>var __orig=document.querySelector(".print-only").innerHTML;function __doPrint(){var n=parseInt(document.getElementById("ptCopies").value||"1",10)||1;var out="";for(var i=0;i<n;i++){out+=__orig+(i<n-1?\'<div class="pb"></div>\':\'\');}document.querySelector(".print-only").innerHTML=out;window.print();}<' + '/script>'
      + '</body></html>');
    w.document.close();
  }

  /* ============================ 导航 / 头部 ============================ */
  function renderNav() {
    var nav = $('#nav'); nav.innerHTML = '';
    NAV.forEach(function (n, i) {
      var b = h('<button data-nav="' + n.key + '" class="' + (n.key === current ? 'active' : '') + '"><span class="nav-num">' + (i + 1) + '</span>' + esc(n.label) + '</button>');
      b.onclick = function () { go(n.key); };
      nav.appendChild(b);
    });
  }
  function renderHeader() {
    var m = S.getMeet();
    $('#meetTitle').textContent = m ? m.name : '尚未设置运动会';
    var meta = []; if (m) { if (m.location) meta.push(m.location); if (m.startDate) meta.push(m.startDate + (m.endDate && m.endDate !== m.startDate ? '~' + m.endDate : '')); }
    $('#meetMeta').textContent = meta.join(' · ');
    updateSaveBtn(); // §6.53：切换页面时同步顶栏「保存设置」的未保存状态
  }
  function go(key) { current = key; window.__selHeat = window.__selHeat; renderNav(); renderHeader();
    if (key === 'meet') renderMeet();
    else if (key === 'roster') renderRoster();
    else if (key === 'schedule') renderSchedule();
    else if (key === 'scoring') renderScoring();
    else if (key === 'standings') renderStandings();
    else if (key === 'results') renderResults();
    else if (key === 'records') renderRecords();
    else if (key === 'export') renderExport();
  }

  // 顶部按钮
  $('#btnStandings').onclick = function () { go('standings'); };
  $('#btnExportMenu').onclick = function () { go('export'); };
  function openRestorePicker() {
    // 重要：文件输入必须挂到 DOM，否则浏览器可能不弹对话框或 onchange 不触发
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '-9999px';
    document.body.appendChild(input);
    var cleanup = function () { if (input && input.parentNode) input.parentNode.removeChild(input); };
    input.onchange = function () {
      var f = input.files && input.files[0];
      if (!f) { cleanup(); return; }
      var reader = new FileReader();
      reader.onload = function (e) {
        var snap;
        try { snap = JSON.parse(e.target.result); }
        catch (err) { cleanup(); modal('导入失败', '<div class="banner bad">文件不是有效的 JSON 备份：' + esc(err.message) + '</div>', [{ label: '关闭' }]); return; }
        if (!snap || snap._app !== 'sports-meet-manager') { cleanup(); modal('导入失败', '<div class="banner bad">这不是「运动会管理系统」的备份文件，无法恢复。</div>', [{ label: '关闭' }]); return; }
        var m = snap.meet || {};
        var tCount = (snap.teams || []).length, aCount = (snap.athletes || []).length, sCount = (snap.scores || []).length;
        var msg = '即将用这份备份<b>完整覆盖</b>当前数据：<br>' +
          '· 运动会：<b>' + esc(m.name || '(未命名)') + '</b><br>' +
          '· 代表队 <b>' + tCount + '</b> 支 · 运动员 <b>' + aCount + '</b> 人 · 成绩 <b>' + sCount + '</b> 条<br>' +
          '· 覆盖后，当前电脑上原有数据将被替换。<br><br>' +
          '确认恢复这份备份？';
        modal('恢复备份', '<div class="banner warn">' + msg + '</div>', [
          { label: '取消', onClick: function () { cleanup(); closeModal(); } },
          {
            label: '确认恢复', cls: 'primary', onClick: function () {
              try {
                S.loadSnapshot(snap);
                workMeet = null; // 恢复后作废旧工作副本，回到初始设置页时从 Store 重新载入
                cleanup();
                flash('已恢复备份：' + tCount + ' 队 / ' + aCount + ' 人 / ' + sCount + ' 条成绩');
                closeModal();
                renderNav(); renderHeader(); if (current) go(current);
              } catch (err) { cleanup(); modal('导入失败', '<div class="banner bad">' + esc(err.message) + '</div>', [{ label: '关闭' }]); }
            }
          }
        ]);
      };
      reader.onerror = function () { cleanup(); modal('导入失败', '<div class="banner bad">读取文件失败，请重试。</div>', [{ label: '关闭' }]); };
      reader.readAsText(f);
    };
    input.click();
  }
  $('#btnRestore').onclick = function () {
    // 恢复前先确认是否有未保存的初始设置改动；有则提醒，避免静默覆盖丢失
    if (workMeetDirty()) {
      modal('恢复备份将覆盖未保存的初始设置', '<div class="banner warn">你在「初始设置」里还有未保存的修改，恢复备份会<b>直接覆盖</b>它们（这些修改既不会进入备份，也不会被保留）。确认仍要恢复？</div>', [
        { label: '取消', onClick: function () { closeModal(); } },
        { label: '仍要恢复', cls: 'primary', onClick: function () { closeModal(); openRestorePicker(); } }
      ]);
      return;
    }
    openRestorePicker();
  };

  // 初始化
  renderNav(); renderHeader(); go('meet');

  window.UI = { go: go, buildHeatPrintModel: buildHeatPrintModel, buildPrintXlsx: buildPrintXlsx, sheetLayoutFromAoa: sheetLayoutFromAoa, openPrint: openPrint, planCheckinPages: planCheckinPages, isCheckinLandPage: isCheckinLandPage, checkinUnitHtml: checkinUnitHtml, checkinSheetXml: checkinSheetXml, makeCheckinXlsxBytes: makeCheckinXlsxBytes,
    // §6.80 秩序册三端排版：暴露纯函数供端到端验证断言（不改变运行时行为）
    buildOrderbookAoa: buildOrderbookAoa, buildOrderbookSheet: buildOrderbookSheet, orderbookSheetXml: orderbookSheetXml, makeOrderbookXlsxBytes: makeOrderbookXlsxBytes, wordDocHtml: wordDocHtml, obPartTitles: OB_TITLES,
    // §6.110 代表队名单 Word 合并表 + roster Excel 居中版式（grouping 已于 §6.111 回退）：暴露纯函数供断言
    buildRosterPrintHtml: buildRosterPrintHtml, buildRosterSheet: buildRosterSheet,
    plainSheetXml: plainSheetXml, makePrintSheetXlsxBytes: makePrintSheetXlsxBytes, PRINT_WORD_CSS: PRINT_WORD_CSS,
    // §6.84 图片识别成绩：暴露纯函数与工作台入口供端到端验证断言（不改变运行时行为）
    OCR_PROMPT: OCR_PROMPT, ocrVisionBody: ocrVisionBody, ocrVisionText: ocrVisionText,
    ocrSanity: ocrSanity, ocrLooseFix: ocrLooseFix, ocrEnabled: ocrEnabled,
    openOcrImport: openOcrImport, ocrParse: ocrParse, ocrConfirm: ocrConfirm,
    // §6.115 预赛成绩改动后同步重排下一赛次（决赛）名单与道次：暴露供端到端断言
    refreshNextRoundAfterEdit: refreshNextRoundAfterEdit,
    // §6.116 破纪录闭环落库：暴露供端到端断言（不改变运行时行为）
    applyRecordClosure: applyRecordClosure };
})();
