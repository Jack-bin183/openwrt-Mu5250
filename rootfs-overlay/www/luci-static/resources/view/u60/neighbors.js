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

function ctlSig(args) {
	return fs.exec('/usr/bin/u60-ctl', [ 'signaling' ].concat(args || [])).then(parseJsonStdout);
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
	'.u60-ns-wrap{display:flex;flex-direction:column;gap:14px;}',
	'.u60-ns-wrap *{box-sizing:border-box;}',
	'.u60-ns-top{padding:16px 20px;border-radius:14px;background:linear-gradient(135deg,rgba(79,70,229,.14),rgba(14,165,233,.10));border:1px solid rgba(99,102,241,.28);display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:14px;}',
	'.u60-ns-top-title{font-size:20px;font-weight:800;margin:0 0 4px!important;padding:0!important;background:transparent!important;border:none!important;border-radius:0!important;box-shadow:none!important;display:flex;align-items:center;gap:10px;flex-wrap:wrap;}',
	'.u60-ns-top-sub{font-size:12.5px;opacity:.82;font-variant-numeric:tabular-nums;}',
	'.u60-ns-seg{display:inline-flex;padding:4px;border-radius:11px;background:rgba(15,23,42,.12);border:1px solid rgba(148,163,184,.28);gap:4px;flex-wrap:wrap;}',
	'.u60-ns-segbtn{height:auto!important;min-height:0!important;line-height:1.35!important;border:none!important;border-radius:8px!important;padding:7px 14px!important;font-size:13px;font-weight:700;cursor:pointer;background:transparent;color:inherit;opacity:.76;display:inline-flex;align-items:center;gap:7px;transition:all .16s ease;}',
	'.u60-ns-segbtn:hover{opacity:1;background:rgba(148,163,184,.14);}',
	'.u60-ns-segbtn.active{opacity:1;background:#4f46e5;color:#fff!important;box-shadow:0 2px 10px rgba(79,70,229,.35);}',
	'.u60-ns-segcnt{padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;background:rgba(148,163,184,.22);font-variant-numeric:tabular-nums;}',
	'.u60-ns-segbtn.active .u60-ns-segcnt{background:rgba(255,255,255,.22);color:#fff;}',
	'.u60-ns-card{border-radius:13px;border:1px solid rgba(148,163,184,.24);background:rgba(148,163,184,.05);overflow:hidden;}',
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
	'.u60-ns-field select,.u60-ns-filterbar select{min-width:112px;height:33px;padding:3px 26px 3px 9px;font-size:12.5px;}',
	'.u60-ns-toolbar .cbi-button,.u60-ns-filterbar .cbi-button{min-height:33px;margin:0;padding:4px 13px;font-size:12.5px;}',
	'.u60-ns-filterbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
	'.u60-ns-query{min-width:220px;flex:1;height:33px;padding:4px 11px;font-size:12.5px;}',
	'.u60-ns-shown{font-size:12px;opacity:.75;white-space:nowrap;font-variant-numeric:tabular-nums;}',
	'.u60-ns-tblwrap{max-height:max(360px,calc(100vh - 380px));overflow:auto;border:1px solid rgba(148,163,184,.24);border-radius:12px;}',
	'.u60-ns-tbl{margin:0!important;width:100%;}',
	'.u60-ns-tbl .table-titles{position:sticky;top:0;z-index:2;backdrop-filter:blur(12px);background:rgba(15,23,42,.08);}',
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
			? Promise.all([ ctlSig([ 'status' ]), ctlSig([ 'list', '500' ]) ])
			: Promise.all([ this.readSigStatusPassive(), Promise.resolve(null) ]);

		var canStreamNbr = wantNbrLive && this.nbrStreaming && (Date.now() >= this.lockBusyUntil);
		var pNbr = canStreamNbr
			? fs.exec('/usr/bin/u60-ctl', [ 'neighbors' ]).then(parseJsonStdout)
			: this.readNbrPassive();

		var run = Promise.all([ pState, pSig, pNbr ]).then(function(res) {
			var st = res[0] || {};
			self.lastModem = st.modem || {};
			self.lastLock = (self.lastModem && self.lastModem.cell_lock) || null;
			if (gen === self._pollGen) {
				if (res[1] && res[1][0]) self.sigStatus = Object.assign({}, self.sigStatus, res[1][0]);
				if (res[1] && res[1][1] && Array.isArray(res[1][1].items)) self.sigItems = res[1][1].items;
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
		this.activePane = (typeof window !== 'undefined' && window.location && window.location.hash === '#nbr') ? 'nbr' : 'sig';
		this.sigStatus = {};
		this.sigItems = [];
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
	filteredSigItems: function() {
		var rat = (document.getElementById('u60-sig-flt-rat') || {}).value || 'all';
		var layer = (document.getElementById('u60-sig-flt-layer') || {}).value || 'all';
		var dir = (document.getElementById('u60-sig-flt-dir') || {}).value || 'all';
		var q = String((document.getElementById('u60-sig-flt-q') || {}).value || '').toLowerCase().trim();
		return (this.sigItems || []).filter(function(r) {
			if (rat !== 'all' && r.rat !== rat) return false;
			if (layer !== 'all' && r.layer !== layer && !(layer === 'NAS' && String(r.name || '').indexOf('NAS（已加密）') >= 0)) return false;
			if (dir !== 'all' && r.direction !== dir) return false;
			if (q) {
				var hay = [ r.name, r.rat, r.layer, r.channel, r.direction, r.log_id, r.pci, r.arfcn, r.pdu_id, r.qxdm_ts ].join(' ').toLowerCase();
				if (hay.indexOf(q) < 0) return false;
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
		var btnClear = document.getElementById('u60-sig-clear');
		var btnExp = document.getElementById('u60-sig-export');

		if (dot) dot.className = 'u60-ns-dot' + (running ? ' live' : '');
		if (title) title.textContent = running ? (st.capture_ready === false ? '正在初始化采集器…' : '实时空口信令抓取运行中') : reasonText(st.reason);
		if (stats) {
			stats.textContent = '已捕获 ' + Number(st.count || 0) + ' 条信令  ·  原始载荷 ' + fmtBytes(st.raw_bytes) +
				'  ·  错误 ' + Number(st.errors || 0) +
				(running && Number(st.duration_sec || 0) > 0 ? ('  ·  剩余 ' + Number(st.remaining_sec || 0) + ' 秒') : '');
		}
		if (btnToggle) {
			btnToggle.disabled = this.sigBusy;
			btnToggle.textContent = this.sigBusy ? '处理中…' : (running ? '停止抓取' : '开始抓取');
			btnToggle.className = running ? 'cbi-button cbi-button-reset' : 'cbi-button cbi-button-action important';
		}
		if (selDur) selDur.disabled = running || this.sigBusy;
		if (selLim) selLim.disabled = running || this.sigBusy;
		if (btnClear) btnClear.disabled = running || this.sigBusy || !Number(st.count || 0);
		if (btnExp) btnExp.disabled = !Number(st.count || 0);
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
				dc += ' warn'; dt = '协议模块加载失败：' + st.decoder_last_error;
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
		}

		var tbl = document.getElementById('u60-sig-table');
		if (!tbl) return;
		var items = this.filteredSigItems();
		var shownEl = document.getElementById('u60-sig-shown');
		if (shownEl) {
			shownEl.textContent = '显示 ' + items.length + ' / 最近 ' + (this.sigItems || []).length + ' 条（总计 ' + Number(st.count || 0) + ' 条）';
		}
		var sig = items.map(function(r) {
			return [ r.capture_id, r.seq, r.name, r.cause_code, r.direction, r.channel, r.length, r.pci, r.arfcn ].join(':');
		}).join('|');
		if (!forceRows && sig === this.lastSigTableSig) return;
		this.lastSigTableSig = sig;

		var self = this;
		var frag = document.createDocumentFragment();
		frag.appendChild(E('tr', { 'class': 'tr table-titles' }, [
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
				E('td', { 'class': 'td', 'colspan': '8', 'style': 'padding:28px 16px;text-align:center;opacity:0.72;' }, [
					(this.sigItems || []).length
						? '当前筛选条件下无匹配信令，请调整筛选器或搜索关键字。'
						: '暂无信令记录。选择抓取时长后点击「开始抓取」，切换飞行模式、重拨或锁小区即可观察完整 RRC/NAS 建链交互。'
				])
			]));
			dom.content(tbl, frag);
			return;
		}

		items.forEach(function(r) {
			var openFn = function() { self.showSigDetail(r.seq); };
			var isEnc = String(r.name || '').indexOf('已加密') >= 0 || String(r.name || '').indexOf('Security protected') >= 0;
			var dirBadge = r.direction === 'downlink'
				? E('span', { 'class': 'u60-ns-pill blue' }, [ '↓ 下行' ])
				: (r.direction === 'uplink'
					? E('span', { 'class': 'u60-ns-pill ok' }, [ '↑ 上行' ])
					: E('span', { 'class': 'u60-ns-pill muted' }, [ present(r.direction) ]));
			frag.appendChild(E('tr', {
				'class': 'tr clickable',
				'click': openFn
			}, [
				E('td', { 'class': 'td u60-ns-mono', 'title': 'QXDM: ' + present(r.qxdm_ts) }, [ fmtTime(r.ts_ms) ]),
				E('td', { 'class': 'td' }, [
					E('span', { 'class': 'u60-ns-pill ' + (r.rat === 'NR' ? 'purp' : 'blue') }, [ present(r.rat) ])
				]),
				E('td', { 'class': 'td' }, [ dirBadge ]),
				E('td', { 'class': 'td u60-ns-mono' }, [ present(r.layer) + ' / ' + present(r.channel) ]),
				E('td', { 'class': 'td', 'style': 'font-weight:700;' }, [
					present(r.name),
					r.cause_code != null ? E('small', {}, [ ' · #' + r.cause_code + ' ' + (r.cause_text || '未知原因') ]) : '',
					isEnc ? E('span', { 'class': 'u60-ns-pill warn', 'style': 'margin-left:6px;' }, [ '加密安全头' ]) : ''
				]),
				E('td', { 'class': 'td u60-ns-mono' }, [
					(r.pci || r.arfcn) ? (present(r.pci) + ' / ' + present(r.arfcn)) : '--'
				]),
				E('td', { 'class': 'td u60-ns-mono' }, [ Number(r.length || 0) + ' B' ]),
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
		var jsonRaw = JSON.stringify({ record: rec, decoded: detail.decoded, nas_encrypted: !!detail.nas_encrypted, value: detail.value, reason: detail.reason }, null, 2);
		var hexRaw = '净载荷 (' + Number(rec.length || 0) + ' 字节)\n' + hexDump(rec.payload_hex) + '\n\n完整原始 ZLOG 记录 (' + Number(rec.record_len || 0) + ' 字节)\n' + hexDump(rec.raw_hex);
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

		var body = E('div', {}, [
			E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;' }, [
				E('span', { 'style': 'margin-right:auto;font-size:12px;opacity:.75;' }, [
					navIndex >= 0 ? ('当前筛选第 ' + (navIndex + 1) + ' / ' + navItems.length + ' 条') : ('记录 #' + present(rec.seq))
				]),
				E('button', { 'class': 'cbi-button cbi-button-neutral', 'style': 'padding:3px 10px;font-size:12px;', 'disabled': prevItem ? null : true, 'click': function() { if (prevItem) self.showSigDetail(prevItem.seq); } }, [ '上一条' ]),
				E('button', { 'class': 'cbi-button cbi-button-neutral', 'style': 'padding:3px 10px;font-size:12px;', 'disabled': nextItem ? null : true, 'click': function() { if (nextItem) self.showSigDetail(nextItem.seq); } }, [ '下一条' ]),
				E('button', { 'class': 'cbi-button cbi-button-neutral', 'style': 'padding:3px 10px;font-size:12px;', 'click': ui.hideModal }, [ '关闭' ])
			]),
			E('div', { 'class': 'u60-ns-detail-meta' }, [
				metaBox('捕获时间', fmtTime(rec.ts_ms)),
				metaBox('QXDM 时间戳', rec.qxdm_ts),
				...(rec.recv_mono_ms != null ? [metaBox('主机接收时间（单调毫秒）', rec.recv_mono_ms)] : []),
				...(rec.dnn ? [metaBox('DNN', rec.dnn)] : []),
				...(Array.isArray(rec.five_qi) && rec.five_qi.length ? [metaBox('5QI', rec.five_qi.join(', '))] : []),
				...((detail.psi ?? rec.psi) != null ? [metaBox('PDU 会话 ID', detail.psi ?? rec.psi)] : []),
				...(detail.pti != null ? [metaBox('PTI', detail.pti)] : []),
				...(detail.cause_code != null ? [metaBox('5GSM cause', '#' + detail.cause_code + ' ' + (detail.cause_text || '未知原因'))] : []),
				metaBox('制式 / 方向', present(rec.rat) + ' · ' + (rec.direction === 'downlink' ? '下行' : (rec.direction === 'uplink' ? '上行' : present(rec.direction)))),
				metaBox('协议层 / 信道', present(rec.layer) + ' / ' + present(rec.channel)),
				metaBox('日志码 / PDU ID', (rec.log_id ? '0x' + rec.log_id : '--') + ' / ' + present(rec.pdu_id)),
				metaBox('PCI / ARFCN', (rec.pci || rec.arfcn) ? (present(rec.pci) + ' / ' + present(rec.arfcn)) : '--'),
				metaBox('净载荷长度', Number(rec.length || 0) + ' B'),
				metaBox('ASN.1 / 解码器', present(detail.asn1_type || detail.decoder || detail.decoder_class))
			]),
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

	showSigDetail: function(seq) {
		var self = this;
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
		this.sigBusy = true;
		this.updateSigPane(false);
		var running = !!(this.sigStatus && this.sigStatus.running);
		var args = running
			? [ 'stop' ]
			: [ 'start', String((document.getElementById('u60-sig-dur') || {}).value || '60'), String((document.getElementById('u60-sig-lim') || {}).value || '2000') ];
		this._pollGen = (this._pollGen || 0) + 1;
		this._pollPromise = null;
		ctlSig(args).then(function(res) {
			if (!res || !res.ok)
				ui.addNotification(null, E('p', '信令抓取操作失败：' + ((res && res.error) || '未知错误')), 'warning');
			else
				self.sigStatus = Object.assign({}, self.sigStatus, res);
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
							self.lastSigTableSig = null;
							if (res && res.ok)
								self.sigStatus = Object.assign({}, self.sigStatus, res);
							return self.pollActive(true);
						}).then(function() {
							self.updateAll(true);
						});
					}
				}, [ '确认清空' ])
			])
		]);
	},

	handleSigExport: function() {
		return fs.read('/tmp/u60-signaling.jsonl').then(function(raw) {
			if (!raw) {
				toastInfo('当前没有可导出的信令记录');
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
					isLive
						? (self.nbrFilter === 'inter' && !isSweeping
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
		if (data.sweeping) this.sweepOptimisticUntil = 0;
		var isSweeping = !!data.sweeping || (Date.now() < this.sweepOptimisticUntil);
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
			title.textContent = isSweeping
				? ('全频段深度扫描中 · ' + sweepStep)
				: (isLive ? '实时邻区测量运行中（同频 / 异频 / 辅载波）' : '实时邻区测量已暂停');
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
			btnSweep.disabled = isSweeping;
			btnSweep.textContent = isSweeping ? '全频扫描中...' : '全频段扫描';
		}
		var btnToggle = document.getElementById('u60-btn-toggle');
		if (btnToggle) {
			btnToggle.disabled = isSweeping;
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

		function makeFieldSelect(id, label, opts) {
			return E('label', { 'class': 'u60-ns-field' }, [
				E('span', {}, [ label ]),
				E('select', { 'id': id, 'class': 'cbi-input-select' }, opts.map(function(o) {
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
						E('div', { 'id': 'u60-sig-stats', 'class': 'u60-ns-statline' })
					]),
					E('div', { 'id': 'u60-sig-dec', 'class': 'u60-ns-decbadge loading' }, [ '正在检测 pycrate 解码引擎…' ])
				]),
				E('div', { 'id': 'u60-sig-prog', 'class': 'u60-ns-prog' }, [ E('span') ]),
				E('div', { 'class': 'u60-ns-toolbar' }, [
					E('div', { 'class': 'u60-ns-ctrl-grp' }, [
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
						E('button', { 'id': 'u60-sig-clear', 'class': 'cbi-button cbi-button-reset', 'click': function() { self.handleSigClear(); } }, [ '清空记录' ])
					])
				])
			]),
			E('div', { 'class': 'u60-ns-filterbar' }, [
				makeFilterSelect('u60-sig-flt-rat', '制式', [ [ 'all', '全部制式' ], [ 'NR', '5G NR' ], [ 'LTE', '4G LTE' ] ], function() { self.updateSigPane(true); }),
				makeFilterSelect('u60-sig-flt-layer', '协议层', [ [ 'all', '全部协议层' ], [ 'RRC', 'RRC 空口' ], [ 'NAS', 'NAS 核心网' ] ], function() { self.updateSigPane(true); }),
				makeFilterSelect('u60-sig-flt-dir', '方向', [ [ 'all', '全部方向' ], [ 'downlink', '↓ 下行 (DL)' ], [ 'uplink', '↑ 上行 (UL)' ] ], function() { self.updateSigPane(true); }),
				E('input', {
					'id': 'u60-sig-flt-q',
					'class': 'cbi-input-text u60-ns-query',
					'type': 'search',
					'placeholder': '搜索消息名称、信道、PCI、ARFCN、QXDM 时间戳…',
					'input': function() { self.updateSigPane(true); }
				}),
				E('span', { 'id': 'u60-sig-shown', 'class': 'u60-ns-shown' })
			]),
			E('div', { 'class': 'u60-ns-tblwrap' }, [
				E('table', { 'id': 'u60-sig-table', 'class': 'table u60-ns-tbl' })
			]),
			E('div', { 'style': 'font-size:11.5px;opacity:.72;line-height:1.6;' }, [
				'说明：通过高通 SDX75 基带 ZTE QMI zlog 实时捕获 4G/5G RRC 与 NAS 信令。原始字节先落盘至 /tmp/u60-signaling.jsonl，再由常驻 pycrate 引擎解码并缓存；加密 NAS 自动解析外层 3GPP 安全头（MAC / SQN）并保留原始报文。'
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
								toastInfo('已启动全频段深度扫描（约 12 秒），完成后自动恢复原网络制式', 3200);
								return fs.exec('/usr/bin/u60-ctl', [ 'neighbors-sweep' ]).then(function() {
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
								toastInfo('正在解除物理小区锁定并恢复首选网络制式...', 3000);
								return fs.exec('/usr/bin/u60-ctl', [ 'unlock-cell' ]).then(function() {
									self.lastLock = null;
									self.updateAll(false);
									toastInfo('已解除全部物理小区锁定，正在刷新驻留状态', 3200);
									window.setTimeout(function() {
										self.lockBusyUntil = 0;
										fs.exec('/usr/bin/u60-ctl', [ 'refresh' ]).finally(function() {
											self.pollActive(false).then(function() { self.updateAll(true); });
										});
									}, unlockWait);
								}).catch(function() { self.lockBusyUntil = 0; });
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
