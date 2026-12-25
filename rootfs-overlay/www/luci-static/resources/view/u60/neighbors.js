'use strict';
'require view';
'require dom';
'require fs';
'require poll';
'require rpc';
'require ui';

function parseJsonStdout(res) {
	var raw = String((res && res.stdout) || '').trim();
	if (!raw) return {};
	try { return JSON.parse(raw); } catch (e) {}
	var lines = raw.split(/\r?\n/);
	for (var i = lines.length - 1; i >= 0; i--) {
		if (lines[i].trim().charAt(0) !== '{') continue;
		try { return JSON.parse(lines[i]); } catch (e) {}
	}
	return {};
}

function ctlSig(args) {
	var cmd = '/usr/bin/u60-ctl', params = [ 'signaling' ].concat(args || []);
	// rpcd file.exec rejects large stdout with UBUS_STATUS_NOT_SUPPORTED.
	// LuCI's authenticated CGI transport streams stdout without that limit.
	// Only retry read-only calls. Never replay a capture start/stop/clear.
	if (params[1] === 'list' || params[1] === 'detail') {
		var list = params[1] === 'list';
		function read(argv, direct) {
			var req = direct ? fs.exec_direct(cmd, argv, 'text') : fs.exec(cmd, argv);
			return req.then(function(res) {
				var reply = parseJsonStdout(direct ? { stdout: res } : res);
				if (!reply || (list ? !Array.isArray(reply.items) : !('ok' in reply)))
					throw new Error('无效的信令响应');
				return reply;
			});
		}
		function fallback() {
			function attempt(limit) {
				var argv = list ? [ 'signaling', 'list', String(limit) ] : params;
				return read(argv, false).catch(function(err) {
					if (!list || err.name !== 'UnsupportedError' || limit <= 10) throw err;
					return attempt(Math.max(10, Math.floor(limit / 2)));
				});
			}
			return attempt(list ? Math.min(Number(params[2]) || 100, 100) : 0);
		}
		if (typeof fs.exec_direct !== 'function') return fallback();
		return read(params, true).catch(fallback);
	}
	return fs.exec(cmd, params).then(parseJsonStdout);
}

function inferScs(band, arfcn) {
	arfcn = Number(arfcn || 0);
	var b = String(band || '').replace(/^[nB]/i, '');
	if (b === '1' || b === '2' || b === '3' || b === '5' || b === '7' || b === '8' || b === '20' || b === '25' || b === '26' || b === '28' || b === '66' || b === '71')
		return 15;
	if (b === '38' || b === '39' || b === '40' || b === '41' || b === '48' || b === '77' || b === '78' || b === '79')
		return 30;
	if (arfcn >= 460000) return 30;
	return 15;
}

function fmtAge(ageMs) {
	if (ageMs == null) return '--';
	ageMs = Number(ageMs);
	if (ageMs < 1000) return ageMs + ' ms';
	if (ageMs < 60000) return (ageMs / 1000).toFixed(1) + ' s';
	return (ageMs / 60000).toFixed(1) + ' 分钟前';
}

function fmtBytes(value) {
	value = Number(value || 0);
	if (value >= 1048576) return (value / 1048576).toFixed(2) + ' MiB';
	if (value >= 1024) return (value / 1024).toFixed(1) + ' KiB';
	return value + ' B';
}

function fmtTime(ms) {
	var d = new Date(Number(ms || 0));
	if (isNaN(d.getTime()) || Number(ms || 0) <= 0) return '--';
	var t = d.toLocaleTimeString('zh-CN', { hour12: false });
	return t + '.' + String(d.getMilliseconds()).padStart(3, '0');
}

function present(value) {
	return value === null || value === undefined || value === '' ? '--' : String(value);
}

function reasonText(reason) {
	return ({
		duration: '已达到设定抓取时长',
		record_limit: '已达到设定记录上限',
		stopped: '已手动停止抓取',
		process_exit: '抓取进程已退出',
		cleared: '记录已清空',
		idle_timeout: '解码器闲置休眠',
		idle_client_timeout: '页面长时间关闭已自动停止'
	})[reason] || reason || '就绪 · 点击右侧「开始抓取」采集空口信令';
}

function toastInfo(msg, durMs) {
	try {
		var note = ui.addNotification(null, E('p', msg), 'info');
		window.setTimeout(function() {
			if (note && note.parentNode) note.parentNode.removeChild(note);
		}, durMs || 2600);
		return note;
	} catch (e) {
		return null;
	}
}

function sigMetricText(st) {
	if (!st.by_log_id) return '';
	const lines = ['耗时 µs：P50 / P99 / 最大值（样本数）'];
	const names = { global_gap: '全局槽间隔', burst_gap: '连续轮询间隔', idle_gap: '经过等待的间隔',
		global_query: '全局查询', dedicated_query: '专槽查询', poll: '整轮查询' };
	for (const k of Object.keys(names)) {
		if (!st[k + '_samples']) continue;
		lines.push(names[k] + '：' + st[k + '_p50_us'] + ' / ' + st[k + '_p99_us'] + ' / ' +
			st[k + '_max_us'] + '（' + st[k + '_samples'] + '）');
	}
	lines.push('耗时分位取最近 1024 个样本；最大值和计数为全程。');
	if (st.diag_enabled) lines.push('单次 DIAG 回调观测峰值：' + st.diag_batch_max);
	if (st.diag_enabled && st.diag_ambiguous != null) lines.push('已匹配中存在多候选或仅前缀匹配：' + st.diag_ambiguous);
	if (st.diag_delay_p50_ms != null) lines.push('匹配时差 DIAG − ZLOG（ms）P50 / P99：' +
		st.diag_delay_p50_ms + ' / ' + st.diag_delay_p99_ms);
	lines.push('', '日志 ID：ZLOG / DCI / AUX 明文 · 匹配 / 未匹配');
	for (const id of Object.keys(st.by_log_id)) {
		const x = st.by_log_id[id];
		lines.push(id + '：' + x.zlog_records + ' / ' + x.dci_records + ' / ' + x.aux_records +
			' · ' + (x.diag_observed ? x.zlog_matched + ' / ' + x.zlog_missed : '—'));
	}
	lines.push('未匹配不等于空口丢包。');
	return lines.join('\n');
}

const sigProfiles = {
	eco: { label: '省电', wait: 1500 },
	balanced: { label: '均衡', wait: 750 },
	performance: { label: '高性能', wait: 250 }
};

const sigStrategies = { raw: '原始完整', smart: '智能精简', priority: '关键事件优先' };

function updateStrategyHint(strategy, st) {
	var hint = document.getElementById('u60-sig-strategy-hint');
	var flow = window.U60SignalFlow;
	if (hint) hint.textContent = flow && flow.strategyHint ? flow.strategyHint(strategy, st, _) : '';
}
const sigCellFields = { plmn: 'PLMN', pci: 'PCI', arfcn: 'ARFCN', index: '小区上下文' };

function sigProfileStatus(st) {
	const p = sigProfiles[st.capture_profile];
	const wait = st.idle_wait_us;
	const warming = st.prewarm_count != null || st.prewarm_active;
	return (p ? ` · ${p.label}` : '') + (wait != null ? ` · 空闲等待 ${wait} µs` : '') +
		(warming ? ` · ${st.running && st.prewarm_active ? '采集预热中' : '采集预热'} ${Number(st.prewarm_count || 0)} 次` : '');
}

function sigModeLabel(mode) {
	return ({
		all: '全量 RRC + NAS',
		nas: '4G + 5G · 独立 NAS',
		rrc: '仅 RRC 空口',
		nr: '仅 5G NR',
		nr_nas: '5G NR · 独立 NAS',
		nr_rrc: '5G NR · 仅 RRC',
		lte: '仅 4G LTE'
	})[mode] || '全量 RRC + NAS';
}

function sigModeHint(mode) {
	return ({
		all: '全量采集 4G/5G RRC 与 NAS（4G 自动走 DCI 明文队列，5G 走 QMI ZLOG + DIAG 漏包哨兵；5G 高速突发时 NR RRC 仍可能覆写共享槽内同毫秒明文 NAS）。',
		nas: '仅抓取独立 NAS 钩子（5G B80A/B80B/B800 独占 ZLOG 防被 NR RRC 覆写 + 4G DCI NAS）；注：仅随 NR rrcSetupComplete/ULInformationTransfer 携带且未单触 NAS 钩子的消息需用全量模式。',
		rrc: '仅抓取 4G/5G RRC 空口信令（5G ZLOG B821 + 4G DCI B0C0），减少非空口轮询占用。',
		nr: '仅抓取 5G NR 制式信令（NR RRC + 5GMM/5GSM），屏蔽 4G LTE 噪声。',
		nr_nas: '只订阅 5GMM / 5GSM 独立日志，不订阅 B821 或 LTE。仅由 RRC 携带的 NAS 可能缺失。',
		nr_rrc: '只订阅 NR RRC（B821），不轮询 NAS 专槽。解码器仍会尝试展开 RRC 内嵌的 NAS。',
		lte: '仅抓取 4G LTE 制式信令（纯 DCI 明文队列，无 1016 B 上限且零 QMI 轮询开销）。'
	})[mode] || '全量采集 4G/5G RRC 与 NAS。';
}

function hexDump(hex) {
	hex = String(hex || '').replace(/[^0-9a-f]/gi, '');
	if (!hex) return '无数据';
	var out = [];
	for (var off = 0; off < hex.length; off += 32) {
		var part = hex.substr(off, 32);
		var bytes = [];
		var ascii = '';
		for (var i = 0; i < part.length; i += 2) {
			var b = parseInt(part.substr(i, 2), 16);
			bytes.push(part.substr(i, 2).toUpperCase());
			ascii += (b >= 32 && b <= 126) ? String.fromCharCode(b) : '.';
		}
		out.push(('00000000' + (off / 2).toString(16)).slice(-8) + '  ' +
			bytes.join(' ').padEnd(47, ' ') + '  |' + ascii + '|');
	}
	return out.join('\n');
}

function copyText(text) {
	if (navigator.clipboard && window.isSecureContext)
		return navigator.clipboard.writeText(text);
	return new Promise(function(resolve, reject) {
		var area = document.createElement('textarea');
		area.value = text;
		area.setAttribute('readonly', 'readonly');
		area.style.position = 'fixed';
		area.style.left = '-9999px';
		document.body.appendChild(area);
		area.select();
		try {
			if (!document.execCommand('copy')) throw new Error('copy rejected');
			resolve();
		} catch (e) {
			reject(e);
		} finally {
			area.remove();
		}
	});
}

function treeNode(label, value, depth) {
	if (value === null || typeof value !== 'object') {
		return E('li', { 'class': 'u60-ns-tree-leaf' }, [
			E('span', { 'class': 'u60-ns-tree-key' }, [ label + ': ' ]),
			E('span', { 'class': 'u60-ns-tree-val' }, [ String(value) ])
		]);
	}

	var childLabel = label;
	var children = value;
	if (!Array.isArray(value) && value.name && Array.isArray(value.children)) {
		childLabel = String(value.name) + (value.value != null && value.value !== '' ? ': ' + value.value : '');
		children = value.children;
	} else if (!Array.isArray(value) && value.choice != null && value.value !== undefined) {
		childLabel = label + ' · ' + value.choice;
		children = value.value;
	}

	var entries = Array.isArray(children)
		? children.map(function(v, i) { return [ String(i), v ]; })
		: ((children && typeof children === 'object') ? Object.keys(children).map(function(k) { return [ k, children[k] ]; }) : []);
	var list = E('ul', { 'class': 'u60-ns-tree-children' });
	entries.forEach(function(entry) { list.appendChild(treeNode(entry[0], entry[1], depth + 1)); });
	if (!entries.length) list.appendChild(E('li', { 'class': 'u60-ns-tree-empty' }, [ '空' ]));
	return E('li', { 'class': 'u60-ns-tree-branch' }, [
		E('details', { 'open': depth < 2 ? 'open' : null }, [
			E('summary', { 'class': 'u60-ns-tree-summary' }, [ childLabel ]),
			list
		])
	]);
}

