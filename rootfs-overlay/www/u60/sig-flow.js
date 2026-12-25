// SPDX-License-Identifier: GPL-3.0-or-later
// Shared by LuCI and the mobile page. Never change or renumber the raw records.
(function (global) {
'use strict';
const normalize = name => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const num = x => Number.isInteger(x) ? x : null;

// Limits apply to saved rows and the on-disk output, not payload bytes or
// the size of the (possibly filtered) list window. A null ETA is intentional.
function captureCapacity(st = {}) {
  const valid = n => Number.isFinite(n) && n >= 0;
  const meter = (used, limit) => valid(used) && valid(limit) && limit > 0
    ? {used, limit, percent:Math.min(100, Math.floor(used * 1000 / limit) / 10)} : null;
  const records = meter(st.count, st.max_records), bytes = meter(st.output_bytes, st.byte_limit);
  const timer = st.running && st.duration_sec > 0 && valid(st.remaining_sec) ? st.remaining_sec : null;
  let eta = null;
  if (st.running && st.capture_ready !== false) {
    const limits = [records, bytes].filter(Boolean);
    if (limits.some(m => m.used >= m.limit)) eta = 0;
    else if (valid(st.capacity_eta_sec)) eta = st.capacity_eta_sec;
    else if (st.capacity_eta_sec === undefined) {
      const elapsed = valid(st.elapsed_sec) ? st.elapsed_sec : st.started_ts > 0 ? st.updated_ts - st.started_ts : 0;
      const remaining = limits.filter(m => m.used > 0).map(m => (m.limit - m.used) * elapsed / m.used);
      if (valid(elapsed) && elapsed > 0 && remaining.length) eta = Math.ceil(Math.min(...remaining));
    }
  }
  return {records, bytes, eta, timer};
}

const retentionCategories = [['paging','Paging'],['sib','SIB'],['mib','MIB'],['aux','AUX'],
  ['measurement','测量'],['critical','关键专用信令'],['other','其他']];
function retentionOf(st) {
  return (st.strategy === 'smart' || st.strategy === 'priority') && st.retention_v2 &&
    typeof st.retention_v2 === 'object' && !Array.isArray(st.retention_v2) ? st.retention_v2 : null;
}

// Before start, describe the selected policy. During capture never claim that
// an older collector is applying the new rules without a matching status.
function strategyHint(strategy, st = {}, t = s => s) {
  if (strategy !== 'smart' && strategy !== 'priority') return '';
  const smart = strategy === 'smart';
  const base = smart ? t('Paging 和 SIB 各限 20%，为专用信令预留 40%。') :
    t('Paging 和 SIB 各限 5%，为专用信令预留 80%。');
  const v = strategy === st.strategy && retentionOf(st);
  if (st.running && !v) return base;
  const interval = v ? v.paging_interval_ms : smart ? 2000 : 5000;
  const paging = Number.isFinite(interval) && interval > 0 ? `${t('同一小区 Paging 最短间隔')} ${interval/1000} s。` : '';
  return base + (v ? '' : t('新版：')) + paging + t('未匹配 AUX 仅保留稀疏样本，其余聚合。首份 MIB/SIB 可在公共区内超出分类上限，不占专用预留。测量报告在专用区内单独限额。');
}

const metricFormat = new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
const timingNames = {global_gap:'全局槽间隔',burst_gap:'连续轮询间隔',idle_gap:'等待后间隔',
  global_query:'全局查询',dedicated_query:'专槽查询',poll:'整轮查询'};

// Keep the disclosure, table rows and scroll containers alive across polls.
function renderMetrics(root, st, labels) {
  if (!root) return;
  const doc = root.ownerDocument;
  const add = (parent, tag, cls, text) => {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    parent.appendChild(el);
    return el;
  };
  const set = (el, v) => { if (el.textContent !== v) el.textContent = v; };
  const n = v => Number.isFinite(v) ? metricFormat.format(v) : '—';
  let ui = root.__metrics;
  if (!ui) {
    if (!doc.getElementById('u60-metric-style')) {
      const style = add(doc.head,'style');
      style.id = 'u60-metric-style';
      style.textContent = `
.u60-metric{container-type:inline-size;min-width:0;max-width:100%;font:13px/1.5 system-ui,'Microsoft YaHei',sans-serif;font-variant-numeric:tabular-nums;text-align:left;white-space:normal;--ml:#8496ad38}
.u60-metric [hidden]{display:none!important}
.u60-metric .sm-top{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,126px),1fr));gap:1px;border:1px solid var(--ml);border-radius:9px;overflow:hidden;background:#859bb00c}
.u60-metric .sm-value{padding:9px 14px;box-shadow:0 0 0 1px var(--ml);min-width:0;overflow-wrap:anywhere}
.u60-metric .sm-value span,.u60-metric .sm-meta span{font-size:12px;opacity:.8}
.u60-metric .sm-value strong{display:block;font:650 17px/1.45 system-ui,sans-serif;font-variant-numeric:tabular-nums;margin-top:2px;color:inherit}
.u60-metric .sm-warn{background:#e78a171a;box-shadow:inset 3px 0 #d98113}
.u60-metric .sm-meta{display:flex;flex-wrap:wrap;gap:5px 22px;margin:9px 1px;align-items:center}
.u60-metric .sm-meta>div{display:flex;gap:7px;align-items:baseline;flex-wrap:wrap}
.u60-metric .sm-meta b{font-weight:550;color:inherit}
.u60-metric details{padding:0;margin:0;border:0;background:none}
.u60-metric summary{display:list-item;cursor:pointer;list-style:revert;font-weight:650;font-size:14px;line-height:1.6;padding:6px 0;user-select:none}
.u60-metric summary::marker{color:#159b87}
.u60-metric .sm-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,455px),1fr));gap:14px;margin:5px 0 12px}
.u60-metric .sm-panel{min-width:0;overflow:hidden;border:1px solid var(--ml);border-radius:9px}
.u60-metric .sm-caption{display:flex;align-items:center;gap:8px;padding:10px 13px;font-weight:650;font-size:14px}
.u60-metric .sm-caption:before{content:'';width:3px;height:14px;border-radius:2px;background:#159b87}
.u60-metric .sm-caption span{font-size:12px;font-weight:400;opacity:.8;margin-left:auto}
.u60-metric .sm-scroll{overflow-x:auto;max-width:100%}
.u60-metric table.sm-table{display:table;width:100%;table-layout:auto;border-spacing:0;border-collapse:collapse;margin:0;padding:0;background:none;color:inherit;font:inherit;border:0;box-shadow:none}
.u60-metric .sm-table thead{display:table-header-group}.u60-metric .sm-table tbody{display:table-row-group}
.u60-metric .sm-table tr{display:table-row;background:none;border:none;box-shadow:none}
.u60-metric .sm-table :is(th,td){display:table-cell;white-space:nowrap;text-align:right;vertical-align:middle;padding:7px 12px;font:inherit;line-height:1.4;color:inherit;background:none;border:0;border-top:1px solid var(--ml);font-variant-numeric:tabular-nums}
.u60-metric .sm-table thead th{font-size:12px;font-weight:600;background:#8496ad14}
.u60-metric .sm-table th:first-child{text-align:left;font-weight:550}
.u60-metric .sm-time tr>:nth-child(3){background:#159b8712;font-weight:650}
.u60-metric .sm-logs tr>:nth-child(5){border-left:1px solid var(--ml)}
.u60-metric .sm-logs tbody th{font-family:ui-monospace,Consolas,monospace;letter-spacing:.03em}
.u60-metric .sm-table tbody tr:hover{background:#159b8712}
.u60-metric .sm-empty{opacity:.55}
.u60-metric .sm-foot{font-size:12px;line-height:1.6;padding:8px 12px;border-top:1px solid var(--ml);opacity:.8}
@container (max-width:540px){.u60-metric .sm-top{display:flex;flex-wrap:wrap}.u60-metric .sm-value{box-sizing:border-box;flex:1 1 45%}}
@container (max-width:540px){.u60-metric .sm-grid{gap:10px}.u60-metric .sm-table :is(th,td){padding:7px 5px;font-size:12px}.u60-metric .sm-meta{gap:4px 14px}.u60-metric .sm-value{padding:7px 10px}.u60-metric .sm-value strong{font-size:16px}.u60-metric .sm-caption{padding:8px 10px}}
`;
    }
    root.textContent = '';
    root.classList.add('u60-metric');
    const top = add(root,'div','sm-top'), meta = add(root,'div','sm-meta');
    const detail = add(root,'details');
    add(detail,'summary','', '采样间隔与分日志统计');
    const grid = add(detail,'div','sm-grid');
    const panel = (cls,title,unit,headers,note) => {
      const box = add(grid,'div','sm-panel');
      add(add(box,'div','sm-caption',title),'span','',unit);
      const scroll = add(box,'div','sm-scroll');
      const table = add(scroll,'table','sm-table '+cls);
      table.setAttribute('aria-label',title+' · '+unit);
      const head = add(add(table,'thead'),'tr');
      for (const h of headers) add(head,'th','',h).scope = 'col';
      const body = add(table,'tbody');
      add(box,'div','sm-foot',note);
      return {box,body,rows:[]};
    };
    ui = root.__metrics = {top,meta,detail,values:[],fields:[],
      timing:panel('sm-time','采样耗时','单位：µs',['采样项','P50','P99','最大值','样本数'],
        'P50、P99 取最近 1,024 个样本；最大值和样本数按全程统计。'),
      logs:panel('sm-logs','分日志统计','单位：条',['日志 ID','ZLOG','DCI','AUX 明文','匹配','未匹配'],
        '— 表示无匹配数据。未匹配不等于空口丢包。'),
      extra:add(detail,'div','sm-meta'),diagnostics:[]};
  }
  const fields = (parent, slots, pairs, primary = false) => {
    pairs = pairs.filter(Boolean);
    parent.hidden = !pairs.length;
    pairs.forEach(([label,text,warn],i) => {
      if (!slots[i]) {
        const el = add(parent,'div');
        slots[i] = {el,key:add(el,'span'),value:add(el,primary ? 'strong' : 'b')};
      }
      const {el,key,value} = slots[i];
      el.hidden = false;
      el.className = (primary ? 'sm-value' : '') + (warn ? ' sm-warn' : '');
      set(key,label); set(value,text);
    });
    for (let i=pairs.length; i<slots.length; i++) slots[i].el.hidden = true;
  };
  fields(ui.top,ui.values,[['输出记录',n(st.count ?? 0)+' 条'],['原始数据',labels.bytes],
    st.global_gap_samples ? ['全局槽间隔 P99',n(st.global_gap_p99_us)+' µs'] :
      st.poll_p99_us != null && ['轮询 P99',n(st.poll_p99_us)+' µs'],
    st.dci_enabled && ['4G DCI',n(st.dci_records ?? 0)+' 条'],
    st.diag_enabled && ['DIAG 观测',n(st.diag_observed ?? 0)+' 条'],
    ['错误',n(st.errors ?? 0),st.errors > 0],
    st.running && st.duration_sec > 0 && ['定时剩余',n(st.remaining_sec)+' 秒']],true);
  fields(ui.meta,ui.fields,[['模式',labels.mode],labels.profile && ['轮询',labels.profile],
    st.idle_wait_us != null && ['空闲等待',n(st.idle_wait_us)+' µs'],
    (st.prewarm_count != null || st.prewarm_active) && [st.running && st.prewarm_active ? '采集预热中' : '采集预热',n(st.prewarm_count ?? 0)+' 次'],
    labels.strategy && ['保存',labels.strategy],st.diag_enabled && ['已匹配',n(st.zlog_matched ?? 0)],
    st.diag_enabled && ['未匹配',n(st.zlog_missed ?? 0)],
    st.ring_dropped > 0 && ['环队列丢弃',n(st.ring_dropped),true],
    st.diag_queue_dropped > 0 && ['DIAG 队列丢弃',n(st.diag_queue_dropped),true],
    st.diag_shutdown_timeout && ['DIAG','退出超时',true]]);
  const fill = ({box,body,rows},data) => {
    box.hidden = !data.length;
    data.forEach((row,i) => {
      if (!rows[i]) {
        const tr = add(body,'tr');
        const cells = row.map((_,j)=>add(tr,j ? 'td':'th'));
        cells[0].scope = 'row';
        rows[i] = {tr,cells};
      }
      const {tr,cells} = rows[i];
      tr.hidden = false;
      row.forEach((val,j)=>{
        set(cells[j],j ? n(val) : val);
        cells[j].className = j && !Number.isFinite(val) ? 'sm-empty' : '';
      });
    });
    for (let i=data.length;i<rows.length;i++) rows[i].tr.hidden = true;
  };
  fill(ui.timing,Object.keys(timingNames).filter(k=>st[k+'_samples'] > 0).map(k=>
    [timingNames[k],st[k+'_p50_us'],st[k+'_p99_us'],st[k+'_max_us'],st[k+'_samples']]));
  fill(ui.logs,Object.entries(st.by_log_id || {}).map(([id,x])=>[id,x.zlog_records,x.dci_records,x.aux_records,
    x.diag_observed ? x.zlog_matched : null,x.diag_observed ? x.zlog_missed : null]));
  fields(ui.extra,ui.diagnostics,[st.diag_enabled && st.diag_batch_max != null && ['DIAG 单次回调峰值',n(st.diag_batch_max)],
    st.diag_enabled && st.diag_ambiguous != null && ['多候选或仅前缀匹配',n(st.diag_ambiguous)],
    st.diag_delay_p50_ms != null && ['DIAG − ZLOG 时差',`P50 ${n(st.diag_delay_p50_ms)} ms · P99 ${n(st.diag_delay_p99_ms)} ms`]]);
  ui.detail.hidden = ui.timing.box.hidden && ui.logs.box.hidden && ui.extra.hidden;
}

// Shared telemetry uses text nodes only. Keep disclosure controls and scroll
// positions alive when either client polls, including while a filter is active.
function renderCapture(root, st = {}, items = [], cellQuality, t = s => s) {
  if (!root) return;
  const doc = root.ownerDocument;
  const add = (parent, tag, cls) => {
    const el = doc.createElement(tag);
    el.className = cls;
    parent.appendChild(el);
    return el;
  };
  let ui = root.__capture;
  if (!ui) {
    if (!doc.getElementById('u60-capture-style')) {
      const style = add(doc.head,'style','');
      style.id = 'u60-capture-style';
      style.textContent = `
.u60-capture{font:13px/1.55 system-ui,sans-serif;font-variant-numeric:tabular-nums;min-width:0;overflow-wrap:anywhere;white-space:normal;text-align:left}
.u60-capture [hidden]{display:none!important}
.u60-capture .cap-body{display:grid;gap:7px;margin:10px 0 14px;grid-template-columns:minmax(0,1fr)}
.u60-capture .cap-grid{display:grid;gap:6px 12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,205px),1fr))}
.u60-capture progress{display:block;width:100%;height:7px;margin:4px 0;accent-color:#159b87;border:none;border-radius:6px;background:#8195af36;overflow:hidden}
.u60-capture progress::-webkit-progress-bar{background:transparent}.u60-capture progress::-webkit-progress-value{background:#159b87}
.u60-capture .cap-alert{border-left:3px solid #e89332;padding-left:7px;background:#e8933215}
.u60-capture .cap-detail{background:#8195af14;border-radius:8px;padding:5px 9px;margin:0}
.u60-capture summary{cursor:pointer;font-weight:600;white-space:normal;line-height:1.65}
.u60-capture .cap-info{max-height:34vh;overflow:auto;white-space:pre-line;font-size:12px;line-height:1.7;margin-top:5px}
`;
    }
    root.classList.add('u60-capture');
    const box = add(root,'div','cap-body'), grid = add(box,'div','cap-grid');
    ui = root.__capture = {box,grid,meters:{},time:add(box,'strong',''),counts:add(box,'div',''),sources:add(box,'div','cap-grid')};
    for (const k of ['records','bytes']) {
      const row = add(grid,'label','');
      ui.meters[k] = {row,label:add(row,'span',''),bar:add(row,'progress','')};
    }
    for (const k of ['dci','zlog','aux']) ui[k] = add(ui.sources,'div','');
    ui.blocked = add(box,'div','cap-alert');
    for (const k of ['quota','storage','capture','quality']) {
      const panel = add(box,'details','cap-detail');
      ui[k] = {panel,title:add(panel,'summary',''),info:add(panel,'div','cap-info')};
    }
  }
  const n = x => Number.isFinite(x) ? x : '—';
  const bytes = x => !Number.isFinite(x) ? '—' : x >= 1048576 ? (x/1048576).toFixed(2)+' MiB' : x >= 1024 ? (x/1024).toFixed(1)+' KiB' : x+' B';
  const metrics = (obj, fields) => fields.filter(([k]) => obj[k] != null).map(([k,label]) => t(label)+' '+n(obj[k])).join(' · ');
  const section = (key, title, lines) => {
    const {panel,info,title:summary} = ui[key];
    panel.hidden = !lines.length;
    summary.textContent = title;
    const text = lines.join('\n');
    if (info.textContent !== text) info.textContent = text;
  };
  const cap = captureCapacity(st);
  ui.grid.hidden = !cap.records && !cap.bytes;
  for (const [k,label,fmt] of [['records','记录容量',n],['bytes','文件容量',bytes]]) {
    const m = cap[k], {row,bar,label:caption} = ui.meters[k];
    row.hidden = !m;
    if (!m) continue;
    caption.textContent = `${t(label)} ${fmt(m.used)} / ${fmt(m.limit)} · ${m.percent}%`;
    bar.max = m.limit; bar.value = m.used;
    bar.title = m.used + ' / ' + m.limit;
    row.className = m.percent >= 90 ? 'cap-alert' : '';
  }
  const time = [];
  if (st.running) {
    if (!ui.grid.hidden) time.push(t('容量预计剩余')+' '+(cap.eta == null ? t('暂无法估算') : cap.eta+' s'));
    if (cap.timer != null) time.push(t('定时剩余')+' '+cap.timer+' s');
    else if (st.duration_sec === 0) time.push(t('未设定时'));
  }
  ui.time.hidden = !time.length;
  ui.time.textContent = time.join(' · ');
  ui.counts.textContent = metrics(st,[['filtered','主动过滤'],['unmatched','未匹配'],['truncated','截断'],['app_dropped','应用丢弃'],['cross_duplicates','跨源重复']]);
  ui.counts.hidden = !ui.counts.textContent;
  const states = {off:'关闭',waiting:'等待',active:'正常',degraded:'降级'};
  const reasons = {not_requested:'当前模式未请求',not_built:'未编译支持',init_failed:'初始化失败',no_records:'未收到记录',poll_errors:'轮询出错',
    mask_rejected:'订阅被拒',mask_send_failed:'订阅发送失败',shutdown_timeout:'退出超时',queue_overflow:'队列溢出',starting:'等待首条',callback_busy:'回调忙'};
  ui.sources.hidden = !st.sources;
  for (const k of ['dci','zlog','aux']) {
    const src = st.sources?.[k], el = ui[k];
    el.hidden = !src;
    if (!src) continue;
    el.className = src.state === 'degraded' ? 'cap-alert' : '';
    el.textContent = [k.toUpperCase()+' '+t(states[src.state] || '未知'),n(src.records),src.reason && t(reasons[src.reason] || src.reason)].filter(x=>x || x===0).join(' · ');
  }
  const quota = [];
  if (st.reserve_records != null || st.reserve_bytes != null) quota.push(`${t('专用信令预留')} ${n(st.reserve_records)} ${t('条')} / ${bytes(st.reserve_bytes)}`);
  for (const [key,name] of [['paging','Paging'],['sib','SIB']]) {
    const q = st[key];
    if (!q) continue;
    quota.push(`${name} · ${t('已存 / 上限')} ${n(q.saved)} / ${n(q.quota_records)} ${t('条')} · ${bytes(q.bytes)} / ${bytes(q.quota_bytes)}`,
      metrics(q,[['repeats','重复'],['changes','变化'],['quota_filtered','配额过滤']]));
  }
  const v = retentionOf(st);
  const blocked = v?.first_system_blocked;
  ui.blocked.hidden = !(Number.isFinite(blocked) && blocked > 0);
  ui.blocked.textContent = ui.blocked.hidden ? '' : `${t('首份 MIB/SIB 保底未能保存')} ${blocked} ${t('条')}。${t('保底仅使用公共区，不占专用预留。')}`;
  const storage = [];
  if (v) {
    if (Number.isFinite(v.paging_interval_ms)) quota.push(`${t('同一小区 Paging 最短间隔')} ${v.paging_interval_ms/1000} s`);
    quota.push(metrics(v,[['paging_sampled_out','Paging 采样过滤'],['aux_aggregated','未匹配 AUX 聚合'],['measurement_filtered','测量过滤']]),
      `${t('AUX 稀疏样本上限')} ${n(v.aux_quota_records)} ${t('条')} / ${bytes(v.aux_quota_bytes)}`,
      `${t('测量报告上限')} ${n(v.measurement_quota_records)} ${t('条')} / ${bytes(v.measurement_quota_bytes)}`,
      `${t('公共区内首份 MIB/SIB 保底')} ${n(v.system_hold_records)} ${t('条')} / ${bytes(v.system_hold_bytes)}`,
      metrics(v,[['first_system_saved','首份已保存'],['first_system_blocked','保底未能保存']]),
      t('首份 MIB/SIB 可超出分类上限，但不占专用预留。测量报告在专用区内单独限额。'));

    // Use capture-wide output totals, never payload size, quotas or the visible list.
    const share = (x,total) => Number.isFinite(x) && x >= 0 && Number.isFinite(total) && total > 0 ?
      (100*x/total).toFixed(1)+'%' : '—';
    const rates = retentionCategories.map(([key]) => v.categories?.[key]?.bytes_per_sec);
    const growth = rates.every(x => Number.isFinite(x) && x >= 0) ? rates.reduce((a,b)=>a+b,0) : null;
    for (const [key,label] of retentionCategories) {
      const c = v.categories?.[key];
      if (!c || typeof c !== 'object') continue;
      const rate = Number.isFinite(c.bytes_per_sec) ? bytes(c.bytes_per_sec)+'/s' : '—';
      storage.push(`${t(label)} · ${t('已存')} ${n(c.saved)} ${t('条')} (${share(c.saved,st.count)}) · ${t('过滤')} ${n(c.filtered)}\n`+
        `${t('文件')} ${bytes(c.bytes)} (${share(c.bytes,st.output_bytes)}) · ${t('增长')} ${rate} (${share(c.bytes_per_sec,growth)})`);
    }
    if (storage.length) storage.unshift(t('占比分别按全场已存条数、输出文件字节和各类增长速率合计计算，不受列表筛选影响。'));
  }
  section('storage',t('实际存储占比与增长贡献'),storage);
  if (quota.length) quota.push(t('SIB 包括 BCCH_DL_SCH 和独立 SIB5，不含 MIB。主动过滤或未匹配不等于空口丢包。'));
  const strategies = {smart:'智能精简',raw:'原始完整',priority:'关键事件优先'};
  section('quota',t('保存配额与预留')+' · '+t(strategies[st.strategy] || '未知策略'),quota);
  const capture = Array.isArray(st.cell_capture) ? st.cell_capture : [];
  const lines = capture.map(c => `${c.rat} · ${cellLabel(c) || t('未归属')}\n`+
    metrics(c,[['seen','观测'],['saved','保存'],['filtered','过滤'],['truncated','截断'],['dropped','丢弃']]));
  if (st.ungrouped_rrc != null) lines.unshift(t('未归属 RRC')+' '+n(st.ungrouped_rrc));
  if (lines.length) lines.unshift(t('全场 RRC，仅显示已确认的 PLMN 和小区上下文。'));
  section('capture',t('分小区采集质量')+' · '+capture.length,lines);
  const {groups,windowOnly} = qualityGroups(items,cellQuality,st.capture_id);
  const decoded = groups.map(c => `${c.rat || '—'} · ${cellLabel(c) || t('未归属')}\n`+
    metrics(c,[['total','总数'],['success','成功'],['failed','失败'],['pending','待解码'],['truncated','截断或缺片'],['unknown','未知']]));
  if (decoded.length || (!windowOnly && cellQuality.index_pending)) decoded.unshift(windowOnly ? t('仅统计当前未筛选窗口，非全场。') :
    t('已索引记录，不受窗口筛选影响。')+' '+t(cellQuality.index_pending ? '索引中' : '索引完成'));
  section('quality',t('分小区解析质量')+' · '+groups.length,decoded);
  ui.box.hidden = [...ui.box.children].every(el => el.hidden);
}

function source(r) {
  if (r.diag_observed || r.opaque) return 'DIAG 观测头';
  if (r.source === 'diag_dci') return 'DCI';
  if (r.source === 'diag_aux') return 'AUX 明文';
  return r.source || 'ZLOG';
}
function quality(r) {
  if (r.diag_observed || r.opaque) return ['仅日志头', 'muted'];
  if (r.incomplete_segments) return ['分段缺失', 'warn'];
  if (r.truncated) return [r.rrc_prefix_type ? '仅前缀识别' : '载荷截断', 'warn'];
  if (r.nas_encrypted && !r.nas_decrypted && r.layer !== 'RRC') return ['仅安全头 · 密文', 'warn'];
  if (r.decoded === false) return ['未完整解码', 'warn'];
  if (r.decoded !== true) return ['待解码', 'muted'];
  if (r.nas_decrypted && r.layer !== 'RRC') return ['已解密', 'ok'];
  return [r.layer === 'RRC' ? 'RRC 已解码' : '已解码', 'ok'];
}
function bearerLabel(b) {
  return `PDU ${b.psi} → QFI ${b.qfi} → DRB ${b.drb} → LCID ${b.lcid}（组 ${b.group_id}）`;
}
function cellLabel(c) {
  if (!c) return '';
  return [c.index != null ? 'C'+c.index : '', c.plmn, c.pci != null ? 'PCI '+c.pci : '', c.arfcn != null ? 'ARFCN '+c.arfcn : ''].filter(Boolean).join(' · ');
}
// Keep this in step with decoder grouping. Never assign a standalone NAS or
// header to a cell simply because its RAT matches, or infer a PLMN from PCI.
function cellOf(r) {
  const rat = ['NR','LTE'].includes(r.rat) ? r.rat : 'unknown';
  const unknown = {rat,index:null,plmn:null,pci:null,arfcn:null,source:'unknown'};
  if (r.layer !== 'RRC' || r.diag_observed || r.opaque || rat === 'unknown') return unknown;
  const ctx = r.radio_context;
  const valid = c => c && Number.isInteger(c.pci) && c.pci >= 0 && c.pci <= (rat === 'NR' ? 1007 : 503) &&
    Number.isInteger(c.arfcn) && c.arfcn > 0 && c.arfcn <= (rat === 'NR' ? 3279165 : 262143);
  if (valid(ctx) && (!ctx.rat || ctx.rat === rat)) return {rat,index:num(ctx.index),plmn:ctx.plmn || null,pci:ctx.pci,arfcn:ctx.arfcn,source:ctx.source || 'context'};
  if (valid(r)) return {...unknown,pci:r.pci,arfcn:r.arfcn,source:'rrc'};
  return unknown;
}
const cellFields = ['plmn','pci','arfcn','index'];
const cellValue = (c,k) => String(c[k] ?? 'unknown');
const cellKey = c => c ? JSON.stringify(cellFields.map(k=>c[k])) : '';
function matchesCell(r, filters = {}) {
  const c = cellOf(r);
  return cellFields.every(k => filters[k] == null || filters[k] === '' || filters[k] === 'all' || String(filters[k]) === cellValue(c,k));
}
function cellOptions(items, t = s => s) {
  const choices = {plmn:new Map(),pci:new Map(),arfcn:new Map(),index:new Map()};
  for (const r of items) {
    const c = cellOf(r);
    for (const k of cellFields) {
      const v = cellValue(c,k);
      if (choices[k].has(v)) continue;
      const label = k === 'index' ? (v === 'unknown' ? t('无小区上下文') : cellLabel(c)) :
        k.toUpperCase()+' '+(v === 'unknown' ? t('未知') : v);
      choices[k].set(v,label);
    }
  }
  for (const k of cellFields) choices[k] = [...choices[k]].sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true}));
  return choices;
}
function qualityGroups(items, summary, captureId) {
  const cid = captureId || items.find(r=>r.capture_id)?.capture_id;
  if (Array.isArray(summary?.groups) && !summary.groups_omitted && (!cid || summary.capture_id === cid)) return {groups:summary.groups,windowOnly:false};
  const groups = new Map();
  for (const r of items) {
    if (cid && r.capture_id && r.capture_id !== cid) continue;
    const c = cellOf(r), key = c.rat+cellKey(c);
    if (!groups.has(key)) groups.set(key,{...c,total:0,success:0,failed:0,pending:0,truncated:0,unknown:0});
    const group = groups.get(key);
    let state = r.decode_status;
    if (!['success','failed','pending','truncated','unknown'].includes(state)) {
      state = r.diag_observed || r.opaque ? 'unknown' : r.truncated || r.incomplete_segments ? 'truncated' :
        r.nas_encrypted && !r.nas_decrypted && r.layer !== 'RRC' ? 'unknown' :
        r.decoded === true ? 'success' : r.decoded === false ? 'failed' : 'pending';
    }
    group.total++;
    group[state]++;
  }
  return {groups:[...groups.values()],windowOnly:true};
}
function evidence(r) {
  return [source(r), quality(r)[0], r.parent_seq ? '对应容器 #' + r.parent_seq : '', r.diag_ambiguous ? 'DIAG 关联有歧义' : '',
    cellLabel(r.radio_context), r.radio?.summary,
    r.qfis?.length ? 'QFI ' + r.qfis.join(', ') : '',
    r.copy_window === 'extended' ? '扩展窗字节一致' : '',
    ...(r.bearer_chain || []).slice(0,3).map(bearerLabel),
    r.candidate_parent_seq ? '同长候选：#' + r.candidate_parent_seq + ' 内嵌 ' + r.candidate_name + '（非正文匹配）' : '',
    r.qxdm_backstep ? '基带时标回退' : r.clock_status === 'discontinuity' ? '新时钟段' : '',
    r.clock_status === 'estimated' && num(r.modem_relative_us) != null ? '基带相对估计 ' + r.modem_relative_us / 1000 + ' ms' : '',
    r.paired_plain_nas ? '时序关联 · 非解密' : r.inferred_name ? '流程推测' : ''].filter(Boolean).join(' · ');
}

