'use strict';
'require view';
'require dom';
'require fs';
'require poll';
'require ui';

var LTE_BANDS = [ 1, 3, 5, 7, 8, 20, 28, 34, 38, 39, 40, 41 ];
var NR_BANDS  = [ 1, 3, 5, 8, 20, 28, 38, 40, 41, 77, 78, 79 ];

/* Use <div> / <span> instead of <button> or <h3> on custom cards & pills
 * so Argon Theme's global `button { height: ... }` and `.cbi-map h3` rules never clip or distort layout. */
var LOCKS_CSS = [
	'.u60-lk-body { display:flex; flex-direction:column; gap:16px; }',
	'.u60-lk-hero { padding:18px 22px; border-radius:14px; background:linear-gradient(135deg, rgba(79,70,229,0.13), rgba(14,165,233,0.10)); border:1px solid rgba(99,102,241,0.26); display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:14px; }',
	'.u60-lk-sec { margin:0 !important; padding:20px 22px !important; border-radius:14px !important; display:flex; flex-direction:column; gap:14px; }',
	'.u60-lk-sec-hdr { display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; padding-bottom:10px; border-bottom:1px solid rgba(148,163,184,0.18); }',
	'.u60-lk-sec-title { font-size:16px; font-weight:700; line-height:1.35; display:flex; align-items:center; gap:8px; }',
	'.u60-lk-sub { margin:0; font-size:12.5px; opacity:0.72; line-height:1.5; }',
	'.u60-sim-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(250px, 1fr)); gap:12px; }',
	'.u60-sim-card { box-sizing:border-box; padding:14px 18px; border-radius:12px; border:1.5px solid rgba(148,163,184,0.28); background:rgba(148,163,184,0.05); cursor:pointer; display:flex; justify-content:space-between; align-items:center; gap:12px; transition:all 0.18s ease; user-select:none; }',
	'.u60-sim-card:hover { border-color:rgba(59,130,246,0.65); transform:translateY(-1px); }',
	'.u60-sim-card.is-active { border-color:#3b82f6; background:linear-gradient(135deg, rgba(59,130,246,0.16), rgba(14,165,233,0.08)); box-shadow:0 4px 14px rgba(37,99,235,0.12); }',
	'.u60-sim-card.is-disabled { opacity:0.52; cursor:not-allowed; pointer-events:none; }',
	'.u60-mode-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:12px; }',
	'.u60-mode-card { box-sizing:border-box; padding:14px 16px; border-radius:12px; border:1.5px solid rgba(148,163,184,0.26); background:rgba(148,163,184,0.05); cursor:pointer; display:flex; flex-direction:column; justify-content:space-between; gap:6px; min-height:74px; transition:all 0.18s ease; user-select:none; }',
	'.u60-mode-card:hover { border-color:rgba(59,130,246,0.6); background:rgba(59,130,246,0.06); transform:translateY(-1px); }',
	'.u60-mode-card.is-active { border-color:#3b82f6; background:linear-gradient(135deg, rgba(59,130,246,0.16), rgba(37,99,235,0.07)); box-shadow:0 4px 12px rgba(37,99,235,0.12); }',
	'.u60-band-group { display:flex; flex-wrap:wrap; gap:8px; }',
	'.u60-band-pill { box-sizing:border-box; display:inline-flex; align-items:center; gap:6px; padding:6px 14px; border-radius:999px; border:1.5px solid rgba(148,163,184,0.38); background:rgba(148,163,184,0.06); font-size:13px; font-weight:700; line-height:1.3; cursor:pointer; user-select:none; opacity:0.65; transition:all 0.15s ease; }',
	'.u60-band-pill:hover { opacity:0.95; border-color:#3b82f6; }',
	'.u60-band-pill.is-on { opacity:1; border-color:#2563eb; background:#2563eb; color:#ffffff !important; box-shadow:0 2px 6px rgba(37,99,235,0.22); }',
	'.u60-band-dot { width:7px; height:7px; border-radius:50%; background:rgba(148,163,184,0.55); flex-shrink:0; transition:all 0.15s ease; }',
	'.u60-band-pill.is-on .u60-band-dot { background:rgba(255,255,255,0.88); }',
	'.u60-band-pill.is-camped.is-on { border-color:#059669; background:#059669; box-shadow:0 2px 8px rgba(16,185,129,0.28); }',
	'.u60-band-pill.is-camped .u60-band-dot { background:#a7f3d0; box-shadow:0 0 0 3px rgba(255,255,255,0.28); }',
	'.u60-carrier-chip { display:inline-flex; align-items:center; gap:5px; padding:5px 12px; border-radius:999px; font-size:12px; font-weight:600; line-height:1.3; border:1px solid rgba(59,130,246,0.38); background:rgba(59,130,246,0.10); cursor:pointer; user-select:none; transition:all 0.15s ease; }',
	'.u60-carrier-chip:hover { background:rgba(59,130,246,0.20); border-color:#3b82f6; }',
	'.u60-form-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(190px, 1fr)); gap:14px; align-items:end; }',
	'.u60-lock-alert { padding:10px 14px; border-radius:10px; background:rgba(245,158,11,0.14); border:1px solid rgba(245,158,11,0.42); display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; font-size:13px; }'
].join('\n');

function toastInfo(msg) {
	try {
		var note = ui.addNotification(null, E('p', msg), 'info');
		window.setTimeout(function() {
			if (note && note.parentNode) note.parentNode.removeChild(note);
		}, 2400);
		return note;
	} catch (e) {
		return null;
	}
}

function parseBandNums(str, prefixRegex) {
	var set = {};
	if (!str) return set;
	str.split(/[,\s]+/).forEach(function(tok) {
		var m = tok.match(prefixRegex);
		if (m) set[Number(m[1])] = true;
		else if (/^\d+$/.test(tok)) set[Number(tok)] = true;
	});
	str.split(/[^0-9]+/).forEach(function(n) {
		if (n) set[Number(n)] = true;
	});
	return set;
}

