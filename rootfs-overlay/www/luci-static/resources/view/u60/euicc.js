'use strict';
'require view';
'require rpc';
'require ui';
'require poll';
'require dom';

var profiles = rpc.declare({ object: 'u60.euicc', method: 'profiles', expect: { '': {} } });
var profileImsi = rpc.declare({ object: 'u60.euicc', method: 'profile_imsi', params: [ 'iccid' ], expect: { '': {} } });
var cardInfo = rpc.declare({ object: 'u60.euicc', method: 'card_info', params: [ 'full_eid' ], expect: { '': {} } });
var job = rpc.declare({ object: 'u60.euicc', method: 'job', expect: { '': {} } });
var download = rpc.declare({ object: 'u60.euicc', method: 'download', params: [ 'activation_code', 'trust_profile' ], expect: { '': {} } });
var enable = rpc.declare({ object: 'u60.euicc', method: 'enable', params: [ 'iccid' ], expect: { '': {} } });

function t(en, zh) {
	var lang = (L.env && L.env.lang) || document.documentElement.lang;
	return /^zh(?:[_-]|$)/i.test(lang || '') ? zh : en;
}

function errorText(key) {
	return {
		backend_missing: t('The local profile assistant is unavailable.', '本機 Profile 管理程式尚未就緒。'),
		card_unavailable: t('Could not read the eUICC in the external slot.', '無法讀取外部卡槽的 eUICC。'),
		busy: t('An eUICC operation is in progress.', '正在執行 eUICC 操作。'),
		imsi_inactive: t('IMSI is available while this profile is enabled.', '此 Profile 啟用後可讀取 IMSI。'),
		imsi_unavailable: t('Could not read the IMSI for this profile from the external slot.', '目前無法從外部卡槽讀取此 Profile 的 IMSI。'),
		invalid_input: t('Enter the full LPA activation code.', '請輸入完整的 LPA 啟用碼。'),
		invalid_trust: t('Select a listed certificate group.', '請選擇清單中的憑證組。'),
		trust_unavailable: t('The selected certificate group is unavailable.', '選擇的憑證組尚未安裝。'),
		server_connection: t('Could not connect to the provisioning server.', '無法連線至發行端的 SM‑DP+ 伺服器。'),
		server_rejected: t('The provisioning server rejected the request.', 'SM‑DP+ 伺服器拒絕這筆下載。'),
		card_install: t('The eUICC could not install this profile.', 'eUICC 無法安裝這個 Profile。'),
		timeout: t('The operation timed out.', '操作逾時。')
	}[key] || t('The operation failed.', '操作失敗。');
}

var LPA_CODE = /^LPA:1\$[A-Za-z0-9.-]{1,253}\$[A-Za-z0-9-]{1,120}(\$[A-Za-z0-9.-]{0,80}){0,2}$/;

function decodeActivationImage(file) {
	if (file.size === 0 || file.size > 8 * 1024 * 1024 ||
	    !/^image\/(png|jpeg|webp)$/.test(file.type))
		return Promise.reject(new Error('invalid_image'));

	return L.require('u60.jsqr').then(function(decoder) {
		return createImageBitmap(file).then(function(bitmap) {
			try {
				var canvas = document.createElement('canvas');
				var scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
				canvas.width = Math.max(1, Math.round(bitmap.width * scale));
				canvas.height = Math.max(1, Math.round(bitmap.height * scale));
				var context = canvas.getContext('2d', { willReadFrequently: true });
				context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
				var pixels = context.getImageData(0, 0, canvas.width, canvas.height);
				var qr = decoder.decode(pixels.data, pixels.width, pixels.height);
				var code = qr ? qr.data.trim() : '';
				if (!LPA_CODE.test(code)) throw new Error('not_lpa');
				return code;
			} finally {
				bitmap.close();
			}
		});
	});
}

function cardRow(label, value) {
	return E('tr', { 'class': 'tr' }, [
		E('th', { 'class': 'th', 'scope': 'row' }, [ label ]),
		E('td', { 'class': 'td' }, [ value || '—' ])
	]);
}

