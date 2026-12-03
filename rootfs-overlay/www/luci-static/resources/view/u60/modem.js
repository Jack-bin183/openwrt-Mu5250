'use strict';
'require view';
'require dom';
'require fs';
'require poll';
'require ui';

function fmtBps(bps) {
	bps = Number(bps || 0);
	if (bps >= 1e9) return (bps / 1e9).toFixed(2) + ' Gbps';
	if (bps >= 1e6) return (bps / 1e6).toFixed(2) + ' Mbps';
	if (bps >= 1e3) return (bps / 1e3).toFixed(1) + ' Kbps';
	return bps + ' bps';
}

function fmtBytes(b) {
	b = Number(b || 0);
	if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GiB';
	if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MiB';
	if (b >= 1024) return (b / 1024).toFixed(1) + ' KiB';
	return b + ' B';
}

function pctClamp(v, min, max) {
	if (v == null || isNaN(v)) return 0;
	return Math.max(0, Math.min(100, Math.round(((v - min) / (max - min)) * 100)));
}

function metricGauge(label, val, unit, pct, color, hint) {
	return E('div', {
		'style': 'padding:14px 16px;border-radius:12px;border:1px solid rgba(148,163,184,0.22);background:rgba(148,163,184,0.06);display:flex;flex-direction:column;gap:6px;'
	}, [
		E('div', { 'style': 'display:flex;justify-content:space-between;align-items:baseline;' }, [
			E('span', { 'style': 'font-size:12px;opacity:0.75;font-weight:600;' }, [ label ]),
			E('span', { 'style': 'font-size:11px;opacity:0.65;' }, [ hint || '' ])
		]),
		E('div', { 'style': 'font-size:22px;font-weight:700;letter-spacing:-0.3px;' }, [
			(val != null ? String(val) : '--') + ' ',
			E('small', { 'style': 'font-size:12px;font-weight:500;opacity:0.75;' }, [ unit ])
		]),
		E('div', { 'style': 'height:6px;border-radius:999px;background:rgba(148,163,184,0.2);overflow:hidden;' }, [
			E('div', { 'style': 'height:100%;border-radius:999px;transition:width 0.35s ease;width:' + pct + '%;background:' + color + ';' })
		])
	]);
}

function qciDesc(qci) {
	qci = Number(qci || 0);
	if (qci === 1 || qci === 2) return '会话语音 / 视频专用承载 (GBR)';
	if (qci === 5) return 'IMS 信令承载';
	if (qci === 6) return '高优先级数据承载 (QCI 6)';
	if (qci === 7) return '实时媒体数据承载 (QCI 7)';
	if (qci === 8) return '优选商业数据承载 (QCI 8)';
	if (qci === 9) return '标准默认数据承载 (QCI 9)';
	return '网络动态分配';
}