function parseCampedBands(m) {
	var nr = {}, lte = {};
	var addTok = function(bStr, ratHint) {
		if (!bStr) return;
		String(bStr).split(/[+,\s/]+/).forEach(function(part) {
			var s = part.trim();
			if (!s) return;
			var mn = s.match(/^[nN](\d+)/);
			var mb = s.match(/^[bB](\d+)/);
			if (mn) { nr[Number(mn[1])] = true; return; }
			if (mb) { lte[Number(mb[1])] = true; return; }
			var num = parseInt(s.replace(/[^0-9]/g, ''), 10);
			if (num > 0) {
				if (String(ratHint || '').toUpperCase().indexOf('5G') >= 0 || String(ratHint || '').toUpperCase().indexOf('NR') >= 0)
					nr[num] = true;
				else
					lte[num] = true;
			}
		});
	};
	addTok(m.band, m.rat);
	if (Array.isArray(m.carriers)) {
		m.carriers.forEach(function(cc) {
			if (cc && cc.band) addTok(cc.band, cc.rat);
		});
	}
	return { nr: nr, lte: lte };
}

function inferBandByRatArfcn(rat, arfcn) {
	var a = Number(arfcn || 0);
	if (!(a > 0)) return 0;
	if (rat === 'LTE') {
		if (a <= 599) return 1;
		if (a >= 1200 && a <= 1949) return 3;
		if (a >= 2400 && a <= 2649) return 5;
		if (a >= 2750 && a <= 3449) return 7;
		if (a >= 3450 && a <= 3799) return 8;
		if (a >= 6150 && a <= 6449) return 20;
		if (a >= 9210 && a <= 9659) return 28;
		if (a >= 36200 && a <= 36349) return 34;
		if (a >= 37750 && a <= 38249) return 38;
		if (a >= 38250 && a <= 38649) return 39;
		if (a >= 38650 && a <= 39649) return 40;
		if (a >= 39650 && a <= 41589) return 41;
		return 0;
	}
	if (a >= 123400 && a <= 130400) return 71;
	if (a >= 151600 && a <= 160600) return 28;
	if (a >= 160601 && a <= 164200) return 20;
	if (a >= 173800 && a <= 178800) return 5;
	if (a >= 185000 && a <= 192000) return 8;
	if (a >= 361000 && a <= 376000) return 3;
	if (a >= 422000 && a <= 434000) return 1;
	if (a >= 460000 && a <= 480000) return 40;
	if (a >= 499200 && a <= 537999) return 41;
	if (a >= 620000 && a <= 653333) return 78;
	if (a >= 653334 && a <= 680000) return 77;
	if (a >= 693334 && a <= 733333) return 79;
	return 0;
}

function operatorText(english, traditionalChinese) {
	var locale = (L.env && L.env.lang) || document.documentElement.lang;
	return /^zh(?:[_-]|$)/i.test(locale || '') ? traditionalChinese : english;
}