// Names are only used after the decoder has confirmed the payload. Direction
// and protocol must agree; names alone do not prove a completed transaction.
const definitions = [];
function define(layer, title, names, dirs, reject, kind, rat) {
  definitions.push({layer, title, names, dirs, reject, kind, rat});
}
define('RRC','RRC 建链',['RRCSetupRequest','RRCSetup','RRCSetupComplete'],'udu','RRCReject','setup','NR');
define('RRC','RRC 建链',['RRCConnectionRequest','RRCConnectionSetup','RRCConnectionSetupComplete'],'udu','RRCConnectionReject','setup','LTE');
define('RRC','RRC 恢复',['RRCResumeRequest','RRCResume','RRCResumeComplete'],'udu','RRCReject','setup','NR');
define('RRC','RRC 重建',['RRCReestablishmentRequest','RRCReestablishment','RRCReestablishmentComplete'],'udu',null,'setup','NR');
define('RRC','RRC 重建',['RRCConnectionReestablishmentRequest','RRCConnectionReestablishment','RRCConnectionReestablishmentComplete'],'udu','RRCConnectionReestablishmentReject','setup','LTE');
define('RRC','RRC 重配置',['RRCReconfiguration','RRCReconfigurationComplete'],'du',null,'tx','NR');
define('RRC','RRC 重配置',['RRCConnectionReconfiguration','RRCConnectionReconfigurationComplete'],'du',null,'tx','LTE');
define('RRC','AS 安全模式',['SecurityModeCommand','SecurityModeComplete'],'du','SecurityModeFailure','tx');
define('RRC','UE 能力交换',['UECapabilityEnquiry','UECapabilityInformation'],'du',null,'tx');
define('5GMM','5G 注册',['Registration request','Registration accept','Registration complete'],'udu','Registration reject');
define('EMM','LTE 附着',['Attach request','Attach accept','Attach complete'],'udu','Attach reject');
define('EMM','跟踪区更新',['Tracking area update request','Tracking area update accept'],'ud','Tracking area update reject');
for (const l of ['5GMM','EMM']) {
  define(l,'NAS 鉴权',['Authentication request','Authentication response'],'du','Authentication reject');
  define(l,'NAS 安全模式',['Security mode command','Security mode complete'],'du','Security mode reject');
  define(l,'身份识别',['Identity request','Identity response'],'du');
}
define('5GMM','业务请求',['Service request','Service accept'],'ud','Service reject');
define('5GSM','PDU 会话建立',['PDU session establishment request','PDU session establishment accept'],'ud','PDU session establishment reject','session');
define('5GSM','PDU 会话修改',['PDU session modification command','PDU session modification complete'],'du','PDU session modification command reject','session');
define('5GSM','PDU 会话释放',['PDU session release command','PDU session release complete'],'du',null,'session');
define('ESM','默认承载激活',['Activate default EPS bearer context request','Activate default EPS bearer context accept'],'du','Activate default EPS bearer context reject');