function scopeBadge(c) {
	var sc = c.scope || (c.serving ? 'serving' : 'intra');
	if (sc === 'serving' || c.serving)
		return E('span', { 'class': 'u60-ns-pill ok' }, [ '主服务' ]);
	if (sc === 'scc')
		return E('span', { 'class': 'u60-ns-pill purp' }, [ '辅载波 CA' ]);
	if (sc === 'inter')
		return E('span', { 'class': 'u60-ns-pill warn' }, [ '异频段' ]);
	if (sc === 'intra_band')
		return E('span', { 'class': 'u60-ns-pill blue' }, [ '异频点' ]);
	return E('span', { 'class': 'u60-ns-pill muted' }, [ '同频' ]);
}

var workbenchCss = [
	'.u60-ns-wrap{--ns-surface:var(--surface-raised,var(--surface-color,#ffffff));--ns-card:var(--surface-color,#ffffff);--ns-sub-bg:var(--surface-muted,#f1f5f9);--ns-seg-bg:rgba(15,23,42,.07);display:flex;flex-direction:column;gap:14px;}',
	'[data-darkmode="true"] .u60-ns-wrap{--ns-surface:var(--surface-raised,var(--surface-color,#1e293b));--ns-card:var(--surface-color,#1e293b);--ns-sub-bg:var(--surface-muted,#0f172a);--ns-seg-bg:rgba(15,23,42,.28);}',
	'.u60-ns-wrap *{box-sizing:border-box;}',
	'.u60-ns-top{position:relative;z-index:2;padding:16px 20px;border-radius:14px;background-color:var(--ns-surface);background-image:linear-gradient(135deg,rgba(79,70,229,.12),rgba(14,165,233,.08));border:1px solid rgba(99,102,241,.28);box-shadow:var(--section-shadow,0 4px 12px rgba(15,23,42,.05));display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:14px;}',
	'.u60-ns-top-title{font-size:20px;font-weight:800;margin:0 0 4px!important;padding:0!important;background:transparent!important;border:none!important;border-radius:0!important;box-shadow:none!important;display:flex;align-items:center;gap:10px;flex-wrap:wrap;}',
	'.u60-ns-top-sub{font-size:12.5px;opacity:.82;font-variant-numeric:tabular-nums;}',
	'.u60-ns-seg{display:inline-flex;padding:4px;border-radius:11px;background:var(--ns-seg-bg);border:1px solid rgba(148,163,184,.28);gap:4px;flex-wrap:wrap;}',
	'.u60-ns-segbtn{height:auto!important;min-height:0!important;line-height:1.35!important;border:none!important;border-radius:8px!important;padding:7px 14px!important;font-size:13px;font-weight:700;cursor:pointer;background:transparent;color:inherit;opacity:.76;display:inline-flex;align-items:center;gap:7px;transition:all .16s ease;}',
	'.u60-ns-segbtn:hover{opacity:1;background:rgba(148,163,184,.14);}',
	'.u60-ns-segbtn.active{opacity:1;background:#4f46e5;color:#fff!important;box-shadow:0 2px 10px rgba(79,70,229,.35);}',
	'.u60-ns-segcnt{padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;background:rgba(148,163,184,.22);font-variant-numeric:tabular-nums;}',
	'.u60-ns-segbtn.active .u60-ns-segcnt{background:rgba(255,255,255,.22);color:#fff;}',
	'.u60-ns-card{border-radius:13px;border:1px solid rgba(148,163,184,.24);background-color:var(--ns-card);box-shadow:var(--section-shadow,0 2px 8px rgba(15,23,42,.03));overflow:hidden;}',
	'.u60-ns-console-top{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px 11px;flex-wrap:wrap;}',
	'.u60-ns-dot{width:9px;height:9px;border-radius:50%;background:#94a3b8;display:inline-block;flex-shrink:0;}',
	'.u60-ns-dot.live{background:#10b981;box-shadow:0 0 0 3px rgba(16,185,129,.18);animation:u60NsPulse 1.8s ease-in-out infinite;}',
	'.u60-ns-dot.warn{background:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.2);animation:u60NsPulse 1.2s ease-in-out infinite;}',
	'.u60-ns-statline{margin-top:4px;font-size:12.5px;opacity:.78;font-variant-numeric:tabular-nums;line-height:1.5;}',
	'.u60-ns-decbadge{padding:5px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.28);background:rgba(148,163,184,.08);font-size:11.5px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}',
	'.u60-ns-decbadge.ready{border-color:rgba(16,185,129,.4);background:rgba(16,185,129,.10);color:#10b981;}',
	'.u60-ns-decbadge.loading{border-color:rgba(59,130,246,.4);background:rgba(59,130,246,.10);color:#3b82f6;}',
	'.u60-ns-decbadge.warn{border-color:rgba(245,158,11,.45);background:rgba(245,158,11,.10);color:#d97706;}',
	'.u60-ns-prog{height:3px;background:rgba(148,163,184,.18);overflow:hidden;}',
	'.u60-ns-prog>span{display:block;width:0;height:100%;background:linear-gradient(90deg,#4f46e5,#0ea5e9,#10b981);transition:width .35s linear;}',
	'.u60-ns-prog.continuous>span{width:36%;animation:u60NsSweep 2.1s ease-in-out infinite;}',
	'.u60-ns-toolbar{display:flex;align-items:flex-end;justify-content:space-between;gap:10px;padding:10px 18px 14px;border-top:1px solid rgba(148,163,184,.14);flex-wrap:wrap;}',
	'.u60-ns-ctrl-grp{display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap;}',
	'.u60-ns-field{display:flex;flex-direction:column;gap:3px;font-size:11px;opacity:.82;font-weight:600;}',
	'.u60-ns-field select,.u60-ns-filterbar select{min-width:112px;max-width:100%;height:33px;padding:3px 26px 3px 9px;font-size:12.5px;}',
	'.u60-ns-toolbar .cbi-button,.u60-ns-filterbar .cbi-button{min-height:33px;margin:0;padding:4px 13px;font-size:12.5px;}',
	'.u60-ns-filterbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
	'.u60-ns-query{min-width:220px;flex:1;height:33px;padding:4px 11px;font-size:12.5px;}',
	'.u60-ns-shown{font-size:12px;opacity:.75;white-space:nowrap;font-variant-numeric:tabular-nums;}',
	'.u60-ns-tblwrap{max-height:max(360px,calc(100vh - 380px));overflow:auto;border:1px solid rgba(148,163,184,.24);border-radius:12px;background-color:var(--ns-card);box-shadow:var(--section-shadow,0 2px 8px rgba(15,23,42,.03));}',
	'.u60-ns-tbl{margin:0!important;width:100%;}',
	'.u60-ns-tbl .table-titles{position:sticky;top:0;z-index:2;background-color:var(--ns-sub-bg);}',
	'.u60-ns-tbl .tr.clickable{cursor:pointer;transition:background .12s ease;}',
	'.u60-ns-tbl .tr.clickable:hover{background:rgba(99,102,241,.08);}',
	'.u60-ns-pill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;white-space:nowrap;}',
	'.u60-ns-pill.ok{background:rgba(16,185,129,.18);color:#10b981;border:1px solid rgba(16,185,129,.34);}',
	'.u60-ns-pill.blue{background:rgba(14,165,233,.16);color:#0284c7;border:1px solid rgba(14,165,233,.34);}',
	'.u60-ns-pill.purp{background:rgba(139,92,246,.18);color:#8b5cf6;border:1px solid rgba(139,92,246,.35);}',
	'.u60-ns-pill.warn{background:rgba(245,158,11,.18);color:#d97706;border:1px solid rgba(245,158,11,.38);}',
	'.u60-ns-pill.muted{background:rgba(148,163,184,.18);opacity:.88;}',
	'.u60-ns-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;font-variant-numeric:tabular-nums;}',
	'.u60-ns-lockbar{display:none;padding:10px 16px;border-radius:11px;border:1px solid rgba(245,158,11,.42);background:rgba(245,158,11,.10);justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;}',
	'.u60-ns-detail-meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin:10px 0;}',
	'.u60-ns-meta-box{padding:7px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.24);background:rgba(148,163,184,.06);}',
	'.u60-ns-meta-lbl{display:block;font-size:10px;opacity:.68;margin-bottom:2px;}',
	'.u60-ns-meta-val{display:block;font-size:11.5px;font-weight:600;word-break:break-all;}',
	'.u60-ns-warnbox{padding:8px 12px;margin-bottom:10px;border-radius:8px;border-left:3px solid #f59e0b;background:rgba(245,158,11,.12);font-size:12px;line-height:1.5;}',
	'.u60-ns-tabbody{max-height:52vh;min-height:180px;overflow:auto;padding:12px;border:1px solid rgba(148,163,184,.26);border-radius:9px;background:rgba(15,23,42,.04);}',
	'.u60-ns-tabbody pre{margin:0;white-space:pre-wrap;word-break:break-word;font:11.5px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}',
	'.u60-ns-tabbody pre.hex{white-space:pre;word-break:normal;}',
	'.u60-ns-tree{margin:0;padding-left:2px;font:11.5px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}',
	'.u60-ns-tree-leaf,.u60-ns-tree-branch{margin:3px 0;list-style:none;}',
	'.u60-ns-tree-key,.u60-ns-tree-summary{font-weight:700;}',
	'.u60-ns-tree-val{word-break:break-all;}',
	'.u60-ns-tree-children{margin:3px 0 3px 10px;padding-left:11px;border-left:1px solid rgba(148,163,184,.32);}',
	'.u60-ns-tree-summary{cursor:pointer;word-break:break-all;}',
	'.u60-ns-tree-empty{list-style:none;opacity:.65;}',
	'.u60-ns-hit{padding:0 2px;background:#fde047;color:#1e293b;border-radius:2px;}',
	'.u60-ns-hit.active{background:#f59e0b;color:#fff;}',
	'@keyframes u60NsPulse{0%,100%{opacity:1}50%{opacity:.45}}',
	'@keyframes u60NsSweep{0%{transform:translateX(-110%)}100%{transform:translateX(300%)}}'
].join('\n');