return view.extend({
	simPending: false,
	simTarget: '',

	fetchState: function() {
		return L.resolveDefault(fs.read('/tmp/u60-state.json'), '{}').then(function(raw) {
			try { return JSON.parse(raw || '{}'); }
			catch (e) { return {}; }
		});
	},

	load: function() {
		return this.fetchState();
	},

	buildOperatorSection: function() {
		var self = this;
		var writable = L.hasViewPermission();
		var status = E('p', { 'class': 'u60-lk-sub', 'aria-live': 'polite' });
		var state = E('span');
		var choice = E('select', { 'class': 'cbi-input-select', 'id': 'u60-operator-plmn' });
		var scan = E('button', { 'type': 'button', 'class': 'cbi-button' },
			[ operatorText('Scan operators', '掃描電信業者') ]);
		var lock = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply' },
			[ operatorText('Lock to operator', '鎖定電信業者') ]);
		var auto = E('button', { 'type': 'button', 'class': 'cbi-button' },
			[ operatorText('Automatic selection', '恢復自動選網') ]);
		var pending = false, loadedScan = '', expectedSlot = '', reported = '';

		function invoke(args) {
			return fs.exec('/usr/bin/u60-ctl', args).then(function(res) {
				return JSON.parse(res.stdout || '{}');
			});
		}
		function currentSlot() {
			var latest = self.lastState || {};
			return (latest.modem || {}).current_sim || latest.current_sim || '';
		}
		function controls(busy) {
			scan.disabled = auto.disabled = choice.disabled = busy || !writable;
			lock.disabled = busy || !writable || !choice.value || expectedSlot !== currentSlot();
		}
		function refresh() {
			return invoke([ 'plmn-scan', 'status' ])
				.then(function(found) {
					var job = found.selection || {}, slot = currentSlot();
					var busy = pending || found.scanning || job.selecting || found.confirming;
					var serving = found.serving;
					var reportKey = [ job.ts, serving && serving.plmn ].join('/');
					self.operatorServing = serving || null;
					self.operatorChecking = !!(job.selecting || found.confirming);
					var heroName = document.getElementById('u60-lk-serving-name');
					if (heroName) heroName.textContent = self.servingNetworkLabel(self.lastState || {});
					var marker = [ found.ts, found.scanning, found.slot, slot, serving && serving.plmn ].join('/');
					if (marker !== loadedScan && !found.scanning) {
						loadedScan = marker;
						var selected = expectedSlot === slot ? choice.value : '';
						expectedSlot = found.ok && found.slot === slot ? slot : '';
						var entries = expectedSlot && Array.isArray(found.items) ? found.items : [];
						dom.content(choice, [ E('option', { 'value': '' },
							[ operatorText('Select a scanned operator', '選擇已掃描的電信業者') ]) ].concat(
							entries.filter(function(item) {
								return /^[0-9]{3}$/.test(item.mcc) && /^[0-9]{2,3}$/.test(item.mnc);
							}).map(function(item) {
								var plmn = item.mcc + item.mnc;
								var name = item.name ? item.name + ' · ' : '';
								var note = item.forbidden ? operatorText(' · forbidden', ' · 禁止註冊') :
									item.current ? operatorText(' · current', ' · 目前註冊') : '';
								var option = E('option', { 'value': plmn }, [ name + plmn + note ]);
								option.disabled = !!item.forbidden;
								return option;
							})
						));
						if (selected) choice.value = selected;
						if (found.ts && found.ok === false)
							status.textContent = operatorText('Operator scan failed.', '電信業者掃描失敗。');
					}
					if (found.scanning)
						status.textContent = operatorText('Scanning for operators…', '正在掃描附近的電信業者…');
					else if (job.selecting || found.confirming)
						status.textContent = operatorText('Waiting for the modem to register…', '正在等待基頻選網…');
					else if (job.ts && reported !== reportKey && job.slot === slot) {
						reported = reportKey;
						if (!job.ok)
							status.textContent = job.restored ?
								operatorText('Selection failed. The previous setting was restored.', '選網失敗，已恢復原設定。') :
								operatorText('Could not verify operator selection.', '無法確認選網結果。');
						else if (job.mode === 'auto')
							status.textContent = operatorText('Automatic selection enabled.', '已恢復自動選網。');
						else if (serving && serving.plmn === job.plmn)
							status.textContent = operatorText('Locked to ', '已鎖定至 ') + job.plmn;
						else
							status.textContent = operatorText('Could not confirm registration on the selected operator.', '未能確認已註冊於所選業者。');
					} else if (status.textContent === operatorText('Scanning for operators…', '正在掃描附近的電信業者…')) {
						status.textContent = choice.options.length > 1 ?
							operatorText('Scan complete.', '掃描完成。') : operatorText('No operators found.', '掃描未找到電信業者。');
					}
					var modem = (self.lastState || {}).modem || {};
					var manual = modem.net_sel_mode === 'manual';
					var registration = serving ? [ serving.name, serving.plmn ].filter(Boolean).join(' · ') : '';
					state.textContent = (manual ? operatorText('Manual', '手動選網') : operatorText('Automatic', '自動選網')) +
						' · ' + (registration ? operatorText('Registered: ', '目前註冊：') + registration :
							(busy ? operatorText('Checking registration…', '正在確認註冊…') : operatorText('No registered network', '尚無註冊網路')));
					controls(busy);
				}).catch(function() {
					status.textContent = operatorText('Could not read operator status.', '無法讀取電信業者狀態。');
					controls(pending);
				});
		}
		function submit(args) {
			pending = true;
			controls(true);
			return invoke(args).then(function(result) {
				if (!result.ok)
					status.textContent = result.error === 'busy' ?
						operatorText('A scan or selection is already in progress.', '掃描或選網正在進行。') :
						operatorText('Could not start the operation.', '無法開始操作。');
			}).catch(function() {
				status.textContent = operatorText('Could not start the operation.', '無法開始操作。');
			}).finally(function() { pending = false; return refresh(); });
		}
		scan.addEventListener('click', function() { return submit([ 'plmn-scan' ]); });
		lock.addEventListener('click', function() {
			var plmn = choice.value;
			if (/^[0-9]{5,6}$/.test(plmn) && expectedSlot === currentSlot())
				return submit([ 'plmn-select', 'manual', plmn.slice(0, 3), plmn.slice(3), expectedSlot ]);
		});
		auto.addEventListener('click', function() {
			return submit([ 'plmn-select', 'auto', '', '', currentSlot() ]);
		});
		choice.addEventListener('change', function() { controls(false); });
		controls(true);
		poll.add(refresh);
		return E('div', { 'class': 'cbi-section u60-lk-sec', 'id': 'u60-operator-lock' }, [
			E('div', { 'class': 'u60-lk-sec-hdr' }, [
				E('div', { 'class': 'u60-lk-sec-title' }, [ operatorText('Operator selection', '電信業者鎖定') ]),
				state
			]),
			E('div', { 'class': 'u60-form-grid' }, [
				E('label', {}, [ E('span', {}, [ 'MCC / MNC' ]), choice ]),
				E('div', { 'style': 'display:flex;gap:6px;flex-wrap:wrap;' }, [ scan, lock, auto ])
			]),
			status
		]);
	},

	servingNetworkLabel: function(st) {
		var modem = st.modem || {};
		if (st.airplane_mode) return operatorText('Cellular radio is off', '行動網路已關閉');
		if (this.operatorChecking) return operatorText('Checking registration…', '正在確認註冊…');
		if (this.operatorServing) return this.operatorServing.name || this.operatorServing.plmn;
		if (this.operatorServing === undefined && modem.registered)
			return modem.serving_name || modem.registered_plmn || modem.plmn || operatorText('Registered', '已註冊');
		return operatorText('Searching for network', '搜尋網路中');
	},

	buildHeroContent: function(st) {
		var self = this;
		var m = st.modem || {};
		var cl = m.cell_lock || {};
		var airMode = !!st.airplane_mode;
		var hasIntSim = !!(m.has_internal_sim || st.has_internal_sim);
		var curSim = m.current_sim || st.current_sim || 'external';
		var rsrp = Number(m.rsrp != null ? m.rsrp : -110);
		var ratCol = airMode ? '#f59e0b' : (!m.registered ? '#64748b' : ((rsrp >= -85) ? '#10b981' : ((rsrp >= -100) ? '#3b82f6' : '#f59e0b')));

		var network = this.servingNetworkLabel(st);
		var badges = [
			E('span', {
				'style': 'padding:4px 12px;border-radius:999px;font-weight:700;font-size:12.5px;color:#fff;background:' + ratCol
			}, [ airMode ? '飞行模式' : (m.rat || '5G') ]),
			E('span', { 'id': 'u60-lk-serving-name', 'style': 'font-size:20px;font-weight:800;' }, [ network ])
		];
		if (!airMode && m.spn && m.spn !== network)
			badges.push(E('span', {}, [ operatorText('SIM brand: ', 'SIM 品牌：') + m.spn ]));

		if (hasIntSim) {
			var simTxt = self.simPending
				? ('正在切换至' + (self.simTarget === 'internal' ? '内置贴片卡' : '外插实体卡') + '…')
				: (curSim === 'internal' ? '当前数据卡：内置贴片卡' : '当前数据卡：外插实体卡');
			badges.push(E('span', {
				'style': 'padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;background:rgba(59,130,246,0.16);border:1px solid rgba(59,130,246,0.4);'
			}, [ simTxt ]));
		}
		if (cl.nr_locked || cl.lte_locked) {
			badges.push(E('span', {
				'style': 'padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;background:#f59e0b;color:#fff;'
			}, [ cl.nr_locked ? ('已锁 NR PCI ' + cl.nr_pci) : ('已锁 LTE PCI ' + cl.lte_pci) ]));
		}

		return [
			E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, badges),
				E('div', { 'style': 'font-size:13px;opacity:0.84;' }, [
					'主载波 ', E('b', {}, [ airMode ? '--' : (m.band || '--') ]),
					' · 聚合带宽 ', E('b', {}, [ airMode ? '--' : ((m.bandwidth_mhz || 0) + ' MHz') ]),
					' · PCI ', E('b', {}, [ (!airMode && m.registered && m.pci != null) ? String(m.pci) : '--' ]),
					' · ARFCN ', E('b', {}, [ (!airMode && m.registered && m.arfcn != null) ? String(m.arfcn) : '--' ]),
					(m.rsrp != null && !airMode && m.registered)
						? E('span', {}, [ ' · RSRP ', E('b', {}, [ m.rsrp + ' dBm' ]), ' / SINR ', E('b', {}, [ (m.sinr != null ? m.sinr : '--') + ' dB' ]) ])
						: ''
				])
			]),
			E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-reset',
				'click': function() {
					ui.showModal('恢复默认全频段并解除小区锁定？', [
						E('p', {}, [ '该操作将清除所有 LTE / 5G 物理小区锁定规则，并将 4G / 5G SA / 5G NSA 频段掩码恢复为出厂默认全频段配置。' ]),
						E('div', { 'class': 'right', 'style': 'display:flex;justify-content:flex-end;gap:8px;' }, [
							E('button', { 'class': 'btn', 'click': ui.hideModal }, [ '取消' ]),
							E('button', {
								'class': 'btn cbi-button-action important',
								'click': function() {
									ui.hideModal();
									toastInfo('正在恢复默认全频段并解除全部小区锁定...');
									return fs.exec('/usr/bin/u60-ctl', [ 'reset-locks' ]).then(function() {
										toastInfo('已恢复默认全频段并解除全部小区锁定，正在刷新驻留状态...');
										window.setTimeout(function() {
											fs.exec('/usr/bin/u60-ctl', [ 'refresh' ]).finally(function() {
												self.refreshAllFromState(true);
											});
										}, 3500);
									});
								}
							}, [ '确认恢复' ])
						])
					]);
				}
			}, [ '恢复默认全频段并解锁小区' ])
		];
	},

	buildSimSectionContent: function(st) {
		var self = this;
		var m = st.modem || {};
		var hasIntSim = !!(m.has_internal_sim || st.has_internal_sim);
		if (!hasIntSim) return null;

		var hasExtSim = (m.has_external_sim != null) ? !!m.has_external_sim : (st.has_external_sim !== false);
		var curSim = self.simPending ? self.simTarget : (m.current_sim || st.current_sim || 'external');
		var airMode = !!st.airplane_mode;
		var iccidTail = (m.iccid && m.iccid.length >= 6) ? ('尾号 ' + m.iccid.slice(-6)) : '';

		var slots = [
			{
				key: 'external',
				title: '外插实体卡',
				sub: !hasExtSim
					? '物理卡槽 1 · 未检测到外插卡'
					: (curSim === 'external'
						? ('物理卡槽 1 · ' + (m.operator_zh || '当前数据卡') + (iccidTail ? ' · ' + iccidTail : ''))
						: '物理卡槽 1 · 已在位，点击切换为主数据卡'),
				avail: hasExtSim
			},
			{
				key: 'internal',
				title: '内置贴片卡',
				sub: curSim === 'internal'
					? ('主板内置卡槽 2 · ' + (m.operator_zh || '当前数据卡') + (iccidTail ? ' · ' + iccidTail : ''))
					: '主板内置卡槽 2 · 贴片卡在位，点击切换为主数据卡',
				avail: true
			}
		];

		var grid = E('div', { 'class': 'u60-sim-grid' });
		slots.forEach(function(item) {
			var isAct = (curSim === item.key);
			var disabled = !!(self.simPending || !item.avail || airMode);
			var badgeTxt = (self.simPending && self.simTarget === item.key)
				? '正在切卡重拨…'
				: (!item.avail ? '未插卡' : (isAct ? '当前使用' : '点击切换'));
			var badgeStyle = isAct
				? 'padding:4px 11px;border-radius:999px;font-size:12px;font-weight:700;background:#2563eb;color:#fff;white-space:nowrap;'
				: 'padding:4px 11px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(148,163,184,0.18);white-space:nowrap;';

			var card = E('div', {
				'role': 'button',
				'tabindex': disabled ? '-1' : '0',
				'class': 'u60-sim-card' + (isAct ? ' is-active' : '') + (disabled ? ' is-disabled' : ''),
				'click': function() {
					if (disabled || isAct) return;
					ui.showModal('切换当前蜂窝数据卡？', [
						E('p', {}, [ '即将切换至「' + item.title + '」，切换期间蜂窝网络连接会短暂中断数秒并自动重新拨号。' ]),
						E('div', { 'class': 'right', 'style': 'display:flex;justify-content:flex-end;gap:8px;' }, [
							E('button', { 'class': 'btn', 'click': ui.hideModal }, [ '取消' ]),
							E('button', {
								'class': 'btn cbi-button-action important',
								'click': function() {
									ui.hideModal();
									self.simPending = true;
									self.simTarget = item.key;
									self.updateLiveRegions(st);
									toastInfo('正在切换至' + item.title + '并重新拨号...');
									return fs.exec('/usr/bin/u60-ctl', [ 'set-sim', item.key ]).then(function(res) {
										var j = {};
										try { j = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
										if (!j.ok) {
											throw new Error(j.error || (res && res.stderr) || '切换指令未确认');
										}
										toastInfo('已切换至' + item.title + '，正在等待网络注册...');
										window.setTimeout(function() {
											self.simPending = false;
											self.refreshAllFromState(false);
										}, 3500);
									}).catch(function(err) {
										self.simPending = false;
										self.simTarget = '';
										self.refreshAllFromState(false);
										ui.addNotification(null, E('p', '切换 SIM 卡失败：' + (err && err.message ? err.message : err)), 'warning');
									});
								}
							}, [ '确认切换' ])
						])
					]);
				}
			}, [
				E('div', { 'style': 'display:flex;flex-direction:column;gap:4px;' }, [
					E('div', { 'style': 'font-size:15px;font-weight:700;' }, [ item.title ]),
					E('div', { 'style': 'font-size:12px;opacity:0.78;line-height:1.4;' }, [ item.sub ])
				]),
				E('span', { 'style': badgeStyle }, [ badgeTxt ])
			]);
			grid.appendChild(card);
		});

		return [
			E('div', { 'class': 'u60-lk-sec-hdr' }, [
				E('div', { 'class': 'u60-lk-sec-title' }, [ '双卡数据切换' ]),
				E('span', { 'style': 'font-size:12px;opacity:0.7;' }, [ '切换选择将持久保存，重启后自动保持当前数据卡' ])
			]),
			grid
		];
	},

	buildCarrierQuickFill: function(m) {
		if (!Array.isArray(m.carriers) || m.carriers.length === 0) return E('span');
		var pillItems = [];
		var self = this;
		m.carriers.forEach(function(cc, idx) {
			if (!cc || !cc.arfcn || cc.pci == null) return;
			var isNr = String(cc.rat || '').toLowerCase().indexOf('5g') >= 0 || Number(cc.arfcn) >= 100000;
			var cRat = isNr ? 'NR5G' : 'LTE';
			var cScs = isNr ? ((Number(cc.arfcn) < 460000) ? '15' : '30') : '15';
			var role = (idx === 0) ? '主载波 PCC' : ('辅载波 SCC' + idx);
			var bwTxt = cc.bandwidth_mhz ? (' · ' + cc.bandwidth_mhz + 'MHz') : '';
			pillItems.push(E('span', {
				'role': 'button',
				'tabindex': '0',
				'class': 'u60-carrier-chip',
				'click': function() {
					var ratEl = document.getElementById('u60-lock-rat');
					var pciEl = document.getElementById('u60-lock-pci');
					var arEl  = document.getElementById('u60-lock-arfcn');
					var scsEl = document.getElementById('u60-lock-scs');
					if (ratEl) ratEl.value = cRat;
					if (pciEl) pciEl.value = String(cc.pci);
					if (arEl)  arEl.value  = String(cc.arfcn);
					if (scsEl) scsEl.value = cScs;
					self.updateArfcnPreview();
				}
			}, [ role + ' · ' + (cc.band || '--') + bwTxt + ' · PCI ' + cc.pci + ' · ' + cc.arfcn ]));
		});
		if (pillItems.length === 0) return E('span');
		return E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' },
			[ E('span', { 'style': 'font-size:12.5px;opacity:0.75;font-weight:600;' }, [ '点击快速填入当前载波：' ]) ].concat(pillItems));
	},

	buildCellLockBanner: function(st) {
		var self = this;
		var m = st.modem || {};
		var cl = m.cell_lock || {};
		if (!cl.nr_locked && !cl.lte_locked) return E('span');
		var desc = cl.nr_locked
			? ('当前已启用 5G NR 物理小区锁定：PCI ' + cl.nr_pci + ' · 频点 ' + cl.nr_arfcn + ' · SCS ' + (cl.nr_scs || 30) + ' kHz')
			: ('当前已启用 4G LTE 物理小区锁定：PCI ' + cl.lte_pci + ' · 频点 ' + cl.lte_earfcn);
		return E('div', { 'class': 'u60-lock-alert' }, [
			E('span', { 'style': 'font-weight:700;' }, [ desc ]),
			E('button', {
				'type': 'button',
				'class': 'cbi-button cbi-button-reset',
				'click': function() { self.doUnlockCell(cl); }
			}, [ '立即解除锁定' ])
		]);
	},

	doUnlockCell: function(cl) {
		var self = this;
		toastInfo('正在解除物理小区锁定并恢复原网络制式...');
		var waitMs = (cl && cl.lte_locked) ? 4500 : 2500;
		return fs.exec('/usr/bin/u60-ctl', [ 'unlock-cell' ]).then(function() {
			toastInfo('已解除 LTE 与 5G NR 小区锁定，正在刷新驻留状态...');
			window.setTimeout(function() {
				fs.exec('/usr/bin/u60-ctl', [ 'refresh' ]).finally(function() {
					self.refreshAllFromState(true);
				});
			}, waitMs);
		}).catch(function(err) {
			ui.addNotification(null, E('p', '解除小区锁定失败：' + (err && err.message ? err.message : err)), 'danger');
		});
	},

	updateArfcnPreview: function() {
		var arEl = document.getElementById('u60-lock-arfcn');
		var ratEl = document.getElementById('u60-lock-rat');
		var scsEl = document.getElementById('u60-lock-scs');
		var hintEl = document.getElementById('u60-lock-band-hint');
		if (!arEl || !ratEl || !scsEl) return;
		var v = Number(arEl.value || 0);
		if (v > 0 && v < 100000) {
			ratEl.value = 'LTE';
		} else if (v >= 100000) {
			ratEl.value = 'NR5G';
			scsEl.value = (v < 460000) ? '15' : '30';
		}
		if (hintEl) {
			var b = inferBandByRatArfcn(ratEl.value, v);
			hintEl.textContent = (v > 0 && b > 0)
				? ('自动识别频段：' + (ratEl.value === 'LTE' ? ('4G B' + b) : ('5G n' + b + ' · SCS ' + scsEl.value + ' kHz')))
				: '输入频点后将自动推断所属 4G/5G 频段与子载波间隔';
		}
	},

	updateLiveRegions: function(st) {
		var m = st.modem || {};
		var hasIntSim = !!(m.has_internal_sim || st.has_internal_sim);

		var h2El = document.getElementById('u60-lk-h2');
		if (h2El) {
			h2El.textContent = hasIntSim
				? '双卡切换 · 网络制式 · 频段与小区锁定'
				: '网络制式 · 频段锁定 · 小区锁定';
		}

		var heroEl = document.getElementById('u60-lk-hero');
		if (heroEl) dom.content(heroEl, this.buildHeroContent(st));

		var simHost = document.getElementById('u60-lk-sim-host');
		if (simHost) {
			var simContent = this.buildSimSectionContent(st);
			if (simContent) {
				simHost.style.display = '';
				dom.content(simHost, simContent);
			} else {
				simHost.style.display = 'none';
				dom.content(simHost, []);
			}
		}

		var curMode = m.mode_pref || 'auto';
		document.querySelectorAll('.u60-mode-card').forEach(function(card) {
			var isCur = (card.getAttribute('data-mode') === curMode);
			card.classList.toggle('is-active', isCur);
			var tag = card.querySelector('.u60-mode-tag');
			if (tag) tag.style.display = isCur ? 'inline-block' : 'none';
		});

		var camped = parseCampedBands(m);
		document.querySelectorAll('.u60-nr-pill').forEach(function(el) {
			var b = Number(el.getAttribute('data-band'));
			el.classList.toggle('is-camped', !!camped.nr[b]);
		});
		document.querySelectorAll('.u60-lte-pill').forEach(function(el) {
			var b = Number(el.getAttribute('data-band'));
			el.classList.toggle('is-camped', !!camped.lte[b]);
		});

		var campMeta = document.getElementById('u60-lk-camp-meta');
		if (campMeta) {
			campMeta.textContent = (m.band || '--') + ' (' + (m.bandwidth_mhz || 0) + ' MHz)';
		}

		var lockBanner = document.getElementById('u60-lk-cell-banner');
		if (lockBanner) dom.content(lockBanner, this.buildCellLockBanner(st));

		var carrierHost = document.getElementById('u60-lk-carriers');
		if (carrierHost) dom.content(carrierHost, this.buildCarrierQuickFill(m));
	},

	refreshAllFromState: function(syncBandSelection) {
		var self = this;
		return this.fetchState().then(function(st) {
			self.lastState = st;
			self.updateLiveRegions(st);
			if (syncBandSelection) {
				var m = st.modem || {};
				var activeLte = parseBandNums(m.lte_bands || '', /eutran-(\d+)/i);
				var activeSa  = parseBandNums(m.nr_sa_bands || '', /band\s*(\d+)|nr5g-(\d+)|(\d+)/i);
				document.querySelectorAll('.u60-nr-pill').forEach(function(el) {
					var b = Number(el.getAttribute('data-band'));
					var on = Object.keys(activeSa).length === 0 ? true : !!activeSa[b];
					el.classList.toggle('is-on', on);
				});
				document.querySelectorAll('.u60-lte-pill').forEach(function(el) {
					var b = Number(el.getAttribute('data-band'));
					var on = Object.keys(activeLte).length === 0 ? true : !!activeLte[b];
					el.classList.toggle('is-on', on);
				});
			}
		});
	},

	render: function(st) {
		var self = this;
		this.lastState = st;
		var m = st.modem || {};
		var cl = m.cell_lock || {};
		var curMode = m.mode_pref || 'auto';
		var hasIntSim = !!(m.has_internal_sim || st.has_internal_sim);

		var activeLte = parseBandNums(m.lte_bands || '', /eutran-(\d+)/i);
		var activeSa  = parseBandNums(m.nr_sa_bands || '', /band\s*(\d+)|nr5g-(\d+)|(\d+)/i);
		var camped    = parseCampedBands(m);

		var body = E('div', { 'class': 'u60-lk-body' }, [
			E('div', { 'id': 'u60-lk-hero', 'class': 'u60-lk-hero' }, this.buildHeroContent(st))
		]);

		/* First child of div.cbi-map MUST be <h2> so Argon Theme renders it cleanly in the top header banner! */
		var root = E('div', { 'id': 'u60-locks-root', 'class': 'cbi-map' }, [
			E('h2', { 'id': 'u60-lk-h2' }, [
				hasIntSim ? '双卡切换 · 网络制式 · 频段与小区锁定' : '网络制式 · 频段锁定 · 小区锁定'
			]),
			E('style', {}, [ LOCKS_CSS ]),
			body
		]);

		// 0. Conditional Dual-SIM Selector (Hidden automatically when device has no internal SIM)
		var simContent = this.buildSimSectionContent(st);
		var simSec = E('div', {
			'id': 'u60-lk-sim-host',
			'class': 'cbi-section u60-lk-sec',
			'style': hasIntSim ? '' : 'display:none !important;'
		}, simContent || []);
		body.appendChild(simSec);

		// 1. Network RAT Mode Selection
		var modeSec = E('div', { 'class': 'cbi-section u60-lk-sec' }, [
			E('div', { 'class': 'u60-lk-sec-hdr' }, [
				E('div', { 'class': 'u60-lk-sec-title' }, [ '首选网络制式 (RAT)' ]),
				E('span', { 'style': 'font-size:12px;opacity:0.7;' }, [ '切换制式后基带将在数秒内重新驻留恢复连接' ])
			])
		]);
		var modeModes = [
			[ '5g_4g',   '5G / 4G 自动切换',       '推荐 · 屏蔽废弃 3G 防弱网掉线假死' ],
			[ 'auto',    '全制式含 3G (5G/4G/3G)', '国际漫游或老旧 3G 网络兼容' ],
			[ '5g_sa',   '仅 5G SA 独立组网',      '强制驻留纯 5G 核心网，拒绝回落 4G' ],
			[ '4g_only', '仅 4G LTE 网络',         '无 5G 覆盖区域降低基带搜网功耗' ]
		];
		var modeGrid = E('div', { 'class': 'u60-mode-grid' });
		modeModes.forEach(function(item) {
			var isCur = (curMode === item[0]);
			modeGrid.appendChild(E('div', {
				'role': 'button',
				'tabindex': '0',
				'class': 'u60-mode-card' + (isCur ? ' is-active' : ''),
				'data-mode': item[0],
				'click': function() {
					toastInfo('正在切换网络制式：' + item[1] + '...');
					return fs.exec('/usr/bin/u60-ctl', [ 'set-mode', item[0] ]).then(function() {
						toastInfo('网络制式已更新为 ' + item[1]);
						window.setTimeout(function() { self.refreshAllFromState(false); }, 1200);
					});
				}
			}, [
				E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:8px;' }, [
					E('span', { 'style': 'font-weight:700;font-size:14px;line-height:1.3;' }, [ item[1] ]),
					E('span', {
						'class': 'u60-mode-tag',
						'style': 'display:' + (isCur ? 'inline-block' : 'none') + ';padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700;background:#2563eb;color:#fff;white-space:nowrap;'
					}, [ '当前生效' ])
				]),
				E('div', { 'style': 'font-size:12px;opacity:0.75;line-height:1.45;' }, [ item[2] ])
			]));
		});
		modeSec.appendChild(modeGrid);
		body.appendChild(modeSec);
		body.appendChild(this.buildOperatorSection());

		// 2. Interactive Band Lock
		var makeBandPills = function(bands, prefix, activeMap, campedMap, clsName) {
			var box = E('div', { 'class': 'u60-band-group' });
			bands.forEach(function(b) {
				var isOn = Object.keys(activeMap).length === 0 ? true : !!activeMap[b];
				var isCamp = !!campedMap[b];
				var pill = E('span', {
					'role': 'checkbox',
					'tabindex': '0',
					'class': 'u60-band-pill ' + clsName + (isOn ? ' is-on' : '') + (isCamp ? ' is-camped' : ''),
					'data-band': String(b),
					'title': isCamp ? ('当前正在驻留/聚合频段 ' + prefix + b) : ('点击启用或禁用 ' + prefix + b),
					'click': function() {
						pill.classList.toggle('is-on');
					}
				}, [
					E('span', { 'class': 'u60-band-dot' }),
					E('span', {}, [ prefix + b ])
				]);
				box.appendChild(pill);
			});
			return box;
		};

		var bandSec = E('div', { 'class': 'cbi-section u60-lk-sec' }, [
			E('div', { 'class': 'u60-lk-sec-hdr' }, [
				E('div', { 'class': 'u60-lk-sec-title' }, [ '4G LTE / 5G NR 频段锁定' ]),
				E('div', { 'style': 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:12px;opacity:0.84;' }, [
					E('span', {}, [ '当前主载波：', E('b', { 'id': 'u60-lk-camp-meta' }, [ (m.band || '--') + ' (' + (m.bandwidth_mhz || 0) + ' MHz)' ]) ]),
					E('span', { 'style': 'display:inline-flex;align-items:center;gap:5px;' }, [
						E('span', { 'style': 'width:7px;height:7px;border-radius:50%;background:#10b981;display:inline-block;' }),
						'绿框绿点代表当前驻留/聚合频段'
					])
				])
			]),
			E('div', { 'style': 'font-weight:700;font-size:13px;' }, [ '5G NR 频段（SA 与 NSA 同步生效）' ]),
			makeBandPills(NR_BANDS, 'n', activeSa, camped.nr, 'u60-nr-pill'),
			E('div', { 'style': 'font-weight:700;font-size:13px;margin-top:4px;' }, [ '4G LTE 频段' ]),
			makeBandPills(LTE_BANDS, 'B', activeLte, camped.lte, 'u60-lte-pill'),
			E('div', { 'style': 'display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:4px;' }, [
				E('button', {
					'type': 'button',
					'class': 'cbi-button cbi-button-save',
					'click': function() {
						var selNr = Array.from(document.querySelectorAll('.u60-nr-pill.is-on')).map(function(el) { return el.getAttribute('data-band'); });
						var selLte = Array.from(document.querySelectorAll('.u60-lte-pill.is-on')).map(function(el) { return el.getAttribute('data-band'); });
						if (selNr.length === 0 && selLte.length === 0) {
							ui.addNotification(null, E('p', '请至少保留一个工作频段'), 'warning');
							return;
						}
						var lteArg = selLte.length ? selLte.join(',') : 'keep';
						var nrArg  = selNr.length ? selNr.join(',') : 'keep';
						toastInfo('正在写入 QMI NAS 频段掩码...');
						return fs.exec('/usr/bin/u60-ctl', [ 'set-bands', lteArg, nrArg, nrArg ]).then(function(res) {
							var j = {};
							try { j = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
							if (j && j.ok) {
								toastInfo('频段配置已生效：LTE=[' + lteArg + '] · NR5G=[' + nrArg + ']');
								window.setTimeout(function() { self.refreshAllFromState(false); }, 1800);
							} else {
								ui.addNotification(null, E('p', '频段配置失败：' + ((j && j.error) || (res && res.stdout) || '')), 'warning');
							}
						});
					}
				}, [ '应用频段配置' ]),
				E('button', {
					'type': 'button',
					'class': 'cbi-button cbi-button-neutral',
					'click': function() {
						document.querySelectorAll('.u60-nr-pill, .u60-lte-pill').forEach(function(el) { el.classList.add('is-on'); });
					}
				}, [ '全选常用频段' ]),
				E('button', {
					'type': 'button',
					'class': 'cbi-button cbi-button-neutral',
					'click': function() {
						var goldNr = { 1: 1, 28: 1, 41: 1, 78: 1 };
						var goldLte = { 1: 1, 3: 1, 5: 1, 8: 1 };
						document.querySelectorAll('.u60-nr-pill').forEach(function(el) {
							el.classList.toggle('is-on', !!goldNr[Number(el.getAttribute('data-band'))]);
						});
						document.querySelectorAll('.u60-lte-pill').forEach(function(el) {
							el.classList.toggle('is-on', !!goldLte[Number(el.getAttribute('data-band'))]);
						});
					}
				}, [ '国内主力频段预设' ])
			]),
			E('p', { 'class': 'u60-lk-sub' }, [
				'仅展示国内常用频段并随 SIM 卡策略回显生效项；如需启用含海外漫游在内的全部硬件频段，请点击右上角「恢复默认全频段并解锁小区」。'
			])
		]);
		body.appendChild(bandSec);

		// 3. Physical Cell Lock (PCI + ARFCN)
		var defRat = cl.lte_locked ? 'LTE' : (cl.nr_locked ? 'NR5G' : (String(m.rat || '').indexOf('4G') >= 0 ? 'LTE' : 'NR5G'));
		var initArfcn = cl.nr_locked ? Number(cl.nr_arfcn || 0) : (cl.lte_locked ? Number(cl.lte_earfcn || 0) : Number(m.arfcn || 0));
		var defScs = cl.nr_locked ? Number(cl.nr_scs || 30) : ((initArfcn >= 100000 && initArfcn < 460000) ? 15 : 30);
		var initBand = inferBandByRatArfcn(defRat, initArfcn);

		var cellSec = E('div', { 'class': 'cbi-section u60-lk-sec' }, [
			E('div', { 'class': 'u60-lk-sec-hdr' }, [
				E('div', { 'class': 'u60-lk-sec-title' }, [ '物理小区锁定 (PCI + ARFCN)' ]),
				E('span', { 'id': 'u60-lock-band-hint', 'style': 'font-size:12px;opacity:0.75;' }, [
					(initArfcn > 0 && initBand > 0)
						? ('自动识别频段：' + (defRat === 'LTE' ? ('4G B' + initBand) : ('5G n' + initBand + ' · SCS ' + defScs + ' kHz')))
						: '输入频点后将自动推断所属 4G/5G 频段与子载波间隔'
				])
			]),
			E('div', { 'id': 'u60-lk-cell-banner' }, [ this.buildCellLockBanner(st) ]),
			E('div', { 'id': 'u60-lk-carriers' }, [ this.buildCarrierQuickFill(m) ]),
			E('div', { 'class': 'u60-form-grid' }, [
				E('div', {}, [
					E('label', { 'style': 'display:block;font-size:12px;margin-bottom:6px;font-weight:600;' }, [ '接入制式' ]),
					E('select', {
						'id': 'u60-lock-rat',
						'class': 'cbi-input-select',
						'style': 'width:100%;',
						'change': function() { self.updateArfcnPreview(); }
					}, [
						E('option', { 'value': 'NR5G', 'selected': defRat === 'NR5G' ? '' : null }, [ '5G NR (SA)' ]),
						E('option', { 'value': 'LTE',  'selected': defRat === 'LTE'  ? '' : null }, [ '4G LTE' ])
					])
				]),
				E('div', {}, [
					E('label', { 'style': 'display:block;font-size:12px;margin-bottom:6px;font-weight:600;' }, [ '物理小区标识 (PCI)' ]),
					E('input', {
						'id': 'u60-lock-pci',
						'type': 'number',
						'class': 'cbi-input-text',
						'style': 'width:100%;',
						'placeholder': String(m.pci != null ? m.pci : 0),
						'value': cl.nr_locked ? String(cl.nr_pci) : (cl.lte_locked ? String(cl.lte_pci) : String(m.pci != null ? m.pci : ''))
					})
				]),
				E('div', {}, [
					E('label', { 'style': 'display:block;font-size:12px;margin-bottom:6px;font-weight:600;' }, [ '下行频点 (NR-ARFCN / EARFCN)' ]),
					E('input', {
						'id': 'u60-lock-arfcn',
						'type': 'number',
						'class': 'cbi-input-text',
						'style': 'width:100%;',
						'placeholder': String(m.arfcn || 504990),
						'value': cl.nr_locked ? String(cl.nr_arfcn) : (cl.lte_locked ? String(cl.lte_earfcn) : String(m.arfcn || '')),
						'input': function() { self.updateArfcnPreview(); },
						'change': function() { self.updateArfcnPreview(); }
					})
				]),
				E('div', {}, [
					E('label', { 'style': 'display:block;font-size:12px;margin-bottom:6px;font-weight:600;' }, [ '5G 子载波间隔 (SCS)' ]),
					E('select', {
						'id': 'u60-lock-scs',
						'class': 'cbi-input-select',
						'style': 'width:100%;',
						'change': function() { self.updateArfcnPreview(); }
					}, [
						E('option', { 'value': '30', 'selected': defScs === 30 ? '' : null }, [ '30 kHz (TDD n41/n78/n79)' ]),
						E('option', { 'value': '15', 'selected': defScs === 15 ? '' : null }, [ '15 kHz (FDD n1/n3/n8/n28)' ])
					])
				])
			]),
			E('div', { 'style': 'display:flex;gap:10px;flex-wrap:wrap;margin-top:4px;' }, [
				E('button', {
					'type': 'button',
					'class': 'cbi-button cbi-button-action',
					'click': function() {
						var rat = document.getElementById('u60-lock-rat').value;
						var pci = document.getElementById('u60-lock-pci').value.trim();
						var arfcn = document.getElementById('u60-lock-arfcn').value.trim();
						var scs = document.getElementById('u60-lock-scs').value;
						if (pci === '' || !arfcn) {
							ui.addNotification(null, E('p', '请填写完整的 PCI 与 ARFCN 频点'), 'warning');
							return;
						}
						var band = inferBandByRatArfcn(rat, arfcn);
						toastInfo('正在写入物理小区锁 (频段 + PCI + 频点) 并触发基带重搜驻留...');
						return fs.exec('/usr/bin/u60-ctl', [ 'lock-cell', rat, pci, arfcn, scs, String(band) ]).then(function(res) {
							var j = {};
							try { j = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
							if (j.ok) {
								var useArfcn = j.arfcn || arfcn;
								var waitMs = (j.via === 'qmi_nas') ? 2600 : 4800;
								toastInfo('已锁定 ' + rat + ' 小区 (PCI ' + pci + ' / 频点 ' + useArfcn + ')，正在切换驻留...');
								window.setTimeout(function() {
									fs.exec('/usr/bin/u60-ctl', [ 'refresh' ]).finally(function() {
										self.refreshAllFromState(false);
									});
								}, waitMs);
							} else {
								ui.addNotification(null, E('p', '小区锁定失败：' + ((j && j.error) || (res && res.stdout) || '')), 'warning');
							}
						}).catch(function(err) {
							ui.addNotification(null, E('p', '小区锁定请求异常：' + (err && err.message ? err.message : err)), 'danger');
						});
					}
				}, [ '锁定指定小区' ]),
				E('button', {
					'type': 'button',
					'class': 'cbi-button cbi-button-reset',
					'click': function() { self.doUnlockCell((self.lastState && self.lastState.modem && self.lastState.modem.cell_lock) || {}); }
				}, [ '解除小区锁定' ])
			])
		]);
		body.appendChild(cellSec);

		poll.add(function() {
			return self.fetchState().then(function(fresh) {
				self.lastState = fresh;
				if (self.simPending) {
					var fm = fresh.modem || {};
					var fcur = fm.current_sim || fresh.current_sim || '';
					if (fcur === self.simTarget && fm.registered) {
						self.simPending = false;
					}
				}
				self.updateLiveRegions(fresh);
			});
		}, 4);

		return root;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