return view.extend({
	load: function() {
		return L.resolveDefault(fs.read('/tmp/u60-state.json'), '{}').then(function(raw) {
			try { return JSON.parse(raw || '{}'); }
			catch (e) { return {}; }
		});
	},

	buildContent: function(st) {
		var m = st.modem || {};
		var w = st.wan || {};
		var p = st.power || {};
		var cl = m.cell_lock || {};
		var carriers = m.carriers || [];

		var airMode = !!st.airplane_mode;
		var hasSig = !airMode && !!m.registered && (m.rsrp != null);
		var rsrp = hasSig ? Number(m.rsrp) : -110;
		var rsrq = hasSig && (m.rsrq != null) ? Number(m.rsrq) : -14;
		var sinr = hasSig && (m.sinr != null) ? Number(m.sinr) : 0;
		var rssi = hasSig && (m.rssi != null) ? Number(m.rssi) : -80;

		var rsrpCol = airMode ? '#f59e0b' : (!hasSig ? '#64748b' : ((rsrp >= -85) ? '#10b981' : ((rsrp >= -100) ? '#3b82f6' : ((rsrp >= -110) ? '#f59e0b' : '#ef4444'))));
		var sinrCol = !hasSig ? '#64748b' : ((sinr >= 15) ? '#10b981' : ((sinr >= 5) ? '#3b82f6' : ((sinr >= 0) ? '#f59e0b' : '#ef4444')));
		var rsrqCol = !hasSig ? '#64748b' : ((rsrq >= -10) ? '#10b981' : ((rsrq >= -14) ? '#3b82f6' : '#f59e0b'));

		var lockBadges = [];
		if (cl.nr_locked) lockBadges.push('NR 小区锁定 PCI ' + cl.nr_pci + ' / ARFCN ' + cl.nr_arfcn);
		if (cl.lte_locked) lockBadges.push('LTE 小区锁定 PCI ' + cl.lte_pci + ' / EARFCN ' + cl.lte_earfcn);

		var root = E('div', { 'style': 'display:flex;flex-direction:column;gap:16px;' });

		// Hero Banner
		var opBadges = [];
		if (m.spn) opBadges.push('SPN: ' + m.spn);
		if (m.nitz_long || m.plmn_name) opBadges.push('NITZ/PLMN: ' + (m.nitz_long || m.plmn_name));
		if (m.plmn) opBadges.push('MCC-MNC ' + m.plmn);

		var traf = st.traffic || {};
		var tMonthBytes = Number(traf.month_bytes != null ? traf.month_bytes : (st.month_bytes || 0));
		var tTodayBytes = Number(traf.today_bytes != null ? traf.today_bytes : (st.today_bytes || 0));
		var tQuotaGb    = Number(traf.quota_gb != null ? traf.quota_gb : (st.quota_gb != null ? st.quota_gb : 200));
		var tResetDay   = Number(traf.reset_day || st.reset_day || 1);
		var tWarnPct    = Number(traf.warn_pct || st.warn_pct || 80);
		var tUsedPct    = (tQuotaGb > 0) ? Math.min(100, Math.round((tMonthBytes * 100.0) / (tQuotaGb * 1073741824.0))) : 0;
		var tIsRed      = (tQuotaGb > 0 && tUsedPct >= tWarnPct);
		var tMainCol    = tIsRed ? '#ef4444' : '#3b82f6';

		root.appendChild(E('div', {
			'style': 'padding:20px 22px;border-radius:14px;background:linear-gradient(135deg, rgba(79,70,229,0.16), rgba(14,165,233,0.12));border:1px solid rgba(99,102,241,0.28);display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:16px;'
		}, [
			E('div', { 'style': 'display:flex;flex-direction:column;gap:6px;' }, [
				E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
					E('span', {
						'style': 'padding:4px 12px;border-radius:999px;font-weight:700;font-size:13px;color:#fff;background:' + rsrpCol
					}, [ airMode ? '飞行模式' : (m.rat || '5G') ]),
					E('span', { 'style': 'font-size:22px;font-weight:800;' }, [ airMode ? '蜂窝射频已关闭' : (m.operator_zh || '搜索网络中') ]),
					(!airMode && m.roaming) ? E('span', {
						'style': 'padding:2px 8px;border-radius:6px;font-size:12px;font-weight:800;background:rgba(245,158,11,0.18);border:1px solid rgba(245,158,11,0.5);color:#f59e0b;'
					}, [ 'R' ]) : '',
					(!airMode && opBadges.length) ? E('span', {
						'style': 'padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(59,130,246,0.14);border:1px solid rgba(59,130,246,0.32);'
					}, [ opBadges.join(' · ') ]) : '',
					lockBadges.length ? E('span', {
						'style': 'padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;background:#f59e0b;color:#fff;'
					}, [ lockBadges.join(' · ') ]) : ''
				]),
				E('div', { 'style': 'font-size:13px;opacity:0.85;' }, [
					'注册状态 ', E('b', {}, [ airMode ? '飞行模式' : (m.registered ? (m.roaming ? '已注册 (漫游)' : '已注册') : '未注册') ]),
					' · 主载波频段 ', E('b', {}, [ airMode ? '--' : (m.band || '--') ]),
					' · 聚合带宽 ', E('b', {}, [ airMode ? '--' : ((m.bandwidth_mhz || 0) + ' MHz') ]),
					' · PCI ', E('b', {}, [ (!airMode && m.registered && m.pci != null) ? String(m.pci) : '--' ]),
					' · ARFCN ', E('b', {}, [ (!airMode && m.registered && m.arfcn != null) ? String(m.arfcn) : '--' ]),
					(!airMode && m.tac) ? (' · TAC ' + m.tac) : '',
					(!airMode && m.cell_id) ? (' · CellID ' + m.cell_id) : ''
				])
			]),
			E('div', { 'style': 'display:flex;gap:18px;align-items:center;flex-wrap:wrap;' }, [
				E('div', { 'style': 'text-align:right;' }, [
					E('div', { 'style': 'font-size:12px;opacity:0.7;' }, [ '实时下行 / 上行速率' ]),
					E('div', { 'style': 'font-size:18px;font-weight:800;color:#10b981;' }, [ '↓ ' + fmtBps(w.rx_bps) ]),
					E('div', { 'style': 'font-size:14px;font-weight:700;color:#3b82f6;' }, [ '↑ ' + fmtBps(w.tx_bps) ])
				]),
				E('button', {
					'class': 'cbi-button cbi-button-action',
					'click': ui.createHandlerFn(this, function() {
						return fs.exec('/usr/bin/u60-ctl', [ 'refresh-ambr' ]).then(function() {
							var note = ui.addNotification(null, E('p', '已同步基带 QCI、签约速率与运营商信息'), 'info');
							window.setTimeout(function() { if (note && note.parentNode) note.parentNode.removeChild(note); }, 2000);
						});
					})
				}, [ '同步基带状态' ])
			])
		]));

		// QCI + Negotiated Session-AMBR + Monthly Traffic Highlight Grid
		root.appendChild(E('div', {
			'style': 'display:grid;grid-template-columns:repeat(auto-fit, minmax(240px, 1fr));gap:12px;'
		}, [
			E('div', {
				'style': 'padding:16px 18px;border-radius:12px;border:1px solid rgba(16,185,129,0.3);background:rgba(16,185,129,0.08);'
			}, [
				E('div', { 'style': 'font-size:12px;opacity:0.75;font-weight:600;' }, [ '承载服务质量等级 (QCI / 5QI)' ]),
				E('div', { 'style': 'font-size:26px;font-weight:800;margin:4px 0;color:#10b981;' }, [
					m.qci ? ('5QI / QCI ' + m.qci) : (st.ambr_syncing ? '同步中...' : '默认承载')
				]),
				E('div', { 'style': 'font-size:12px;opacity:0.85;' }, [ qciDesc(m.qci) + (m.dnn ? ' · APN/DNN: ' + m.dnn : '') ])
			]),
			E('div', {
				'style': 'padding:16px 18px;border-radius:12px;border:1px solid rgba(59,130,246,0.3);background:rgba(59,130,246,0.08);'
			}, [
				E('div', { 'style': 'font-size:12px;opacity:0.75;font-weight:600;' }, [ '会话协商聚合最大速率 (Session-AMBR)' ]),
				E('div', { 'style': 'font-size:22px;font-weight:800;margin:6px 0;' }, [
					'↓ ' + (m.ambr_dl_mbps || '--') + ' Mbps  /  ↑ ' + (m.ambr_ul_mbps || '--') + ' Mbps'
				]),
				E('div', { 'style': 'font-size:12px;opacity:0.8;' }, [ '数据来源：QMI NAS/WDS 会话协商参数 (' + (m.ambr_source || 'ota_qos') + ')' ])
			]),
			E('div', {
				'style': 'padding:16px 18px;border-radius:12px;border:1px solid ' + (tIsRed ? 'rgba(239,68,68,0.48)' : 'rgba(148,163,184,0.25)') + ';background:' + (tIsRed ? 'rgba(239,68,68,0.09)' : 'rgba(148,163,184,0.06)') + ';'
			}, [
				E('div', { 'style': 'display:flex;justify-content:space-between;font-size:12px;opacity:0.85;font-weight:600;' }, [
					E('span', {}, [ '本周期已用流量（每月 ' + tResetDay + ' 日结算）' ]),
					E('span', { 'style': 'color:' + (tIsRed ? '#ef4444' : 'inherit') + ';font-weight:700;' }, [
						tQuotaGb > 0 ? (tUsedPct + '%' + (tIsRed ? ' · 已达预警阈值' : '')) : '不限额'
					])
				]),
				E('div', { 'style': 'font-size:20px;font-weight:800;margin:6px 0;color:' + (tIsRed ? '#ef4444' : 'inherit') + ';' }, [
					fmtBytes(tMonthBytes) + (tQuotaGb > 0 ? (' / ' + tQuotaGb + ' GiB') : '')
				]),
				E('div', { 'style': 'height:6px;border-radius:999px;background:rgba(148,163,184,0.22);overflow:hidden;margin-bottom:6px;' }, [
					E('div', { 'style': 'height:100%;border-radius:999px;width:' + (tQuotaGb > 0 ? tUsedPct : 18) + '%;background:' + tMainCol + ';' })
				]),
				E('div', { 'style': 'font-size:12px;opacity:0.8;' }, [
					'今日已用 ' + fmtBytes(tTodayBytes) + ' · WAN IPv4 ' + (w.ipv4 || '--')
				])
			])
		]));

		// 4 RF Signal Gauges
		root.appendChild(E('div', {
			'style': 'display:grid;grid-template-columns:repeat(auto-fit, minmax(200px, 1fr));gap:12px;'
		}, [
			metricGauge('RSRP 参考信号接收功率', hasSig ? m.rsrp : '--', 'dBm', hasSig ? pctClamp(rsrp, -125, -65) : 0, rsrpCol, airMode ? '射频已关闭' : (!hasSig ? '无信号' : (rsrp >= -85 ? '极佳' : (rsrp >= -100 ? '良好' : '一般')))),
			metricGauge('SINR 信号与干扰加噪声比', hasSig ? m.sinr : '--', 'dB', hasSig ? pctClamp(sinr, -5, 30) : 0, sinrCol, airMode ? '射频已关闭' : (!hasSig ? '无信号' : (sinr >= 15 ? '极佳' : (sinr >= 8 ? '良好' : '一般')))),
			metricGauge('RSRQ 参考信号接收质量', hasSig ? m.rsrq : '--', 'dB', hasSig ? pctClamp(rsrq, -20, -3) : 0, rsrqCol, airMode ? '射频已关闭' : '范围 -20 至 -3 dB'),
			metricGauge('RSSI 接收信号强度指示', hasSig ? m.rssi : '--', 'dBm', hasSig ? pctClamp(rssi, -110, -50) : 0, hasSig ? '#8b5cf6' : '#64748b', airMode ? '射频已关闭' : '信道总接收功率')
		]));

		// Carrier Aggregation Table
		var caSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ '载波聚合状态 (PCC / SCC)' ])
		]);
		var caTbl = E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, [ '载波类型' ]),
				E('th', { 'class': 'th' }, [ '接入制式' ]),
				E('th', { 'class': 'th' }, [ '工作频段' ]),
				E('th', { 'class': 'th' }, [ '频点 (ARFCN)' ]),
				E('th', { 'class': 'th' }, [ '信道带宽' ])
			])
		]);
		if (carriers.length === 0) {
			caTbl.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td', 'colspan': '5' }, [ '当前无活动载波数据' ])
			]));
		} else {
			carriers.forEach(function(c, idx) {
				caTbl.appendChild(E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td' }, [ idx === 0 ? 'PCC 主载波' : ('SCC' + idx + ' 辅载波') ]),
					E('td', { 'class': 'td' }, [ (c.rat || '').toUpperCase() ]),
					E('td', { 'class': 'td', 'style': 'font-weight:700;' }, [ c.band || '--' ]),
					E('td', { 'class': 'td' }, [ String(c.arfcn || '--') ]),
					E('td', { 'class': 'td' }, [ (c.bandwidth_mhz ? c.bandwidth_mhz + ' MHz' : '--') ])
				]));
			});
		}
		caSection.appendChild(caTbl);
		root.appendChild(caSection);

		// SIM & Modem Hardware Details
		var hwSection = E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, [ 'SIM 卡 · 设备信息 · 电源与温控' ])
		]);
		var simNames = { internal: '内置卡', external: '外插卡', none: '无活动订阅' };
		var current = m.current_sim;
		var page = this;
		var simRow = E('div', { 'style': 'display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:8px 0 14px;' }, [
			E('span', {}, '当前数据卡：'), E('strong', { 'aria-live': 'polite' }, page.simPending ? '正在切换…' : (simNames[current] || '未知'))
		]);
		['external', 'internal'].forEach(function(slot) {
			var button = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action', 'click': function() {
				if (page.simPending || !window.confirm('切换到' + simNames[slot] + '会中断当前蜂窝连接，继续吗？')) return;
				page.simPending = true;
				simRow.querySelectorAll('button').forEach(function(b) { b.disabled = true; });
				simRow.querySelector('strong').textContent = '正在切换…';
				return fs.exec('/usr/sbin/u60-sim', ['set', slot]).then(function(res) {
					if (res.code !== 0 || (res.stdout || '').trim() !== slot) throw new Error(res.stderr || '未确认目标订阅');
				}).catch(function(err) {
					ui.addNotification(null, E('p', {}, '切换失败：' + err.message));
				}).finally(function() { page.simPending = false; });
			} }, '使用' + simNames[slot]);
			button.disabled = !!page.simPending || current === slot || !L.hasViewPermission();
			simRow.appendChild(button);
		});
		hwSection.appendChild(simRow);
		var rcm = Number((p.rev_chg_mode != null ? p.rev_chg_mode : p.reverse_charge_mode) || 0);
		var pModeMap = {
			'otg': (rcm === 2) ? '18W 快充供电' : '反向供电 (OTG)',
			'direct': '旁路直供（充电保护）',
			'charging': '正在充电',
			'battery': '电池供电'
		};
		var infoRows = [
			[ '调制解调器平台', 'Qualcomm Snapdragon X75 (SDX75 / 5G-Advanced)' ],
			[ '运营商标识 (PLMN / NITZ / SPN)', (m.operator_zh || '--') + (m.spn ? '  ·  EF_SPN: ' + m.spn : '') + (m.nitz_long ? '  ·  NITZ/EONS: ' + m.nitz_long : '') + (m.op_source ? ' (' + m.op_source + ')' : '') ],
			[ '设备识别码 (IMEI)', (m.imei || '--') + (m.original_imei && m.imei !== m.original_imei ? '（已修改，出厂备份：' + m.original_imei + '）' : '') ],
			[ 'SIM 卡标识 (ICCID / IMSI)', 'ICCID: ' + (m.iccid || '--') + '  ·  IMSI: ' + (m.imsi || '--') ],
			[ '网络制式策略', ({ 'auto': '自动 (5G/4G/3G)', '5g_4g': '5G / 4G 自动切换', '5g_sa': '仅 5G SA 独立组网', '4g_only': '仅 4G LTE' })[m.mode_pref] || (m.mode_pref || '自动') ],
			[ '电源与供电状态', (p.battery_pct != null ? p.battery_pct + '%' : '--') + ' · ' + (pModeMap[p.mode] || p.status || '') + ' · 电压 ' + (p.voltage_mv || 0) + ' mV · 功率 ' + (p.power_w || 0) + ' W' ],
			[ '硬件温度监测', '处理器 ' + (p.temp_cpu_c || '--') + ' °C  ·  基带射频 ' + (p.temp_mdm_c || '--') + ' °C  ·  电池 ' + (p.temp_bat_c || '--') + ' °C' ]
		];
		var hwTbl = E('table', { 'class': 'table' });
		infoRows.forEach(function(r) {
			hwTbl.appendChild(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'width': '28%', 'style': 'font-weight:600;' }, [ r[0] ]),
				E('td', { 'class': 'td left' }, [ r[1] ])
			]));
		});
		hwSection.appendChild(hwTbl);
		root.appendChild(hwSection);

		return root;
	},

	render: function(initialState) {
		var initTraf = (initialState && initialState.traffic) || {};
		var initQuota = (initTraf.quota_gb != null) ? initTraf.quota_gb : (initialState.quota_gb != null ? initialState.quota_gb : 200);
		var initReset = initTraf.reset_day || initialState.reset_day || 1;
		var initWarn  = initTraf.warn_pct || initialState.warn_pct || 80;
		var initMonthBytes = Number((initTraf.month_bytes != null) ? initTraf.month_bytes : (initialState.month_bytes || 0));
		var lastSyncedUsedStr = (initMonthBytes / 1073741824).toFixed(2);
		var usedDirty = false;

		var trafFormSec = E('div', { 'class': 'cbi-section', 'style': 'padding:18px;margin-top:16px;' }, [
			E('h3', { 'style': 'margin-top:0;' }, [ '流量统计与限额预警设置（与机身屏幕同步）' ]),
			E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit, minmax(190px, 1fr));gap:12px;' }, [
				E('div', {}, [
					E('label', { 'style': 'display:block;font-size:12px;font-weight:600;margin-bottom:4px;' }, [ '月度流量限额 (GB，0 为不限额)' ]),
					E('input', { 'id': 'u60-traf-quota', 'type': 'number', 'min': '0', 'max': '99999', 'step': '1', 'class': 'cbi-input-text', 'style': 'width:100%;', 'value': String(initQuota) })
				]),
				E('div', {}, [
					E('label', { 'style': 'display:block;font-size:12px;font-weight:600;margin-bottom:4px;' }, [ '月度结算日期 (1–31 日)' ]),
					E('input', { 'id': 'u60-traf-day', 'type': 'number', 'min': '1', 'max': '31', 'step': '1', 'class': 'cbi-input-text', 'style': 'width:100%;', 'value': String(initReset) })
				]),
				E('div', {}, [
					E('label', { 'style': 'display:block;font-size:12px;font-weight:600;margin-bottom:4px;' }, [ '预警阈值 (% · 默认 80%)' ]),
					E('input', { 'id': 'u60-traf-warn', 'type': 'number', 'min': '10', 'max': '100', 'step': '5', 'class': 'cbi-input-text', 'style': 'width:100%;', 'value': String(initWarn) })
				]),
				E('div', {}, [
					E('label', { 'style': 'display:block;font-size:12px;font-weight:600;margin-bottom:4px;' }, [ '校准本周期已用流量 (GB)' ]),
					E('input', {
						'id': 'u60-traf-used',
						'type': 'number',
						'min': '0',
						'step': '0.01',
						'class': 'cbi-input-text',
						'style': 'width:100%;',
						'value': lastSyncedUsedStr,
						'input': function() { usedDirty = true; }
					})
				])
			]),
			E('div', { 'style': 'display:flex;justify-content:flex-end;gap:10px;margin-top:14px;flex-wrap:wrap;' }, [
				E('button', {
					'class': 'cbi-button cbi-button-reset',
					'click': function() {
						return fs.exec('/usr/bin/u60-ctl', [ 'traffic-set', JSON.stringify({ reset_used: true }) ]).then(function() {
							lastSyncedUsedStr = '0.00';
							usedDirty = false;
							var uEl = document.getElementById('u60-traf-used');
							if (uEl) uEl.value = '0.00';
							var note = ui.addNotification(null, E('p', '已清零本周期流量统计'), 'info');
							window.setTimeout(function() { if (note && note.parentNode) note.parentNode.removeChild(note); }, 2000);
						});
					}
				}, [ '清零本周期统计' ]),
				E('button', {
					'class': 'cbi-button cbi-button-save',
					'click': function() {
						var q = Number(document.getElementById('u60-traf-quota').value || 0);
						var d = Number(document.getElementById('u60-traf-day').value || 1);
						var w = Number(document.getElementById('u60-traf-warn').value || 80);
						var uRaw = (document.getElementById('u60-traf-used').value || '').trim();
						if (d < 1 || d > 31) {
							ui.addNotification(null, E('p', '月度结算日期需在 1 至 31 日之间'), 'warning');
							return;
						}
						var req = { quota_gb: q, reset_day: d, warn_pct: w };
						var changedUsed = (usedDirty && uRaw !== '' && uRaw !== lastSyncedUsedStr);
						if (changedUsed) req.used_gb = Number(uRaw);
						return fs.exec('/usr/bin/u60-ctl', [ 'traffic-set', JSON.stringify(req) ]).then(function() {
							if (changedUsed) {
								lastSyncedUsedStr = Number(uRaw).toFixed(2);
								document.getElementById('u60-traf-used').value = lastSyncedUsedStr;
							}
							usedDirty = false;
							var note = ui.addNotification(null, E('p', '流量限额与预警设置已保存'), 'info');
							window.setTimeout(function() { if (note && note.parentNode) note.parentNode.removeChild(note); }, 2000);
						});
					}
				}, [ '保存流量设置' ])
			])
		]);

		var host = E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ '蜂窝状态总览' ]),
			E('div', { 'id': 'u60-modem-live' }, [ this.buildContent(initialState) ]),
			trafFormSec
		]);

		var self = this;
		poll.add(function() {
			return L.resolveDefault(fs.read('/tmp/u60-state.json'), '{}').then(function(raw) {
				var st = {};
				try { st = JSON.parse(raw || '{}'); } catch (e) {}
				var target = document.getElementById('u60-modem-live');
				if (target && st.ok) {
					dom.content(target, self.buildContent(st));
					var uEl = document.getElementById('u60-traf-used');
					if (uEl && !usedDirty && document.activeElement !== uEl) {
						var mb = Number((st.traffic && st.traffic.month_bytes != null) ? st.traffic.month_bytes : (st.month_bytes || 0));
						lastSyncedUsedStr = (mb / 1073741824).toFixed(2);
						uEl.value = lastSyncedUsedStr;
					}
				}
			});
		}, 2);

		return host;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