function procedures(events) {
  const active = new Map(), result = [];
  for (const e of events) {
    if (e.level !== 'ok' || e.ms == null) continue;
    const name = normalize(e.name).replace(/^rrcresumerequest1$/, 'rrcresumerequest')
      .replace(/^authentictionfailure$/, 'authenticationfailure');
    if (e.layer === 'RRC' && ['rrcrelease','rrcconnectionrelease'].includes(name)) {
      for (const [id, p] of active) if (p.rat === e.rat && (!e.cell || cellKey(p.cell) === cellKey(e.cell))) active.delete(id);
    }
    for (const d of definitions) {
      if (e.layer !== d.layer || (d.rat && e.rat !== d.rat)) continue;
      const authFailure = d.title === 'NAS 鉴权' && name === 'authenticationfailure';
      const reject = authFailure || (!!d.reject && normalize(d.reject) === name);
      const idx = reject ? d.names.length : d.names.findIndex(n => normalize(n) === name);
      if (idx < 0) continue;
      const dir = reject ? (authFailure || d.kind === 'tx' || d.layer === 'ESM' || d.title === 'NAS 安全模式' || /command reject/i.test(d.reject) ? 'u' : 'd') : d.dirs[idx];
      if (e.direction !== (dir === 'u' ? 'uplink' : 'downlink')) continue;
      let key = '', verifiable = true;
      if (d.kind === 'tx') {
        verifiable = e.tx != null;
        key = verifiable ? '事务 ' + e.tx : '事务未知';
      } else if (d.kind === 'session') {
        verifiable = e.psi >= 1 && e.psi <= 15 && e.pti >= 0 && e.pti != null && e.pti < 255 &&
          (d.title !== 'PDU 会话建立' || e.pti !== 0);
        key = verifiable ? 'PSI ' + e.psi + ' / PTI ' + e.pti : '会话标识不足';
      }
      const id = [e.rat,d.layer,d.title,key,cellKey(e.cell)].join(':');
      let p = active.get(id);
      // NR RRCReject can follow setup or resume; do not invent a request.
      if (reject && d.reject === 'RRCReject' && !p && d.title === 'RRC 建链' && active.has('NR:RRC:RRC 恢复::'+cellKey(e.cell))) continue;
      if (!p || !verifiable || idx <= p.last || e.ms - p.start > (d.layer === 'RRC' ? 5000 : 15000) ||
          (d.kind === 'setup' && idx === 2 && !reject && p.tx != null && p.tx !== e.tx)) {
        p = {rat:e.rat,title:d.title,key,cell:e.cell,steps:[],missing:[],status:'partial',refs:[],
          start:e.ms, duration:null, last:-1, radio:d.layer === 'RRC', seen:[]};
        active.set(id,p); result.push(p);
      }
      if (d.kind === 'setup' && idx === 1) p.tx = e.tx;
      if (reject && e.cause) p.cause = e.cause;
      p.last = idx;
      p.steps.push(e.name);
      p.refs = [...new Set(p.refs.concat(e.seq,e.refs || []))];
      p.seen[idx] = true;
      p.missing = d.names.filter((n,i) => !p.seen[i] && (!reject || i === 0));
      if (p.steps.length > 1) p.duration = e.ms - p.start;
      if (reject) p.status = 'rejected';
      else if (!p.missing.length && verifiable && (d.kind !== 'setup' || p.tx != null && p.tx === e.tx)) p.status = 'complete';
      if (reject || idx === d.names.length-1) active.delete(id);
      break;
    }
  }
  return result;
}