return view.extend({
	activePane: (typeof window !== 'undefined' && window.location && window.location.hash === '#nbr') ? 'nbr' : 'sig',
	// Signaling state
	sigStatus: {},
	sigItems: [],
	sigCellQuality: null,
	sigBusy: false,
	detailBusy: false,
	sigWarmed: false,
	lastSigTableSig: null,
	// Neighbor state
	nbrStreaming: true,
	nbrFilter: 'all',
	nbrQuery: '',
	lastNbr: {},
	lastModem: {},
	lastLock: null,
	sweepOptimisticUntil: 0,
	lockBusyUntil: 0,
	pointerHoldUntil: 0,

	readStatePassive: function() {
		return L.resolveDefault(fs.read('/tmp/u60-state.json'), '{}').then(function(raw) {
			try { return JSON.parse(raw || '{}'); } catch (e) { return {}; }
		});
	},

	readNbrPassive: function() {
		return L.resolveDefault(fs.read('/tmp/u60-neighbors.json'), '{}').then(function(raw) {
			try { return JSON.parse(raw || '{}'); } catch (e) { return {}; }
		});
	},

	readSigStatusPassive: function() {
		return L.resolveDefault(fs.read('/tmp/u60-signaling-status.json'), '{}').then(function(raw) {
			try { return JSON.parse(raw || '{}'); } catch (e) { return {}; }
		});
	},

	pollActive: function(forceBoth) {
		var self = this;
		if (this._pollPromise && !forceBoth)
			return this._pollPromise;
		var gen = (this._pollGen = (this._pollGen || 0));
		var pState = this.readStatePassive();
		var wantSigLive = forceBoth || this.activePane === 'sig';
		var wantNbrLive = forceBoth || this.activePane === 'nbr';

		var pSig = wantSigLive
			? Promise.all([ ctlSig([ 'status' ]).catch(function() { return self.readSigStatusPassive(); }),
				ctlSig([ 'list', '500' ]).catch(function(err) { return { listError: err.name || 'Error' }; }) ])
			: Promise.all([ this.readSigStatusPassive(), Promise.resolve(null) ]);

		var canStreamNbr = wantNbrLive && this.nbrStreaming && (Date.now() >= this.lockBusyUntil);
		var pNbr = canStreamNbr
			? fs.exec('/usr/bin/u60-ctl', [ 'neighbors' ]).then(parseJsonStdout).catch(function() { return self.readNbrPassive(); })
			: this.readNbrPassive();

		var run = Promise.all([ pState, pSig, pNbr ]).then(function(res) {
			var st = res[0] || {};
			self.lastModem = st.modem || {};
			self.lastLock = (self.lastModem && self.lastModem.cell_lock) || null;
			if (gen === self._pollGen) {
				// Status is a snapshot. Merging it retains old quotas and cell counters after clear.
				if (res[1] && res[1][0] && res[1][0].running != null) self.sigStatus = res[1][0];
				if (res[1] && res[1][1]) {
					self.sigListError = res[1][1].listError || '';
					self.sigItems = Array.isArray(res[1][1].items) ? res[1][1].items : [];
					self.sigCellQuality = res[1][1].cell_quality || null;
				}
			}
			self.lastNbr = res[2] || {};
			return res;
		}).finally(function() {
			if (self._pollPromise === run)
				self._pollPromise = null;
		});
		this._pollPromise = run;
		return run;
	},

	load: function() {
		var self = this;
		if (!window.U60SignalFlow && !document.getElementById('u60-flow-script')) {
			var script = document.createElement('script');
			script.id = 'u60-flow-script';
			script.src = '/u60/sig-flow.js?v=20261224-p3f-r2';
			script.onload = function() { if (document.getElementById('u60-flow')) self.updateSigPane(true); };
			script.onerror = function() { script.remove(); };
			document.head.appendChild(script);
		}
		this.activePane = (typeof window !== 'undefined' && window.location && window.location.hash === '#nbr') ? 'nbr' : 'sig';
		this.sigStatus = {};
		this.sigItems = [];
		this.sigCellQuality = null;
		this.sigCellCapture = null;
		this.sigListError = '';
		this.sigBusy = false;
		this.detailBusy = false;
		this.sigWarmed = false;
		this.lastSigTableSig = null;
		this.lastNbr = {};
		this.lastModem = {};
		this.lastLock = null;
		this._pollGen = 1;
		this._pollPromise = null;
		return this.pollActive(true).then(function(res) {
			ctlSig([ 'warm' ]).then(function(wst) {
				if (wst && wst.ok) {
					self.sigWarmed = true;
					self.sigStatus = Object.assign({}, self.sigStatus, wst);
				}
				self.updateAll(false);
			}).catch(function() {});
			return res;
		});
	},

	switchPane: function(pane) {
		if (pane !== 'sig' && pane !== 'nbr') return;
		this.activePane = pane;
		try {
			if (window.history && window.history.replaceState)
				window.history.replaceState(null, '', '#' + pane);
		} catch (e) {}
		var sigBox = document.getElementById('u60-pane-sig');
		var nbrBox = document.getElementById('u60-pane-nbr');
		var btnSig = document.getElementById('u60-tab-sig');
		var btnNbr = document.getElementById('u60-tab-nbr');
		if (sigBox) sigBox.style.display = (pane === 'sig') ? 'flex' : 'none';
		if (nbrBox) nbrBox.style.display = (pane === 'nbr') ? 'flex' : 'none';
		if (btnSig) btnSig.className = 'u60-ns-segbtn' + (pane === 'sig' ? ' active' : '');
		if (btnNbr) btnNbr.className = 'u60-ns-segbtn' + (pane === 'nbr' ? ' active' : '');

		var self = this;
		if (pane === 'sig' && !this.sigWarmed) {
			ctlSig([ 'warm' ]).then(function(wst) {
				if (wst && wst.ok) self.sigWarmed = true;
			}).catch(function() {});
		}
		this.pollActive(false).then(function() { self.updateAll(true); });
	},

	/* -------------------- Top Serving Header -------------------- */
	updateTopHeader: function() {
		var m = this.lastModem || {};
		var lk = this.lastLock || {};
		var subEl = document.getElementById('u60-ns-top-sub');
		var lkBadge = document.getElementById('u60-ns-top-lock');
		if (subEl) {
			if (!m.registered) {
				subEl.textContent = '当前未驻留蜂窝小区 · 支持离线回放已抓取信令';
			} else {
				subEl.textContent = (m.operator_zh || '已驻留') + '  ·  ' + (m.rat || '5G') +
					'  ·  频段 ' + (m.band || '--') + ' (' + (m.bandwidth_mhz || 0) + ' MHz)' +
					'  ·  PCI ' + present(m.pci) + '  ·  ARFCN ' + present(m.arfcn) +
					'  ·  RSRP ' + present(m.rsrp) + ' dBm  ·  SINR ' + present(m.sinr) + ' dB';
			}
		}
		if (lkBadge) {
			if (lk.nr_locked || lk.lte_locked) {
				lkBadge.style.display = 'inline-flex';
				lkBadge.textContent = lk.nr_locked
					? ('已锁 NR PCI ' + lk.nr_pci + ' / ' + lk.nr_arfcn)
					: ('已锁 LTE PCI ' + lk.lte_pci + ' / ' + lk.lte_earfcn);
			} else {
				lkBadge.style.display = 'none';
			}
		}
		var sigCntEl = document.getElementById('u60-tab-sig-cnt');
		if (sigCntEl) {
			var sc = Number((this.sigStatus && this.sigStatus.count) || this.sigItems.length || 0);
			sigCntEl.textContent = (this.sigStatus && this.sigStatus.running) ? ('抓取中 · ' + sc) : (sc + ' 条');
		}
		var nbrCntEl = document.getElementById('u60-tab-nbr-cnt');
		if (nbrCntEl) {
			var nc = ((this.lastNbr && this.lastNbr.cells) || []).length;
			nbrCntEl.textContent = nc + ' 小区';
		}
	},

	/* -------------------- Signaling Analysis Pane -------------------- */
	syncSigCellOptions: function() {
		var flow = window.U60SignalFlow;
		var choices = flow && flow.cellOptions ? flow.cellOptions(this.sigItems, _) : null;
		var capture = this.sigStatus.capture_id;
		var reset = this.sigStatus.reason === 'cleared' || (capture && capture !== this.sigCellCapture);
		if (capture) this.sigCellCapture = capture;
		Object.keys(sigCellFields).forEach(function(key) {
			var sel = document.getElementById('u60-sig-flt-' + key);
			if (!sel) return;
			sel.disabled = !choices;
			if (!choices) return;
			if (reset) sel.value = 'all';
			var cur = sel.value || 'all';
			var opts = [ [ 'all', '全部 ' + sigCellFields[key] ] ].concat(choices[key]);
			// Do not silently broaden a live filter when a cell leaves the list window.
			if (!opts.some(function(o) { return String(o[0]) === cur; }))
				opts.push([ cur, sel.options[sel.selectedIndex].text ]);
			var sig = JSON.stringify(opts);
			if (sel.getAttribute('data-sig') === sig) return;
			sel.setAttribute('data-sig', sig);
			dom.content(sel, opts.map(function(o) { return E('option', { 'value': o[0] }, [ o[1] ]); }));
			sel.value = cur;
		});
	},

	sigFilters: function() {
		var filters = {};
		[ 'rat', 'layer', 'dir' ].concat(Object.keys(sigCellFields)).forEach(function(key) {
			var sel = document.getElementById('u60-sig-flt-' + key);
			if (sel && !sel.disabled && sel.value && sel.value !== 'all') filters[key] = sel.value;
		});
		var q = String((document.getElementById('u60-sig-flt-q') || {}).value || '').toLowerCase().trim();
		if (q) filters.q = q;
		return filters;
	},

	filteredSigItems: function(filters) {
		var flow = window.U60SignalFlow;
		var f = filters || this.sigFilters();
		return (this.sigItems || []).filter(function(r) {
			if (f.rat && r.rat !== f.rat) return false;
			if (f.layer && r.layer !== f.layer && !(f.layer === 'NAS' && (['5GMM', '5GSM', 'EMM', 'ESM'].includes(r.layer) || r.nas_encrypted || r.nas_decrypted || String(r.name || '').indexOf(' / ') >= 0))) return false;
			if (f.dir && r.direction !== f.dir) return false;
			if (flow && flow.matchesCell && !flow.matchesCell(r, f)) return false;
			if (f.q) {
				var cell = flow && flow.cellOf ? flow.cellLabel(flow.cellOf(r)) : '';
				var hay = [ '#' + r.seq, r.name, r.inferred_name, r.security_header_label, r.source, r.diag_seq, r.rat, r.layer, r.channel, r.direction, r.log_id, r.pci, r.arfcn, cell, r.pdu_id, r.qxdm_ts ].join(' ').toLowerCase();
				if (hay.indexOf(f.q) < 0) return false;
			}
			return true;
		}).reverse();
	},

	updateSigPane: function(forceRows) {
		var st = this.sigStatus || {};
		var running = !!st.running;
		var dot = document.getElementById('u60-sig-dot');
		var title = document.getElementById('u60-sig-title');
		var stats = document.getElementById('u60-sig-stats');
		var dec = document.getElementById('u60-sig-dec');
		var prog = document.getElementById('u60-sig-prog');
		var btnToggle = document.getElementById('u60-sig-toggle');
		var selDur = document.getElementById('u60-sig-dur');
		var selLim = document.getElementById('u60-sig-lim');
		var selMode = document.getElementById('u60-sig-mode');
		var selStrategy = document.getElementById('u60-sig-strategy');
		var selProfile = document.getElementById('u60-sig-profile');
		var idle = document.getElementById('u60-sig-idle-us');
		var btnClear = document.getElementById('u60-sig-clear');
		var btnExp = document.getElementById('u60-sig-export');
		var btnExpPcap = document.getElementById('u60-sig-export-pcap');

		var activeMode = st.capture_mode || (selMode && selMode.value) || 'all';
		if (dot) dot.className = 'u60-ns-dot' + (running ? ' live' : '');
		if (title) title.textContent = running ? (st.capture_ready === false ? '正在初始化采集器…' : ('实时空口信令抓取运行中（' + sigModeLabel(activeMode) + '）')) : reasonText(st.reason);
		if (stats) {
			stats.textContent = '模式 ' + sigModeLabel(activeMode) + sigProfileStatus(st) +
				(sigStrategies[st.strategy] ? '  ·  保存 ' + sigStrategies[st.strategy] : '') +
				'  ·  输出 ' + Number(st.count || 0) + ' 条记录  ·  原始数据 ' + fmtBytes(st.raw_bytes) +
				'  ·  错误 ' + Number(st.errors || 0) +
				(st.dci_enabled ? ('  ·  4G DCI ' + Number(st.dci_records || 0) + ' 条') : '') +
				(st.diag_enabled ? ('  ·  DIAG 观测 ' + Number(st.diag_observed || 0) + '（已匹配 ' + Number(st.zlog_matched || 0) + ' / 仅日志头 ' + Number(st.zlog_missed || 0) + '）') : '') +
				(st.global_gap_samples ? ('  ·  全局槽间隔 P99 ' + st.global_gap_p99_us + ' µs') : (st.poll_p99_us ? ('  ·  轮询 P99 ' + Number(st.poll_p99_us) + ' µs') : '')) +
				(st.ring_dropped ? ('  ·  环队列丢弃 ' + Number(st.ring_dropped)) : '') +
				(st.diag_queue_dropped ? ('  ·  DIAG 队列丢弃 ' + Number(st.diag_queue_dropped)) : '') +
				(st.diag_shutdown_timeout ? '  ·  DIAG 退出超时' : '') +
				(running && Number(st.duration_sec || 0) > 0 ? ('  ·  剩余 ' + Number(st.remaining_sec || 0) + ' 秒') : '');
		}
		var metrics = document.getElementById('u60-sig-metrics');
		if (metrics) {
			metrics.hidden = !st.by_log_id;
			metrics.querySelector('pre').textContent = sigMetricText(st);
		}
		if (btnToggle) {
			btnToggle.disabled = this.sigBusy;
			btnToggle.textContent = this.sigBusy ? '处理中…' : (running ? '停止抓取' : '开始抓取');
			btnToggle.className = running ? 'cbi-button cbi-button-reset' : 'cbi-button cbi-button-action important';
		}
		if (selDur) selDur.disabled = running || this.sigBusy;
		if (selLim) selLim.disabled = running || this.sigBusy;
		if (selMode) {
			if (running && st.capture_mode) selMode.value = st.capture_mode;
			selMode.disabled = running || this.sigBusy;
		}
		if (selStrategy) {
			if (running && sigStrategies[st.strategy]) selStrategy.value = st.strategy;
			selStrategy.disabled = running || this.sigBusy;
			updateStrategyHint(running ? st.strategy : selStrategy.value, st);
		}
		if (selProfile && idle) {
			if (running && sigProfiles[st.capture_profile]) {
				selProfile.value = st.capture_profile;
				var defaultWait = sigProfiles[selProfile.value].wait;
				if (st.idle_wait_us != null && Number(st.idle_wait_us) !== (idle.value === '' ? defaultWait : Number(idle.value)))
					idle.value = Number(st.idle_wait_us) === defaultWait ? '' : String(st.idle_wait_us);
			}
			idle.placeholder = '默认 ' + sigProfiles[selProfile.value].wait;
			selProfile.disabled = idle.disabled = running || this.sigBusy;
		}
		var modeHintEl = document.getElementById('u60-sig-mode-hint');
		if (modeHintEl) modeHintEl.textContent = sigModeHint((selMode && selMode.value) || activeMode);
		if (btnClear) btnClear.disabled = running || this.sigBusy || !Number(st.count || 0);
		if (btnExp) btnExp.disabled = !Number(st.count || 0);
		if (btnExpPcap) btnExpPcap.disabled = !Number(st.count || 0);
		if (prog) {
			var bar = prog.firstElementChild;
			var secs = Number(st.duration_sec || 0);
			prog.className = 'u60-ns-prog' + (running && secs === 0 ? ' continuous' : '');
			if (bar) {
				var pct = (running && secs > 0) ? Math.max(0, Math.min(100, (secs - Number(st.remaining_sec || 0)) * 100 / secs)) : 0;
				bar.style.width = pct + '%';
			}
		}
		if (dec) {
			var dc = 'u60-ns-decbadge';
			var dt = '';
			if (st.decoder_available === false) {
				dc += ' warn';
				dt = '未检测到 Python/pycrate · 仍支持查看原始信令与 HEX';
			} else if (st.decoder_last_error) {
				dc += ' warn';
				dt = '协议模块加载失败：' + st.decoder_last_error;
			} else if (st.decoder_warm) {
				dc += ' ready';
				dt = 'pycrate 常驻解码就绪 · 缓存 ' + Number(st.decoder_cache_entries || 0) + ' 条 · 命中 ' + Number(st.decoder_cache_hits || 0) + ' 次';
			} else if (st.decoder_state === 'starting' || st.decoder_state === 'loading') {
				dc += ' loading';
				dt = '正在加载 3GPP RRC/NAS 协议表…';
			} else {
				dt = '解码引擎待命 · 点击详情自动唤醒';
			}
			dec.className = dc;
			dec.textContent = dt;
			if (this.sigListError) {
				dec.className = 'u60-ns-decbadge warn';
				dec.textContent = '信令列表读取失败（' + this.sigListError + '），自动重试中；邻区仍可用';
			}
		}

		var tbl = document.getElementById('u60-sig-table');
		if (!tbl) return;
		this.syncSigCellOptions();
		var filters = this.sigFilters();
		var items = this.filteredSigItems(filters);
		var flow = window.U60SignalFlow;
		if (flow && flow.renderCapture)
			flow.renderCapture(document.getElementById('u60-sig-capture'), st, this.sigItems, this.sigCellQuality, _);
		// Raw records are newest-first, while the flow model consumes capture order.
		if (flow) flow.mount(document.getElementById('u60-flow'), document.getElementById('u60-raw-view'),
			items.slice().reverse(), st, this.showSigDetail.bind(this), Object.keys(filters).length ? JSON.stringify(filters) : '');
		var shownEl = document.getElementById('u60-sig-shown');
		if (shownEl) {
			shownEl.textContent = '显示 ' + items.length + ' / 最近 ' + (this.sigItems || []).length + ' 条（总计 ' + Number(st.count || 0) + ' 条）';
		}
		var sig = items.map(function(r) {
			return [ r.capture_id, r.seq, r.name, r.inferred_name, r.nas_decrypted, r.security_header_type, r.diag_seq, r.dropped_in_zlog, r.incomplete_segments, r.source, r.cause_code, r.direction, r.channel, r.length, r.pci, r.arfcn, r.decoded, r.parent_seq, JSON.stringify(r.radio_context) ].join(':');
		}).join('|');
		if (!forceRows && sig === this.lastSigTableSig) return;
		this.lastSigTableSig = sig;

		var self = this;
		var frag = document.createDocumentFragment();
		frag.appendChild(E('tr', { 'class': 'tr table-titles' }, [
			E('th', { 'class': 'th' }, [ '#' ]),
			E('th', { 'class': 'th' }, [ '时间' ]),
			E('th', { 'class': 'th' }, [ '制式' ]),
			E('th', { 'class': 'th' }, [ '方向' ]),
			E('th', { 'class': 'th' }, [ '协议层 / 信道' ]),
			E('th', { 'class': 'th' }, [ '消息名称' ]),
			E('th', { 'class': 'th' }, [ 'PCI / ARFCN' ]),
			E('th', { 'class': 'th' }, [ '长度' ]),
			E('th', { 'class': 'th right' }, [ '操作' ])
		]));

		if (!items.length) {
			frag.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '9', 'style': 'padding:28px 16px;text-align:center;opacity:0.72;' }, [
					(this.sigItems || []).length
						? '当前筛选条件下无匹配信令，请调整筛选器或搜索关键字。'
						: '暂无信令记录。选择抓取时长后点击「开始抓取」，切换飞行模式、重拨或锁小区即可观察完整 RRC/NAS 建链交互。'
				])
			]));
			dom.content(tbl, frag);
			return;
		}

		items.forEach(function(r) {
			var openFn = function() { self.showSigDetail(r.seq, r.capture_id); };
			var isDecrypted = !!r.nas_decrypted;
			var isEnc = !isDecrypted && (String(r.name || '').indexOf('已加密') >= 0 || String(r.name || '').indexOf('Security protected') >= 0);
			var encPillText = (r.security_header_type === 4)
				? 'SHT=4 新上下文加密'
				: (r.security_header_type === 2 ? 'SHT=2 加密' : '加密安全头');
			var dirBadge = r.direction === 'downlink'
				? E('span', { 'class': 'u60-ns-pill blue' }, [ '↓ 下行' ])
				: (r.direction === 'uplink'
					? E('span', { 'class': 'u60-ns-pill ok' }, [ '↑ 上行' ])
					: E('span', { 'class': 'u60-ns-pill muted' }, [ present(r.direction) ]));
			frag.appendChild(E('tr', {
				'class': 'tr clickable',
				'click': openFn
			}, [
				E('td', { 'class': 'td u60-ns-mono', 'style': 'opacity:.75;white-space:nowrap;' }, [ '#' + present(r.seq) ]),
				E('td', { 'class': 'td u60-ns-mono', 'title': 'QXDM: ' + present(r.qxdm_ts) }, [ fmtTime(r.ts_ms) ]),
				E('td', { 'class': 'td' }, [
					E('span', { 'class': 'u60-ns-pill ' + (r.rat === 'NR' ? 'purp' : 'blue') }, [ present(r.rat) ])
				]),
				E('td', { 'class': 'td' }, [ dirBadge ]),
				E('td', { 'class': 'td u60-ns-mono' }, [ present(r.layer) + ' / ' + present(r.channel) ]),
				E('td', { 'class': 'td', 'style': 'font-weight:700;' }, [
					present(r.name),
					r.cause_code != null ? E('small', {}, [ ' · #' + r.cause_code + ' ' + (r.cause_text || '未知原因') ]) : '',
					r.dropped_in_zlog ? E('span', { 'class': 'u60-ns-pill warn', 'style': 'margin-left:6px;' }, [ '仅日志头 · 未匹配' ])
						: (r.diag_observed ? E('small', {}, [ ' · 仅 DIAG 日志头' ])
						: (r.incomplete_segments ? E('span', { 'class': 'u60-ns-pill warn', 'style': 'margin-left:6px;', 'title': 'missing_mask=0x' + Number(r.missing_mask || 0).toString(16) }, [ '分段缺片' ])
						: (r.truncated ? E('span', { 'class': 'u60-ns-pill warn', 'style': 'margin-left:6px;' }, [ '已截断' ])
						: (isDecrypted ? E('span', { 'class': 'u60-ns-pill ok', 'style': 'margin-left:6px;' }, [ '已解密' ])
						: (isEnc ? E('span', { 'class': 'u60-ns-pill warn', 'style': 'margin-left:6px;', 'title': r.security_header_label || '' }, [ encPillText ]) : ''))))),
					window.U60SignalFlow ? E('div', { 'style': 'font-weight:400;font-size:12px;' }, [ window.U60SignalFlow.evidence(r) ]) : '',
					r.inferred_name ? E('div', {}, [ '时序提示 · ' + r.inferred_name ]) : ''
				]),
				E('td', { 'class': 'td u60-ns-mono' }, [
					(r.pci || r.arfcn) ? (present(r.pci) + ' / ' + present(r.arfcn)) : '--'
				]),
				E('td', { 'class': 'td u60-ns-mono' }, [ r.diag_observed ? '—' : Number(r.length || 0) + ' B' ]),
				E('td', { 'class': 'td right' }, [
					E('button', {
						'class': 'cbi-button cbi-button-action',
						'style': 'padding:2px 10px;font-size:12px;',
						'click': function(ev) { ev.stopPropagation(); openFn(); }
					}, [ '详情' ])
				])
			]));
		});
		dom.content(tbl, frag);
	},

	showSigDetailContent: function(result) {
		var self = this;
		var rec = result.record || {};
		var detail = result.detail || {};
		var tabs = {}, buttons = {}, rawContents = {}, preNodes = {};
		var activeTab = 'tree';
		var searchInput, searchCount;
		var marks = [], matchIndex = -1;
		var lastSearchPre = null, lastSearchRaw = '';

		var tree = E('ul', { 'class': 'u60-ns-tree' });
		if (detail.value != null)
			tree.appendChild(treeNode(detail.name || detail.asn1_type || detail.decoder_class || 'Message', detail.value, 0));
		else
			tree.appendChild(E('li', { 'class': 'u60-ns-tree-empty' }, [ '暂无结构化解码树，请切换至十六进制或 JSON 页签查看原始字节。' ]));

		var textRaw = detail.text || '';
		var shtLabel = detail.security_header_label;
		if (!shtLabel && Array.isArray(detail.embedded_nas)) {
			var foundSht = detail.embedded_nas.find(function(x) { return x && x.security_header_label; });
			if (foundSht) shtLabel = foundSht.security_header_label;
		}
		var jsonRaw = JSON.stringify({ record: rec, decoded: detail.decoded, nas_encrypted: !!detail.nas_encrypted, security_header_type: detail.security_header_type, security_header_label: shtLabel, embedded_nas: detail.embedded_nas, value: detail.value, reason: detail.reason, inferred_name: detail.inferred_name, inference_seq: detail.inference_seq, inference_delay_ms: detail.inference_delay_ms }, null, 2);
		var payloadLength = Number(rec.length || 0) + ' B';
		if (rec.truncated && rec.declared_payload_len != null)
			payloadLength = Number(rec.length || 0) + ' / ' + Number(rec.declared_payload_len) + ' B（已截断）';
		var recordLabel = rec.truncated ? '原始 ZLOG 记录前段' : '完整原始 ZLOG 记录';
		var hexRaw = rec.diag_observed ? '仅采集到 DIAG 日志头，消息载荷不可用。' : '净载荷 (' + payloadLength + ')\n' + hexDump(rec.payload_hex) + '\n\n' + recordLabel + ' (' + Number(rec.record_len || 0) + ' 字节)\n' + hexDump(rec.raw_hex);
		var textPre = E('pre', {}, [ textRaw || '暂无可读解码文本' ]);
		var jsonPre = E('pre', {}, [ jsonRaw ]);
		var hexPre = E('pre', { 'class': 'hex' }, [ hexRaw ]);

		function activate(name) {
			activeTab = name;
			Object.keys(tabs).forEach(function(k) {
				tabs[k].style.display = k === name ? 'block' : 'none';
				buttons[k].className = k === name ? 'cbi-button cbi-button-action' : 'cbi-button cbi-button-neutral';
			});
		}
		function clearSearch() {
			if (lastSearchPre) lastSearchPre.textContent = lastSearchRaw;
			lastSearchPre = null;
			lastSearchRaw = '';
			marks = [];
			matchIndex = -1;
			if (searchInput) searchInput.value = '';
			if (searchCount) searchCount.textContent = '';
		}
		function makeTab(name, label, content, raw, pre) {
			tabs[name] = E('div', { 'style': 'display:none;' }, [ content ]);
			rawContents[name] = raw;
			if (pre) preNodes[name] = pre;
			buttons[name] = E('button', {
				'class': 'cbi-button cbi-button-neutral',
				'style': 'padding:3px 11px;font-size:12px;',
				'click': function() { clearSearch(); activate(name); }
			}, [ label ]);
		}
		function renderSearch() {
			var query = String(searchInput.value || '').trim();
			if (lastSearchPre) lastSearchPre.textContent = lastSearchRaw;
			marks = [];
			matchIndex = -1;
			if (!query) {
				lastSearchPre = null;
				lastSearchRaw = '';
				searchCount.textContent = '';
				return;
			}
			var target = textRaw ? 'text' : 'json';
			activate(target);
			var pre = preNodes[target];
			var raw = rawContents[target] || '';
			lastSearchPre = pre;
			lastSearchRaw = raw;
			var frag = document.createDocumentFragment();
			var lower = raw.toLowerCase(), needle = query.toLowerCase();
			var cursor = 0, found = 0;
			while (needle && cursor < raw.length) {
				var at = lower.indexOf(needle, cursor);
				if (at < 0) break;
				if (at > cursor) frag.appendChild(document.createTextNode(raw.substring(cursor, at)));
				var mark = E('mark', { 'class': 'u60-ns-hit' }, [ raw.substr(at, query.length) ]);
				frag.appendChild(mark);
				marks.push(mark);
				cursor = at + query.length;
				found++;
			}
			if (cursor < raw.length) frag.appendChild(document.createTextNode(raw.substring(cursor)));
			dom.content(pre, frag);
			searchCount.textContent = found ? (found + ' 处') : '无匹配';
		}
		function focusMatch() {
			if (!marks.length) return;
			if (matchIndex >= 0 && marks[matchIndex]) marks[matchIndex].classList.remove('active');
			matchIndex = (matchIndex + 1) % marks.length;
			var mark = marks[matchIndex];
			mark.classList.add('active');
			mark.scrollIntoView({ block: 'center' });
			searchCount.textContent = (matchIndex + 1) + ' / ' + marks.length;
		}

		makeTab('tree', '解码树', tree, textRaw || jsonRaw, null);
		makeTab('text', '解码文本', textPre, textRaw || '暂无可读解码文本', textPre);
		makeTab('json', 'JSON', jsonPre, jsonRaw, jsonPre);
		makeTab('hex', '十六进制 (HEX)', hexPre, hexRaw, hexPre);
		var tabBody = E('div', { 'class': 'u60-ns-tabbody' });
		Object.keys(tabs).forEach(function(k) { tabBody.appendChild(tabs[k]); });

		var navItems = self.filteredSigItems(), navIndex = -1;
		navItems.forEach(function(it, i) { if (Number(it.seq) === Number(rec.seq)) navIndex = i; });
		var prevItem = navIndex > 0 ? navItems[navIndex - 1] : null;
		var nextItem = (navIndex >= 0 && navIndex + 1 < navItems.length) ? navItems[navIndex + 1] : null;

		function metaBox(lbl, val) {
			return E('div', { 'class': 'u60-ns-meta-box' }, [
				E('span', { 'class': 'u60-ns-meta-lbl' }, [ lbl ]),
				E('span', { 'class': 'u60-ns-meta-val u60-ns-mono' }, [ present(val) ])
			]);
		}

		searchInput = E('input', {
			'class': 'cbi-input-text',
			'type': 'search',
			'style': 'width:190px;height:30px;margin-left:auto;padding:3px 9px;font-size:12px;',
			'placeholder': '搜索当前解码内容…',
			'input': renderSearch,
			'keydown': function(ev) { if (ev.key === 'Enter') { ev.preventDefault(); focusMatch(); } }
		});
		searchCount = E('span', { 'style': 'font-size:11px;opacity:.75;min-width:44px;text-align:right;' });

		var metaItems = [
			metaBox('消息序号', '#' + present(rec.seq)),
			metaBox('捕获时间', fmtTime(rec.ts_ms)),
			metaBox('QXDM 时间戳', rec.qxdm_ts)
		];
		if (shtLabel)
			metaItems.push(metaBox('NAS 安全头 (SHT)', shtLabel));
		if (rec.recv_mono_ms != null)
			metaItems.push(metaBox('主机接收时间（单调）', rec.recv_mono_us != null ? rec.recv_mono_us + ' µs' : rec.recv_mono_ms + ' ms'));
		if (rec.dnn)
			metaItems.push(metaBox('DNN', rec.dnn));
		if (Array.isArray(rec.five_qi) && rec.five_qi.length)
			metaItems.push(metaBox('5QI', rec.five_qi.join(', ')));
		var psiVal = detail.psi != null ? detail.psi : rec.psi;
		if (psiVal != null)
			metaItems.push(metaBox('PDU 会话 ID', psiVal));
		var ptiVal = detail.pti != null ? detail.pti : rec.pti;
		if (ptiVal != null)
			metaItems.push(metaBox('PTI', ptiVal));
		var causeCode = detail.cause_code != null ? detail.cause_code : rec.cause_code;
		var causeText = detail.cause_text || rec.cause_text;
		if (causeCode != null)
			metaItems.push(metaBox('NAS 原因码', '#' + causeCode + ' ' + (causeText || '未知原因')));
		if (window.U60SignalFlow) metaItems.push(metaBox('来源 / 证据', window.U60SignalFlow.evidence(Object.assign({}, rec, detail))));
		if (detail.rrc_tx != null) metaItems.push(metaBox('RRC 事务 ID', detail.rrc_tx));
		metaItems.push(
			metaBox('制式 / 方向', present(rec.rat) + ' · ' + (rec.direction === 'downlink' ? '下行' : (rec.direction === 'uplink' ? '上行' : present(rec.direction)))),
			metaBox('协议层 / 信道', present(rec.layer) + ' / ' + present(rec.channel)),
			metaBox('日志码 / PDU ID', (rec.log_id ? '0x' + rec.log_id : '--') + ' / ' + present(rec.pdu_id) + (rec.source === 'diag_dci' ? ' · 4G DCI' : '')),
			metaBox('PCI / ARFCN', (rec.pci || rec.arfcn) ? (present(rec.pci) + ' / ' + present(rec.arfcn)) : '--'),
			...(rec.diag_observed ? [metaBox('DIAG 序号', rec.diag_seq), metaBox('DIAG 日志项长度', rec.diag_item_len ?? rec.declared_payload_len)] : [metaBox('净载荷长度', payloadLength)]),
			...(rec.incomplete_segments ? [metaBox('分段掩码 / 缺片', '0x' + Number(rec.seg_mask || 0).toString(16) + ' / 缺 0x' + Number(rec.missing_mask || 0).toString(16))] : []),
			metaBox('ASN.1 / 解码器', present(detail.asn1_type || detail.decoder || detail.decoder_class))
		);

		var body = E('div', {}, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;' }, [
				E('span', { 'style': 'margin-right:auto;font-size:12px;opacity:.75;' }, [
					navIndex >= 0 ? ('当前筛选第 ' + (navIndex + 1) + ' / ' + navItems.length + ' 条') : ('记录 #' + present(rec.seq))
				]),
				E('button', { 'class': 'cbi-button cbi-button-neutral', 'style': 'padding:3px 10px;font-size:12px;', 'disabled': prevItem ? null : true, 'click': function() { if (prevItem) self.showSigDetail(prevItem.seq, rec.capture_id); } }, [ '上一条' ]),
				E('button', { 'class': 'cbi-button cbi-button-neutral', 'style': 'padding:3px 10px;font-size:12px;', 'disabled': nextItem ? null : true, 'click': function() { if (nextItem) self.showSigDetail(nextItem.seq, rec.capture_id); } }, [ '下一条' ]),
				E('button', { 'class': 'cbi-button cbi-button-neutral', 'style': 'padding:3px 10px;font-size:12px;', 'click': ui.hideModal }, [ '关闭' ])
			]),
			E('div', { 'class': 'u60-ns-detail-meta' }, metaItems),
			(detail.inferred_name ? E('div', { 'class': 'u60-ns-warnbox' }, [
				'时序提示 · ' + detail.inferred_name + (detail.inference_seq != null ? ('（依据 #' + detail.inference_seq + '，间隔 ' + detail.inference_delay_ms + ' ms）') : '')
			]) : ''),
			(detail.nas_encrypted || !detail.decoded || detail.message)
				? E('div', { 'class': 'u60-ns-warnbox' }, [ detail.message || detail.reason || '该信令包含未完全解码字段，原始字节已完整保留。' ])
				: '',
			E('div', { 'style': 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;' }, [
				buttons.tree, buttons.text, buttons.json, buttons.hex,
				E('button', {
					'class': 'cbi-button cbi-button-neutral',
					'style': 'padding:3px 11px;font-size:12px;',
					'click': function() {
						var cur = rawContents[activeTab] || textRaw || jsonRaw;
						copyText(cur).then(function() { toastInfo('已复制当前标签页内容', 1800); })
							.catch(function() { ui.addNotification(null, E('p', '复制失败，请手动选中复制'), 'warning'); });
					}
				}, [ '复制内容' ]),
				searchInput, searchCount
			]),
			tabBody
		]);

		ui.showModal(present(rec.rat) + '  ' + present(detail.name || rec.name || rec.channel) + '  #' + present(rec.seq), [ body ]);
		activate(detail.value != null ? 'tree' : 'hex');
	},

	showSigDetail: function(seq, captureId) {
		var self = this;
		captureId = captureId || this.sigStatus.capture_id;
		if (this.detailBusy) return;
		this.detailBusy = true;
		var msg = (this.sigStatus && this.sigStatus.decoder_warm)
			? '正在读取常驻解码结果…'
			: '正在唤醒 pycrate 解码引擎并解析 3GPP ASN.1 / NAS 协议（首次约需 5~10 秒）…';
		ui.showModal('信令详情 #' + seq, [ E('p', {}, [ msg ]) ]);
		ctlSig([ 'detail', String(seq) ]).then(function(result) {
			ui.hideModal();
			self.detailBusy = false;
			if (!result || !result.ok || !result.record) {
				ui.addNotification(null, E('p', '读取信令详情失败：' + ((result && result.error) || '未知错误')), 'warning');
				return;
			}
			if (captureId && result.record.capture_id !== captureId) {
				ui.addNotification(null, E('p', '采集会话已切换，请重新选择记录。'), 'warning');
				return;
			}
			self.showSigDetailContent(result);
		}).catch(function(err) {
			ui.hideModal();
			self.detailBusy = false;
			ui.addNotification(null, E('p', '信令详情请求异常：' + err), 'danger');
		});
	},

	handleSigToggle: function() {
		var self = this;
		if (this.sigBusy) return;
		var running = !!(this.sigStatus && this.sigStatus.running);
		var args = running
			? [ 'stop' ]
			: [ 'start', String((document.getElementById('u60-sig-dur') || {}).value || '60'), String((document.getElementById('u60-sig-lim') || {}).value || '2000'), String((document.getElementById('u60-sig-mode') || {}).value || 'all') ];
		if (!running) {
			var idle = document.getElementById('u60-sig-idle-us');
			var value = idle.value.trim();
			if (value && (!/^\d+$/.test(value) || Number(value) > 5000)) {
				idle.focus();
				return ui.addNotification(null, E('p', '空闲等待需留空或填写 0–5000 的整数（µs）'), 'warning');
			}
			idle.value = value;
			args.push(document.getElementById('u60-sig-profile').value || 'eco');
			args.push(value === '' ? '' : String(Number(value)));
			args.push(document.getElementById('u60-sig-strategy').value || 'smart');
		}
		this.sigBusy = true;
		this.updateSigPane(false);
		this._pollGen = (this._pollGen || 0) + 1;
		this._pollPromise = null;
		ctlSig(args).then(function(res) {
			if (!res || !res.ok)
				ui.addNotification(null, E('p', '信令抓取操作失败：' + ((res && res.error) || '未知错误')), 'warning');
			else
				self.sigStatus = res;
			return self.pollActive(true);
		}).finally(function() {
			self.sigBusy = false;
			self.updateAll(true);
		});
	},

	handleSigClear: function() {
		var self = this;
		if (this.sigStatus && this.sigStatus.running) return;
		ui.showModal('确认清空已捕获信令记录？', [
			E('p', {}, [ '将清空 /tmp/u60-signaling.jsonl 中的当前捕获数据，不影响蜂窝连接。建议先导出需留存的记录。' ]),
			E('div', { 'class': 'right', 'style': 'display:flex;gap:8px;justify-content:flex-end;' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ '取消' ]),
				E('button', {
					'class': 'btn cbi-button-reset important',
					'click': function() {
						ui.hideModal();
						self._pollGen = (self._pollGen || 0) + 1;
						self._pollPromise = null;
						ctlSig([ 'clear' ]).then(function(res) {
							self.sigItems = [];
							self.sigCellQuality = null;
							self.sigCellCapture = null;
							self.lastSigTableSig = null;
							if (res && res.ok)
								self.sigStatus = res;
							return self.pollActive(true);
						}).then(function() {
							self.updateAll(true);
						});
					}
				}, [ '确认清空' ])
			])
		]);
	},

	downloadSigFile: function(fmt) {
		var isPcap = (fmt === 'pcap' || fmt === 'pcapng');
		var isPcapng = (fmt === 'pcapng');
		var d = new Date();
		var stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '-' +
			String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0') + String(d.getSeconds()).padStart(2, '0');
		var fname = isPcapng ? ('u60-signaling-' + stamp + '.pcapng') : (isPcap ? ('u60-signaling-' + stamp + '.pcap') : ('u60-signaling-decoded-' + stamp + '.jsonl'));
		var mime = isPcapng ? 'application/x-pcapng' : (isPcap ? 'application/vnd.tcpdump.pcap' : 'application/x-ndjson;charset=utf-8');
		function triggerBlob(blob) {
			var a = document.createElement('a');
			var url = URL.createObjectURL(blob);
			a.href = url;
			a.download = fname;
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(function() { URL.revokeObjectURL(url); }, 60000);
		}
		var sid = '';
		try {
			sid = (typeof rpc !== 'undefined' && rpc.getSessionID) ? rpc.getSessionID() : ((window.L && L.env && L.env.sessionid) || '');
		} catch (e) {}
		var headers = { 'X-U60-API': '1' };
		if (sid && /^[0-9a-f]{32}$/i.test(sid) && sid !== '00000000000000000000000000000000')
			headers['X-U60-Token'] = sid;
		return fetch('/cgi-bin/u60-api?action=sig_export&format=' + encodeURIComponent(fmt), {
			headers: headers,
			credentials: 'same-origin'
		}).then(function(resp) {
			if (!resp.ok) throw new Error('HTTP ' + resp.status);
			return resp.blob();
		}).then(function(blob) {
			if (!blob || !blob.size) {
				toastInfo('当前没有可导出的信令记录');
				return;
			}
			triggerBlob(blob);
			toastInfo(isPcapng ? '已导出 Wireshark PCAPNG 文件（含包注释）' : (isPcap ? '已导出 Wireshark PCAP 文件' : '已导出带解码结果的 JSONL 文件'));
		}).catch(function() {
			var ctlFmt = isPcapng ? 'pcapng-b64' : (isPcap ? 'pcap-b64' : 'jsonl');
			return fs.exec('/usr/bin/u60-ctl', [ 'signaling', 'export', ctlFmt ]).then(function(res) {
				var out = String((res && res.stdout) || '');
				if (isPcap) {
					var b64 = out.replace(/\s+/g, '');
					if (!b64) { toastInfo('当前没有可导出的信令记录'); return; }
					var bin = atob(b64);
					var bytes = new Uint8Array(bin.length);
					for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
					triggerBlob(new Blob([ bytes ], { type: mime }));
					toastInfo(isPcapng ? '已导出 Wireshark PCAPNG 文件（含包注释）' : '已导出 Wireshark PCAP 文件');
					return;
				}
				if (out.trim()) {
					triggerBlob(new Blob([ out ], { type: mime }));
					toastInfo('已导出带解码结果的 JSONL 文件');
					return;
				}
				return fs.read('/tmp/u60-signaling.jsonl').then(function(raw) {
					if (!raw) { toastInfo('当前没有可导出的信令记录'); return; }
					triggerBlob(new Blob([ raw ], { type: mime }));
				});
			}).catch(function(err) {
				if (isPcap) {
					ui.addNotification(null, E('p', 'PCAPNG 导出失败：' + ((err && err.message) || '请检查会话权限')), 'warning');
					return;
				}
				return fs.read('/tmp/u60-signaling.jsonl').then(function(raw) {
					if (!raw) { toastInfo('当前没有可导出的信令记录'); return; }
					triggerBlob(new Blob([ raw ], { type: mime }));
				});
			});
		});
	},

	handleSigExport: function() {
		return this.downloadSigFile('jsonl');
	},

	handleSigExportPcap: function() {
		return this.downloadSigFile('pcapng');
	},

	/* -------------------- Neighbor Cells Pane -------------------- */
	handleLockFromRow: function(c) {
		var self = this;
		var rat = (c.rat === 'LTE') ? 'LTE' : 'NR5G';
		var scs = (rat === 'NR5G') ? inferScs(c.band, c.arfcn) : 0;
		var bandNum = Number(String(c.band || '').replace(/^[nB]/i, '')) || 0;
		var bandStr = c.band ? (/^\d+$/.test(String(c.band)) ? ((rat === 'LTE' ? 'B' : 'n') + c.band) : String(c.band)) : '--';
		var lowFddOnly15 = (rat === 'NR5G' && (bandNum === 5 || bandNum === 8 || bandNum === 20 || bandNum === 28));

		ui.showModal('确认锁定该物理小区？', [
			E('p', {}, [
				'即将锁定至 ',
				E('b', {}, [ rat + ' · ' + bandStr + ' · PCI ' + c.pci + ' · 频点 ' + c.arfcn ]),
				'。锁定后基带将自动重搜驻留该物理小区（约 3~5 秒恢复数据连接）。'
			]),
			rat === 'NR5G' ? E('div', { 'style': 'margin:10px 0;display:flex;align-items:center;gap:10px;' }, [
				E('label', {}, [ 'NR 子载波间隔 (SCS)：' ]),
				E('select', {
					'id': 'u60-modal-scs',
					'class': 'cbi-input-select',
					'style': 'width:230px;',
					'disabled': lowFddOnly15 ? 'disabled' : null
				}, [
					E('option', { 'value': '30', 'selected': scs === 30 ? '' : null }, [ '30 kHz (TDD n41/n78/n79 常用)' ]),
					E('option', { 'value': '15', 'selected': scs === 15 ? '' : null }, [ '15 kHz (FDD n1/n3/n8/n28 常用)' ])
				])
			]) : '',
			E('div', { 'class': 'right', 'style': 'margin-top:14px;display:flex;justify-content:flex-end;gap:8px;' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ '取消' ]),
				E('button', {
					'class': 'btn cbi-button-action important',
					'click': function() {
						var chosenScs = scs;
						var sel = document.getElementById('u60-modal-scs');
						if (sel) chosenScs = Number(sel.value || scs || 30);
						ui.hideModal();
						self.lockBusyUntil = Date.now() + 2600;
						toastInfo('正在写入物理小区锁并切换驻留...', 3000);
						return fs.exec('/usr/bin/u60-ctl', [
							'lock-cell', rat, String(c.pci), String(c.arfcn), String(chosenScs), String(bandNum)
						]).then(function(r) {
							var j = parseJsonStdout(r);
							if (j.ok) {
								var effArfcn = Number(j.arfcn || c.arfcn);
								var waitMs = (j.via === 'qmi_nas') ? 2400 : 4800;
								self.lockBusyUntil = Date.now() + waitMs - 200;
								self.lastLock = (rat === 'LTE')
									? { lte_locked: true, lte_pci: Number(c.pci), lte_earfcn: effArfcn, nr_locked: false }
									: { nr_locked: true, nr_pci: Number(c.pci), nr_arfcn: effArfcn, nr_scs: chosenScs, lte_locked: false };
								self.updateAll(false);
								toastInfo('已锁定小区 ' + bandStr + ' · PCI ' + c.pci + '（频点 ' + effArfcn + '）', 3600);
								window.setTimeout(function() {
									self.lockBusyUntil = 0;
									fs.exec('/usr/bin/u60-ctl', [ 'refresh' ]).finally(function() {
										self.pollActive(false).then(function() { self.updateAll(true); });
									});
								}, waitMs);
							} else {
								self.lockBusyUntil = 0;
								ui.addNotification(null, E('p', '小区锁定失败：' + (j.error || '')), 'warning');
							}
						}).catch(function(err) {
							self.lockBusyUntil = 0;
							ui.addNotification(null, E('p', '小区锁定异常：' + err), 'danger');
						});
					}
				}, [ '确认锁定' ])
			])
		]);
	},

	buildNbrRows: function(data) {
		var self = this;
		var allCells = (data && data.cells) || [];
		var isLive = this.nbrStreaming && (data && data.streaming !== false);
		var isSweeping = !!(data && data.sweeping) || (Date.now() < this.sweepOptimisticUntil);
		var q = String((document.getElementById('u60-nbr-q') || {}).value || '').toLowerCase().trim();

		var cells = allCells.filter(function(c) {
			var sc = c.scope || (c.serving ? 'serving' : 'intra');
			if (self.nbrFilter === 'inter' && !(sc === 'serving' || sc === 'inter')) return false;
			if (self.nbrFilter === 'intra' && !(sc === 'serving' || sc === 'scc' || sc === 'intra_band' || sc === 'intra')) return false;
			if (q) {
				var hay = [ c.rat, c.band, c.pci, c.arfcn, sc ].join(' ').toLowerCase();
				if (hay.indexOf(q) < 0) return false;
			}
			return true;
		});

		var frag = document.createDocumentFragment();
		frag.appendChild(E('tr', { 'class': 'tr table-titles' }, [
			E('th', { 'class': 'th' }, [ '类型' ]),
			E('th', { 'class': 'th' }, [ '制式' ]),
			E('th', { 'class': 'th' }, [ '频段' ]),
			E('th', { 'class': 'th' }, [ '频点 (ARFCN)' ]),
			E('th', { 'class': 'th' }, [ '物理小区 (PCI)' ]),
			E('th', { 'class': 'th', 'width': '24%' }, [ 'RSRP 接收功率' ]),
			E('th', { 'class': 'th' }, [ 'RSRQ' ]),
			E('th', { 'class': 'th' }, [ '更新时间' ]),
			E('th', { 'class': 'th right' }, [ '操作' ])
		]));

		if (!cells.length) {
			frag.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '9', 'style': 'padding:24px;text-align:center;opacity:0.75;' }, [
					data.busy ? '信令采集结束后将自动恢复邻区测量。' : isLive
						? (self.nbrFilter === 'inter' && !isSweeping && !data.sweep_blocked
							? '连接态下基站暂未下发跨频段测量间隙 (MeasGap)，请点击右上角「全频段扫描」主动探测周边 4G / 5G 异频小区。'
							: '正在采集周边 4G / 5G 小区测量数据...')
						: '邻区测量已暂停，点击右上角「启动测量」恢复实时采集。'
				])
			]));
			return frag;
		}

		cells.forEach(function(c) {
			var hasRsrp = (c.rsrp != null);
			var rsrp = hasRsrp ? Number(c.rsrp) : -115;
			var pct = hasRsrp ? Math.max(4, Math.min(100, Math.round(((rsrp + 130) / 65) * 100))) : 0;
			var col = (rsrp >= -85) ? '#10b981' : ((rsrp >= -100) ? '#3b82f6' : ((rsrp >= -112) ? '#f59e0b' : '#ef4444'));
			var rowBg = c.serving ? 'background:rgba(16,185,129,.07);' : (c.scope === 'inter' ? 'background:rgba(245,158,11,.05);' : (c.scope === 'scc' ? 'background:rgba(139,92,246,.05);' : ''));

			frag.appendChild(E('tr', { 'class': 'tr', 'style': rowBg }, [
				E('td', { 'class': 'td' }, [ scopeBadge(c) ]),
				E('td', { 'class': 'td' }, [
					E('span', { 'class': 'u60-ns-pill ' + (c.rat === 'NR5G' ? 'purp' : 'blue') }, [ c.rat || 'NR5G' ])
				]),
				E('td', { 'class': 'td', 'style': 'font-weight:700;' }, [
					c.band ? (/^\d+$/.test(String(c.band)) ? ((c.rat === 'LTE' ? 'B' : 'n') + c.band) : String(c.band)) : '--'
				]),
				E('td', { 'class': 'td u60-ns-mono' }, [ String(c.arfcn || '--') ]),
				E('td', { 'class': 'td u60-ns-mono', 'style': 'font-weight:700;' }, [ String(c.pci != null ? c.pci : '--') ]),
				E('td', { 'class': 'td' }, [
					hasRsrp ? E('div', { 'style': 'display:flex;align-items:center;gap:8px;' }, [
						E('span', { 'class': 'u60-ns-mono', 'style': 'min-width:68px;font-weight:700;' }, [ rsrp.toFixed(1) + ' dBm' ]),
						E('div', { 'style': 'flex:1;height:6px;border-radius:999px;background:rgba(148,163,184,.22);overflow:hidden;min-width:60px;' }, [
							E('div', { 'style': 'height:100%;border-radius:999px;width:' + pct + '%;background:' + col + ';' })
						])
					]) : E('span', { 'style': 'opacity:.65;' }, [ '辅载波聚合' ])
				]),
				E('td', { 'class': 'td u60-ns-mono' }, [ (c.rsrq != null && c.rsrq > -40) ? (Number(c.rsrq).toFixed(1) + ' dB') : '--' ]),
				E('td', { 'class': 'td u60-ns-mono', 'style': 'opacity:.8;' }, [ fmtAge(c.age_ms) ]),
				E('td', { 'class': 'td right' }, [
					E('button', {
						'class': 'cbi-button cbi-button-action',
						'style': 'padding:2px 10px;font-size:12px;',
						'click': function() { self.handleLockFromRow(c); }
					}, [ '锁定小区' ])
				])
			]));
		});
		return frag;
	},

	updateNbrPane: function(forceRows) {
		var data = this.lastNbr || {};
		var lockObj = this.lastLock;
		var allCells = data.cells || [];
		var qshFrames = data.qsh_frames || 0;
		var qshBytes = data.diag_bytes || data.qsh_bytes || 0;
		var isLive = this.nbrStreaming && (data.streaming !== false);
		var blocked = !!(data.busy || data.sweep_blocked);
		if (blocked || data.sweeping) this.sweepOptimisticUntil = 0;
		var isSweeping = !blocked && (!!data.sweeping || (Date.now() < this.sweepOptimisticUntil));
		var sweepStep = data.sweep_step || '正在启动全频段 4G / 5G 扫频...';
		var interCnt = (data.inter_count != null) ? data.inter_count : allCells.filter(function(c) { return c.scope === 'inter'; }).length;
		var intraBandCnt = (data.intra_band_count != null) ? data.intra_band_count : allCells.filter(function(c) { return c.scope === 'intra_band'; }).length;
		var sccCnt = (data.scc_count != null) ? data.scc_count : allCells.filter(function(c) { return c.scope === 'scc'; }).length;
		var intraCnt = (data.intra_count != null) ? data.intra_count : allCells.filter(function(c) { return !c.serving && (!c.scope || c.scope === 'intra'); }).length;
		var bandCnt = data.band_count || 0;

		var dot = document.getElementById('u60-nbr-dot');
		if (dot) dot.className = 'u60-ns-dot' + (isSweeping ? ' warn' : (isLive ? ' live' : ''));
		var title = document.getElementById('u60-nbr-title');
		if (title) {
			title.textContent = data.busy ? '信令采集正在使用 DIAG 通道，邻区测量暂不可用' : isSweeping
				? ('全频段深度扫描中 · ' + sweepStep)
				: (isLive ? '实时邻区测量运行中（同频 / 异频 / 辅载波）' : '实时邻区测量已暂停');
			if (blocked && !data.busy) title.textContent += ' · 信令采集期间不可全频扫描';
		}
		var stats = document.getElementById('u60-nbr-stats');
		if (stats) {
			stats.textContent = '已解析 QSH 测量帧 ' + qshFrames.toLocaleString() + ' (' + (qshBytes / 1048576).toFixed(2) + ' MiB)  ·  异频段 ' + interCnt + ' / 异频点 ' + intraBandCnt + ' / 辅载波 ' + sccCnt + ' / 同频 ' + intraCnt + (bandCnt ? ('  ·  覆盖 ' + bandCnt + ' 个频段') : '');
		}
		var prog = document.getElementById('u60-nbr-prog');
		if (prog) prog.className = 'u60-ns-prog' + (isSweeping ? ' continuous' : '');

		var lockBar = document.getElementById('u60-nbr-lock-bar');
		var lockTxt = document.getElementById('u60-nbr-lock-txt');
		if (lockBar && lockTxt) {
			if (lockObj && (lockObj.nr_locked || lockObj.lte_locked)) {
				lockBar.style.display = 'flex';
				lockTxt.textContent = lockObj.nr_locked
					? ('当前已锁定 5G NR 物理小区：PCI ' + lockObj.nr_pci + ' · 频点 ' + lockObj.nr_arfcn + ' · SCS ' + (lockObj.nr_scs || 30) + ' kHz')
					: ('当前已锁定 4G LTE 物理小区：PCI ' + lockObj.lte_pci + ' · 频点 ' + lockObj.lte_earfcn);
			} else {
				lockBar.style.display = 'none';
			}
		}

		var btnSweep = document.getElementById('u60-btn-sweep');
		if (btnSweep) {
			btnSweep.disabled = isSweeping || blocked;
			btnSweep.textContent = isSweeping ? '全频扫描中...' : '全频段扫描';
		}
		var btnToggle = document.getElementById('u60-btn-toggle');
		if (btnToggle) {
			btnToggle.disabled = isSweeping || !!data.busy;
			btnToggle.className = isLive ? 'cbi-button cbi-button-neutral' : 'cbi-button cbi-button-action';
			btnToggle.textContent = isLive ? '暂停测量' : '启动测量';
		}

		var pillAll = document.getElementById('u60-pill-all');
		var pillInter = document.getElementById('u60-pill-inter');
		var pillIntra = document.getElementById('u60-pill-intra');
		if (pillAll) {
			pillAll.textContent = '全部小区 (' + allCells.length + ')';
			pillAll.className = (this.nbrFilter === 'all') ? 'cbi-button cbi-button-action' : 'cbi-button cbi-button-neutral';
		}
		if (pillInter) {
			pillInter.textContent = '异频段 (' + interCnt + ')';
			pillInter.className = (this.nbrFilter === 'inter') ? 'cbi-button cbi-button-action' : 'cbi-button cbi-button-neutral';
		}
		if (pillIntra) {
			pillIntra.textContent = '同频段 (' + (intraCnt + intraBandCnt + sccCnt) + ')';
			pillIntra.className = (this.nbrFilter === 'intra') ? 'cbi-button cbi-button-action' : 'cbi-button cbi-button-neutral';
		}

		if (!forceRows && Date.now() < this.pointerHoldUntil) return;
		var tbl = document.getElementById('u60-nbr-table');
		if (tbl) dom.content(tbl, this.buildNbrRows(data));
	},

	updateAll: function(forceRows) {
		this.updateTopHeader();
		if (this.activePane === 'sig')
			this.updateSigPane(forceRows);
		else
			this.updateNbrPane(forceRows);
	},

	render: function() {
		var self = this;

		function makeFieldSelect(id, label, opts, onChange) {
			var attrs = { 'id': id, 'class': 'cbi-input-select' };
			if (onChange) attrs.change = onChange;
			return E('label', { 'class': 'u60-ns-field' }, [
				E('span', {}, [ label ]),
				E('select', attrs, opts.map(function(o) {
					return E('option', { 'value': o[0], 'selected': o[2] ? 'selected' : null }, [ o[1] ]);
				}))
			]);
		}

		function makeFilterSelect(id, label, opts, onChange) {
			return E('select', { 'id': id, 'class': 'cbi-input-select', 'aria-label': label, 'change': onChange }, opts.map(function(o) {
				return E('option', { 'value': o[0] }, [ o[1] ]);
			}));
		}

		function makeNbrPill(id, key, label) {
			return E('button', {
				'id': id,
				'class': (self.nbrFilter === key) ? 'cbi-button cbi-button-action' : 'cbi-button cbi-button-neutral',
				'style': 'border-radius:999px;',
				'click': function() {
					self.nbrFilter = key;
					self.updateNbrPane(true);
				}
			}, [ label ]);
		}

		/* --- Pane 1: 4G/5G Live Signaling Analysis --- */
		var sigPane = E('div', {
			'id': 'u60-pane-sig',
			'style': 'display:' + (this.activePane === 'sig' ? 'flex' : 'none') + ';flex-direction:column;gap:12px;'
		}, [
			E('section', { 'class': 'u60-ns-card' }, [
				E('div', { 'class': 'u60-ns-console-top' }, [
					E('div', { 'style': 'min-width:240px;flex:1;' }, [
						E('div', { 'style': 'display:flex;align-items:center;gap:8px;font-size:14.5px;font-weight:700;' }, [
							E('span', { 'id': 'u60-sig-dot', 'class': 'u60-ns-dot' }),
							E('span', { 'id': 'u60-sig-title' }, [ '正在读取抓取状态…' ])
						]),
						E('div', { 'id': 'u60-sig-stats', 'class': 'u60-ns-statline' }),
						E('details', { 'id': 'u60-sig-metrics', 'hidden': '' }, [
							E('summary', {}, [ '采样间隔与分日志统计' ]),
							E('pre', { 'style': 'overflow:auto;font-size:12px;' })
						])
					]),
					E('div', { 'id': 'u60-sig-dec', 'class': 'u60-ns-decbadge loading' }, [ '正在检测 pycrate 解码引擎…' ])
				]),
				E('div', { 'id': 'u60-sig-prog', 'class': 'u60-ns-prog' }, [ E('span') ]),
				E('div', { 'class': 'u60-ns-toolbar' }, [
					E('div', { 'class': 'u60-ns-ctrl-grp' }, [
						makeFieldSelect('u60-sig-mode', '采集模式', [
							[ 'all', '全量 RRC + NAS', true ],
							[ 'nas', '4G + 5G · 独立 NAS' ],
							[ 'rrc', '仅 RRC 空口' ],
							[ 'nr', '仅 5G NR' ],
							[ 'nr_nas', '5G NR · 独立 NAS' ],
							[ 'nr_rrc', '5G NR · 仅 RRC' ],
							[ 'lte', '仅 4G LTE' ]
						], function() {
							var el = document.getElementById('u60-sig-mode-hint');
							if (el) el.textContent = sigModeHint(this.value || 'all');
						}),
						makeFieldSelect('u60-sig-strategy', '保存策略', Object.keys(sigStrategies).map(function(key) {
							return [ key, sigStrategies[key], key === 'smart' ];
						}), function() { updateStrategyHint(this.value, self.sigStatus); }),
						makeFieldSelect('u60-sig-profile', '轮询策略', Object.keys(sigProfiles).map(function(key) {
							var p = sigProfiles[key];
							return [ key, p.label + ' · ' + p.wait + ' µs', key === 'eco' ];
						}), function() {
							document.getElementById('u60-sig-idle-us').placeholder = '默认 ' + sigProfiles[this.value].wait;
						}),
						E('label', { 'class': 'u60-ns-field' }, [
							E('span', {}, [ '空闲等待（µs）' ]),
							E('input', { 'id': 'u60-sig-idle-us', 'class': 'cbi-input-text', 'type': 'text', 'inputmode': 'numeric',
								'placeholder': '默认 1500', 'style': 'width:112px;min-width:0;height:33px;padding:3px 9px;font-size:12.5px;' })
						]),
						makeFieldSelect('u60-sig-dur', '抓取时长', [
							[ '10', '10 秒' ], [ '30', '30 秒' ], [ '60', '60 秒', true ],
							[ '300', '5 分钟' ], [ '600', '10 分钟' ], [ '0', '持续抓取' ]
						]),
						makeFieldSelect('u60-sig-lim', '记录上限', [
							[ '500', '最多 500 条' ], [ '2000', '最多 2000 条', true ], [ '5000', '最多 5000 条' ]
						])
					]),
					E('div', { 'class': 'u60-ns-ctrl-grp' }, [
						E('button', { 'id': 'u60-sig-toggle', 'class': 'cbi-button cbi-button-action important', 'click': function() { self.handleSigToggle(); } }, [ '开始抓取' ]),
						E('button', { 'id': 'u60-sig-export', 'class': 'cbi-button cbi-button-neutral', 'click': function() { self.handleSigExport(); } }, [ '导出 JSONL' ]),
						E('button', { 'id': 'u60-sig-export-pcap', 'class': 'cbi-button cbi-button-neutral', 'click': function() { self.handleSigExportPcap(); } }, [ '导出 PCAPNG' ]),
						E('button', { 'id': 'u60-sig-clear', 'class': 'cbi-button cbi-button-reset', 'click': function() { self.handleSigClear(); } }, [ '清空记录' ])
					])
				]),
				E('div', { 'style': 'font-size:11.5px;opacity:.78;padding:0 18px 10px;line-height:1.45;' }, [
					E('div', { 'id': 'u60-sig-mode-hint' }, [ sigModeHint('all') ]),
					E('div', { 'id': 'u60-sig-strategy-hint' }),
					'空闲等待留空跟随轮询策略，填写 0–5000 的整数可覆盖默认值。0 为持续轮询，功耗和发热较高。'
				])
			]),
			E('div', { 'id': 'u60-sig-capture' }),
			E('div', { 'class': 'u60-ns-filterbar' }, [
				makeFilterSelect('u60-sig-flt-rat', '制式', [ [ 'all', '全部制式' ], [ 'NR', '5G NR' ], [ 'LTE', '4G LTE' ] ], function() { self.updateSigPane(true); }),
				makeFilterSelect('u60-sig-flt-layer', '协议层', [ [ 'all', '全部协议层' ], [ 'RRC', 'RRC 空口' ], [ 'NAS', 'NAS 核心网' ] ], function() { self.updateSigPane(true); }),
				makeFilterSelect('u60-sig-flt-dir', '方向', [ [ 'all', '全部方向' ], [ 'downlink', '↓ 下行 (DL)' ], [ 'uplink', '↑ 上行 (UL)' ] ], function() { self.updateSigPane(true); }),
				...Object.keys(sigCellFields).map(function(key) {
					var label = sigCellFields[key];
					return makeFilterSelect('u60-sig-flt-' + key, label, [ [ 'all', '全部 ' + label ] ], function() { self.updateSigPane(true); });
				}),
				E('input', {
					'id': 'u60-sig-flt-q',
					'class': 'cbi-input-text u60-ns-query',
					'type': 'search',
					'placeholder': '搜索消息、信道、PLMN、PCI、ARFCN、QXDM 时间戳…',
					'input': function() { self.updateSigPane(true); }
				}),
				E('span', { 'id': 'u60-sig-shown', 'class': 'u60-ns-shown' })
			]),
			E('div', { 'id': 'u60-flow' }),
			E('div', { 'id': 'u60-raw-view' }, [
				E('div', { 'class': 'u60-ns-tblwrap' }, [
					E('table', { 'id': 'u60-sig-table', 'class': 'table u60-ns-tbl' })
				])
			]),
			E('div', { 'style': 'font-size:11.5px;opacity:.72;line-height:1.6;' }, [
				'说明：LTE 优先使用 DCI，NR 读取共享最新槽和专槽。仅日志头表示 DIAG 观测未关联到 zlog 正文，可能由共享槽覆写或关联失败造成，不代表空口丢包。'
			])
		]);

		/* --- Pane 2: Real-Time Neighbor Monitoring & Cell Lock --- */
		var nbrTable = E('table', {
			'id': 'u60-nbr-table',
			'class': 'table u60-ns-tbl',
			'mousedown': function() { self.pointerHoldUntil = Date.now() + 900; },
			'touchstart': function() { self.pointerHoldUntil = Date.now() + 900; },
			'mouseup': function() { self.pointerHoldUntil = 0; }
		});

		var nbrPane = E('div', {
			'id': 'u60-pane-nbr',
			'style': 'display:' + (this.activePane === 'nbr' ? 'flex' : 'none') + ';flex-direction:column;gap:12px;'
		}, [
			E('section', { 'class': 'u60-ns-card' }, [
				E('div', { 'class': 'u60-ns-console-top' }, [
					E('div', { 'style': 'min-width:240px;flex:1;' }, [
						E('div', { 'style': 'display:flex;align-items:center;gap:8px;font-size:14.5px;font-weight:700;' }, [
							E('span', { 'id': 'u60-nbr-dot', 'class': 'u60-ns-dot live' }),
							E('span', { 'id': 'u60-nbr-title' }, [ '实时邻区测量运行中' ])
						]),
						E('div', { 'id': 'u60-nbr-stats', 'class': 'u60-ns-statline' }),
						E('div', { 'style': 'font-size:11.5px;opacity:.7;margin-top:3px;line-height:1.45;' }, [
							'连接态下基站默认仅测量当前频段；点击「全频段扫描」可主动遍历周边 4G / 5G 全频段载波并在完成后自动恢复原制式（结果保留 10 分钟）。'
						])
					]),
					E('div', { 'class': 'u60-ns-ctrl-grp' }, [
						E('button', {
							'id': 'u60-btn-sweep',
							'class': 'cbi-button cbi-button-action important',
							'click': function() {
								self.nbrStreaming = true;
								self.sweepOptimisticUntil = Date.now() + 4000;
								self.updateNbrPane(false);
								return fs.exec('/usr/bin/u60-ctl', [ 'neighbors-sweep' ]).then(parseJsonStdout).catch(function() { return {}; }).then(function(r) {
									if (r.ok && !r.busy) {
										toastInfo('已启动全频段深度扫描（约 12 秒），完成后自动恢复原网络制式', 3200);
									} else {
										self.sweepOptimisticUntil = 0;
										var busy = r.error === 'signaling_active' || r.busy;
										if (busy) self.lastNbr.sweep_blocked = true;
										self.updateNbrPane(false);
										toastInfo(busy ? '信令采集期间不可全频扫描' : '全频扫描启动失败', 3200);
									}
									return self.pollActive(false).then(function() { self.updateAll(true); });
								});
							}
						}, [ '全频段扫描' ]),
						E('button', {
							'id': 'u60-btn-toggle',
							'class': 'cbi-button cbi-button-neutral',
							'click': function() {
								self.nbrStreaming = !self.nbrStreaming;
								self.updateNbrPane(true);
								if (!self.nbrStreaming)
									return fs.exec('/usr/bin/u60-ctl', [ 'neighbors', 'stop' ]);
								return self.pollActive(false).then(function() { self.updateAll(true); });
							}
						}, [ '暂停测量' ]),
						E('button', {
							'id': 'u60-btn-unlock',
							'class': 'cbi-button cbi-button-reset',
							'click': function() {
								var unlockWait = (self.lastLock && self.lastLock.lte_locked) ? 4800 : 2500;
								self.lockBusyUntil = Date.now() + unlockWait - 200;
								toastInfo('正在发送解除物理小区锁定指令...', 3000);
								return fs.exec('/usr/bin/u60-ctl', [ 'unlock-cell' ]).then(function(res) {
									var raw = String((res && res.stdout) || '').trim();
									var j = null;
									try { j = raw ? JSON.parse(raw) : null; } catch (e) { j = null; }
									var lteOk = !j || j.lte == null || (j.lte && j.lte.ok === true);
									var nrOk  = !j || j.nr  == null || (j.nr  && j.nr.ok  === true);
									if (!res || res.code !== 0 || !j || j.ok !== true || !lteOk || !nrOk) {
										var msg = (j && j.error)
											|| (!lteOk ? 'LTE 解锁未获确认' : '')
											|| (!nrOk  ? '5G NR 解锁未获确认' : '')
											|| String((res && res.stderr) || '').trim()
											|| '未收到解除锁定确认';
										throw new Error(msg);
									}
									toastInfo('已受理解除物理小区锁定指令，正在等待基带刷新驻留状态...', 3200);
									window.setTimeout(function() {
										self.lockBusyUntil = 0;
										fs.exec('/usr/bin/u60-ctl', [ 'refresh' ]).finally(function() {
											self.pollActive(false).then(function() { self.updateAll(true); });
										});
									}, unlockWait);
								}).catch(function(err) {
									self.lockBusyUntil = 0;
									self.pollActive(false).then(function() { self.updateAll(false); });
									ui.addNotification(null, E('p', '解除小区锁定失败：' + (err && err.message ? err.message : err)), 'warning');
								});
							}
						}, [ '解除小区锁定' ])
					])
				]),
				E('div', { 'id': 'u60-nbr-prog', 'class': 'u60-ns-prog' }, [ E('span') ])
			]),
			E('div', { 'id': 'u60-nbr-lock-bar', 'class': 'u60-ns-lockbar' }, [
				E('span', { 'id': 'u60-nbr-lock-txt', 'style': 'font-weight:700;color:#d97706;font-size:13px;' }),
				E('span', { 'style': 'font-size:12px;opacity:.8;' }, [ '如需恢复多频段自由切换，请点击右上角「解除小区锁定」' ])
			]),
			E('div', { 'class': 'u60-ns-filterbar' }, [
				makeNbrPill('u60-pill-all', 'all', '全部小区'),
				makeNbrPill('u60-pill-inter', 'inter', '异频段'),
				makeNbrPill('u60-pill-intra', 'intra', '同频段'),
				E('input', {
					'id': 'u60-nbr-q',
					'class': 'cbi-input-text u60-ns-query',
					'type': 'search',
					'placeholder': '筛选频段 (如 n78 / B3)、PCI 或 ARFCN…',
					'input': function() { self.updateNbrPane(true); }
				})
			]),
			E('div', { 'class': 'u60-ns-tblwrap' }, [ nbrTable ])
		]);

		var host = E('div', { 'class': 'cbi-map u60-ns-wrap' }, [
			E('style', {}, [ workbenchCss ]),
			E('div', { 'class': 'u60-ns-top' }, [
				E('div', {}, [
					E('h2', { 'class': 'u60-ns-top-title' }, [
						'邻区信号与信令',
						E('span', { 'id': 'u60-ns-top-lock', 'class': 'u60-ns-pill warn', 'style': 'display:none;' })
					]),
					E('div', { 'id': 'u60-ns-top-sub', 'class': 'u60-ns-top-sub' }, [ '正在读取当前服务小区参数…' ])
				]),
				E('div', { 'class': 'u60-ns-seg', 'role': 'tablist' }, [
					E('button', {
						'id': 'u60-tab-sig',
						'class': 'u60-ns-segbtn' + (this.activePane === 'sig' ? ' active' : ''),
						'click': function() { self.switchPane('sig'); }
					}, [
						'实时信令分析',
						E('span', { 'id': 'u60-tab-sig-cnt', 'class': 'u60-ns-segcnt' }, [ '0 条' ])
					]),
					E('button', {
						'id': 'u60-tab-nbr',
						'class': 'u60-ns-segbtn' + (this.activePane === 'nbr' ? ' active' : ''),
						'click': function() { self.switchPane('nbr'); }
					}, [
						'邻区信号监测',
						E('span', { 'id': 'u60-tab-nbr-cnt', 'class': 'u60-ns-segcnt' }, [ '0 小区' ])
					])
				])
			]),
			sigPane,
			nbrPane
		]);

		setTimeout(function() { self.updateAll(true); }, 0);
		poll.add(function() {
			return self.pollActive(false).then(function() {
				self.updateAll(false);
			});
		}, 2);

		return host;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