function keyList(keys) {
	if (!keys || !keys.length) return '';
	return E('ul', {}, keys.map(function(key) {
		return E('li', {}, [ key.name ? key.name + ' · ' : '', E('code', {}, [ key.id ]) ]);
	}));
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(profiles(), { ok: false }),
			L.resolveDefault(job(), { phase: 'idle' }),
			L.resolveDefault(cardInfo(false), { ok: false })
		]);
	},

	setBusy: function(busy) {
		this.busy = busy;
		this.actions.querySelectorAll('button, input, select').forEach(function(el) {
			el.disabled = busy;
		});
		this.list.querySelectorAll('button').forEach(function(el) {
			el.disabled = busy;
		});
	},

	renderCard: function(result) {
		var self = this;
		var heading = E('h3', {}, [ t('Card information', '卡片資訊') ]);
		if (!result.ok) {
			dom.content(this.card, [ heading, E('p', {}, [ errorText(result.error) ]) ]);
			return;
		}
		var masked = '•••• ' + result.eid_tail;
		var eid = E('code', { 'id': 'u60-euicc-eid' }, [ masked ]);
		var feedback = E('span', { 'aria-live': 'polite' });
		var reveal = E('button', { 'type': 'button', 'class': 'cbi-button', 'click': function() {
			if (eid.textContent !== masked) {
				eid.textContent = masked;
				reveal.textContent = t('Show EID', '顯示 EID');
				return;
			}
			if (self.busy) return;
			reveal.disabled = true;
			feedback.textContent = '';
			return cardInfo(true).then(function(full) {
				if (!full.ok || !/^[0-9]{32}$/.test(full.eid)) {
					feedback.textContent = errorText(full.error);
					return;
				}
				eid.textContent = full.eid;
				reveal.textContent = t('Hide EID', '隱藏 EID');
			}).catch(function() {
				feedback.textContent = errorText();
			}).finally(function() { reveal.disabled = false; });
		} }, [ t('Show EID', '顯示 EID') ]);
		var detailRows = [
			cardRow(t('Manufacturer (EID directory)', '製造商（依 EID 目錄）'),
				result.manufacturer || t('Unknown manufacturer', '未知製造商')),
			cardRow('EID', E('span', {}, [ eid, ' ', reveal, ' ', feedback ])),
			cardRow(t('EID prefix', 'EID 前綴'), result.issuer_prefix),
			cardRow(t('Firmware version', '韌體版本'), result.firmware),
			cardRow(t('RSP version', 'RSP 版本'), result.rsp_version),
			cardRow(t('Profile version', 'Profile 版本'), result.profile_version),
			cardRow(t('Card verification CI keys', '卡片驗證用 CI 金鑰'), keyList(result.ci_verification)),
			cardRow(t('Card signing CI keys', '卡片簽章用 CI 金鑰'), keyList(result.ci_signing))
		];
		if (result.platform) detailRows.push(cardRow(t('Certified platform', '認證平台'), result.platform));
		if (result.sas_accreditation) detailRows.push(cardRow(t('SAS accreditation', 'SAS 認證編號'), result.sas_accreditation));
		if (result.default_smdp) detailRows.push(cardRow(t('Default SM-DP+', '預設 SM-DP+'), result.default_smdp));
		if (result.root_smds) detailRows.push(cardRow(t('Root SM-DS', '根 SM-DS'), result.root_smds));
		dom.content(this.card, [ heading, E('table', { 'class': 'table' }, E('tbody', {}, detailRows)) ]);
	},

	renderProfiles: function(result) {
		var self = this;
		if (!result.ok) {
			dom.content(this.list, E('p', {}, [ errorText(result.error) ]));
			return;
		}
		if (!(result.profiles || []).length) {
			dom.content(this.list, E('p', {}, [ t('No profiles installed.', '目前沒有已安裝的 Profile。') ]));
			return;
		}
		var rows = result.profiles.map(function(p) {
			var name = p.label || t('eSIM profile', 'eSIM Profile');
			var details = E('button', {
				'type': 'button', 'class': 'cbi-button', 'disabled': self.busy || null,
				'click': function() { return self.showProfileDetails(p, name); }
			}, [ t('Details', '詳細資料') ]);
			var button = self.writable && !p.enabled ? E('button', {
				'type': 'button', 'class': 'cbi-button cbi-button-action',
				'disabled': self.busy || null,
				'click': function() { self.confirmEnable(p, name); }
			}, [ t('Enable', '啟用') ]) : '';
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ name ]),
				E('td', { 'class': 'td' }, [ '•••• ' + p.id.slice(-4) ]),
				E('td', { 'class': 'td' }, [ p.enabled ? t('Enabled', '已啟用') : t('Disabled', '停用') ]),
				E('td', { 'class': 'td' }, [ details, ' ', button ])
			]);
		});
		dom.content(this.list, E('table', { 'class': 'table' }, [
			E('thead', {}, E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th', 'scope': 'col' }, [ 'Profile' ]),
				E('th', { 'class': 'th', 'scope': 'col' }, [ 'ICCID' ]),
				E('th', { 'class': 'th', 'scope': 'col' }, [ t('Status', '狀態') ]),
				E('th', { 'class': 'th', 'scope': 'col' }, [ t('Action', '操作') ])
			])),
			E('tbody', {}, rows)
		]));
	},

	showProfileDetails: function(profile, title) {
		var imsi = E('span', { 'aria-live': 'polite' }, [
			profile.enabled ? t('Reading…', '讀取中…') : errorText('imsi_inactive')
		]);
		var profileClass = {
			operational: t('Operational', '營運用'),
			provisioning: t('Provisioning', '佈建用'),
			test: t('Test', '測試用')
		}[profile.profile_class];
		var rows = [
			cardRow(t('Profile name', 'Profile 名稱'), profile.name),
			cardRow(t('Provider', '電信業者'), profile.provider),
			cardRow(t('Status', '狀態'), profile.enabled ? t('Enabled', '已啟用') : t('Disabled', '停用')),
			cardRow(t('Profile class', 'Profile 類型'), profileClass),
			cardRow('ICCID', E('code', {}, [ profile.id ])),
			cardRow('IMSI', imsi)
		];
		if (profile.nickname) rows.push(cardRow(t('Nickname', '暱稱'), profile.nickname));
		if (profile.aid) rows.push(cardRow('ISD-P AID', E('code', {}, [ profile.aid ])));
		ui.showModal(title, [
			E('table', { 'class': 'table' }, E('tbody', {}, rows)),
			E('div', { 'class': 'right' }, [
				E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ t('Close', '關閉') ])
			])
		]);
		if (profile.enabled) {
			return profileImsi(profile.id).then(function(result) {
				if (result.ok && /^[0-9]{6,15}$/.test(result.imsi))
					dom.content(imsi, E('code', {}, [ result.imsi ]));
				else
					imsi.textContent = errorText(result.error || 'imsi_unavailable');
			}).catch(function() { imsi.textContent = errorText('imsi_unavailable'); });
		}
	},

	refresh: function() {
		var self = this;
		return Promise.all([ L.resolveDefault(profiles(), { ok: false }), L.resolveDefault(cardInfo(false), { ok: false }) ])
			.then(function(results) {
				self.renderProfiles(results[0]);
				self.renderCard(results[1]);
			});
	},

	showJob: function(state) {
		var busy = state.phase === 'queued' || state.phase === 'running';
		this.setBusy(busy);
		if (busy)
			this.status.textContent = state.action === 'download' ?
				t('Downloading and installing…', '正在下載及安裝…') :
				t('Enabling profile…', '正在啟用 Profile…');
		else if (state.phase === 'done')
			this.status.textContent = state.action === 'download' ?
				t('Profile installed.', 'Profile 已安裝。') : t('Profile enabled.', 'Profile 已啟用。');
		else if (state.phase === 'error')
			this.status.textContent = errorText(state.error);
	},

	start: function(call, value, accepted) {
		var self = this;
		if (this.busy || !this.writable) return;
		this.setBusy(true);
		this.status.textContent = t('Submitting…', '正在送出…');
		return call(value).then(function(result) {
			if (!result.ok) {
				self.setBusy(false);
				self.status.textContent = errorText(result.error);
				return;
			}
			if (accepted) accepted();
			return job().then(function(state) {
				self.showJob(state);
				if (!self.busy) return self.refresh();
			});
		}).catch(function() {
			self.setBusy(false);
			self.status.textContent = errorText();
		});
	},

	confirmEnable: function(profile, name) {
		var self = this;
		ui.showModal(t('Enable eSIM profile', '啟用 eSIM Profile'), [
			E('p', {}, [ name + ' · •••• ' + profile.id.slice(-4) ]),
			E('p', {}, [ t('Mobile data may briefly disconnect while switching.', '切換期間行動數據可能暫時中斷。') ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ t('Cancel', '取消') ]),
				' ',
				E('button', { 'type': 'button', 'class': 'btn cbi-button-action', 'click': function() {
					ui.hideModal();
					return self.start(enable, profile.id);
				} }, [ t('Enable', '啟用') ])
			])
		]);
	},

	render: function(data) {
		var self = this;
		this.writable = L.hasViewPermission();
		this.card = E('div', { 'class': 'cbi-section' });
		this.list = E('div');
		this.actions = E('div', { 'class': 'cbi-section' });
		this.status = E('p', { 'aria-live': 'polite' });
		if (this.writable) {
			var activation = E('input', {
				'type': 'password', 'id': 'u60-euicc-activation', 'class': 'cbi-input-password',
				'maxlength': 512, 'autocomplete': 'off', 'spellcheck': 'false'
			});
			var showCode = E('button', { 'type': 'button', 'class': 'cbi-button', 'click': function() {
				var reveal = activation.type === 'password';
				activation.type = reveal ? 'text' : 'password';
				showCode.textContent = reveal ? t('Hide activation code', '隱藏啟用碼') :
					t('Show activation code', '顯示啟用碼');
			} }, [ t('Show activation code', '顯示啟用碼') ]);
			var trust = E('select', { 'id': 'u60-euicc-trust', 'class': 'cbi-input-select' }, [
				E('option', { 'value': 'gsma' }, [ t('GSMA and system CAs (default)', 'GSMA 通用 CI ＋ 系統 CA（預設）') ]),
				E('option', { 'value': 'china' }, [ t('China eSIM CIs', '中國 eSIM CI') ]),
				E('option', { 'value': 'entrust' }, [ t('Entrust eSIM CI', 'Entrust eSIM CI') ]),
				E('option', { 'value': 'system' }, [ t('System public CAs', '系統公用 CA') ])
			]);
			var importStatus = E('span', { 'aria-live': 'polite' });
			var importCount = 0;
			var qrInput = E('input', {
				'type': 'file', 'id': 'u60-euicc-qr', 'accept': 'image/png,image/jpeg,image/webp'
			});
			qrInput.addEventListener('change', function() {
				var file = qrInput.files[0];
				qrInput.value = '';
				if (!file || self.busy) return;
				var request = ++importCount;
				var original = activation.value;
				importStatus.textContent = t('Reading QR image…', '正在解析 QR 圖片…');
				return decodeActivationImage(file).then(function(code) {
					if (request !== importCount || self.busy || activation.value !== original) return;
					activation.value = code;
					importStatus.textContent = t('LPA code filled in. Review it before downloading.', '已填入 LPA 啟用碼，可確認後下載。');
				}).catch(function(error) {
					if (request !== importCount || self.busy) return;
					importStatus.textContent = error.message === 'invalid_image' ?
						t('Choose a PNG, JPEG or WebP image up to 8 MiB.', '請選擇 8 MiB 以內的 PNG、JPEG 或 WebP 圖片。') :
						t('Could not read an eSIM activation QR code.', '無法讀取 eSIM 啟用 QR Code。');
				});
			});
			var submit = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply', 'click': function() {
				if (!activation.value.trim()) {
					self.status.textContent = errorText('invalid_input');
					activation.focus();
					return;
				}
				return self.start(function(code) { return download(code, trust.value); },
					activation.value.trim(), function() {
						activation.value = '';
						activation.type = 'password';
						showCode.textContent = t('Show activation code', '顯示啟用碼');
						importStatus.textContent = '';
					});
			} }, [ t('Download and install', '下載並安裝') ]);
			dom.content(this.actions, [
				E('label', { 'for': 'u60-euicc-activation' }, [ t('LPA activation code', 'LPA 啟用碼') ]),
				' ', activation, ' ', showCode, ' ',
				E('label', { 'for': 'u60-euicc-trust' }, [ t('Server certificate group', '伺服器憑證組') ]),
				' ', trust, ' ', submit,
				E('div', {}, [
					E('label', { 'for': 'u60-euicc-qr' }, [ t('Import QR image', '匯入 QR 圖片') ]),
					' ', qrInput, ' ', importStatus
				])
			]);
		}
		this.renderCard(data[2]);
		this.renderProfiles(data[0]);
		this.showJob(data[1]);
		var current = JSON.stringify(data[1]);
		poll.add(function() {
			return L.resolveDefault(job(), null).then(function(state) {
				if (!state || JSON.stringify(state) === current) return;
				current = JSON.stringify(state);
				self.showJob(state);
				if (state.phase === 'done' || state.phase === 'error')
					return self.refresh();
			});
		}, 3);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ t('eUICC management', 'eUICC 管理') ]),
			this.card,
			E('div', { 'class': 'cbi-section' }, this.list),
			this.actions,
			this.status
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