function networkLabel(event) {
  if (event.source === 'nas_snapshot') {
    const reg = {registered:'已注册','not-registered':'未注册','not-registered-searching':'搜索中','registration-denied':'注册被拒'};
    const ps = {attached:'已附着',detached:'已分离'};
    return ['NAS 独立查询',reg[event.registration] || '状态未知',event.ps_attach ? 'PS '+(ps[event.ps_attach] || '未知') : '',event.rat,
      Number.isSafeInteger(event.begin_us) ? `查询跨度 ${Math.round((event.at_us-event.begin_us)/1000)} ms` : ''].filter(Boolean).join(' · ');
  }
  if (event.source === 'wds_indication') {
    const st = {connected:'已连接',disconnected:'已断开',suspended:'已挂起',authenticating:'认证中'};
    return [`WDS 客户端 ${event.family} · ${st[event.status] || '未知状态'}`,
      event.reason != null ? '原因码 ' + event.reason : '',
      event.reason_text,event.verbose_code != null ? `详细原因 ${event.verbose_type}/${event.verbose_code}` : '',event.verbose_text].filter(Boolean).join(' · ');
  }
  const c = event.changes || {};
  const ready = {ready4:'IPv4 句柄',ready6:'IPv6 句柄',ready46:'双栈句柄',ready:'已就绪',missing:'无会话文件',unknown:'状态未知'};
  return [event.baseline ? '初始快照' : '状态变化', c.registered != null ? (c.registered ? 'NAS 已注册' : 'NAS 未注册') : '',
    c.roaming != null ? (c.roaming ? '漫游' : '非漫游') : '', c.rat, c.pci != null ? 'PCI '+c.pci : '',
    c.arfcn ? 'ARFCN '+c.arfcn : '', c.wds_session ? 'WDS · '+(ready[c.wds_session] || '未知') : '',
    c.wan_up != null ? (c.wan_up ? 'WAN 就绪' : 'WAN 未就绪') : ''].filter(Boolean).join(' · ');
}

