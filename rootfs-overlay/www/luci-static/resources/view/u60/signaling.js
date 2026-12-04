'use strict';
'require view';
'require dom';
'require fs';
'require poll';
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

function ctl(args) {
	return fs.exec('/usr/bin/u60-ctl', [ 'signaling' ].concat(args || [])).then(parseJsonStdout);
}

function fmtBytes(value) {
	value = Number(value || 0);
	if (value >= 1048576) return (value / 1048576).toFixed(2) + ' MiB';
	if (value >= 1024) return (value / 1024).toFixed(1) + ' KiB';
	return value + ' B';
}

function fmtTime(ms) {
	var d = new Date(Number(ms || 0));
	if (isNaN(d.getTime())) return '--';
	var t = d.toLocaleTimeString('zh-CN', { hour12: false });
	return t + '.' + String(d.getMilliseconds()).padStart(3, '0');
}

function present(value) {
	return value === null || value === undefined || value === '' ? '--' : String(value);
}

function reasonText(reason) {
	return ({
		duration: '已达到抓取时长',
		record_limit: '已达到记录上限',
		stopped: '已手动停止',
		process_exit: '抓取进程已退出',
		cleared: '记录已清空',
		idle_timeout: '解码器已闲置休眠'
	})[reason] || reason || '尚未开始抓取';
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
		return E('li', { 'class': 'u60-sig-tree-leaf' }, [
			E('span', { 'class': 'u60-sig-tree-key' }, [ label + ': ' ]),
			E('span', { 'class': 'u60-sig-tree-value' }, [ String(value) ])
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
	var list = E('ul', { 'class': 'u60-sig-tree-children' });
	entries.forEach(function(entry) { list.appendChild(treeNode(entry[0], entry[1], depth + 1)); });
	if (!entries.length) list.appendChild(E('li', { 'class': 'u60-sig-tree-empty' }, [ '空' ]));
	return E('li', { 'class': 'u60-sig-tree-branch' }, [
		E('details', { 'open': depth < 2 ? 'open' : null }, [
			E('summary', { 'class': 'u60-sig-tree-summary' }, [ childLabel ]),
			list
		])
	]);
}

var signalingCss = [
	'.u60-sig{--sig-ink:#17233b;--sig-muted:#64748b;--sig-line:#d9e4f0;--sig-panel:#f5f9fd;--sig-blue:#2563eb;--sig-nr:#6750a4;--sig-lte:#0277bd;--sig-up:#0f8f83;--sig-warn:#a15c07;background:#fff;color:var(--sig-ink);padding:16px;border:1px solid #e2eaf3;border-radius:10px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;}',
	'.u60-sig h2{margin:0 0 14px;font-family:"Bahnschrift","DIN Alternate","Segoe UI","Microsoft YaHei",sans-serif;font-size:clamp(20px,1.1vw,26px);font-weight:650;letter-spacing:.01em;color:var(--sig-ink);}',
	'.u60-sig *{box-sizing:border-box;}',
	'.u60-sig-stack{display:flex;flex-direction:column;gap:12px;}',
	'.u60-sig-console{border:1px solid #cddcea;border-radius:9px;background:linear-gradient(135deg,#f8fbff 0%,#eef5fc 100%);overflow:hidden;}',
	'.u60-sig-statusline{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:13px 15px 10px;flex-wrap:wrap;}',
	'.u60-sig-status-main{min-width:240px;flex:1;}',
	'.u60-sig-titleline{display:flex;align-items:center;gap:8px;font-size:14px;}',
	'.u60-sig-dot{width:8px;height:8px;flex:none;border-radius:50%;background:#94a3b8;box-shadow:0 0 0 3px rgba(148,163,184,.13);}',
	'.u60-sig-dot.running{background:#0f9f7f;box-shadow:0 0 0 3px rgba(15,159,127,.14);animation:u60SigPulse 1.8s ease-in-out infinite;}',
	'.u60-sig-stats{margin-top:5px;color:var(--sig-muted);font-size:clamp(12px,.55vw,14px);font-variant-numeric:tabular-nums;line-height:1.55;}',
	'.u60-sig-decoder{max-width:460px;padding:5px 9px;border:1px solid #c9d9e9;border-radius:5px;background:rgba(255,255,255,.7);color:#52657d;font:11px/1.45 "Cascadia Mono","Consolas","Microsoft YaHei",monospace;}',
	'.u60-sig-decoder.ready{border-color:#a9dbc9;background:#f0faf6;color:#15735e;}',
	'.u60-sig-decoder.loading{border-color:#b8ccec;background:#f1f6fd;color:#315f9c;}',
	'.u60-sig-decoder.warning{border-color:#ead2a9;background:#fff9ed;color:#92550b;}',
	'.u60-sig-progress{height:2px;background:#dbe7f2;overflow:hidden;}',
	'.u60-sig-progress>span{display:block;width:0;height:100%;background:linear-gradient(90deg,#2774d8,#35a5b5);transition:width .35s linear;}',
	'.u60-sig-progress.continuous>span{width:38%;animation:u60SigSweep 2.2s ease-in-out infinite;}',
	'.u60-sig-controls{display:flex;align-items:flex-end;justify-content:flex-end;gap:8px;padding:10px 15px 13px;flex-wrap:wrap;}',
	'.u60-sig-field{display:flex;flex-direction:column;gap:4px;color:var(--sig-muted);font-size:10px;letter-spacing:.04em;}',
	'.u60-sig-field select{min-width:112px;height:32px;padding:3px 28px 3px 9px;font-size:12px;}',
	'.u60-sig-controls .cbi-button{min-height:32px;margin:0;padding:4px 12px;font-size:12px;}',
	'.u60-sig .cbi-button-neutral,.u60-sig-detail .cbi-button-neutral{background:#fff;color:#35465d;border:1px solid #cbd8e5;}',
	'.u60-sig .cbi-button-neutral:hover,.u60-sig-detail .cbi-button-neutral:hover{background:#f1f6fb;color:#1e3a5f;}',
	'.u60-sig-filterbar{display:flex;align-items:center;gap:7px;flex-wrap:wrap;padding:2px 0;}',
	'.u60-sig-filterbar select{width:auto;min-width:108px;height:32px;padding:3px 26px 3px 9px;font-size:12px;}',
	'.u60-sig-query{min-width:220px;flex:1;height:32px;padding:4px 10px;font-size:12px;}',
	'.u60-sig-shown{color:#52657d;font-size:11px;font-weight:500;white-space:nowrap;font-variant-numeric:tabular-nums;}',
	'.u60-sig-table-wrap{max-height:max(320px,calc(100vh - 420px));max-height:max(320px,calc(100dvh - 420px));overflow:auto;scrollbar-gutter:stable;border:1px solid var(--sig-line);border-radius:7px;background:#fff;}',
	'.u60-sig-table{margin:0!important;font-size:clamp(12px,.58vw,14px);}',
	'.u60-sig-table .table-titles{position:sticky;top:0;z-index:2;background:#f4f8fc;box-shadow:0 1px 0 var(--sig-line);}',
	'.u60-sig-table .table-titles .th{padding:8px 9px!important;color:#52657d;font-size:10px;font-weight:650;letter-spacing:.035em;text-align:left;white-space:nowrap;}',
	'.u60-sig-table .table-titles .th:last-child{text-align:right;}',
	'.u60-sig-table .tr:not(.table-titles){cursor:pointer;transition:background .12s ease;}',
	'.u60-sig-table .tr:not(.table-titles):hover{background:#f6faff;}',
	'.u60-sig-table .tr:not(.table-titles):focus{outline:2px solid #77a9e8;outline-offset:-2px;}',
	'.u60-sig-table .td{padding:clamp(7px,.45vw,10px) 9px!important;border-color:#edf2f7!important;vertical-align:middle;}',
	'.u60-sig-time{font-family:"Cascadia Mono","Consolas",monospace;font-size:11px;white-space:nowrap;font-variant-numeric:tabular-nums;color:#43536a;}',
	'.u60-sig-rat{display:inline-block;min-width:32px;padding:2px 5px;border-radius:4px;text-align:center;font-size:10px;font-weight:700;letter-spacing:.03em;}',
	'.u60-sig-rat.nr{background:#f0ebfa;color:var(--sig-nr);}',
	'.u60-sig-rat.lte{background:#e9f5fb;color:var(--sig-lte);}',
	'.u60-sig-direction{font-size:11px;white-space:nowrap;}',
	'.u60-sig-direction.downlink{color:#2b64b1;}',
	'.u60-sig-direction.uplink{color:var(--sig-up);}',
	'.u60-sig-channel{white-space:nowrap;color:#52657d;font-family:"Cascadia Mono","Consolas",monospace;font-size:11px;}',
	'.u60-sig-message{min-width:190px;font-weight:600;color:#1e2f49;word-break:break-word;}',
	'.u60-sig-radio,.u60-sig-length{font-family:"Cascadia Mono","Consolas",monospace;font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap;color:#52657d;}',
	'.u60-sig-row-action{white-space:nowrap;text-align:right;}',
	'.u60-sig-row-action .cbi-button{margin:0;padding:2px 10px;font-size:11px;}',
	'.u60-sig-empty{padding:30px 16px!important;text-align:center;color:var(--sig-muted);cursor:default!important;}',
	'.u60-sig-footnote{color:var(--sig-muted);font-size:11px;line-height:1.65;}',
	'.u60-sig-detail{color:#17233b;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;}',
	'.u60-sig-detail *{box-sizing:border-box;}',
	'.u60-sig-detail-nav{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:10px;}',
	'.u60-sig-detail-nav .cbi-button{margin:0;padding:3px 10px;font-size:11px;}',
	'.u60-sig-detail-position{margin-right:auto;color:#64748b;font-size:11px;font-variant-numeric:tabular-nums;}',
	'.u60-sig-badges{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:9px;}',
	'.u60-sig-badge{padding:2px 6px;border:1px solid #d6e2ee;border-radius:4px;background:#f5f9fd;color:#52657d;font-size:10px;font-weight:650;}',
	'.u60-sig-meta{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;margin-bottom:10px;border:1px solid #dce6ef;border-radius:6px;overflow:hidden;background:#dce6ef;}',
	'.u60-sig-meta-item{min-width:0;padding:7px 9px;background:#f8fafc;}',
	'.u60-sig-meta-label{display:block;margin-bottom:2px;color:#728197;font-size:9px;letter-spacing:.04em;}',
	'.u60-sig-meta-value{display:block;color:#24364f;font-family:"Cascadia Mono","Consolas","Microsoft YaHei",monospace;font-size:11px;word-break:break-word;}',
	'.u60-sig-warning{padding:8px 10px;margin-bottom:10px;border-left:3px solid #d79a38;background:#fff8e9;color:#8a520d;font-size:11px;line-height:1.55;}',
	'.u60-sig-detail-tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px;}',
	'.u60-sig-detail-tools .cbi-button{margin:0;padding:3px 10px;font-size:11px;}',
	'.u60-sig-detail-search{width:210px;height:29px;margin-left:auto;padding:3px 8px;font-size:11px;}',
	'.u60-sig-search-count{min-width:48px;color:#64748b;font-size:10px;text-align:right;}',
	'.u60-sig-tabbody{max-height:52vh;min-height:180px;overflow:auto;padding:11px;border:1px solid #dce6ef;border-radius:6px;background:#f8fafc;}',
	'.u60-sig-tabbody pre{margin:0;white-space:pre-wrap;word-break:break-word;color:#25364d;font:11px/1.6 "Cascadia Mono","Consolas",monospace;}',
	'.u60-sig-tabbody pre.u60-sig-hex{white-space:pre;word-break:normal;}',
	'.u60-sig-tree{margin:0;padding-left:2px;font:11px/1.55 "Cascadia Mono","Consolas","Microsoft YaHei",monospace;}',
	'.u60-sig-tree-leaf,.u60-sig-tree-branch{margin:3px 0;list-style:none;}',
	'.u60-sig-tree-key,.u60-sig-tree-summary{font-weight:650;}',
	'.u60-sig-tree-value{word-break:break-all;}',
	'.u60-sig-tree-children{margin:3px 0 3px 10px;padding-left:11px;border-left:1px solid #d7e2ec;}',
	'.u60-sig-tree-summary{cursor:pointer;word-break:break-all;}',
	'.u60-sig-tree-empty{list-style:none;color:#7b8798;}',
	'.u60-sig-search-hit{padding:0 1px;background:#ffe38a;color:#392b05;border-radius:2px;}',
	'.u60-sig-search-hit.active{background:#f4b740;outline:1px solid #ba7910;}',
	'@keyframes u60SigPulse{0%,100%{opacity:1}50%{opacity:.48}}',
	'@keyframes u60SigSweep{0%{transform:translateX(-110%)}100%{transform:translateX(300%)}}',
	'@media(max-width:900px){.u60-sig-meta{grid-template-columns:repeat(3,minmax(0,1fr));}.u60-sig-shown{flex-basis:100%;}.u60-sig-controls{justify-content:flex-start;}}',
	'@media(max-width:720px){.u60-sig{padding:11px;}.u60-sig h2{font-size:20px;margin-bottom:10px;}.u60-sig-statusline{padding:11px 11px 9px;}.u60-sig-decoder{max-width:none;flex-basis:100%;}.u60-sig-controls{padding:9px 11px 11px;}.u60-sig-controls .cbi-button{flex:1;}.u60-sig-field{flex:1;min-width:105px;}.u60-sig-field select{width:100%;}.u60-sig-filterbar select{flex:1;min-width:30%;}.u60-sig-query{flex-basis:100%;}.u60-sig-table-wrap{max-height:none;overflow:visible;border:0;background:transparent;}.u60-sig-table,.u60-sig-table tbody{display:block;}.u60-sig-table .table-titles{display:none;}.u60-sig-table .tr:not(.table-titles){display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) auto;gap:5px 8px;margin-bottom:8px;padding:10px;border:1px solid var(--sig-line);border-radius:7px;background:#fff;box-shadow:none;}.u60-sig-table .td{display:block;padding:0!important;border:0!important;min-width:0;}.u60-sig-cell-time{grid-column:1/4;grid-row:1;}.u60-sig-cell-rat{grid-column:1;grid-row:2;}.u60-sig-cell-dir{grid-column:2;grid-row:2;}.u60-sig-cell-layer{grid-column:3;grid-row:2;}.u60-sig-cell-message{grid-column:1/-1;grid-row:3;min-width:0;padding:3px 0!important;font-size:13px;}.u60-sig-cell-radio{grid-column:1/3;grid-row:4;white-space:normal;}.u60-sig-cell-radio:before{content:"PCI / ARFCN  ";color:#8290a3;font-family:inherit;font-size:9px;}.u60-sig-cell-length{grid-column:3/5;grid-row:4;text-align:right;}.u60-sig-cell-action{grid-column:4;grid-row:1/3;align-self:start;}.u60-sig-cell-action .cbi-button{padding:2px 8px;}.u60-sig-empty{display:block!important;}.u60-sig-meta{grid-template-columns:repeat(2,minmax(0,1fr));}.u60-sig-detail-search{order:2;flex:1;margin-left:0;width:auto;min-width:150px;}.u60-sig-search-count{order:3;}.u60-sig-detail-position{flex-basis:100%;margin-bottom:2px;}.u60-sig-tabbody{max-height:55vh;padding:9px;}}',
	'@media(prefers-reduced-motion:reduce){.u60-sig *{animation:none!important;transition:none!important;}}'
].join('\n');

return view.extend({
	lastStatus: {},
	lastItems: [],
	busy: false,
	detailBusy: false,
	currentDetailSeq: null,
	lastTableSignature: null,

	refresh: function(showError) {
		var self = this;
		return Promise.all([ ctl([ 'status' ]), ctl([ 'list', '500' ]) ]).then(function(arr) {
			self.lastStatus = arr[0] || {};
			self.lastItems = (arr[1] && arr[1].items) || [];
			self.updateStatus();
			self.updateTable();
			return arr;
		}).catch(function(err) {
			if (showError) ui.addNotification(null, E('p', '信令状态读取失败：' + err), 'danger');
			return null;
		});
	},

	load: function() {
		var self = this;
		return this.refresh(true).then(function() {
			return ctl([ 'warm' ]).then(function(st) {
				if (st && st.ok) self.lastStatus = st;
				return st;
			});
		});
	},

	updateStatus: function() {
		var st = this.lastStatus || {};
		var running = !!st.running;
		var dot = document.getElementById('u60-sig-dot');
		var title = document.getElementById('u60-sig-title');
		var stats = document.getElementById('u60-sig-stats');
		var toggle = document.getElementById('u60-sig-toggle');
		var duration = document.getElementById('u60-sig-duration');
		var limit = document.getElementById('u60-sig-limit');
		var clear = document.getElementById('u60-sig-clear');
		var exportBtn = document.getElementById('u60-sig-export');
		var decoder = document.getElementById('u60-sig-decoder');
		var progress = document.getElementById('u60-sig-progress');
		if (dot) {
			dot.style.background = running ? '#0f9f7f' : '#94a3b8';
			dot.className = 'u60-sig-dot' + (running ? ' running' : '');
		}
		if (title) title.textContent = running ? '信令抓取运行中' : reasonText(st.reason);
		if (stats) stats.textContent = '记录 ' + Number(st.count || 0) + ' 条  ·  原始数据 ' + fmtBytes(st.raw_bytes) +
			'  ·  错误 ' + Number(st.errors || 0) + (running && Number(st.duration_sec || 0) > 0 ? '  ·  剩余 ' + Number(st.remaining_sec || 0) + ' 秒' : '');
		if (toggle) {
			toggle.disabled = this.busy;
			toggle.textContent = this.busy ? '正在执行…' : (running ? '停止抓取' : '开始抓取');
			toggle.className = running ? 'cbi-button cbi-button-reset' : 'cbi-button cbi-button-action important';
		}
		if (duration) duration.disabled = running || this.busy;
		if (limit) limit.disabled = running || this.busy;
		if (clear) clear.disabled = running || this.busy || !Number(st.count || 0);
		if (exportBtn) exportBtn.disabled = !Number(st.count || 0);
		if (progress) {
			var bar = progress.firstElementChild;
			var seconds = Number(st.duration_sec || 0);
			progress.className = 'u60-sig-progress' + (running && seconds === 0 ? ' continuous' : '');
			if (bar) {
				var ratio = running && seconds > 0 ? Math.max(0, Math.min(100, (seconds - Number(st.remaining_sec || 0)) * 100 / seconds)) : 0;
				bar.style.width = ratio + '%';
			}
		}
		if (decoder) {
			var decoderClass = 'u60-sig-decoder';
			var decoderText = '';
			if (!st.decoder_available) {
				decoderClass += ' warning';
				decoderText = '未检测到 Python/pycrate；原始 JSON 与 HEX 仍可使用';
			} else if (st.decoder_warm) {
				decoderClass += ' ready';
				decoderText = '解码服务已就绪  ·  缓存 ' + Number(st.decoder_cache_entries || 0) + ' 条  ·  命中 ' + Number(st.decoder_cache_hits || 0) + ' 次';
			} else if (st.decoder_state === 'error') {
				decoderClass += ' warning';
				decoderText = '常驻解码未就绪；将自动使用兼容解码模式';
			} else if (st.decoder_state === 'starting' || st.decoder_state === 'loading') {
				decoderClass += ' loading';
				decoderText = '正在加载所需协议模块，首次解码可能需要数秒';
			} else {
				decoderText = '解码器待唤醒；首次打开详情可能需要数秒';
			}
			decoder.className = decoderClass;
			decoder.textContent = decoderText;
		}
	},

	filteredItems: function() {
		var rat = (document.getElementById('u60-sig-filter-rat') || {}).value || 'all';
		var layer = (document.getElementById('u60-sig-filter-layer') || {}).value || 'all';
		var direction = (document.getElementById('u60-sig-filter-dir') || {}).value || 'all';
		var query = String((document.getElementById('u60-sig-filter-query') || {}).value || '').toLowerCase().trim();
		return (this.lastItems || []).filter(function(r) {
			if (rat !== 'all' && r.rat !== rat) return false;
			if (layer !== 'all' && r.layer !== layer && !(layer === 'NAS' && (r.name || '').includes('NAS（已加密）'))) return false;
			if (direction !== 'all' && r.direction !== direction) return false;
			if (query) {
				var text = [ r.name, r.rat, r.layer, r.channel, r.direction, r.log_id, r.pci, r.arfcn, r.pdu_id, r.qxdm_ts ].join(' ').toLowerCase();
				if (text.indexOf(query) < 0) return false;
			}
			return true;
		}).reverse();
	},

	updateTable: function() {
		var table = document.getElementById('u60-sig-table');
		if (!table) return;
		var self = this;
		var items = this.filteredItems();
		var shown = document.getElementById('u60-sig-shown');
		if (shown) shown.textContent = '显示 ' + items.length + ' / 最近 ' + (this.lastItems || []).length + ' 条  ·  本次共 ' + Number((this.lastStatus || {}).count || 0) + ' 条';
		var signature = items.map(function(r) {
			return [ r.seq, r.name, r.channel, r.length, r.pci, r.arfcn ].join(':');
		}).join('|');
		if (signature === this.lastTableSignature) return;
		this.lastTableSignature = signature;
		var frag = document.createDocumentFragment();
		frag.appendChild(E('tr', { 'class': 'tr table-titles' }, [
			E('th', { 'class': 'th' }, [ '时间' ]),
			E('th', { 'class': 'th' }, [ '制式' ]),
			E('th', { 'class': 'th' }, [ '方向' ]),
			E('th', { 'class': 'th' }, [ '层 / 信道' ]),
			E('th', { 'class': 'th' }, [ '消息名称' ]),
			E('th', { 'class': 'th' }, [ 'PCI / ARFCN' ]),
			E('th', { 'class': 'th' }, [ '长度' ]),
			E('th', { 'class': 'th right' }, [ '操作' ])
		]));
		if (!items.length) {
			frag.appendChild(E('tr', { 'class': 'tr u60-sig-empty' }, [
				E('td', { 'class': 'td u60-sig-empty', 'colspan': '8' }, [
					(this.lastItems || []).length ? '当前筛选条件下没有记录，请调整筛选或搜索词' : '暂无记录。选择抓取时长后点击「开始抓取」。'
				])
			]));
		}
		items.forEach(function(r) {
			var open = function() { self.showDetail(r.seq); };
			var ratClass = r.rat === 'NR' ? 'nr' : (r.rat === 'LTE' ? 'lte' : '');
			var directionClass = r.direction === 'downlink' ? 'downlink' : (r.direction === 'uplink' ? 'uplink' : '');
			var row = E('tr', {
				'class': 'tr', 'tabindex': '0', 'role': 'button',
				'aria-label': '查看 ' + present(r.name || r.channel) + ' 详情',
				'click': open,
				'keydown': function(ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } }
			}, [
				E('td', { 'class': 'td u60-sig-cell-time', 'title': 'QXDM: ' + present(r.qxdm_ts) }, [ E('span', { 'class': 'u60-sig-time' }, [ fmtTime(r.ts_ms) ]) ]),
				E('td', { 'class': 'td u60-sig-cell-rat' }, [ E('span', { 'class': 'u60-sig-rat ' + ratClass }, [ present(r.rat) ]) ]),
				E('td', { 'class': 'td u60-sig-cell-dir' }, [ E('span', { 'class': 'u60-sig-direction ' + directionClass }, [ r.direction === 'downlink' ? '下行' : (r.direction === 'uplink' ? '上行' : present(r.direction)) ]) ]),
				E('td', { 'class': 'td u60-sig-cell-layer' }, [ E('span', { 'class': 'u60-sig-channel' }, [ present(r.layer) + ' / ' + present(r.channel) ]) ]),
				E('td', { 'class': 'td u60-sig-cell-message' }, [ E('span', { 'class': 'u60-sig-message' }, [ present(r.name) ]) ]),
				E('td', { 'class': 'td u60-sig-cell-radio' }, [ E('span', { 'class': 'u60-sig-radio' }, [ present(r.pci) + ' / ' + present(r.arfcn) ]) ]),
				E('td', { 'class': 'td u60-sig-cell-length' }, [ E('span', { 'class': 'u60-sig-length' }, [ Number(r.length || 0) + ' B' ]) ]),
				E('td', { 'class': 'td u60-sig-cell-action' }, [
					E('button', { 'class': 'cbi-button cbi-button-action', 'click': function(ev) { ev.stopPropagation(); open(); } }, [ '详情' ])
				])
			]);
			frag.appendChild(row);
		});
		dom.content(table, frag);
	},

	showDetailContent: function(result) {
		var self = this;
		var rec = result.record || {};
		var detail = result.detail || {};
		this.currentDetailSeq = Number(rec.seq);
		if (detail.nas_encrypted) {
			ui.showModal(present(detail.name), [ E('p', {}, [ fmtTime(rec.ts_ms) + ' · ' + present(rec.rat) + ' · ' + present(rec.channel) ]),
				E('p', {}, [ 'NAS 安全头指示加密，内层消息类型未知。' ]),
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ '关闭' ]) ]);
			return;
		}
		var tabs = {}, buttons = {}, rawContents = {}, preNodes = {};
		var activeTab = 'tree';
		var searchInput, searchCount;
		var marks = [], matchIndex = -1;
		var lastSearchPre = null, lastSearchRaw = '';

		var tree = E('ul', { 'class': 'u60-sig-tree' });
		if (detail.value != null)
			tree.appendChild(treeNode(detail.name || detail.asn1_type || detail.decoder_class || 'Message', detail.value, 0));
		else
			tree.appendChild(E('li', { 'class': 'u60-sig-tree-empty' }, [ '没有可用的解码树，原始数据已保留。' ]));
		var textRaw = detail.text || '';
		var jsonRaw = JSON.stringify({ record: rec, decoded: detail.decoded, value: detail.value, reason: detail.reason }, null, 2);
		var hexRaw = '净载荷 (' + Number(rec.length || 0) + ' 字节)\n' + hexDump(rec.payload_hex) + '\n\n完整原始记录\n' + hexDump(rec.raw_hex);
		var textPre = E('pre', {}, [ textRaw || '暂无可读文本' ]);
		var jsonPre = E('pre', {}, [ jsonRaw ]);
		var hexPre = E('pre', { 'class': 'u60-sig-hex' }, [ hexRaw ]);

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
			buttons[name] = E('button', { 'class': 'cbi-button cbi-button-neutral', 'click': function() { clearSearch(); activate(name); } }, [ label ]);
		}
		function currentRaw() {
			return rawContents[activeTab] || textRaw || jsonRaw;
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
				var mark = E('mark', { 'class': 'u60-sig-search-hit' }, [ raw.substr(at, query.length) ]);
				frag.appendChild(mark);
				marks.push(mark);
				cursor = at + query.length;
				found++;
			}
			if (cursor < raw.length) frag.appendChild(document.createTextNode(raw.substring(cursor)));
			dom.content(pre, frag);
			searchCount.textContent = found ? found + ' 项' : '无匹配';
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
		makeTab('text', '解码文本', textPre, textRaw || '暂无可读文本', textPre);
		makeTab('json', 'JSON', jsonPre, jsonRaw, jsonPre);
		makeTab('hex', '十六进制', hexPre, hexRaw, hexPre);
		var tabBody = E('div', { 'class': 'u60-sig-tabbody' });
		Object.keys(tabs).forEach(function(k) { tabBody.appendChild(tabs[k]); });

		var navItems = self.filteredItems(), navIndex = -1;
		navItems.forEach(function(item, i) { if (Number(item.seq) === Number(rec.seq)) navIndex = i; });
		var previous = navIndex > 0 ? navItems[navIndex - 1] : null;
		var next = navIndex >= 0 && navIndex + 1 < navItems.length ? navItems[navIndex + 1] : null;
		function navButton(label, item) {
			return E('button', { 'class': 'cbi-button cbi-button-neutral', 'disabled': item ? null : true,
				'click': function() { if (item) self.showDetail(item.seq); } }, [ label ]);
		}
		function metaItem(label, value) {
			return E('div', { 'class': 'u60-sig-meta-item' }, [
				E('span', { 'class': 'u60-sig-meta-label' }, [ label ]),
				E('span', { 'class': 'u60-sig-meta-value' }, [ present(value) ])
			]);
		}
		var badges = [
			E('span', { 'class': 'u60-sig-badge' }, [ present(rec.rat) ]),
			E('span', { 'class': 'u60-sig-badge' }, [ present(rec.layer) ]),
			E('span', { 'class': 'u60-sig-badge' }, [ rec.direction === 'downlink' ? '下行' : (rec.direction === 'uplink' ? '上行' : present(rec.direction)) ])
		];
		if (result.worker) badges.push(E('span', { 'class': 'u60-sig-badge' }, [ result.worker.cache_hit ? '缓存命中' : '常驻解码' ]));
		searchInput = E('input', { 'class': 'cbi-input-text u60-sig-detail-search', 'type': 'search',
			'placeholder': '搜索解码文本', 'aria-label': '搜索当前消息解码文本', 'input': renderSearch,
			'keydown': function(ev) { if (ev.key === 'Enter') { ev.preventDefault(); focusMatch(); } } });
		searchCount = E('span', { 'class': 'u60-sig-search-count' });

		var content = E('div', { 'class': 'u60-sig-detail' }, [
			E('div', { 'class': 'u60-sig-detail-nav' }, [
				E('span', { 'class': 'u60-sig-detail-position' }, [ navIndex >= 0 ? '当前筛选第 ' + (navIndex + 1) + ' / ' + navItems.length + ' 条' : '记录 #' + present(rec.seq) ]),
				navButton('上一条', previous), navButton('下一条', next),
				E('button', { 'class': 'cbi-button cbi-button-neutral', 'click': ui.hideModal }, [ '关闭' ])
			]),
			E('div', { 'class': 'u60-sig-badges' }, badges),
			E('div', { 'class': 'u60-sig-meta' }, [
				metaItem('时间', fmtTime(rec.ts_ms)), metaItem('QXDM 时间戳', rec.qxdm_ts),
				metaItem('协议层 / 信道', present(rec.layer) + ' / ' + present(rec.channel)),
				metaItem('日志 ID', rec.log_id ? '0x' + rec.log_id : null),
				metaItem('PCI', rec.pci), metaItem('ARFCN', rec.arfcn), metaItem('PDU ID', rec.pdu_id),
				metaItem('净载荷长度', Number(rec.length || 0) + ' B'), metaItem('ASN.1 类型', detail.asn1_type),
				metaItem('解码器', detail.decoder || detail.decoder_class), metaItem('消息序号', rec.seq), metaItem('方向', rec.direction)
			]),
			(!detail.decoded || detail.message) ? E('div', { 'class': 'u60-sig-warning' }, [ detail.message || detail.reason || '该消息未能完整解码，原始数据仍可查看。' ]) : '',
			E('div', { 'class': 'u60-sig-detail-tools' }, [
				buttons.tree, buttons.text, buttons.json, buttons.hex,
				E('button', { 'class': 'cbi-button cbi-button-neutral', 'click': function() {
					copyText(currentRaw()).then(function() { ui.addNotification(null, E('p', '已复制当前标签页内容'), 'info'); })
						.catch(function() { ui.addNotification(null, E('p', '复制失败，请在文本中手动选择复制'), 'warning'); });
				} }, [ '复制当前内容' ]), searchInput, searchCount
			]),
			tabBody
		]);
		ui.showModal(present(rec.rat) + '  ' + present(rec.name || rec.channel) + '  #' + present(rec.seq), [ content ]);
		activate('tree');
	},

	showDetail: function(seq) {
		var self = this;
		if (this.detailBusy) return;
		this.detailBusy = true;
		var loading = (this.lastStatus || {}).decoder_warm ? '正在从常驻解码器读取消息…' : '正在唤醒解码器并执行 ASN.1 / NAS 解码，首次可能需要约 20 秒…';
		ui.showModal('信令详情 #' + seq, [ E('p', {}, [ loading ]) ]);
		ctl([ 'detail', String(seq) ]).then(function(result) {
			ui.hideModal();
			self.detailBusy = false;
			if (!result.ok || !result.record) {
				ui.addNotification(null, E('p', '读取信令详情失败：' + (result.error || '未知错误')), 'warning');
				return;
			}
			self.showDetailContent(result);
		}).catch(function(err) {
			ui.hideModal();
			self.detailBusy = false;
			ui.addNotification(null, E('p', '信令详情请求失败：' + err), 'danger');
		});
	},

	handleToggle: function() {
		var self = this;
		if (this.busy) return;
		this.busy = true;
		this.updateStatus();
		var running = !!(this.lastStatus || {}).running;
		var args = running
			? [ 'stop' ]
			: [ 'start', String(document.getElementById('u60-sig-duration').value), String(document.getElementById('u60-sig-limit').value) ];
		ctl(args).then(function(result) {
			if (!result.ok) ui.addNotification(null, E('p', '操作失败：' + (result.error || '未知错误')), 'warning');
			return self.refresh(false);
		}).catch(function(err) {
			ui.addNotification(null, E('p', '抓取控制失败：' + err), 'danger');
		}).finally(function() {
			self.busy = false;
			self.updateStatus();
		});
	},

	handleClear: function() {
		var self = this;
		if ((this.lastStatus || {}).running) return;
		ui.showModal('确认清空信令记录？', [
			E('p', {}, [ '将清空设备临时目录中的当前 JSONL 记录；此操作不影响网络连接。建议先导出需要保留的信令。' ]),
			E('div', { 'class': 'right', 'style': 'display:flex;gap:8px;justify-content:flex-end;' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ '取消' ]),
				E('button', { 'class': 'btn cbi-button-reset important', 'click': function() {
					ui.hideModal();
					ctl([ 'clear' ]).then(function(result) {
						if (!result.ok) ui.addNotification(null, E('p', result.message || result.error || '清空失败'), 'warning');
						return self.refresh(false);
					});
				} }, [ '确认清空' ])
			])
		]);
	},

	handleExport: function() {
		return fs.read('/tmp/u60-signaling.jsonl').then(function(raw) {
			if (!raw) {
				ui.addNotification(null, E('p', '当前没有可导出的信令记录'), 'info');
				return;
			}
			var d = new Date();
			var stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '-' +
				String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0') + String(d.getSeconds()).padStart(2, '0');
			var blob = new Blob([ raw ], { type: 'application/x-ndjson;charset=utf-8' });
			var a = document.createElement('a');
			var url = URL.createObjectURL(blob);
			a.href = url;
			a.download = 'u60-signaling-' + stamp + '.jsonl';
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
		});
	},

	render: function() {
		var self = this;
		function select(id, label, options) {
			return E('label', { 'class': 'u60-sig-field' }, [
				E('span', {}, [ label ]),
				E('select', { 'id': id, 'class': 'cbi-input-select', 'aria-label': label }, options.map(function(o) {
					return E('option', { 'value': o[0], 'selected': o[2] ? 'selected' : null }, [ o[1] ]);
				}))
			]);
		}
		function filterSelect(id, label, options) {
			return E('select', { 'id': id, 'class': 'cbi-input-select', 'aria-label': label }, options.map(function(o) {
				return E('option', { 'value': o[0] }, [ o[1] ]);
			}));
		}
		self.lastTableSignature = null;
		var host = E('div', { 'class': 'cbi-map u60-sig' }, [
			E('style', {}, [ signalingCss ]),
			E('h2', {}, [ '4G / 5G 信令分析' ]),
			E('div', { 'class': 'u60-sig-stack' }, [
				E('section', { 'class': 'u60-sig-console', 'aria-label': '信令抓取控制台' }, [
					E('div', { 'class': 'u60-sig-statusline' }, [
						E('div', { 'class': 'u60-sig-status-main' }, [
							E('div', { 'class': 'u60-sig-titleline' }, [
								E('span', { 'id': 'u60-sig-dot', 'class': 'u60-sig-dot' }),
								E('strong', { 'id': 'u60-sig-title' }, [ '正在读取抓取状态' ])
							]),
							E('div', { 'id': 'u60-sig-stats', 'class': 'u60-sig-stats' })
						]),
						E('div', { 'id': 'u60-sig-decoder', 'class': 'u60-sig-decoder loading' }, [ '正在检测并预热解码运行时' ])
					]),
					E('div', { 'id': 'u60-sig-progress', 'class': 'u60-sig-progress' }, [ E('span' ) ]),
					E('div', { 'class': 'u60-sig-controls' }, [
						select('u60-sig-duration', '抓取时长', [ [ '10', '10 秒' ], [ '30', '30 秒' ], [ '60', '60 秒', true ], [ '300', '5 分钟' ], [ '600', '10 分钟' ], [ '0', '持续抓取' ] ]),
						select('u60-sig-limit', '记录上限', [ [ '500', '最多 500 条' ], [ '2000', '最多 2000 条', true ], [ '5000', '最多 5000 条' ] ]),
						E('button', { 'id': 'u60-sig-toggle', 'class': 'cbi-button cbi-button-action important', 'click': function() { self.handleToggle(); } }, [ '开始抓取' ]),
						E('button', { 'id': 'u60-sig-export', 'class': 'cbi-button cbi-button-neutral', 'click': this.handleExport }, [ '导出 JSONL' ]),
						E('button', { 'id': 'u60-sig-clear', 'class': 'cbi-button cbi-button-reset', 'click': function() { self.handleClear(); } }, [ '清空' ])
					])
				]),
				E('div', { 'class': 'u60-sig-filterbar', 'aria-label': '信令筛选' }, [
					filterSelect('u60-sig-filter-rat', '筛选制式', [ [ 'all', '所有制式' ], [ 'NR', '5G NR' ], [ 'LTE', '4G LTE' ] ]),
					filterSelect('u60-sig-filter-layer', '筛选协议层', [ [ 'all', '全部协议层' ], [ 'RRC', 'RRC' ], [ 'NAS', 'NAS' ] ]),
					filterSelect('u60-sig-filter-dir', '筛选方向', [ [ 'all', '全部方向' ], [ 'downlink', '下行' ], [ 'uplink', '上行' ] ]),
					E('input', { 'id': 'u60-sig-filter-query', 'class': 'cbi-input-text u60-sig-query', 'type': 'search', 'placeholder': '搜索消息、信道、PCI、ARFCN、QXDM 时间戳…', 'aria-label': '搜索信令列表' }),
					E('span', { 'id': 'u60-sig-shown', 'class': 'u60-sig-shown' })
				]),
				E('div', { 'class': 'u60-sig-table-wrap' }, [
					E('table', { 'id': 'u60-sig-table', 'class': 'table u60-sig-table' })
				]),
				E('div', { 'class': 'u60-sig-footnote' }, [
					'数据来源：中兴厂商 QMI zlog。原始记录先落盘，再由常驻 pycrate worker 解码并缓存；不支持的 PDU、加密 NAS 或解码异常不会丢弃原始信令。消息覆盖以实际日志版本和样本验证结果为准。清空仅影响 /tmp 中的当前抓取数据。'
				])
			])
		]);
		[ 'rat', 'layer', 'dir' ].forEach(function(name) {
			host.querySelector('#u60-sig-filter-' + name).addEventListener('change', function() { self.updateTable(); });
		});
		host.querySelector('#u60-sig-filter-query').addEventListener('input', function() { self.updateTable(); });
		setTimeout(function() { self.updateStatus(); self.updateTable(); }, 0);
		poll.add(function() { return self.refresh(false); }, 2);
		return host;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
