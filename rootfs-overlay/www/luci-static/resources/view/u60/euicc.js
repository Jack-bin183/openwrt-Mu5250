'use strict';
'require view';
'require rpc';
'require ui';
'require poll';
'require dom';

var profiles = rpc.declare({ object: 'u60.euicc', method: 'profiles', expect: { '': {} } });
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
		invalid_input: t('Enter the full LPA activation code.', '請輸入完整的 LPA 啟用碼。'),
		invalid_trust: t('Select a listed certificate group.', '請選擇清單中的憑證組。'),
		trust_unavailable: t('The selected certificate group is unavailable.', '選擇的憑證組尚未安裝。'),
		server_connection: t('Could not connect to the provisioning server.', '無法連線至發行端的 SM‑DP+ 伺服器。'),
		server_rejected: t('The provisioning server rejected the request.', 'SM‑DP+ 伺服器拒絕這筆下載。'),
		card_install: t('The eUICC could not install this profile.', 'eUICC 無法安裝這個 Profile。'),
		timeout: t('The operation timed out.', '操作逾時。')
	}[key] || t('The operation failed.', '操作失敗。');
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(profiles(), { ok: false }),
			L.resolveDefault(job(), { phase: 'idle' })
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
			var button = self.writable && !p.enabled ? E('button', {
				'type': 'button', 'class': 'cbi-button cbi-button-action',
				'disabled': self.busy || null,
				'click': function() { self.confirmEnable(p, name); }
			}, [ t('Enable', '啟用') ]) : '';
			return E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td' }, [ name ]),
				E('td', { 'class': 'td' }, [ '•••• ' + p.id.slice(-4) ]),
				E('td', { 'class': 'td' }, [ p.enabled ? t('Enabled', '已啟用') : t('Disabled', '停用') ]),
				E('td', { 'class': 'td' }, [ button ])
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

	refresh: function() {
		var self = this;
		return L.resolveDefault(profiles(), { ok: false }).then(function(result) {
			self.renderProfiles(result);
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
		this.list = E('div');
		this.actions = E('div', { 'class': 'cbi-section' });
		this.status = E('p', { 'aria-live': 'polite' });
		if (this.writable) {
			var activation = E('input', {
				'type': 'password', 'id': 'u60-euicc-activation', 'class': 'cbi-input-password',
				'maxlength': 512, 'autocomplete': 'off', 'spellcheck': 'false'
			});
			var trust = E('select', { 'id': 'u60-euicc-trust', 'class': 'cbi-input-select' }, [
				E('option', { 'value': 'gsma' }, [ t('GSMA and system CAs (default)', 'GSMA 通用 CI ＋ 系統 CA（預設）') ]),
				E('option', { 'value': 'china' }, [ t('China eSIM CIs', '中國 eSIM CI') ]),
				E('option', { 'value': 'entrust' }, [ t('Entrust eSIM CI', 'Entrust eSIM CI') ]),
				E('option', { 'value': 'system' }, [ t('System public CAs', '系統公用 CA') ])
			]);
			var submit = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-apply', 'click': function() {
				if (!activation.value.trim()) {
					self.status.textContent = errorText('invalid_input');
					activation.focus();
					return;
				}
				return self.start(function(code) { return download(code, trust.value); },
					activation.value.trim(), function() { activation.value = ''; });
			} }, [ t('Download and install', '下載並安裝') ]);
			dom.content(this.actions, [
				E('label', { 'for': 'u60-euicc-activation' }, [ t('LPA activation code', 'LPA 啟用碼') ]),
				' ', activation, ' ',
				E('label', { 'for': 'u60-euicc-trust' }, [ t('Server certificate group', '伺服器憑證組') ]),
				' ', trust, ' ', submit
			]);
		}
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
			E('div', { 'class': 'cbi-section' }, this.list),
			this.actions,
			this.status
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