function buildFlow(items, status = {}) {
  const cid = status.capture_id || (items.find(r => r.capture_id) || {}).capture_id;
  const rows = items.filter(r => (!cid || r.capture_id === cid) && Number.isInteger(r.seq) && r.seq > 0);
  const bySeq = new Map(rows.map(r => [r.seq,r]));
  const stamp = r => num(r.recv_mono_us) ?? (num(r.recv_mono_ms) == null ? null : r.recv_mono_ms * 1000);
  rows.sort((a,b) => (stamp(a) ?? Infinity) - (stamp(b) ?? Infinity) || a.seq-b.seq);
  const origin = rows.length ? stamp(rows[0]) : null;
  const events = [], merged = new Set();
  let hiddenHeaders = 0, pending = 0;
  for (const r of rows) {
    if (r.decoded !== true || r.truncated || r.incomplete_segments) continue;
    const copies = r.layer === 'RRC' ? (r.embedded_nas || []).flatMap(v => [v.direct_seq,v.inner_seq]) : [r.inner_seq];
    for (const seq of copies) {
      const direct = bySeq.get(seq);
      if (direct && direct.parent_seq === r.seq && direct.rat === r.rat && direct.direction === r.direction && direct.decoded === true)
        merged.add(direct.seq);
    }
  }
  for (const r of rows) {
    if (r.diag_observed || r.opaque) { hiddenHeaders++; continue; }
    if (merged.has(r.seq)) continue;
    if (r.decoded == null && !r.incomplete_segments && !r.truncated) pending++;
    const ms = origin != null && stamp(r) != null ? (stamp(r)-origin)/1000 : null;
    const refs = [], hints = [], cell = cellOf(r);
    if (r.inferred_name) {
      hints.push((r.paired_plain_nas ? '时序关联，非解密：' : '流程推测：') + r.inferred_name);
      if (bySeq.has(r.inference_seq)) refs.push(r.inference_seq);
    }
    if (r.qxdm_backstep) hints.push('基带时标回退，保留接收顺序');
    if (r.clock_status === 'discontinuity') hints.push('时钟跳变，从新时钟段重新校准');
    if (r.diag_ambiguous) hints.push('DIAG 关联有歧义，不影响正文解码');
    if (r.truncated) hints.push('已保留 ' + r.length + ' / ' + (r.declared_payload_len ?? '?') + ' B');
    function event(v, layer, name, depth, src, links) {
      const [label,level] = quality(v);
      const e = {seq:r.seq,ms,rat:r.rat,direction:r.direction,layer,depth,source:src,cell:cell.source === 'unknown' ? undefined : cell,
        name:name || layer,level,quality:label,refs:links,channel:depth ? '' : r.channel,
        hint:depth ? '' : hints.join(' · ')};
      if (depth) e.parentSeq = r.seq;
      if (!depth && level === 'ok') e.chain = r.bearer_chain;
      if (level === 'ok' && (!v.inner_name || name === v.inner_name)) e.qfis = v.qfis;
      if (v.copy_window === 'extended') e.hint = `扩展窗字节一致 · 接收差 ${Math.abs(v.copy_delta_us)/1000} ms`;
      if (r.clock_status === 'estimated' && num(r.modem_relative_us) != null && r.clock_domain) {
        e.domain = r.clock_domain + ' / ' + r.clock_epoch;
        e.relativeUs = r.modem_relative_us;
      }
      if (depth === 1 && v.observation_link === 'candidate' && bySeq.get(v.observation_seq)?.candidate_parent_seq === r.seq) {
        e.observationSeq = v.observation_seq;
        e.hint = '同方向、长度相符的观测候选，未验证正文一致';
      }
      if (layer === 'RRC') {
        e.tx = num(v.rrc_tx);
        if (level === 'ok') {
          if (v.radio?.summary) e.radio = v.radio;
          if (/^paging$/i.test(name)) e.group='寻呼';
          if (/^(mib|sib\d+|systemInformation.*)$/i.test(name)) e.group='广播';
          if (/^measurementReport$/i.test(name)) e.group='测量';
        }
      } else if (!v.inner_name || name === v.inner_name) {
        e.psi=num(v.psi);e.pti=num(v.pti);
        if (v.cause_code != null) e.cause = layer + ' #' + v.cause_code + ' ' + (v.cause_text || '');
      }
      events.push(e);
    }
    function nas(v,depth,src,links) {
      const layer = v.protocol || (['5GMM','5GSM','EMM','ESM'].includes(v.channel) ? v.channel : 'NAS');
      event(v,layer,v.outer_name || v.name || 'NAS',depth,src,links);
      if (v.decoded && !v.nas_encrypted && v.outer_name && v.inner_name) {
        const copy = merged.has(v.inner_seq) ? bySeq.get(v.inner_seq) : null;
        event(v,r.rat === 'NR' ? '5GSM' : 'ESM',v.inner_name,depth+1,
          copy ? 'NAS 容器 + ' + source(copy) + ' · 字节一致' : 'NAS 容器',copy ? links.concat(copy.seq) : links);
      }
    }
    if (r.layer === 'RRC') {
      event(r,'RRC',r.rrc_name || r.rrc_prefix_type || r.name,0,source(r),refs);
      if (r.decoded && !r.incomplete_segments && !r.truncated) for (const v of r.embedded_nas || []) {
        const direct = merged.has(v.direct_seq) ? bySeq.get(v.direct_seq) : null;
        nas(v,1,direct ? 'RRC 内嵌 + ' + source(direct) + ' · 字节一致' : 'RRC 内嵌',direct ? [direct.seq] : []);
      }
    } else nas(r,0,source(r),refs);
  }
  const counts = {decoded:0, embedded:0, candidates:0, partial:0, protected:0};
  for (const r of rows) {
    if (r.evidence === 'decoded' || r.evidence === 'decrypted') counts.decoded++;
    if (r.truncated || r.incomplete_segments) counts.partial++;
    if (r.candidate_parent_seq) counts.candidates++;
    for (const c of r.embedded_nas || []) {
      if (c.evidence === 'embedded' && !c.direct_seq) counts.embedded++;
      if (c.evidence === 'protected') counts.protected++;
    }
  }
  const network = rows.flatMap(r => (r.network_events || []).filter(n => Number.isSafeInteger(n.at_us)).map(n => ({
    ms: origin == null ? null : (n.at_us-origin)/1000, label:networkLabel(n), indication:n.source==='wds_indication'
  }))).sort((a,b)=>a.ms-b.ms);
  const evicted = rows.reduce((n,r)=>n+(r.network_evicted || 0),0);
  return {events,network,evicted,procedures:procedures(events),rawCount:rows.length,hiddenHeaders,pending,total:status.count || rows.length,counts,status};
}

// Presentation only. Never infer procedures from a mixture of clock domains.
function timeline(events, mode) {
  if (!mode || mode === 'host') return events;
  if (mode === 'seq') return events.slice().sort((a,b) => a.seq-b.seq);
  return events.filter(e => e.domain === mode).map(e => ({...e,ms:e.relativeUs/1000}))
    .sort((a,b) => a.ms-b.ms || a.seq-b.seq);
}

function renderFlow(root, model, openDetail) {
  if (!root) return;
  const doc = root.ownerDocument || document;
  if (!doc.getElementById('u60-p2-flow-style')) {
    const style = doc.createElement('style');
    style.id = 'u60-p2-flow-style';
    style.textContent = `
.u60-p2-flow{--paper:#fff;--soft:#f4f7fb;--ink:#182946;--dim:#536680;--line:#dbe3ee;--accent:#195cc2;--tint:#e9f1ff;--good:#06705b;--warn:#a04a09;--hint:#7945ae;--clock:96px;min-width:0;color:var(--ink);background:var(--paper);border:1px solid var(--line);border-radius:13px;font:13px/1.5 system-ui,sans-serif;overflow:hidden;container-type:inline-size;text-align:left;white-space:normal}
@media(prefers-color-scheme:dark){:root:not([data-darkmode="false"]):not([data-theme="light"]) .u60-p2-flow{--paper:#162237;--soft:#101a2d;--ink:#e8eefb;--dim:#a9bcd4;--line:#33445c;--accent:#8ebcff;--tint:#223d62;--good:#60dac1;--warn:#ffc080;--hint:#ccacff}}
:is([data-darkmode="true"],[data-theme="dark"],.dark) .u60-p2-flow{--paper:#162237;--soft:#101a2d;--ink:#e8eefb;--dim:#a9bcd4;--line:#33445c;--accent:#8ebcff;--tint:#223d62;--good:#60dac1;--warn:#ffc080;--hint:#ccacff}
.u60-p2-flow *{box-sizing:border-box;min-width:0;overflow-wrap:anywhere}
.u60-p2-flow .fp-top{padding:14px;display:grid;gap:10px}
.u60-p2-flow .fp-network{border-left:3px solid var(--good);padding:6px 10px;background:var(--soft);max-height:170px;overflow:auto}
.u60-p2-flow .fp-network summary{font-weight:600;cursor:pointer;color:var(--good)}
.u60-p2-flow .fp-bar,.u60-p2-flow .fp-meta,.u60-p2-flow .fp-tools{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap}
.u60-p2-flow .fp-bar{justify-content:space-between}
.u60-p2-flow .fp-dim,.u60-p2-flow .fp-meta{font-size:12px;color:var(--dim)}
.u60-p2-flow .fp-heading{font-size:15px;font-weight:700}
.u60-p2-flow .fp-btn{appearance:none;box-shadow:none;cursor:pointer;display:inline-block;vertical-align:middle;margin:0;border:1px solid var(--line);background:var(--paper);color:var(--accent);padding:5px 9px;min-height:28px;border-radius:7px;font:600 12px/1.4 system-ui,sans-serif;white-space:normal;text-transform:none;letter-spacing:normal;max-width:100%;width:auto;height:auto;text-align:center}
.u60-p2-flow .fp-btn:hover:not(:disabled),.u60-p2-flow .fp-btn[aria-pressed=true]{background:var(--tint);border-color:var(--accent)}
.u60-p2-flow .fp-btn:disabled{opacity:.42;cursor:default}
.u60-p2-flow .fp-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.u60-p2-flow .fp-btn.fp-ref{padding:1px 5px;min-height:24px;border-color:transparent;background:var(--tint);font-variant-numeric:tabular-nums}
.u60-p2-flow .fp-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,245px),1fr));gap:8px}
.u60-p2-flow .fp-card{display:flex;flex-direction:column;align-items:stretch;padding:10px;gap:5px;border:1px solid var(--line);border-radius:10px;background:var(--soft)}
.u60-p2-flow .fp-card.fp-active{border-color:var(--accent);background:var(--tint)}
.u60-p2-flow .fp-card .fp-tools{margin-top:auto;gap:5px}
.u60-p2-flow .fp-ok{color:var(--good)}.u60-p2-flow .fp-warn{color:var(--warn)}.u60-p2-flow .fp-hint{color:var(--hint)}.u60-p2-flow .fp-muted{color:var(--dim)}
.u60-p2-flow .fp-list{max-height:68vh;overflow:auto;overscroll-behavior:contain;position:relative;scrollbar-gutter:stable;overflow-anchor:none}
.u60-p2-flow .fp-row,.u60-p2-flow .fp-axis{display:grid;grid-template-columns:var(--clock) minmax(0,1fr);border-top:1px solid var(--line)}
.u60-p2-flow .fp-axis{position:sticky;top:0;z-index:2;text-align:center;background:var(--soft);border-bottom:1px solid var(--line);font-size:12px;font-weight:650;padding:9px 0;align-items:center}
.u60-p2-flow .fp-cols{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));align-items:center}
.u60-p2-flow .fp-time{background:var(--soft);font-size:12px;color:var(--dim);padding:8px;text-align:right;font-variant-numeric:tabular-nums;border-right:1px solid var(--line)}
.u60-p2-flow .fp-time strong{display:block;color:var(--ink);font-size:12px}
.u60-p2-flow .fp-time .fp-ref{margin-top:5px}
.u60-p2-flow .fp-track{position:relative;height:25px;background-image:linear-gradient(90deg,transparent calc(50% - .5px),var(--line) calc(50% - .5px),var(--line) calc(50% + .5px),transparent calc(50% + .5px));background-size:25% 100%}
.u60-p2-flow .fp-arrow{position:absolute;top:12px;left:12.5%;border-top:2px solid currentColor;color:var(--accent)}
.u60-p2-flow .fp-nas .fp-arrow{color:var(--good)}
.u60-p2-flow .fp-arrow::before,.u60-p2-flow .fp-arrow::after{content:'';position:absolute}
.u60-p2-flow .fp-arrow::before{left:-3px;top:-4px;width:6px;height:6px;background:currentColor;border-radius:50%}
.u60-p2-flow .fp-arrow::after{right:-1px;top:-5px;border-left:7px solid currentColor;border-block:4px solid transparent}
.u60-p2-flow .fp-downlink{transform:scaleX(-1)}
.u60-p2-flow .fp-arrow.fp-unknown{border-top-style:dashed;color:var(--dim)}
.u60-p2-flow .fp-unknown::before,.u60-p2-flow .fp-unknown::after{display:none}
.u60-p2-flow .fp-body{margin:0 12px 9px;padding-left:9px;border-left:3px solid var(--accent)}
.u60-p2-flow .fp-nas .fp-body{border-color:var(--good)}
.u60-p2-flow .fp-child .fp-body{border-left-style:dotted;margin-left:24px}
.u60-p2-flow .fp-title{font-weight:650;font-size:13px;line-height:1.45}
.u60-p2-flow .fp-layer{font-size:11px;color:var(--accent);font-weight:700}
.u60-p2-flow .fp-nas .fp-layer{color:var(--good)}
.u60-p2-flow .fp-meta{gap:3px 7px;margin-top:4px}
.u60-p2-flow .fp-footer{padding:10px 14px;border-top:1px solid var(--line)}
.u60-p2-flow .fp-empty{padding:32px 14px;text-align:center;background:var(--soft);color:var(--dim)}
@container(max-width:520px){.u60-p2-flow .fp-row,.u60-p2-flow .fp-axis{--clock:72px}.u60-p2-flow .fp-axis,.u60-p2-flow .fp-time,.u60-p2-flow .fp-time strong{font-size:11px}.u60-p2-flow .fp-time{padding:8px 4px}.u60-p2-flow .fp-body{margin-right:7px;margin-left:7px}.u60-p2-flow .fp-child .fp-body{margin-left:14px}.u60-p2-flow .fp-top{padding:10px}.u60-p2-flow .fp-cards{grid-template-columns:1fr}}
`;
    doc.head.appendChild(style);
  }
  const state = root.__u60FlowState || (root.__u60FlowState = {
    page: 0, procPage: 0, selected: '', fold: true, expanded: new Set()
  });
  const events = model.events || [], procedures = model.procedures || [];
  const pageSize = 32, cardSize = root.clientWidth < 560 ? 1 : root.clientWidth < 835 ? 2 : 3;
  function el(tag, cls, text) {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }
  function add(parent, tag, cls, text) {
    const node = el(tag, cls, text);
    parent.appendChild(node);
    return node;
  }
  function button(parent, text, action, key, pressed) {
    const b = add(parent, 'button', 'fp-btn', text);
    b.type = 'button';
    b.onclick = action;
    if (key) b.dataset.flowKey = key;
    if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
    return b;
  }
  function ref(parent, seq, label, key) {
    if (!Number.isInteger(seq) || seq < 1) return;
    const b = button(parent, (label || '') + '#' + seq, () => openDetail(seq), key + ':' + seq);
    b.classList.add('fp-ref');
    b.title = '查看原始记录 #' + seq;
  }
  function refs(parent, ids, key) {
    const unique = [...new Set(ids || [])];
    if (!unique.length) return;
    const expanded = state.expanded.has(key);
    for (const id of unique.slice(0, expanded ? unique.length : 4)) ref(parent, id, '', key);
    if (unique.length > 4) button(parent, expanded ? '收起关联' : '另 ' + (unique.length - 4) + ' 条', () => toggle(key), key);
  }
  function toggle(key) {
    if (state.expanded.has(key)) state.expanded.delete(key); else state.expanded.add(key);
    draw();
  }
  function procKey(p) { return JSON.stringify([p.rat, p.title, p.key, (p.refs || [])[0]]); }
  function ms(n) { return Number.isFinite(n) ? Math.round(n*1000)/1000 + ' ms' : '—'; }
  function nav(parent, prop, pages) {
    const bar = add(parent, 'div', 'fp-tools');
    const go = delta => { state[prop] += delta; draw(prop === 'page'); };
    button(bar, '上一页', () => go(-1), prop + '-prev').disabled = !state[prop];
    add(bar, 'span', 'fp-dim', (state[prop] + 1) + ' / ' + pages);
    button(bar, '下一页', () => go(1), prop + '-next').disabled = state[prop] >= pages - 1;
  }
  function draw(resetScroll) {
    const oldList = root.querySelector('.fp-list');
    const y = !resetScroll && oldList ? oldList.scrollTop : 0;
    const focus = root.contains(doc.activeElement) && doc.activeElement.dataset.flowKey;
    const box = el('div', 'u60-p2-flow');
    const top = add(box, 'div', 'fp-top');
    const selected = state.selected && procedures.find(p => procKey(p) === state.selected);
    if (!selected) state.selected = '';
    const head = add(top, 'div', 'fp-bar');
    add(head, 'span', 'fp-heading', '流程摘要 · ' + procedures.length);
    const pages = Math.max(1, Math.ceil(procedures.length / cardSize));
    state.procPage = Math.min(state.procPage, pages - 1);
    if (pages > 1) nav(head, 'procPage', pages);
    if (procedures.length) {
      const cards = add(top, 'div', 'fp-cards');
      for (const p of procedures.slice(state.procPage * cardSize, (state.procPage + 1) * cardSize)) {
        const key = procKey(p), active = p === selected;
        const card = add(cards, 'div', 'fp-card' + (active ? ' fp-active' : ''));
        const bar = add(card, 'div', 'fp-bar');
        add(bar, 'strong', '', [p.rat, p.title, p.key].filter(x => x != null && x !== '').join(' · '));
        const status = p.status === 'complete' ? ['ok', '步骤齐全'] : p.status === 'rejected' ? ['warn', p.title === '5G 注册' ? '本次尝试被拒' : '观测到拒绝或失败'] : ['hint', '部分可见'];
        if (p.cell) add(card,'div','fp-dim',cellLabel(p.cell));
        if (p.status === 'rejected' && p.title === '5G 注册') add(card,'div','fp-dim','仅表示此处收到拒绝消息。设备最终驻网状态请对照 NAS 独立查询。');
        add(bar, 'span', 'fp-' + status[0], status[1]);
        if (p.steps?.length) add(card, 'div', '', p.steps.join(' → '));
        if (p.cause) add(card, 'div', 'fp-warn', p.cause);
        if (p.missing?.length) add(card, 'div', 'fp-dim', '未观测：' + p.missing.join('、'));
        if (Number.isFinite(p.duration)) add(card, 'div', 'fp-dim', '观测跨度 ' + ms(p.duration));
        const controls = add(card, 'div', 'fp-tools');
        button(controls, active ? '显示全部' : '只看此流程', () => {
          state.selected = active ? '' : key; state.page = 0; draw(true);
        }, 'filter:' + key, active);
        refs(controls, p.refs, 'proc:' + key);
      }
    } else if (events.length) add(top, 'div', 'fp-dim', '还没有可识别的流程，以下按接收时间展示。');
    const filter = selected ? new Set(selected.refs || []) : null;
    const domains = [...new Set(events.map(e => e.domain).filter(Boolean))];
    if (!domains.includes(state.timeline) && state.timeline !== 'seq') state.timeline = 'host';
    const shown = timeline(events, state.timeline);
    const rows = [];
    let prev = null, visible = 0, run = null;
    for (const e of shown) {
      if (filter && !filter.has(e.seq) && !filter.has(e.parentSeq) && !(e.refs || []).some(id => filter.has(id))) continue;
      visible++;
      const group = state.fold && e.group && !e.depth && !e.parentSeq ? [cellKey(e.cell),e.group,e.rat,e.layer,e.channel,e.direction,e.name,e.quality,e.source,e.radio?.measurement?.id,e.radio?.match?.report_seq].join('|') : '';
      const item = { e, prev, group, foldKey: 'batch:' + e.seq, count: 1, end: e.ms };
      if (group && run && run.group === group) {
        run.count++; run.end = e.ms;
        if (run.expanded) rows.push(item);
      } else {
        run = item;
        run.expanded = group && state.expanded.has(item.foldKey);
        rows.push(item);
      }
      prev = e.ms;
    }
    const notes = ['原始记录 ' + (model.rawCount || 0) + (model.total > model.rawCount ? ' / ' + model.total : ''), '流程事件 ' + visible];
    if (model.hiddenHeaders) notes.push('仅日志头 ' + model.hiddenHeaders + ' 条未绘制');
    if (model.pending) notes.push('待解码 ' + model.pending);
    add(top, 'div', 'fp-dim', notes.join(' · '));
    const s = model.status || {}, c = model.counts;
    if (model.network?.length) {
      const net = add(top,'details','fp-network');
      net.open = !state.networkClosed;
      net.ontoggle = () => { if (root.contains(net)) state.networkClosed = !net.open; };
      add(net,'summary','',`网络状态 · ${model.network.length} 条` + (model.evicted ? `（淘汰 ${model.evicted} 条）` : ''));
      add(net,'div','fp-dim','主机相对时间，负值早于当前窗口。状态采样和 WDS 通知不是空口消息，不参与流程判定。');
      for (const n of model.network) add(net,'div','',`${ms(n.ms)} · ${n.indication ? '通知' : '采样'} · ${n.label}`);
    }
    if (c) add(top, 'div', 'fp-dim', `窗口已解码 ${c.decoded} · 截断或缺片 ${c.partial} · 内嵌无直接副本 ${c.embedded} · 内嵌密文 ${c.protected} · 仅头候选 ${c.candidates}`);
    if (s.scheduler_effective) {
      const sched = `调度 ${s.scheduler_effective} / ${s.scheduler_priority}` + (s.scheduler_set_rc > 0 ? `，申请失败 rc=${s.scheduler_set_rc}` : '');
      add(top, 'div', 'fp-dim', sched + ` · 全场 B821 198–202 ms：${s.b821_cadence_200ms}/${s.b821_pairs}，排除寻呼 ${s.b821_non_pcch_cadence_200ms}/${s.b821_non_pcch_pairs} · 时标回退 ${s.b821_qxdm_backsteps}`);
    }
    const domainView = domains.includes(state.timeline);
    add(top, 'div', 'fp-dim', (domainView ? `仅显示同域已校准估计，隐藏 ${events.length-shown.length} 项。` :
      state.timeline === 'seq' ? '按记录序号，时间仍为主机接收时间。' : '按本窗口接收时间排列。') + '摘要始终按接收归组，核心网为逻辑对端，缺步骤不等于失败。');
    const tools = add(top, 'div', 'fp-tools');
    const select = add(tools, 'select', '');
    select.setAttribute('aria-label','时间轴');
    for (const [key,label] of [['host','主机接收'],['seq','原始序号'],...domains.map(d => [d,'基带估计 · '+d])]) {
      const opt = add(select,'option','',label); opt.value = key;
    }
    select.value = state.timeline;
    select.onchange = () => {state.timeline = select.value;state.page = 0;state.expanded.clear();draw(true);};
    if (selected) button(tools, '取消筛选 · ' + selected.title, () => { state.selected = ''; state.page = 0; draw(true); }, 'clear');
    button(tools, state.fold ? '展开重复消息' : '折叠寻呼、广播与测量', () => {
      state.fold = !state.fold; state.page = 0; state.expanded.clear(); draw(true);
    }, 'fold', state.fold);
    const count = Math.max(1, Math.ceil(rows.length / pageSize));
    state.page = Math.min(state.page, count - 1);
    if (count > 1) nav(tools, 'page', count);
    if (!rows.length) add(box, 'div', 'fp-empty', selected || (model.filtered && !model.rawCount) ? '当前窗口未找到关联消息，请取消筛选。' : model.pending ? '正在解码，稍后会显示时序。' : model.hiddenHeaders ? '只有 DIAG 日志头，无法还原信令正文。' : '暂无可绘制的信令，请先开始采集。');
    const list = add(box, 'div', 'fp-list');
    if (rows.length) {
      const axis = add(list, 'div', 'fp-axis');
      add(axis, 'span', '', '相对时间');
      const cols = add(axis, 'div', 'fp-cols');
      for (const h of ['UE','gNB / eNB','AMF / MME','SMF']) add(cols, 'span', '', h);
    }
    for (const row of rows.slice(state.page * pageSize, (state.page + 1) * pageSize)) {
      const e = row.e, rrc = e.layer === 'RRC', nr = e.rat === 'NR';
      const target = rrc ? 1 : nr && e.layer === '5GSM' ? 3 : 2;
      const peer = rrc ? (nr ? 'gNB' : 'eNB') : target === 3 ? 'SMF' : nr ? 'AMF' : 'MME';
      const dir = e.direction === 'uplink' ? 'uplink' : e.direction === 'downlink' ? 'downlink' : 'unknown';
      const arrow = dir === 'uplink' ? 'UE → ' + peer : dir === 'downlink' ? peer + ' → UE' : '方向未知';
      const line = add(list, 'div', 'fp-row' + (rrc ? '' : ' fp-nas') + (e.depth ? ' fp-child' : ''));
      const time = add(line, 'div', 'fp-time');
      add(time, 'strong', '', ms(e.ms));
      if (Number.isFinite(row.prev) && Number.isFinite(e.ms)) add(time, 'div', '', 'Δ ' + ms(e.ms - row.prev));
      ref(time, e.seq, '', 'seq:' + e.layer + ':' + e.depth);
      const right = add(line, 'div', '');
      const track = add(right, 'div', 'fp-track');
      const shaft = add(track, 'div', 'fp-arrow fp-' + dir);
      shaft.style.width = (target * 25) + '%';
      const body = add(right, 'div', 'fp-body');
      if (e.depth > 1) body.style.marginLeft = '34px';
      add(body, 'div', 'fp-layer', [e.rat, e.layer, arrow, e.channel, cellLabel(e.cell)].filter(Boolean).join(' · '));
      add(body, 'div', 'fp-title', (e.depth ? '↳ ' : '') + e.name);
      const meta = add(body, 'div', 'fp-meta');
      if (e.quality) add(meta, 'strong', 'fp-' + (['ok','warn','hint','muted'].includes(e.level) ? e.level : 'muted'), e.quality);
      if (e.source) add(meta, 'span', '', e.source);
      for (const [key, label] of [['tx','事务'],['psi','PSI'],['pti','PTI']]) if (e[key] != null) add(meta, 'span', '', label + ' ' + e[key]);
      if (e.cause != null) add(meta, 'span', 'fp-warn', '原因：' + e.cause);
      ref(meta, e.parentSeq, '父记录 ', 'parent:' + e.seq);
      ref(meta, e.observationSeq, '仅头候选 ', 'observation:' + e.seq);
      refs(meta, (e.refs || []).filter(id => id !== e.seq && id !== e.parentSeq), 'refs:' + e.seq + ':' + e.depth);
      if (row.count > 1) button(meta, row.expanded ? '收起本组' : '×' + row.count + ' · 至 ' + ms(row.end) + ' · 展开', () => toggle(row.foldKey), row.foldKey);
      if (e.hint) add(body, 'div', 'fp-hint', e.hint);
      if (e.qfis?.length) add(meta,'span','','QFI '+e.qfis.join(', '));
      for (const b of e.chain || []) {
        const chain = add(body,'div','fp-network');
        add(chain,'strong','',bearerLabel(b));
        add(chain,'div','fp-dim','配置关联，非激活确认');
        refs(chain,[...new Set([b.qfi_seq,b.drb_seq,b.lcid_seq])].filter(Number.isInteger),'bearer:'+e.seq+':'+b.drb+':'+b.lcid);
      }
      if (e.radio) {
        const info = e.radio, key = 'radio:' + e.seq;
        const panel = add(body,'details','fp-network');
        panel.open = state.expanded.has(key);
        panel.ontoggle = () => {
          if (root.contains(panel)) panel.open ? state.expanded.add(key) : state.expanded.delete(key);
        };
        add(panel,'summary','',info.summary);
        if (info.compact) add(panel,'div','fp-dim','列表已精简，点击记录序号查看完整无线详情。');
        const rule = v => [v.event, v.ttt_ms != null ? `TTT ${v.ttt_ms} ms` : '',
          v.interval_ms != null ? `间隔 ${v.interval_ms} ms` : '', v.amount,
          v.hysteresis_db != null ? `迟滞 ${v.hysteresis_db} dB` : '', v.offset_db != null ? `偏移 ${v.offset_db} dB` : '',
          ...(v.thresholds || []).map(t => `${t.quantity || t.field} 门限索引 ${t.raw}`)].filter(Boolean).join(' · ');
        if (info.match) {
          add(panel,'div','',`已观测配置关联 · ${rule(info.match)}，不代表实测触发条件已满足`);
          if (info.match.observed_gap_us != null) add(panel,'div','fp-dim',`距上一同配置报告 #${info.match.previous_seq}：${ms(info.match.observed_gap_us/1000)}，接收间隔与配置差 ${ms(info.match.interval_delta_us/1000)}，不据此判定漏报`);
          refs(panel,[info.match.link_seq,info.match.object_seq,info.match.report_seq],key+':cfg');
        } else if (info.measurement) add(panel,'div','fp-dim','当前窗口无完整配置映射，不能确认触发事件');
        for (const ob of info.config?.objects || []) add(panel,'div','',`对象 ${ob.id} · ${ob.rat || '未知制式'} · ARFCN ${ob.arfcn ?? '未知'}`);
        for (const v of info.config?.reports || []) add(panel,'div','',`规则 ${v.id} · ${rule(v) || '未识别'}`);
        for (const v of info.config?.links || []) add(panel,'div','',`measId ${v.id} → 对象 ${v.object_id} / 规则 ${v.report_id}`);
        const quantities = v => ['rsrp','rsrq','sinr'].filter(k => v[k+'_range']).map(k => `${k.toUpperCase()} ${v[k+'_range']} (${v[k]})`).join(' · ');
        for (const c of info.measurement?.cells || []) {
          add(panel,'div','',`${({serving:'服务',neighbor:'邻区',best:'最佳邻区'})[c.role]} · ${c.rat} ${c.ref} · PCI ${c.pci ?? '未知'} · ${quantities(c)}`);
          for (const b of c.beams || []) add(panel,'div','fp-dim',`↳ ${c.ref} #${b.index} · ${quantities(b)}`);
        }
        if (info.measurement?.partial) add(panel,'div','fp-dim','小区或波束已限量展示，完整内容请查看原始详情');
        for (const g of info.groups || []) {
          for (const v of g.logical_channels || []) add(panel,'div','',`LCID ${v.lcid} → DRB ${v.drb}`);
          for (const c of g.scells || []) add(panel,'div','',`SCell #${c.index} · PCI ${c.pci ?? '未知'} · ARFCN ${c.arfcn ?? '未知'}`);
          if (g.sync) add(panel,'div','fp-dim',`同步重配置 · T304 ${g.t304 || '未知'}，不等于切换完成`);
        }
        for (const b of info.bearers || []) add(panel,'div','',`DRB ${b.id} · PDU ${b.psi ?? '—'} · QFI 添加 ${(b.qfi_add || []).join(',') || '—'} / 释放 ${(b.qfi_release || []).join(',') || '—'}`);
      }
    }
    if (count > 1) nav(add(box, 'div', 'fp-footer'), 'page', count);
    root.replaceChildren(box);
    list.scrollTop = y;
    if (focus) {
      const target = Array.from(root.querySelectorAll('[data-flow-key]')).find(b => b.dataset.flowKey === focus);
      if (target && !target.disabled) target.focus({ preventScroll: true });
    }
  }
  draw();
}

// Clients pass the same filtered window to both views, with original seq IDs.
function mount(root, raw, items, status, openDetail, filterKey = '') {
  if (!root || !raw) return;
  let ui = root.__flowUI;
  if (!ui) {
    const doc = root.ownerDocument;
    const bar = doc.createElement('div');
    bar.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin:8px 0 12px';
    const plot = doc.createElement('div');
    ui = root.__flowUI = {plot, buttons:[], tab:0};
    ['信令时序图','原始记录'].forEach((name, index) => {
      const button = doc.createElement('button');
      button.type = 'button'; button.textContent = name;
      button.style.cssText = 'cursor:pointer;flex:1;min-width:100px;max-width:180px;border:1px solid #7187a6;border-radius:8px;padding:7px;font:600 13px system-ui;height:auto';
      button.onclick = () => { ui.tab = index; ui.update(); };
      ui.buttons.push(button); bar.appendChild(button);
    });
    root.append(bar,plot);
  }
  ui.update = () => {
    const show = ui.tab === 0;
    ui.buttons.forEach((b,i) => {
      b.style.background = i === ui.tab ? '#2158ad' : 'transparent';
      b.style.color = i === ui.tab ? 'white' : 'inherit';
      b.setAttribute('aria-pressed', String(i === ui.tab));
    });
    raw.style.display = show ? 'none' : '';
    ui.plot.hidden = !show;
    if (!show) return;
    const cid = status.capture_id || items[0]?.capture_id;
    if (ui.cid !== cid || ui.filterKey !== filterKey) {
      ui.cid = cid; ui.filterKey = filterKey; delete ui.plot.__u60FlowState; ui.signature = null;
    }
    const signature = JSON.stringify([cid,status.count,status.scheduler_effective,status.b821_pairs,items]);
    if (signature === ui.signature) return;
    const model = buildFlow(items, status);
    model.filtered = !!filterKey;
    renderFlow(ui.plot,model,seq => openDetail(seq,cid));
    ui.signature = signature;
  };
  ui.update();
}
const api = {buildFlow,source,quality,evidence,mount,renderFlow,timeline,captureCapacity,strategyHint,renderCapture,renderMetrics,cellOf,cellLabel,cellOptions,matchesCell,qualityGroups};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else global.U60SignalFlow = api;
})(typeof window === 'undefined' ? globalThis : window);
