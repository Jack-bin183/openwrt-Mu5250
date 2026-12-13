'use strict';
'require view';
'require dom';
'require fs';
'require poll';
'require ui';

var CONTACTS_STORAGE_KEY = 'u60_voice_contacts_v1';

var DEFAULT_CONTACTS = [
	{ id: 'c_10086', name: '中国移动客服', number: '10086', note: '话费流量与业务查询' },
	{ id: 'c_10010', name: '中国联通客服', number: '10010', note: '联通综合人工与自助服务' },
	{ id: 'c_10000', name: '中国电信客服', number: '10000', note: '电信综合人工与自助服务' }
];

var KEYPAD_ITEMS = [
	{ d: '1', sub: '' },
	{ d: '2', sub: 'ABC' },
	{ d: '3', sub: 'DEF' },
	{ d: '4', sub: 'GHI' },
	{ d: '5', sub: 'JKL' },
	{ d: '6', sub: 'MNO' },
	{ d: '7', sub: 'PQRS' },
	{ d: '8', sub: 'TUV' },
	{ d: '9', sub: 'WXYZ' },
	{ d: '*', sub: '' },
	{ d: '0', sub: '+' },
	{ d: '#', sub: '' }
];

var DTMF_FREQS = {
	'1': [ 697, 1209 ], '2': [ 697, 1336 ], '3': [ 697, 1477 ],
	'4': [ 770, 1209 ], '5': [ 770, 1336 ], '6': [ 770, 1477 ],
	'7': [ 852, 1209 ], '8': [ 852, 1336 ], '9': [ 852, 1477 ],
	'*': [ 941, 1209 ], '0': [ 941, 1336 ], '#': [ 941, 1477 ]
};

var gVoiceAudio = {
	ws: null,
	pingTimer: null,
	ctx: null,
	dlMode: '',       // 'webaudio' | 'webaudio-msd' | 'mstg'
	dlDestNode: null,
	dlAudioEl: null,
	dlWriter: null,
	dlGen: null,
	dlPtsUs: 0,
	micStream: null,
	micReady: false,
	spkReady: false,
	trackReader: null,
	mediaRecorder: null,
	ulCtx: null,
	workletNode: null,
	workletUrl: null,
	procNode: null,
	srcNode: null,
	sinkNode: null,
	cleanFrame: null,
	active: false,
	manualHold: false,
	sawInCall: false,
	spkMuted: false,
	localMicMuted: false,
	ulLevel: 0,
	dlLevel: 0,
	meterTimer: null,
	onUiSync: null,
	startedAt: 0,
	nextPlayTime: 0,
	ulBuf: new Int16Array(160),
	ulPos: 0,
	posFrac: 0
};

var WORKLET_CODE = [
	'class U60Pcm8kProcessor extends AudioWorkletProcessor {',
	'  constructor() {',
	'    super();',
	'    this.buf = new Int16Array(160);',
	'    this.pos = 0;',
	'    this.frac = 0;',
	'  }',
	'  process(inputs) {',
	'    const inp = inputs && inputs[0] && inputs[0][0];',
	'    if (!inp || !inp.length) return true;',
	'    const ratio = (sampleRate || 48000) / 8000.0;',
	'    let p = this.frac;',
	'    while (p < inp.length) {',
	'      const i0 = Math.floor(p);',
	'      const i1 = Math.min(inp.length, Math.max(i0 + 1, Math.floor(p + ratio)));',
	'      let sum = 0;',
	'      for (let k = i0; k < i1; k++) sum += inp[k];',
	'      const s = Math.max(-1, Math.min(1, sum / (i1 - i0)));',
	'      this.buf[this.pos++] = s < 0 ? (s * 32768) : (s * 32767);',
	'      if (this.pos >= 160) {',
	'        const out = new Int16Array(this.buf);',
	'        this.port.postMessage(out.buffer, [out.buffer]);',
	'        this.pos = 0;',
	'      }',
	'      p += ratio;',
	'    }',
	'    this.frac = p - inp.length;',
	'    return true;',
	'  }',
	'}',
	'registerProcessor("u60-pcm8k", U60Pcm8kProcessor);'
].join('\n');

var VOICE_CSS = [
	'html { scrollbar-gutter: stable; }',
	'#maincontent > .container { max-width: none !important; }',
	'#view { width: 100% !important; max-width: none !important; }',
	'@media (min-width: 901px) {',
	'  .main-right > #maincontent { flex: 1 1 0 !important; min-height: 0 !important; display: flex !important; flex-direction: column !important; }',
	'  .main-right > #maincontent > .container { flex: 1 1 0 !important; min-height: 0 !important; max-width: none !important; display: flex !important; flex-direction: column !important; }',
	'  #view { flex: 1 1 0 !important; min-height: 600px; display: flex !important; flex-direction: column !important; }',
	'}',
	'#u60-voice-app {',
	'  --uv-bg: #f6f8fb;',
	'  --uv-card: #ffffff;',
	'  --uv-card-sub: #f8fafc;',
	'  --uv-border: rgba(15, 23, 42, 0.08);',
	'  --uv-border-strong: rgba(15, 23, 42, 0.14);',
	'  --uv-text: #0f172a;',
	'  --uv-muted: #64748b;',
	'  --uv-subtle: #94a3b8;',
	'  --uv-key-bg: #f3f4f6;',
	'  --uv-key-hover: #e5e7eb;',
	'  --uv-tint-bg: #eaf5fb;',
	'  --uv-tint-border: #d5eaf6;',
	'  --uv-meter-track: #cfe3ef;',
	'  --uv-primary: #0284c7;',
	'  --uv-primary-hover: #0369a1;',
	'  --uv-primary-soft: #7cc0df;',
	'  --uv-green: #10b981;',
	'  --uv-red: #ef4444;',
	'  --uv-amber: #f59e0b;',
	'  --uv-violet: #8b5cf6;',
	'  --uv-shadow: 0 1px 3px rgba(15, 23, 42, 0.04), 0 8px 24px rgba(15, 23, 42, 0.03);',
	'  color: var(--uv-text);',
	'  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;',
	'  width: 100%;',
	'  max-width: none;',
	'  min-width: 0;',
	'  margin: 0;',
	'  align-self: stretch;',
	'  flex: 1 1 0;',
	'  min-height: 0;',
	'  display: flex;',
	'  flex-direction: column;',
	'}',
	'#u60-voice-app.uv-dark {',
	'  --uv-bg: #0f172a;',
	'  --uv-card: #1e293b;',
	'  --uv-card-sub: rgba(15, 23, 42, 0.45);',
	'  --uv-border: rgba(148, 163, 184, 0.16);',
	'  --uv-border-strong: rgba(148, 163, 184, 0.28);',
	'  --uv-text: #f1f5f9;',
	'  --uv-muted: #94a3b8;',
	'  --uv-subtle: #64748b;',
	'  --uv-key-bg: rgba(255, 255, 255, 0.06);',
	'  --uv-key-hover: rgba(255, 255, 255, 0.12);',
	'  --uv-tint-bg: rgba(14, 165, 233, 0.11);',
	'  --uv-tint-border: rgba(56, 189, 248, 0.22);',
	'  --uv-meter-track: rgba(148, 163, 184, 0.24);',
	'  --uv-primary: #0ea5e9;',
	'  --uv-primary-hover: #38bdf8;',
	'  --uv-primary-soft: rgba(14, 165, 233, 0.48);',
	'  --uv-shadow: 0 4px 20px rgba(0, 0, 0, 0.25);',
	'}',
	'#u60-voice-app * { box-sizing: border-box; }',
	'.uv-tabs {',
	'  width: 100%;',
	'  height: 50px;',
	'  flex: 0 0 50px;',
	'  display: flex;',
	'  align-items: stretch;',
	'  gap: 6px;',
	'  border: 1px solid var(--uv-border);',
	'  background: var(--uv-card);',
	'  padding: 0 18px;',
	'  border-radius: 16px 16px 0 0;',
	'  overflow-x: auto;',
	'  scrollbar-width: none;',
	'}',
	'.uv-tabs::-webkit-scrollbar { display: none; }',
	'#u60-voice-app .uv-tab-btn {',
	'  appearance: none;',
	'  height: 100% !important;',
	'  min-height: 0 !important;',
	'  background: transparent !important;',
	'  border: none !important;',
	'  border-bottom: 2.5px solid transparent !important;',
	'  border-radius: 0 !important;',
	'  box-shadow: none !important;',
	'  color: var(--uv-muted);',
	'  font-size: 14px;',
	'  font-weight: 600;',
	'  line-height: 1.2 !important;',
	'  padding: 0 18px !important;',
	'  cursor: pointer;',
	'  display: inline-flex;',
	'  align-items: center;',
	'  gap: 7px;',
	'  white-space: nowrap;',
	'  transition: color 0.15s ease, border-color 0.15s ease;',
	'}',
	'#u60-voice-app .uv-tab-btn:hover { color: var(--uv-text); background: transparent !important; }',
	'#u60-voice-app .uv-tab-btn.is-active {',
	'  color: var(--uv-text) !important;',
	'  border-bottom-color: var(--uv-text) !important;',
	'}',
	'.uv-tab-badge {',
	'  display: inline-flex;',
	'  align-items: center;',
	'  justify-content: center;',
	'  min-width: 18px;',
	'  height: 18px;',
	'  padding: 0 6px;',
	'  border-radius: 999px;',
	'  font-size: 11px;',
	'  font-weight: 700;',
	'  color: #fff;',
	'  background: var(--uv-red);',
	'  line-height: 1;',
	'}',
	'.uv-body {',
	'  width: 100%;',
	'  flex: 1 1 0;',
	'  min-height: 0;',
	'  display: flex;',
	'  flex-direction: column;',
	'  background: var(--uv-bg);',
	'  border: 1px solid var(--uv-border);',
	'  border-top: none;',
	'  border-radius: 0 0 16px 16px;',
	'  padding: 22px 26px 26px;',
	'}',
	'@media (min-width: 901px) {',
	'  .uv-body {',
	'    overflow-y: auto;',
	'    scrollbar-gutter: stable;',
	'  }',
	'}',
	'@media (max-width: 900px) {',
	'  #u60-voice-app, .uv-body { flex: none; min-height: auto; }',
	'}',
	'@media (max-width: 760px) {',
	'  .uv-body { padding: 16px 14px 22px; min-height: calc(100vh - 140px); }',
	'}',
	'.uv-pane {',
	'  width: 100%;',
	'  flex: 1 1 auto;',
	'  display: flex;',
	'  flex-direction: column;',
	'}',
	'.uv-page-head {',
	'  display: flex;',
	'  justify-content: space-between;',
	'  align-items: flex-start;',
	'  flex-wrap: wrap;',
	'  gap: 12px;',
	'  min-height: 50px;',
	'  margin-bottom: 18px;',
	'  flex-shrink: 0;',
	'}',
	'#u60-voice-app h2, #u60-voice-app h3, #u60-voice-app .uv-page-title {',
	'  margin: 0 0 5px 0;',
	'  padding: 0 !important;',
	'  background: transparent !important;',
	'  border: none !important;',
	'  border-radius: 0 !important;',
	'  box-shadow: none !important;',
	'  font-size: 21px;',
	'  font-weight: 700;',
	'  line-height: 1.3;',
	'  color: var(--uv-text);',
	'  letter-spacing: -0.01em;',
	'}',
	'.uv-page-sub {',
	'  margin: 0;',
	'  font-size: 13px;',
	'  color: var(--uv-muted);',
	'}',
	'.uv-pill {',
	'  display: inline-flex;',
	'  align-items: center;',
	'  gap: 6px;',
	'  padding: 4px 11px;',
	'  border-radius: 999px;',
	'  font-size: 12px;',
	'  font-weight: 600;',
	'  background: var(--uv-card);',
	'  border: 1px solid var(--uv-border);',
	'  color: var(--uv-muted);',
	'}',
	'.uv-dot {',
	'  width: 7px;',
	'  height: 7px;',
	'  border-radius: 50%;',
	'  background: currentColor;',
	'  display: inline-block;',
	'}',
	'.uv-phone-grid {',
	'  flex: 1 1 auto;',
	'  display: grid;',
	'  grid-template-columns: minmax(320px, 1.08fr) minmax(300px, 0.92fr);',
	'  gap: 20px;',
	'  align-items: stretch;',
	'}',
	'@media (max-width: 900px) {',
	'  .uv-phone-grid { grid-template-columns: 1fr; align-items: start; }',
	'}',
	'.uv-card {',
	'  background: var(--uv-card);',
	'  border: 1px solid var(--uv-border);',
	'  border-radius: 18px;',
	'  padding: 24px;',
	'  box-shadow: var(--uv-shadow);',
	'}',
	'.uv-dial-card, .uv-audio-card {',
	'  display: flex;',
	'  flex-direction: column;',
	'}',
	'.uv-dial-main {',
	'  width: 100%;',
	'  margin: auto 0;',
	'}',
	'.uv-dial-status {',
	'  display: flex;',
	'  align-items: center;',
	'  justify-content: center;',
	'  gap: 14px;',
	'  margin-bottom: 18px;',
	'}',
	'.uv-status-circle {',
	'  width: 46px;',
	'  height: 46px;',
	'  border-radius: 50%;',
	'  background: var(--uv-key-bg);',
	'  color: var(--uv-muted);',
	'  display: flex;',
	'  align-items: center;',
	'  justify-content: center;',
	'  flex-shrink: 0;',
	'  transition: all 0.2s ease;',
	'}',
	'.uv-status-circle.is-ringing { background: rgba(245, 158, 11, 0.16); color: #d97706; animation: uvPulse 1.4s infinite; }',
	'.uv-status-circle.is-active { background: rgba(16, 185, 129, 0.15); color: #059669; }',
	'.uv-status-circle.is-vm { background: rgba(139, 92, 246, 0.16); color: #7c3aed; }',
	'@keyframes uvPulse {',
	'  0%, 100% { transform: scale(1); box-shadow: 0 0 0 0 rgba(245, 158, 11, 0.3); }',
	'  50% { transform: scale(1.04); box-shadow: 0 0 0 8px rgba(245, 158, 11, 0); }',
	'}',
	'.uv-num-wrap {',
	'  border-bottom: 1px solid var(--uv-border);',
	'  padding-bottom: 10px;',
	'  margin-bottom: 18px;',
	'}',
	'.uv-num-label-row {',
	'  display: flex;',
	'  justify-content: space-between;',
	'  align-items: center;',
	'  font-size: 12px;',
	'  color: var(--uv-muted);',
	'  margin-bottom: 6px;',
	'}',
	'.uv-num-row {',
	'  display: flex;',
	'  align-items: center;',
	'  gap: 6px;',
	'}',
	'.uv-num-input {',
	'  flex: 1;',
	'  width: 100%;',
	'  border: none !important;',
	'  outline: none !important;',
	'  box-shadow: none !important;',
	'  background: transparent !important;',
	'  text-align: center;',
	'  font-size: 27px;',
	'  font-weight: 600;',
	'  letter-spacing: 0.03em;',
	'  color: var(--uv-text) !important;',
	'  padding: 4px 8px;',
	'  height: 44px;',
	'}',
	'.uv-num-input::placeholder { color: var(--uv-subtle); font-weight: 500; }',
	'#u60-voice-app .uv-text-btn {',
	'  appearance: none;',
	'  height: auto !important;',
	'  min-height: 0 !important;',
	'  line-height: 1.35 !important;',
	'  border: none !important;',
	'  background: transparent !important;',
	'  color: var(--uv-subtle);',
	'  font-size: 12.5px;',
	'  padding: 4px 8px !important;',
	'  border-radius: 6px !important;',
	'  cursor: pointer;',
	'  white-space: nowrap;',
	'}',
	'#u60-voice-app .uv-text-btn:hover { color: var(--uv-text); background: var(--uv-key-bg) !important; }',
	'.uv-keypad {',
	'  display: grid;',
	'  grid-template-columns: repeat(3, 1fr);',
	'  gap: 12px;',
	'  max-width: 400px;',
	'  margin: 0 auto 16px;',
	'}',
	'#u60-voice-app .uv-key {',
	'  appearance: none;',
	'  border: none !important;',
	'  background: var(--uv-key-bg) !important;',
	'  color: var(--uv-text) !important;',
	'  border-radius: 14px !important;',
	'  height: 60px !important;',
	'  padding: 0 !important;',
	'  display: flex;',
	'  flex-direction: column;',
	'  align-items: center;',
	'  justify-content: center;',
	'  cursor: pointer;',
	'  user-select: none;',
	'  transition: background 0.12s ease, transform 0.08s ease;',
	'}',
	'#u60-voice-app .uv-key:hover { background: var(--uv-key-hover) !important; }',
	'#u60-voice-app .uv-key:active { transform: scale(0.96); }',
	'.uv-key-d { font-size: 23px; font-weight: 500; line-height: 1.1; }',
	'.uv-key-sub { font-size: 9.5px; font-weight: 600; letter-spacing: 0.12em; color: var(--uv-muted); margin-top: 2px; min-height: 11px; }',
	'#u60-voice-app .uv-dial-pill {',
	'  width: 100%;',
	'  max-width: 400px;',
	'  margin: 0 auto;',
	'  height: 48px !important;',
	'  border-radius: 999px !important;',
	'  border: none !important;',
	'  background: var(--uv-primary) !important;',
	'  color: #fff !important;',
	'  font-size: 15px;',
	'  font-weight: 600;',
	'  display: flex;',
	'  align-items: center;',
	'  justify-content: center;',
	'  gap: 8px;',
	'  cursor: pointer;',
	'  transition: background 0.16s ease, opacity 0.16s ease, transform 0.08s ease;',
	'}',
	'#u60-voice-app .uv-dial-pill:hover { background: var(--uv-primary-hover) !important; }',
	'#u60-voice-app .uv-dial-pill:active { transform: scale(0.985); }',
	'#u60-voice-app .uv-dial-pill.is-soft { background: var(--uv-primary-soft) !important; }',
	'#u60-voice-app .uv-dial-pill.is-soft:hover { background: var(--uv-primary) !important; }',
	'#u60-voice-app .uv-dial-pill.is-hangup { background: var(--uv-red) !important; }',
	'#u60-voice-app .uv-dial-pill.is-hangup:hover { background: #dc2626 !important; }',
	'.uv-sub-actions {',
	'  display: grid;',
	'  grid-template-columns: 1fr 1fr;',
	'  gap: 10px;',
	'  margin-top: auto;',
	'  padding-top: 18px;',
	'}',
	'#u60-voice-app .uv-btn {',
	'  appearance: none;',
	'  height: 38px;',
	'  min-height: 0 !important;',
	'  line-height: 1.2 !important;',
	'  padding: 0 14px;',
	'  border-radius: 10px !important;',
	'  border: 1px solid var(--uv-border-strong) !important;',
	'  background: var(--uv-card) !important;',
	'  color: var(--uv-text) !important;',
	'  font-size: 13px;',
	'  font-weight: 500;',
	'  display: inline-flex;',
	'  align-items: center;',
	'  justify-content: center;',
	'  gap: 6px;',
	'  cursor: pointer;',
	'  text-decoration: none !important;',
	'  transition: background 0.14s ease, border-color 0.14s ease;',
	'}',
	'#u60-voice-app .uv-btn:hover { background: var(--uv-key-bg) !important; }',
	'#u60-voice-app .uv-btn:disabled { opacity: 0.48; cursor: not-allowed; }',
	'#u60-voice-app .uv-btn.uv-btn-primary { background: var(--uv-primary) !important; border-color: var(--uv-primary) !important; color: #fff !important; font-weight: 600; }',
	'#u60-voice-app .uv-btn.uv-btn-primary:hover { background: var(--uv-primary-hover) !important; border-color: var(--uv-primary-hover) !important; }',
	'#u60-voice-app .uv-btn.uv-btn-success { background: var(--uv-green) !important; border-color: var(--uv-green) !important; color: #fff !important; font-weight: 600; }',
	'#u60-voice-app .uv-btn.uv-btn-danger { background: rgba(239, 68, 68, 0.1) !important; border-color: rgba(239, 68, 68, 0.3) !important; color: var(--uv-red) !important; font-weight: 600; }',
	'#u60-voice-app .uv-btn.uv-btn-danger:hover { background: var(--uv-red) !important; color: #fff !important; }',
	'.uv-slot-box {',
	'  border: 1px solid var(--uv-border-strong);',
	'  background: var(--uv-card-sub);',
	'  border-radius: 10px;',
	'  padding: 10px 13px;',
	'  font-size: 13.5px;',
	'  font-weight: 500;',
	'  color: var(--uv-text);',
	'  display: flex;',
	'  justify-content: space-between;',
	'  align-items: center;',
	'  gap: 8px;',
	'}',
	'.uv-track-card {',
	'  background: var(--uv-tint-bg);',
	'  border: 1px solid var(--uv-tint-border);',
	'  border-radius: 12px;',
	'  padding: 13px 15px;',
	'  margin-top: 12px;',
	'}',
	'.uv-track-top {',
	'  display: flex;',
	'  justify-content: space-between;',
	'  align-items: center;',
	'  font-size: 13px;',
	'  margin-bottom: 10px;',
	'}',
	'.uv-track-row {',
	'  display: flex;',
	'  align-items: center;',
	'  gap: 12px;',
	'}',
	'.uv-meter {',
	'  flex: 1;',
	'  height: 8px;',
	'  border-radius: 999px;',
	'  background: var(--uv-meter-track);',
	'  overflow: hidden;',
	'}',
	'.uv-meter-fill {',
	'  height: 100%;',
	'  width: 0%;',
	'  border-radius: 999px;',
	'  background: linear-gradient(90deg, #0ea5e9, #10b981);',
	'  transition: width 0.08s linear;',
	'}',
	'.uv-details {',
	'  border-top: 1px solid var(--uv-border);',
	'  padding: 12px 0 4px;',
	'  margin-top: 12px;',
	'}',
	'.uv-details summary {',
	'  cursor: pointer;',
	'  font-size: 13.5px;',
	'  font-weight: 600;',
	'  color: var(--uv-text);',
	'  user-select: none;',
	'  padding: 2px 0;',
	'}',
	'.uv-ring-banner {',
	'  border-radius: 14px;',
	'  padding: 14px 16px;',
	'  margin-bottom: 16px;',
	'  border: 1px solid rgba(245, 158, 11, 0.38);',
	'  background: rgba(245, 158, 11, 0.10);',
	'  display: flex;',
	'  flex-direction: column;',
	'  gap: 10px;',
	'}',
	'.uv-ring-banner.is-vm {',
	'  border-color: rgba(139, 92, 246, 0.38);',
	'  background: rgba(139, 92, 246, 0.10);',
	'}',
	'.uv-list-item {',
	'  background: var(--uv-card);',
	'  border: 1px solid var(--uv-border);',
	'  border-radius: 14px;',
	'  padding: 14px 16px;',
	'  display: flex;',
	'  justify-content: space-between;',
	'  align-items: center;',
	'  flex-wrap: wrap;',
	'  gap: 12px;',
	'}',
	'.uv-input, .uv-select {',
	'  width: 100% !important;',
	'  height: 38px !important;',
	'  padding: 0 12px !important;',
	'  border-radius: 10px !important;',
	'  border: 1px solid var(--uv-border-strong) !important;',
	'  background-color: var(--uv-card) !important;',
	'  color: var(--uv-text) !important;',
	'  font-size: 13.5px !important;',
	'}',
	'.uv-input { background-image: none !important; }',
	'.uv-select {',
	'  appearance: none !important;',
	'  -webkit-appearance: none !important;',
	'  padding: 0 30px 0 12px !important;',
	'  background-image: url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'14\' height=\'14\' viewBox=\'0 0 24 24\' fill=\'none\' stroke=\'%2394a3b8\' stroke-width=\'2.4\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpolyline points=\'6 9 12 15 18 9\'/%3E%3C/svg%3E") !important;',
	'  background-repeat: no-repeat !important;',
	'  background-position: right 10px center !important;',
	'  background-size: 14px 14px !important;',
	'}',
	'.uv-filter-bar {',
	'  display: flex;',
	'  gap: 8px;',
	'  flex-wrap: wrap;',
	'}',
	'#u60-voice-app .uv-chip {',
	'  appearance: none;',
	'  height: auto !important;',
	'  min-height: 0 !important;',
	'  line-height: 1.35 !important;',
	'  border: 1px solid var(--uv-border-strong) !important;',
	'  background: var(--uv-card) !important;',
	'  color: var(--uv-muted) !important;',
	'  border-radius: 999px !important;',
	'  padding: 5px 13px !important;',
	'  font-size: 12.5px;',
	'  font-weight: 600;',
	'  cursor: pointer;',
	'}',
	'#u60-voice-app .uv-chip.is-active {',
	'  background: var(--uv-text) !important;',
	'  border-color: var(--uv-text) !important;',
	'  color: var(--uv-card) !important;',
	'}'
].join('\n');

function makeSvg(paths, size) {
	var sz = size || 18;
	var tmp = document.createElement('span');
	tmp.style.display = 'inline-flex';
	tmp.style.alignItems = 'center';
	tmp.style.lineHeight = '0';
	tmp.innerHTML = '<svg width="' + sz + '" height="' + sz + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>';
	return tmp;
}

var ICONS = {
	phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
	phoneOff: '<path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/><line x1="23" y1="1" x2="1" y2="23"/>',
	mic: '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
	users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
	history: '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/><polyline points="12 7 12 12 15 15"/>',
	voicemail: '<circle cx="5.5" cy="11.5" r="4.5"/><circle cx="18.5" cy="11.5" r="4.5"/><line x1="5.5" y1="16" x2="18.5" y2="16"/>',
	backspace: '<path d="M21 4H8l-7 8 7 8h13a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/><line x1="18" y1="9" x2="12" y2="15"/><line x1="12" y1="9" x2="18" y2="15"/>'
};

function toastInfo(msg, kind) {
	try {
		var note = ui.addNotification(null, E('p', msg), kind || 'info');
		window.setTimeout(function() {
			if (note && note.parentNode) note.parentNode.removeChild(note);
		}, 2600);
		return note;
	} catch (e) {
		return null;
	}
}

function fmtDur(sec) {
	sec = Math.max(0, Math.floor(Number(sec || 0)));
	var m = Math.floor(sec / 60);
	var s = sec % 60;
	return (m < 10 ? '0' + m : '' + m) + ':' + (s < 10 ? '0' + s : '' + s);
}

function normalizePhone(num) {
	return String(num || '').replace(/[\s\-()]/g, '').replace(/^\+86/, '');
}

function loadContacts() {
	try {
		var raw = localStorage.getItem(CONTACTS_STORAGE_KEY);
		if (raw) {
			var arr = JSON.parse(raw);
			if (Array.isArray(arr)) return arr;
		}
	} catch (e) {}
	return DEFAULT_CONTACTS.slice();
}

function saveContacts(list) {
	try {
		localStorage.setItem(CONTACTS_STORAGE_KEY, JSON.stringify(list || []));
	} catch (e) {}
}

function lookupContactName(contacts, num) {
	var target = normalizePhone(num);
	if (!target) return '';
	for (var i = 0; i < (contacts || []).length; i++) {
		if (normalizePhone(contacts[i].number) === target)
			return contacts[i].name || '';
	}
	return '';
}

function detectDarkTheme() {
	try {
		if (document.documentElement.getAttribute('data-darkmode') === 'true' ||
		    document.body.classList.contains('dark'))
			return true;
		var bg = window.getComputedStyle(document.body).backgroundColor || '';
		var m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
		if (m) {
			var lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
			if (lum > 0 && lum < 0.36) return true;
		}
	} catch (e) {}
	return false;
}

function playLocalKeyTone(digit) {
	var pair = DTMF_FREQS[digit];
	var ctx = gVoiceAudio.ctx;
	if (!pair || !ctx || ctx.state !== 'running' || gVoiceAudio.spkMuted) return;
	try {
		var now = ctx.currentTime;
		var gain = ctx.createGain();
		gain.gain.setValueAtTime(0.035, now);
		gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.09);
		gain.connect(ctx.destination);
		[ pair[0], pair[1] ].forEach(function(freq) {
			var osc = ctx.createOscillator();
			osc.type = 'sine';
			osc.frequency.value = freq;
			osc.connect(gain);
			osc.start(now);
			osc.stop(now + 0.095);
		});
	} catch (e) {}
}

function computePcmRms(int16Arr) {
	if (!int16Arr || !int16Arr.length) return 0;
	var sumSq = 0;
	for (var i = 0; i < int16Arr.length; i++) {
		var v = int16Arr[i] / 32768.0;
		sumSq += v * v;
	}
	var rms = Math.sqrt(sumSq / int16Arr.length);
	return Math.min(100, Math.round(Math.pow(rms * 4.2, 0.65) * 100));
}

function startMeterLoop() {
	if (gVoiceAudio.meterTimer) return;
	gVoiceAudio.meterTimer = window.setInterval(function() {
		var ulEl = document.getElementById('u60-meter-ul');
		var dlEl = document.getElementById('u60-meter-dl');
		if (!gVoiceAudio.active) {
			gVoiceAudio.ulLevel = 0;
			gVoiceAudio.dlLevel = 0;
		} else {
			gVoiceAudio.ulLevel = Math.max(0, Math.floor(gVoiceAudio.ulLevel * 0.72));
			gVoiceAudio.dlLevel = Math.max(0, Math.floor(gVoiceAudio.dlLevel * 0.72));
		}
		if (ulEl) ulEl.style.width = (gVoiceAudio.localMicMuted ? 0 : gVoiceAudio.ulLevel) + '%';
		if (dlEl) dlEl.style.width = (gVoiceAudio.spkMuted ? 0 : gVoiceAudio.dlLevel) + '%';
	}, 90);
}

function isStackOverflowErr(err) {
	if (!err) return false;
	var msg = String(err.message || err || '');
	return err.name === 'RangeError' || (err instanceof RangeError) || msg.indexOf('call stack') >= 0;
}

function getCleanRealm() {
	if (gVoiceAudio.cleanFrame && gVoiceAudio.cleanFrame.contentWindow)
		return gVoiceAudio.cleanFrame.contentWindow;
	try {
		var ifr = document.createElement('iframe');
		ifr.style.display = 'none';
		ifr.setAttribute('aria-hidden', 'true');
		ifr.setAttribute('allow', 'microphone; autoplay');
		(document.body || document.documentElement).appendChild(ifr);
		gVoiceAudio.cleanFrame = ifr;
		return ifr.contentWindow || window;
	} catch (e) {
		return window;
	}
}

function downsampleFloatTo8k(input, inRate, onPcmFrame) {
	var ratio = (inRate || 48000) / 8000.0;
	var pos = gVoiceAudio.posFrac;
	while (pos < input.length) {
		var i0 = Math.floor(pos);
		var i1 = Math.min(input.length, Math.max(i0 + 1, Math.floor(pos + ratio)));
		var sum = 0;
		for (var k = i0; k < i1; k++) sum += input[k];
		var s = Math.max(-1, Math.min(1, sum / (i1 - i0)));
		gVoiceAudio.ulBuf[gVoiceAudio.ulPos++] = s < 0 ? (s * 32768) : (s * 32767);
		if (gVoiceAudio.ulPos >= 160) {
			var pkt = new Int16Array(gVoiceAudio.ulBuf);
			onPcmFrame(pkt.buffer);
			gVoiceAudio.ulPos = 0;
		}
		pos += ratio;
	}
	gVoiceAudio.posFrac = pos - input.length;
}

function activateMstgDownlink() {
	var cleanWin = getCleanRealm();
	var MSTG = (cleanWin && cleanWin.MediaStreamTrackGenerator) || window.MediaStreamTrackGenerator;
	var AD   = (cleanWin && cleanWin.AudioData) || window.AudioData;
	if (typeof MSTG !== 'function' || typeof AD !== 'function')
		return false;
	try {
		var gen = new MSTG({ kind: 'audio' });
		var writer = gen.writable.getWriter();
		var MS = window.MediaStream || (cleanWin && cleanWin.MediaStream);
		var ael = document.createElement('audio');
		ael.autoplay = true;
		ael.playsInline = true;
		ael.muted = false;
		ael.volume = 1.0;
		ael.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;';
		(document.body || document.documentElement).appendChild(ael);
		ael.srcObject = new MS([ gen ]);
		var playP = ael.play();
		if (playP && playP.catch) playP.catch(function() {});
		gVoiceAudio.dlMode = 'mstg';
		gVoiceAudio.dlGen = gen;
		gVoiceAudio.dlWriter = writer;
		gVoiceAudio.dlAudioEl = ael;
		gVoiceAudio.dlPtsUs = 0;
		gVoiceAudio.spkReady = true;
		return true;
	} catch (e) {
		return false;
	}
}

function tryRealmDownlinkCtx(win) {
	return new Promise(function(resolve) {
		var AC = win && (win.AudioContext || win.webkitAudioContext);
		if (typeof AC !== 'function') {
			resolve(false);
			return;
		}
		var ctx = null;
		try {
			ctx = new AC();
			var tbuf = ctx.createBuffer(1, 1, 8000);
			var tsrc = ctx.createBufferSource();
			tsrc.buffer = tbuf;
			tsrc.connect(ctx.destination);
			tsrc.disconnect();
			var rp = (ctx.state === 'suspended' && ctx.resume) ? ctx.resume() : Promise.resolve();
			rp.then(function() {
				if (ctx.state === 'running') {
					gVoiceAudio.ctx = ctx;
					gVoiceAudio.dlMode = 'webaudio';
					gVoiceAudio.spkReady = true;
					resolve(true);
				} else {
					try { ctx.close(); } catch (ce) {}
					resolve(false);
				}
			}, function() {
				try { ctx.close(); } catch (ce2) {}
				resolve(false);
			});
		} catch (e) {
			if (ctx) { try { ctx.close(); } catch (ce3) {} }
			resolve(false);
		}
	});
}

function initDownlinkPlayer() {
	var cleanWin = getCleanRealm();
	return tryRealmDownlinkCtx(cleanWin).then(function(ok) {
		if (ok) return true;
		return tryRealmDownlinkCtx(window);
	}).then(function(ok2) {
		if (ok2) return true;
		if (activateMstgDownlink()) return true;
		return false;
	});
}

function playDownlinkPcm16(pcm16) {
	if (!pcm16 || !pcm16.length || gVoiceAudio.spkMuted) return;

	if (gVoiceAudio.dlMode === 'mstg' && gVoiceAudio.dlWriter) {
		try {
			var cleanWin = getCleanRealm();
			var AD = (cleanWin && cleanWin.AudioData) || window.AudioData;
			if (gVoiceAudio.dlAudioEl && gVoiceAudio.dlAudioEl.paused) {
				var pp = gVoiceAudio.dlAudioEl.play();
				if (pp && pp.catch) pp.catch(function() {});
			}
			var baseUs = Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) * 1000);
			if (baseUs <= gVoiceAudio.dlPtsUs) baseUs = gVoiceAudio.dlPtsUs + 10000;
			var step = 80;
			for (var off = 0; off < pcm16.length; off += step) {
				var len = Math.min(step, pcm16.length - off);
				var f32 = new Float32Array(len);
				for (var i = 0; i < len; i++) f32[i] = pcm16[off + i] / 32768.0;
				var tsUs = baseUs + Math.round((off * 1000000) / 8000);
				gVoiceAudio.dlPtsUs = tsUs;
				(function(frameData, pts) {
					var ad = new AD({
						format: 'f32-planar',
						sampleRate: 8000,
						numberOfFrames: frameData.length,
						numberOfChannels: 1,
						timestamp: pts,
						data: frameData
					});
					gVoiceAudio.dlWriter.write(ad).then(
						function() { try { ad.close(); } catch (e) {} },
						function() { try { ad.close(); } catch (e) {} }
					);
				})(f32, tsUs);
			}
			return;
		} catch (e) {}
	}

	var curCtx = gVoiceAudio.ctx;
	if (!curCtx) {
		if (activateMstgDownlink()) playDownlinkPcm16(pcm16);
		return;
	}
	try {
		if (curCtx.state === 'suspended' && curCtx.resume) curCtx.resume();
		var abuf = curCtx.createBuffer(1, pcm16.length, 8000);
		var ch = abuf.getChannelData(0);
		for (var j = 0; j < pcm16.length; j++) ch[j] = pcm16[j] / 32768.0;
		var now = curCtx.currentTime;
		if (gVoiceAudio.nextPlayTime < now || gVoiceAudio.nextPlayTime > now + 0.18)
			gVoiceAudio.nextPlayTime = now + 0.035;
		var bsrc = curCtx.createBufferSource();
		bsrc.buffer = abuf;
		var target = (gVoiceAudio.dlMode === 'webaudio-msd' && gVoiceAudio.dlDestNode)
			? gVoiceAudio.dlDestNode
			: curCtx.destination;
		try {
			bsrc.connect(target);
		} catch (connErr) {
			if (isStackOverflowErr(connErr) && activateMstgDownlink()) {
				try { curCtx.close(); } catch (ce) {}
				gVoiceAudio.ctx = null;
				playDownlinkPcm16(pcm16);
				return;
			}
		}
		bsrc.start(gVoiceAudio.nextPlayTime);
		gVoiceAudio.nextPlayTime += abuf.duration;
	} catch (e2) {}
}

function acquireMicStream() {
	var constraints = {
		audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
	};
	var cleanWin = getCleanRealm();

	var tryModern = function(w, c) {
		return new Promise(function(resolve, reject) {
			try {
				var md = w && w.navigator && w.navigator.mediaDevices;
				if (!md || typeof md.getUserMedia !== 'function') {
					reject(new Error('NO_API'));
					return;
				}
				md.getUserMedia(c).then(resolve, reject);
			} catch (e) {
				reject(e);
			}
		});
	};

	var tryLegacyWebkit = function(w, c) {
		return new Promise(function(resolve, reject) {
			try {
				var nav = w && w.navigator;
				var fn = nav && (nav.webkitGetUserMedia || nav.mozGetUserMedia || nav.getUserMedia);
				if (typeof fn !== 'function') {
					reject(new Error('NO_API'));
					return;
				}
				fn.call(nav, c, resolve, reject);
			} catch (e) {
				reject(e);
			}
		});
	};

	var attempts = [
		{ fromIframe: true,  run: function() { return tryModern(cleanWin, constraints); } },
		{ fromIframe: true,  run: function() { return tryLegacyWebkit(cleanWin, constraints); } },
		{ fromIframe: false, run: function() { return tryLegacyWebkit(window, constraints); } },
		{ fromIframe: false, run: function() { return tryModern(window, constraints); } }
	];

	var idx = 0;
	var lastErr = null;
	var next = function() {
		if (idx >= attempts.length)
			return Promise.reject(lastErr || new Error('无法获取麦克风音轨'));
		var item = attempts[idx++];
		return item.run().catch(function(err) {
			lastErr = err;
			var msg = String((err && err.message) || '');
			if (item.fromIframe || isStackOverflowErr(err) || msg === 'NO_API')
				return next();
			throw err;
		});
	};
	return next();
}

function tryRealmWebAudioCapture(win, stream, sendPcmBuffer) {
	return new Promise(function(resolve, reject) {
		var AC = win && (win.AudioContext || win.webkitAudioContext);
		if (typeof AC !== 'function') {
			reject(new Error('NO_AUDIO_CTX'));
			return;
		}
		var uctx = null;
		try {
			uctx = new AC();
		} catch (e) {
			reject(e);
			return;
		}

		var cleanupCtx = function() {
			if (uctx) {
				try { uctx.close(); } catch (ce) {}
				uctx = null;
			}
		};

		var rp = (uctx.state === 'suspended' && uctx.resume) ? uctx.resume() : Promise.resolve();
		rp.then(function() {
			if (!uctx || uctx.state !== 'running') {
				cleanupCtx();
				reject(new Error('CTX_SUSPENDED'));
				return;
			}
			var src = null;
			try {
				src = uctx.createMediaStreamSource(stream);
			} catch (se) {
				cleanupCtx();
				reject(se);
				return;
			}

			var tryScriptProc = function() {
				var settled = false;
				var proc = null;
				var sink = null;
				try {
					proc = uctx.createScriptProcessor(1024, 1, 1);
					var inRate = uctx.sampleRate || 48000;
					proc.onaudioprocess = function(ev) {
						if (!settled) {
							settled = true;
							gVoiceAudio.ulCtx = uctx;
							gVoiceAudio.srcNode = src;
							gVoiceAudio.procNode = proc;
							gVoiceAudio.sinkNode = (sink && sink !== uctx.destination) ? sink : null;
							gVoiceAudio.micReady = true;
							resolve(true);
						}
						var input = ev.inputBuffer.getChannelData(0);
						downsampleFloatTo8k(input, inRate, sendPcmBuffer);
					};
					// Swallow post-hook RangeError if extension connected native graph before recursing!
					try { src.connect(proc); } catch (ce1) {}
					try {
						sink = uctx.createMediaStreamDestination ? uctx.createMediaStreamDestination() : uctx.destination;
					} catch (msdErr) {
						sink = uctx.destination;
					}
					try { proc.connect(sink); } catch (ce2) {}
				} catch (pe) {
					cleanupCtx();
					reject(pe);
					return;
				}
				window.setTimeout(function() {
					if (!settled) {
						settled = true;
						if (proc) { proc.onaudioprocess = null; try { proc.disconnect(); } catch (e) {} }
						try { src.disconnect(); } catch (e2) {}
						cleanupCtx();
						reject(new Error('SCRIPT_NO_FRAMES'));
					}
				}, 550);
			};

			var AWNode = win.AudioWorkletNode;
			var BlobCtor = win.Blob || window.Blob;
			var URLObj = win.URL || window.URL;
			if (uctx.audioWorklet && typeof AWNode === 'function' && BlobCtor && URLObj && URLObj.createObjectURL) {
				var blob = new BlobCtor([ WORKLET_CODE ], { type: 'application/javascript' });
				var url = URLObj.createObjectURL(blob);
				uctx.audioWorklet.addModule(url).then(function() {
					var settledWk = false;
					var wnode = new AWNode(uctx, 'u60-pcm8k', { numberOfInputs: 1, numberOfOutputs: 0 });
					wnode.port.onmessage = function(ev) {
						if (!settledWk) {
							settledWk = true;
							gVoiceAudio.ulCtx = uctx;
							gVoiceAudio.srcNode = src;
							gVoiceAudio.workletNode = wnode;
							gVoiceAudio.workletUrl = url;
							gVoiceAudio.micReady = true;
							resolve(true);
						}
						if (ev && ev.data) sendPcmBuffer(ev.data);
					};
					try { src.connect(wnode); } catch (ceWk) {}
					window.setTimeout(function() {
						if (!settledWk) {
							settledWk = true;
							wnode.port.onmessage = null;
							try { wnode.disconnect(); } catch (e) {}
							try { URLObj.revokeObjectURL(url); } catch (e2) {}
							tryScriptProc();
						}
					}, 500);
				}).catch(function() {
					try { URLObj.revokeObjectURL(url); } catch (e) {}
					tryScriptProc();
				});
			} else {
				tryScriptProc();
			}
		}, function(re) {
			cleanupCtx();
			reject(re);
		});
	});
}

function tryWebmPcmRecorderCapture(stream, sendPcmBuffer) {
	return new Promise(function(resolve, reject) {
		var cleanWin = getCleanRealm();
		var MRCtor = (cleanWin && cleanWin.MediaRecorder) || window.MediaRecorder;
		if (typeof MRCtor !== 'function' || !MRCtor.isTypeSupported) {
			reject(new Error('NO_MEDIARECORDER'));
			return;
		}
		var mime = '';
		if (MRCtor.isTypeSupported('audio/webm;codecs=pcm')) mime = 'audio/webm;codecs=pcm';
		if (!mime) {
			reject(new Error('NO_PCM_WEBM'));
			return;
		}
		var rec = null;
		try {
			rec = new MRCtor(stream, { mimeType: mime });
		} catch (e) {
			reject(e);
			return;
		}

		var tracks = stream.getAudioTracks ? stream.getAudioTracks() : [];
		var settings = (tracks[0] && tracks[0].getSettings) ? tracks[0].getSettings() : {};
		var inRate = settings.sampleRate || 48000;
		var channels = settings.channelCount || 1;
		var bitDepth = 32;
		var buf = new Uint8Array(0);
		var settled = false;

		var readVint = function(b, pos, stripMarker) {
			if (pos >= b.length) return null;
			var first = b[pos];
			if (first === 0) return null;
			var len = 1;
			var mask = 0x80;
			while (len <= 8 && (first & mask) === 0) {
				len++;
				mask >>= 1;
			}
			if (len > 8 || pos + len > b.length) return null;
			var val = stripMarker ? (first & (mask - 1)) : first;
			var allOnes = stripMarker && (val === (mask - 1));
			for (var i = 1; i < len; i++) {
				val = (val * 256) + b[pos + i];
				if (b[pos + i] !== 0xFF) allOnes = false;
			}
			return { val: val, len: len, unknown: allOnes };
		};

		var isMasterId = function(id) {
			return id === 0x1A45DFA3 || id === 0x18538067 || id === 0x1654AE6B ||
			       id === 0xAE || id === 0xE1 || id === 0x1F43B675;
		};

		var feedBytes = function(chunk) {
			var merged = new Uint8Array(buf.length + chunk.length);
			merged.set(buf, 0);
			merged.set(chunk, buf.length);
			buf = merged;

			var off = 0;
			while (off < buf.length) {
				var idV = readVint(buf, off, false);
				if (!idV) break;
				var szV = readVint(buf, off + idV.len, true);
				if (!szV) break;
				var hdrEnd = off + idV.len + szV.len;
				if (isMasterId(idV.val) || szV.unknown) {
					off = hdrEnd;
					continue;
				}
				if (hdrEnd + szV.val > buf.length) break;

				var pStart = hdrEnd;
				var pLen = szV.val;
				if (idV.val === 0x9F && pLen >= 1) {
					channels = Math.max(1, buf[pStart]);
				} else if (idV.val === 0x6264 && pLen >= 1) {
					bitDepth = buf[pStart];
				} else if (idV.val === 0xB5 && (pLen === 4 || pLen === 8)) {
					var dvR = new DataView(buf.buffer, buf.byteOffset + pStart, pLen);
					var sr = (pLen === 8) ? dvR.getFloat64(0, false) : dvR.getFloat32(0, false);
					if (sr >= 8000 && sr <= 192000) inRate = Math.round(sr);
				} else if (idV.val === 0xA3 && pLen > 4) {
					var aOff = pStart + 4;
					var aBytes = pLen - 4;
					var dv = new DataView(buf.buffer, buf.byteOffset + aOff, aBytes);
					if (bitDepth === 16) {
						var frames16 = Math.floor(aBytes / (2 * channels));
						if (frames16 > 0) {
							var f16 = new Float32Array(frames16);
							for (var k = 0; k < frames16; k++)
								f16[k] = dv.getInt16(k * channels * 2, true) / 32768.0;
							downsampleFloatTo8k(f16, inRate, sendPcmBuffer);
						}
					} else {
						var frames32 = Math.floor(aBytes / (4 * channels));
						if (frames32 > 0) {
							var f32 = new Float32Array(frames32);
							for (var m = 0; m < frames32; m++)
								f32[m] = dv.getFloat32(m * channels * 4, true);
							downsampleFloatTo8k(f32, inRate, sendPcmBuffer);
						}
					}
					if (!settled) {
						settled = true;
						gVoiceAudio.mediaRecorder = rec;
						gVoiceAudio.micReady = true;
						resolve(true);
					}
				}
				off = hdrEnd + pLen;
			}
			if (off > 0) buf = buf.slice(off);
		};

		rec.ondataavailable = function(ev) {
			if (!ev || !ev.data || !ev.data.size || !gVoiceAudio.active) return;
			ev.data.arrayBuffer().then(function(ab) {
				feedBytes(new Uint8Array(ab));
			}).catch(function() {});
		};
		rec.onerror = function(ev) {
			if (!settled) {
				settled = true;
				try { rec.stop(); } catch (e) {}
				reject((ev && ev.error) || new Error('RECORDER_ERR'));
			}
		};
		try {
			rec.start(20);
		} catch (se) {
			reject(se);
			return;
		}
		window.setTimeout(function() {
			if (!settled) {
				settled = true;
				try { rec.stop(); } catch (e) {}
				reject(new Error('RECORDER_TIMEOUT'));
			}
		}, 450);
	});
}

function attachUplinkCapture(stream, sendPcmBuffer) {
	var cleanWin = getCleanRealm();
	return tryRealmWebAudioCapture(cleanWin, stream, sendPcmBuffer).catch(function() {
		return tryRealmWebAudioCapture(window, stream, sendPcmBuffer);
	}).catch(function() {
		return tryWebmPcmRecorderCapture(stream, sendPcmBuffer);
	});
}

function stopLuciWebAudio() {
	gVoiceAudio.active = false;
	gVoiceAudio.manualHold = false;
	gVoiceAudio.sawInCall = false;
	gVoiceAudio.micReady = false;
	gVoiceAudio.spkReady = false;
	gVoiceAudio.ulLevel = 0;
	gVoiceAudio.dlLevel = 0;
	if (gVoiceAudio.pingTimer) {
		window.clearInterval(gVoiceAudio.pingTimer);
		gVoiceAudio.pingTimer = null;
	}
	if (gVoiceAudio.meterTimer) {
		window.clearInterval(gVoiceAudio.meterTimer);
		gVoiceAudio.meterTimer = null;
	}
	var ulEl = document.getElementById('u60-meter-ul');
	var dlEl = document.getElementById('u60-meter-dl');
	if (ulEl) ulEl.style.width = '0%';
	if (dlEl) dlEl.style.width = '0%';
	if (gVoiceAudio.mediaRecorder) {
		var mr = gVoiceAudio.mediaRecorder;
		gVoiceAudio.mediaRecorder = null;
		mr.ondataavailable = null;
		try { if (mr.state !== 'inactive') mr.stop(); } catch (e) {}
	}
	if (gVoiceAudio.trackReader) {
		var tr = gVoiceAudio.trackReader;
		gVoiceAudio.trackReader = null;
		try { tr.cancel(); } catch (e) {}
	}
	if (gVoiceAudio.workletNode) {
		try { gVoiceAudio.workletNode.port.onmessage = null; } catch (e) {}
		try { gVoiceAudio.workletNode.disconnect(); } catch (e) {}
		gVoiceAudio.workletNode = null;
	}
	if (gVoiceAudio.workletUrl) {
		try { URL.revokeObjectURL(gVoiceAudio.workletUrl); } catch (e) {}
		gVoiceAudio.workletUrl = null;
	}
	if (gVoiceAudio.procNode) {
		gVoiceAudio.procNode.onaudioprocess = null;
		try { gVoiceAudio.procNode.disconnect(); } catch (e) {}
		gVoiceAudio.procNode = null;
	}
	if (gVoiceAudio.sinkNode) {
		try { gVoiceAudio.sinkNode.disconnect(); } catch (e) {}
		gVoiceAudio.sinkNode = null;
	}
	if (gVoiceAudio.srcNode) {
		try { gVoiceAudio.srcNode.disconnect(); } catch (e) {}
		gVoiceAudio.srcNode = null;
	}
	if (gVoiceAudio.micStream) {
		try { gVoiceAudio.micStream.getTracks().forEach(function(t) { t.stop(); }); } catch (e) {}
		gVoiceAudio.micStream = null;
	}
	if (gVoiceAudio.dlWriter) {
		var dw = gVoiceAudio.dlWriter;
		gVoiceAudio.dlWriter = null;
		try { dw.close(); } catch (e) {}
	}
	if (gVoiceAudio.dlGen) {
		var dg = gVoiceAudio.dlGen;
		gVoiceAudio.dlGen = null;
		try { dg.stop(); } catch (e) {}
	}
	if (gVoiceAudio.dlAudioEl) {
		var da = gVoiceAudio.dlAudioEl;
		gVoiceAudio.dlAudioEl = null;
		try { da.pause(); da.srcObject = null; if (da.parentNode) da.parentNode.removeChild(da); } catch (e) {}
	}
	gVoiceAudio.dlDestNode = null;
	gVoiceAudio.dlMode = '';
	if (gVoiceAudio.ws) {
		var ws = gVoiceAudio.ws;
		gVoiceAudio.ws = null;
		ws.onclose = null;
		ws.onerror = null;
		ws.onmessage = null;
		try { ws.close(); } catch (e) {}
	}
	if (gVoiceAudio.ulCtx) {
		var uc = gVoiceAudio.ulCtx;
		gVoiceAudio.ulCtx = null;
		try { uc.close(); } catch (e) {}
	}
	if (gVoiceAudio.ctx) {
		var c = gVoiceAudio.ctx;
		gVoiceAudio.ctx = null;
		try { c.close(); } catch (e) {}
	}
	gVoiceAudio.ulPos = 0;
	if (gVoiceAudio.onUiSync) gVoiceAudio.onUiSync();
}

function startLuciWebAudio(onStateUpdate, manualHold) {
	if (gVoiceAudio.active && gVoiceAudio.ws && gVoiceAudio.ws.readyState <= 1) {
		if (manualHold) gVoiceAudio.manualHold = true;
		if (gVoiceAudio.micReady) {
			if (gVoiceAudio.onUiSync) gVoiceAudio.onUiSync();
			return Promise.resolve(true);
		}
	}
	if (!window.isSecureContext) {
		ui.addNotification(null, E('p', '浏览器要求 HTTPS 安全连接才能调用网页音频。请点击「切换至 HTTPS 安全连接」，或使用 SIP 软电话分机通话。'), 'warning');
		return Promise.resolve(false);
	}

	// Step 1: Immediately connect WebSocket + Speaker Downlink FIRST so speaker audio ALWAYS works even if mic fails!
	var wsSetup = Promise.resolve();
	if (!gVoiceAudio.ws || gVoiceAudio.ws.readyState > 1) {
		var sid = (window.L && L.env && L.env.sessionid) ? L.env.sessionid : '';
		var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
		var wsHost = (location.hostname === 'localhost' || location.hostname === '[::1]') ? '127.0.0.1' : location.hostname;
		var hostPort = location.protocol === 'https:' ? location.host : (wsHost + ':8443');
		var ws = new window.WebSocket(proto + '//' + hostPort + '/ws-voice' + (sid ? ('?token=' + encodeURIComponent(sid)) : ''));
		ws.binaryType = 'arraybuffer';

		gVoiceAudio.ws = ws;
		gVoiceAudio.active = true;
		gVoiceAudio.manualHold = !!manualHold;
		gVoiceAudio.sawInCall = false;
		gVoiceAudio.startedAt = Date.now();
		gVoiceAudio.nextPlayTime = 0;
		gVoiceAudio.ulPos = 0;
		gVoiceAudio.posFrac = 0;
		startMeterLoop();

		if (gVoiceAudio.pingTimer) window.clearInterval(gVoiceAudio.pingTimer);
		gVoiceAudio.pingTimer = window.setInterval(function() {
			if (gVoiceAudio.ws && gVoiceAudio.ws.readyState === 1) {
				try { gVoiceAudio.ws.send('{"ping":1}'); } catch (e) {}
			}
		}, 25000);

		var onBinaryPcm = function(ab) {
			if (!ab || typeof ab.byteLength !== 'number' || ab.byteLength < 2) return;
			var pcm16 = new Int16Array(ab);
			var lv = computePcmRms(pcm16);
			if (lv > gVoiceAudio.dlLevel) gVoiceAudio.dlLevel = lv;
			playDownlinkPcm16(pcm16);
		};

		ws.onmessage = function(ev) {
			if (typeof ev.data === 'string') {
				try {
					var j = JSON.parse(ev.data);
					if (j && j.ok && onStateUpdate) onStateUpdate(j);
				} catch (e) {}
				return;
			}
			if (ev.data && typeof ev.data.arrayBuffer === 'function') {
				ev.data.arrayBuffer().then(onBinaryPcm).catch(function() {});
				return;
			}
			onBinaryPcm(ev.data);
		};
		ws.onclose = function() {
			if (gVoiceAudio.active) stopLuciWebAudio();
		};
		ws.onerror = function() {};

		wsSetup = initDownlinkPlayer();
	}

	// Step 2: Acquire Microphone + 8 kHz Uplink independently (never tear down speaker on mic failure!)
	gVoiceAudio.ulFrames = 0;
	return wsSetup.then(function() {
		try { if (gVoiceAudio.onUiSync) gVoiceAudio.onUiSync(); } catch (e) {}
		return acquireMicStream();
	}).then(function(stream) {
		gVoiceAudio.micStream = stream;
		return attachUplinkCapture(stream, function(pcmBuf) {
			gVoiceAudio.ulFrames = (gVoiceAudio.ulFrames || 0) + 1;
			if (!gVoiceAudio.micReady && gVoiceAudio.active) {
				gVoiceAudio.micReady = true;
				try { if (gVoiceAudio.onUiSync) gVoiceAudio.onUiSync(); } catch (e0) {}
			}
			var arr = new Int16Array(pcmBuf);
			var lv = computePcmRms(arr);
			if (lv > gVoiceAudio.ulLevel) gVoiceAudio.ulLevel = lv;
			if (gVoiceAudio.localMicMuted) return;
			if (gVoiceAudio.ws && gVoiceAudio.ws.readyState === 1) {
				try { gVoiceAudio.ws.send(pcmBuf); } catch (we) {}
			}
		});
	}).then(function() {
		try { if (gVoiceAudio.onUiSync) gVoiceAudio.onUiSync(); } catch (e1) {}
		try { toastInfo('麦克风与扬声器 8 kHz 实时音频通道已连接'); } catch (e2) {}
		return true;
	}).catch(function(err) {
		console.error('[u60-voice] mic setup error:', err);
		try {
			fs.exec('/usr/bin/u60-ctl', [ 'voice-client-log', String((err && (err.stack || err.message)) || err) ]);
		} catch (le) {}

		if (gVoiceAudio.ulFrames > 0 || gVoiceAudio.micReady) {
			gVoiceAudio.micReady = true;
			try { if (gVoiceAudio.onUiSync) gVoiceAudio.onUiSync(); } catch (e3) {}
			return true;
		}
		return new Promise(function(resolve) {
			window.setTimeout(function() {
				if (gVoiceAudio.ulFrames > 0 || gVoiceAudio.micReady) {
					gVoiceAudio.micReady = true;
					try { if (gVoiceAudio.onUiSync) gVoiceAudio.onUiSync(); } catch (e4) {}
					resolve(true);
					return;
				}
				gVoiceAudio.micReady = false;
				try { if (gVoiceAudio.onUiSync) gVoiceAudio.onUiSync(); } catch (e5) {}
				var reason = (err && err.message) || '未检测到可用麦克风或权限被拒绝';
				if (gVoiceAudio.spkReady) {
					ui.addNotification(null, E('p', '麦克风未就绪（' + reason + '），但扬声器输出通道已连接，您仍可正常收听对方通话声音。'), 'warning');
				} else {
					stopLuciWebAudio();
					ui.addNotification(null, E('p', '无法访问麦克风：' + reason), 'warning');
				}
				resolve(gVoiceAudio.spkReady);
			}, 380);
		});
	});
}

function callLabel(st, vmActive, audioConnected) {
	if (vmActive) return '语音信箱答录中';
	if (st === 'incoming') return '来电振铃中';
	if (st === 'dialing') return '正在呼叫...';
	if (st === 'alerting') return '对方振铃中...';
	if (st === 'active') return '通话进行中';
	if (st === 'holding') return '通话保持中';
	if (st === 'ending') return '正在挂断...';
	if (st === 'disabled') return '语音功能已关闭';
	return audioConnected ? '音频已就绪' : '未连接';
}

return view.extend({
	load: function() {
		return L.resolveDefault(fs.exec('/usr/bin/u60-ctl', [ 'voice-status' ]), { stdout: '{}' }).then(function(res) {
			var v = {};
			try { v = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
			return v;
		});
	},

	switchTab: function(tabId) {
		this.activeTab = tabId;
		if (tabId === 'settings') this.readImsSwitch(false);
		var btns = document.querySelectorAll('#u60-voice-app [data-uv-tab]');
		for (var i = 0; i < btns.length; i++) {
			var match = btns[i].getAttribute('data-uv-tab') === tabId;
			btns[i].classList.toggle('is-active', match);
		}
		var panes = document.querySelectorAll('#u60-voice-app [data-uv-pane]');
		for (var j = 0; j < panes.length; j++) {
			panes[j].style.display = (panes[j].getAttribute('data-uv-pane') === tabId) ? 'flex' : 'none';
		}
		var bodyEl = document.querySelector('#u60-voice-app .uv-body');
		if (bodyEl) bodyEl.scrollTop = 0;
	},

	readImsSwitch: function(enable) {
		var label = document.getElementById('u60-ims-switch-value');
		var button = document.getElementById('u60-ims-switch-enable');
		if (!label || !button || button.disabled) return;
		button.disabled = true;
		label.textContent = enable ? '正在操作基带…' : '读取基带中…';
		var action = enable ? (button.dataset.enabled === '1' ? 'voice-ims-restart' : 'voice-ims-enable') : 'voice-ims-switch';
		var self = this;
		return fs.exec('/usr/bin/u60-ctl', [ action ]).then(function(res) {
			var state = JSON.parse((res && res.stdout) || '{}');
			if (!res || res.code || !state.ok || typeof state.ims_switch !== 'boolean')
				throw Error(state.error || '无法读取基带 IMS 状态');
			label.textContent = state.ims_switch ? '已开启' : '已关闭';
			button.dataset.enabled = state.ims_switch ? '1' : '0';
			button.textContent = state.ims_switch ? '重新注册 IMS' : '开启 IMS 注册';
			if (enable) {
				toastInfo(action === 'voice-ims-restart' ? '已触发基带 IMS 重新注册' : '已开启基带 IMS 注册开关');
				window.setTimeout(function() { self.refreshVoice(); }, 1200);
			}
		}).catch(function(err) {
			label.textContent = '无法确认';
			ui.addNotification(null, E('p', (err && err.message) || '无法读取基带 IMS 状态'), 'danger');
		}).finally(function() { button.disabled = false; });
	},

	vmWavUrl: function(id, download) {
		var sid = (window.L && L.env && L.env.sessionid) ? L.env.sessionid : '';
		return '/cgi-bin/u60-api?action=voicemail_wav&id=' + encodeURIComponent(id) +
			(sid ? ('&token=' + encodeURIComponent(sid)) : '') +
			(download ? '&dl=1' : '');
	},

	syncDialBtnAppearance: function() {
		var dialBtn = document.getElementById('u60-vc-dial-btn');
		var inp = document.getElementById('u60-vc-num');
		var hintName = document.getElementById('u60-vc-matched-contact');
		if (!dialBtn) return;

		var v = this.lastVoice || {};
		var cst = v.call_state || 'idle';
		var inCall = [ 'incoming', 'dialing', 'alerting', 'active', 'holding', 'ending' ].indexOf(cst) >= 0;
		var num = (inp && inp.value || '').trim();

		if (hintName) {
			var cname = lookupContactName(this.contacts, num);
			hintName.textContent = cname ? ('联系人：' + cname) : '';
		}

		dialBtn.classList.remove('is-soft', 'is-hangup');
		dom.content(dialBtn, []);
		if (inCall) {
			dialBtn.classList.add('is-hangup');
			dialBtn.appendChild(makeSvg(ICONS.phoneOff, 17));
			dialBtn.appendChild(document.createTextNode(cst === 'incoming' && !v.vm_active ? '拒接来电' : '挂断通话'));
		} else {
			if (!num) dialBtn.classList.add('is-soft');
			dialBtn.appendChild(makeSvg(ICONS.phone, 17));
			dialBtn.appendChild(document.createTextNode('拨号'));
		}
	},

	syncAudioCardUi: function() {
		var v = this.lastVoice || {};
		var conn = !!gVoiceAudio.active;
		var micOk = !!(conn && gVoiceAudio.micReady);
		var spkOk = !!(conn && gVoiceAudio.spkReady);
		var secOk = !!window.isSecureContext;
		var muted = !!(v.muted || gVoiceAudio.localMicMuted);

		var badge = document.getElementById('u60-audio-conn-pill');
		if (badge) {
			badge.style.color = !secOk ? '#d97706' : (micOk ? '#059669' : (spkOk ? '#0284c7' : ''));
			badge.style.borderColor = !secOk ? 'rgba(245,158,11,0.35)' : (micOk ? 'rgba(16,185,129,0.35)' : (spkOk ? 'rgba(2,132,199,0.35)' : ''));
			dom.content(badge, [
				E('span', { 'class': 'uv-dot' }),
				!secOk ? '需 HTTPS' : (micOk ? '已连接' : (spkOk ? '仅扬声器' : '未连接'))
			]);
		}

		var btnConn = document.getElementById('u60-btn-audio-conn');
		var btnDisc = document.getElementById('u60-btn-audio-disc');
		if (btnConn) {
			btnConn.textContent = micOk ? '麦克风已连接' : (spkOk ? '重试连接麦克风' : '连接麦克风');
			btnConn.className = micOk ? 'uv-btn uv-btn-success' : 'uv-btn uv-btn-primary';
		}
		if (btnDisc) {
			btnDisc.disabled = !conn;
		}

		var micTrackSt = document.getElementById('u60-mic-track-state');
		if (micTrackSt) {
			micTrackSt.textContent = !conn ? '暂无音轨' : (!micOk ? '未就绪（仅收听）' : (muted ? '已静音' : '8 kHz 采集中'));
			micTrackSt.style.color = !conn ? '' : (!micOk ? '#d97706' : (muted ? '#d97706' : '#059669'));
		}
		var spkTrackSt = document.getElementById('u60-spk-track-state');
		if (spkTrackSt) {
			spkTrackSt.textContent = !spkOk ? '暂无音轨' : (gVoiceAudio.spkMuted ? '扬声器已关闭' : '8 kHz 输出就绪');
			spkTrackSt.style.color = !spkOk ? '' : (gVoiceAudio.spkMuted ? '#d97706' : '#059669');
		}

		var micMuteBtn = document.getElementById('u60-btn-mic-mute');
		if (micMuteBtn) {
			micMuteBtn.textContent = muted ? '开启麦克风' : '关闭麦克风';
		}
		var spkMuteBtn = document.getElementById('u60-btn-spk-mute');
		if (spkMuteBtn) {
			spkMuteBtn.textContent = gVoiceAudio.spkMuted ? '开启扬声器' : '关闭扬声器';
		}
	},

	buildVoicemailList: function(vms) {
		var self = this;
		if (!vms || !vms.length) {
			return E('div', {
				'class': 'uv-card',
				'style': 'text-align:center;padding:38px 20px;color:var(--uv-muted);'
			}, [
				E('div', { 'style': 'margin-bottom:8px;opacity:0.55;' }, [ makeSvg(ICONS.voicemail, 32) ]),
				E('div', { 'style': 'font-size:15px;font-weight:600;color:var(--uv-text);margin-bottom:4px;' }, [ '暂无语音信箱留言' ]),
				E('div', { 'style': 'font-size:13px;' }, [ '当有来电超时无人接听（或手动点击“转入语音信箱”）时，设备会自动播放提示音并在此保存对方留言。' ])
			]);
		}
		return E('div', { 'style': 'display:flex;flex-direction:column;gap:12px;' },
			vms.map(function(m) {
				var unread = (m.unread != null) ? !!m.unread : !m.read;
				var cname = lookupContactName(self.contacts, m.number);
				var badgeEl = E('span', {
					'class': 'u60-vm-badge',
					'data-vmid': m.id || '',
					'style': 'padding:3px 9px;border-radius:999px;font-size:11.5px;font-weight:700;color:#fff;background:' + (unread ? '#ef4444' : '#64748b')
				}, [ unread ? '新留言' : '已读' ]);
				var cardEl = E('div', {
					'class': 'uv-card u60-vm-card',
					'data-vmid': m.id || '',
					'style': 'padding:16px 18px;border-color:' + (unread ? 'rgba(239,68,68,0.4)' : 'var(--uv-border)') + ';'
				}, [
					E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px;' }, [
						E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
							badgeEl,
							E('b', { 'style': 'font-size:16px;' }, [ cname ? (cname + ' (' + m.number + ')') : (m.number || '未知号码') ]),
							E('span', { 'style': 'font-size:12.5px;color:var(--uv-green);font-weight:600;' }, [ '时长 ' + fmtDur(m.duration_sec || 1) ]),
							E('span', { 'style': 'font-size:12.5px;color:var(--uv-muted);' }, [ m.time || '' ])
						]),
						E('div', { 'style': 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
							E('button', {
								'class': 'uv-btn uv-btn-primary',
								'style': 'height:32px;font-size:12px;',
								'click': function() {
									var inp = document.getElementById('u60-vc-num');
									if (inp) inp.value = m.number || '';
									self.syncDialBtnAppearance();
									self.switchTab('phone');
								}
							}, [ '回拨' ]),
							E('a', {
								'class': 'uv-btn',
								'style': 'height:32px;font-size:12px;',
								'href': self.vmWavUrl(m.id, true),
								'download': (m.id || 'voicemail') + '.wav'
							}, [ '下载 WAV' ]),
							E('button', {
								'class': 'uv-btn uv-btn-danger',
								'style': 'height:32px;font-size:12px;',
								'click': function() {
									return fs.exec('/usr/bin/u60-ctl', [ 'voice-vm-delete', m.id ]).then(function(res) {
										var j = {};
										try { j = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
										self.lastVmSig = '';
										self.lastVmIdsSig = '';
										self.updateLiveUi(j);
										toastInfo('已删除该条语音留言');
									});
								}
							}, [ '删除' ])
						])
					]),
					E('audio', {
						'class': 'u60-vm-audio',
						'data-vmid': m.id || '',
						'controls': '',
						'preload': 'metadata',
						'src': self.vmWavUrl(m.id, false),
						'style': 'width:100%;height:38px;',
						'play': function(ev) {
							var curAud = ev && ev.target;
							document.querySelectorAll('#u60-vc-vm-box audio').forEach(function(other) {
								if (other !== curAud && !other.paused) other.pause();
							});
							if (!m.read) {
								m.read = true;
								if ('unread' in m) m.unread = false;
								cardEl.style.borderColor = 'var(--uv-border)';
								badgeEl.style.background = '#64748b';
								badgeEl.textContent = '已读';
								if (self.lastVoice) {
									if (Array.isArray(self.lastVoice.voicemails)) {
										self.lastVoice.voicemails.forEach(function(it) {
											if (it && it.id === m.id) it.read = true;
										});
										self.lastVmSig = self.lastVoice.voicemails.map(function(it) {
											return it.id + ':' + (it.read ? '1' : '0');
										}).join('|');
										self.lastVmIdsSig = self.lastVoice.voicemails.map(function(it) {
											return it.id;
										}).join('|');
									}
									self.lastVoice.vm_unread = Math.max(0, Number(self.lastVoice.vm_unread || 1) - 1);
									self.updateLiveUi(self.lastVoice);
								}
								fs.exec('/usr/bin/u60-ctl', [ 'voice-vm-read', m.id ]).then(function(res) {
									var j = {};
									try { j = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
									if (j && j.ok) self.updateLiveUi(j);
								});
							}
						}
					})
				]);
				return cardEl;
			})
		);
	},

	buildContactsBox: function() {
		var self = this;
		var q = (self.contactSearch || '').trim().toLowerCase();
		var list = (self.contacts || []).filter(function(c) {
			if (!q) return true;
			return String(c.name || '').toLowerCase().indexOf(q) >= 0 ||
				String(c.number || '').toLowerCase().indexOf(q) >= 0 ||
				String(c.note || '').toLowerCase().indexOf(q) >= 0;
		});

		if (!list.length) {
			return E('div', {
				'class': 'uv-card',
				'style': 'text-align:center;padding:34px 20px;color:var(--uv-muted);'
			}, [ '没有匹配的联系人，可在上方添加常用号码。' ]);
		}

		return E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fill, minmax(290px, 1fr));gap:12px;' },
			list.map(function(c) {
				var initial = String(c.name || c.number || '?').charAt(0).toUpperCase();
				return E('div', { 'class': 'uv-list-item' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:12px;min-width:0;' }, [
						E('div', {
							'style': 'width:40px;height:40px;border-radius:50%;background:var(--uv-tint-bg);color:var(--uv-primary);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px;flex-shrink:0;'
						}, [ initial ]),
						E('div', { 'style': 'min-width:0;' }, [
							E('div', { 'style': 'font-weight:600;font-size:14.5px;color:var(--uv-text);' }, [ c.name || '未命名' ]),
							E('div', { 'style': 'font-size:13px;color:var(--uv-muted);font-family:monospace;' }, [ c.number || '' ]),
							c.note ? E('div', { 'style': 'font-size:11.5px;color:var(--uv-subtle);' }, [ c.note ]) : ''
						])
					]),
					E('div', { 'style': 'display:flex;gap:6px;flex-shrink:0;' }, [
						E('button', {
							'class': 'uv-btn uv-btn-primary',
							'style': 'height:32px;padding:0 12px;font-size:12px;',
							'click': function() {
								var inp = document.getElementById('u60-vc-num');
								if (inp) inp.value = c.number || '';
								self.syncDialBtnAppearance();
								self.switchTab('phone');
							}
						}, [ '拨打' ]),
						E('button', {
							'class': 'uv-btn uv-btn-danger',
							'style': 'height:32px;padding:0 10px;font-size:12px;',
							'click': function() {
								self.contacts = (self.contacts || []).filter(function(x) { return x.id !== c.id; });
								saveContacts(self.contacts);
								self.renderContactsSection();
								self.syncDialBtnAppearance();
								toastInfo('已删除联系人 ' + (c.name || c.number));
							}
						}, [ '删除' ])
					])
				]);
			})
		);
	},

	renderContactsSection: function() {
		var box = document.getElementById('u60-vc-contacts-box');
		if (box) dom.content(box, this.buildContactsBox());
	},

	buildHistList: function(hist) {
		var self = this;
		var flt = self.histFilter || 'all';
		var filtered = (hist || []).filter(function(h) {
			if (flt === 'missed') return !!h.missed;
			if (flt === 'in') return h.dir === 'in';
			if (flt === 'out') return h.dir === 'out';
			if (flt === 'vm') return !!h.voicemail;
			return true;
		});

		if (!filtered.length) {
			return E('div', {
				'class': 'uv-card',
				'style': 'text-align:center;padding:34px 20px;color:var(--uv-muted);'
			}, [ '当前分类下暂无通话记录' ]);
		}

		return E('div', { 'style': 'display:flex;flex-direction:column;gap:10px;' },
			filtered.slice(0, 50).map(function(h) {
				var tagBg = h.voicemail ? '#8b5cf6' : (h.missed ? '#ef4444' : (h.dir === 'in' ? '#10b981' : '#0284c7'));
				var tagTxt = h.voicemail ? '语音留言' : (h.missed ? '未接来电' : (h.dir === 'in' ? '呼入' : '呼出'));
				var cname = lookupContactName(self.contacts, h.number);
				return E('div', { 'class': 'uv-list-item' }, [
					E('div', { 'style': 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' }, [
						E('span', { 'style': 'padding:3px 9px;border-radius:999px;font-size:11.5px;font-weight:700;color:#fff;background:' + tagBg }, [ tagTxt ]),
						E('b', { 'style': 'font-size:15px;' }, [ cname ? (cname + ' (' + h.number + ')') : (h.number || '未知号码') ]),
						h.rat ? E('span', { 'class': 'uv-pill', 'style': 'padding:2px 8px;font-size:11.5px;' }, [ h.rat ]) : '',
						h.duration_sec > 0
							? E('span', { 'style': 'font-size:12.5px;color:var(--uv-green);font-weight:600;' }, [ '通话 ' + fmtDur(h.duration_sec) ])
							: E('span', { 'style': 'font-size:12.5px;color:var(--uv-muted);' }, [ h.missed ? '未接听' : '未接通' ])
					]),
					E('div', { 'style': 'display:flex;align-items:center;gap:10px;' }, [
						E('span', { 'style': 'font-size:12.5px;color:var(--uv-muted);font-family:monospace;' }, [ h.time || '' ]),
						E('button', {
							'class': 'uv-btn',
							'style': 'height:32px;padding:0 12px;font-size:12px;',
							'click': function() {
								var inp = document.getElementById('u60-vc-num');
								if (inp) inp.value = h.number || '';
								self.syncDialBtnAppearance();
								self.switchTab('phone');
							}
						}, [ '填入拨号' ])
					])
				]);
			})
		);
	},

	triggerDialOrHangup: function() {
		var self = this;
		var v = self.lastVoice || {};
		var cst = v.call_state || 'idle';
		var inCall = [ 'incoming', 'dialing', 'alerting', 'active', 'holding', 'ending' ].indexOf(cst) >= 0;

		if (inCall) {
			if (!gVoiceAudio.manualHold) stopLuciWebAudio();
			return fs.exec('/usr/bin/u60-ctl', [ 'voice-hangup' ]).then(function() {
				return self.refreshVoice();
			});
		}

		var inp = document.getElementById('u60-vc-num');
		var num = (inp && inp.value || '').trim();
		if (!num) {
			toastInfo('请先输入要拨打的电话号码', 'warning');
			if (inp) inp.focus();
			return Promise.resolve();
		}

		gVoiceAudio.dialGuardUntil = Date.now() + 6000;
		var audP = window.isSecureContext
			? startLuciWebAudio(function(j) { self.updateLiveUi(j); }, gVoiceAudio.manualHold)
			: Promise.resolve(false);

		return fs.exec('/usr/bin/u60-ctl', [ 'voice-dial', num ]).then(function(res) {
			var j = {};
			try { j = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
			if (!j.ok) {
				gVoiceAudio.dialGuardUntil = 0;
				if (!gVoiceAudio.manualHold) stopLuciWebAudio();
				ui.addNotification(null, E('p', '呼叫失败：' + (j.error || '未知错误')), 'warning');
			} else {
				gVoiceAudio.dialGuardUntil = Date.now() + 6000;
			}
			return audP;
		}).then(function() {
			return self.refreshVoice();
		});
	},

	updateLiveUi: function(v) {
		if (!v) return;
		this.lastVoice = Object.assign({}, this.lastVoice || {}, v);
		var cst = v.call_state || 'idle';
		var inCall = [ 'incoming', 'dialing', 'alerting', 'active', 'holding', 'ending' ].indexOf(cst) >= 0;
		var vmAct = !!v.vm_active;

		var regEl = document.getElementById('u60-ims-registration-state');
		var regLabels = [ '未注册', '注册中', '已注册', '受限注册' ];
		if (regEl) {
			regEl.textContent = v.enabled === false ? '语音服务已关闭' :
				(regLabels[v.ims_registration_status] || '等待基带回报');
		}
		var prefDataBox = document.getElementById('u60-vc-prefer-data');
		if (prefDataBox && !prefDataBox.disabled) {
			prefDataBox.checked = (v.prefer_data !== false);
		}

		var appEl = document.getElementById('u60-voice-app');
		if (appEl) appEl.classList.toggle('uv-dark', detectDarkTheme());

		if (inCall && gVoiceAudio.active)
			gVoiceAudio.sawInCall = true;

		if (v.last_error && v.last_error !== this.shownError) {
			this.shownError = v.last_error;
			toastInfo(v.last_error, 'warning');
		} else if (!v.last_error) {
			this.shownError = '';
		}

		if (!inCall && cst === 'idle' && gVoiceAudio.active && gVoiceAudio.sawInCall && !gVoiceAudio.manualHold && Date.now() > (gVoiceAudio.dialGuardUntil || 0)) {
			stopLuciWebAudio();
		}

		// Top badges & Dialer header
		var imsPill = document.getElementById('u60-vc-ims-pill');
		if (imsPill) {
			var okIms = !!(v.enabled !== false && v.ims_voice_full);
			imsPill.style.color = !(v.enabled !== false) ? '#64748b' : (okIms ? '#059669' : '#d97706');
			dom.content(imsPill, [
				E('span', { 'class': 'uv-dot' }),
				!(v.enabled !== false) ? '语音已关闭' : (okIms ? ((v.ims_tech === 'VoNR/VoLTE' ? '5G VoNR' : (v.ims_tech || '5G VoNR')) + ' 已就绪') : (v.ims_registered ? 'IMS 已注册' : '待机 / CS'))
			]);
		}

		var sipPill = document.getElementById('u60-vc-sip-pill');
		if (sipPill) {
			sipPill.style.color = v.sip_registered ? '#0284c7' : '';
			dom.content(sipPill, [
				E('span', { 'class': 'uv-dot' }),
				v.sip_registered ? ('SIP 在线 (' + (v.sip_peer || '') + ')') : 'SIP 未注册'
			]);
		}

		var statusCircle = document.getElementById('u60-dial-circle');
		if (statusCircle) {
			statusCircle.classList.toggle('is-ringing', cst === 'incoming' && !vmAct);
			statusCircle.classList.toggle('is-active', (inCall && cst !== 'incoming' && !vmAct) || (!inCall && gVoiceAudio.active));
			statusCircle.classList.toggle('is-vm', vmAct);
		}

		var statusTitle = document.getElementById('u60-dial-status-title');
		if (statusTitle) {
			if (inCall) {
				var rname = lookupContactName(this.contacts, v.remote_number);
				var dispRemote = rname ? (rname + ' ' + (v.remote_number || '')) : (v.remote_number || '未知号码');
				statusTitle.textContent = callLabel(cst, vmAct, gVoiceAudio.active) +
					(cst === 'active' ? (' · ' + fmtDur(v.call_duration)) : '') +
					' · ' + dispRemote;
			} else {
				statusTitle.textContent = callLabel(cst, false, gVoiceAudio.active);
			}
		}

		var slotSub = document.getElementById('u60-dial-slot-sub');
		var lineParts = [];
		if (v.own_number) lineParts.push(v.own_number);
		if (v.call_rat) lineParts.push(v.call_rat);
		else if (v.ims_voice_full) lineParts.push(v.ims_tech === 'VoNR/VoLTE' ? '5G VoNR' : (v.ims_tech || '5G VoNR'));
		else if (v.ims_registered) lineParts.push('IMS 已注册');
		if (slotSub) slotSub.textContent = lineParts.length ? lineParts.join(' · ') : '5G VoNR / VoLTE 语音通道';

		// Incoming / Voicemail live banner
		var ringBanner = document.getElementById('u60-ring-banner');
		var ringBannerTxt = document.getElementById('u60-ring-banner-txt');
		var ansBtn = document.getElementById('u60-vc-ans-btn');
		var divVmBtn = document.getElementById('u60-vc-divert-vm-btn');
		if (ringBanner) {
			var showBanner = (cst === 'incoming' || vmAct);
			ringBanner.style.display = showBanner ? 'flex' : 'none';
			ringBanner.classList.toggle('is-vm', vmAct);
			if (showBanner && ringBannerTxt) {
				var callerName = lookupContactName(this.contacts, v.remote_number);
				var callerStr = (callerName ? (callerName + ' ') : '') + (v.remote_number || '未知号码');
				ringBannerTxt.textContent = vmAct
					? ('语音信箱正在答录 ' + callerStr + ' 的留言，可随时中途接起转为真人通话')
					: ('收到来自 ' + callerStr + ' 的 ' + (v.call_rat || '5G VoNR') + ' 来电');
			}
			if (ansBtn) ansBtn.textContent = vmAct ? '中途接起通话' : '接听来电';
			if (divVmBtn) divVmBtn.style.display = (cst === 'incoming' && !vmAct) ? '' : 'none';
		}

		this.syncDialBtnAppearance();
		this.syncAudioCardUi();

		// Tab badges & Voicemail list
		var unr = Number(v.vm_unread || 0);
		var tabVmBadge = document.getElementById('u60-tab-vm-badge');
		if (tabVmBadge) {
			tabVmBadge.style.display = unr > 0 ? 'inline-flex' : 'none';
			tabVmBadge.textContent = String(unr);
		}
		var footerVmLink = document.getElementById('u60-footer-vm-link');
		if (footerVmLink) {
			footerVmLink.textContent = unr > 0 ? ('查看语音信箱 (' + unr + ' 条未读)') : '管理语音信箱';
		}

		if (Array.isArray(v.voicemails)) {
			var vmCountBadge = document.getElementById('u60-vm-sec-badge');
			if (vmCountBadge) {
				vmCountBadge.textContent = unr > 0
					? ('未读 ' + unr + ' / 共 ' + v.voicemails.length + ' 条')
					: ('共 ' + v.voicemails.length + ' 条留言');
			}
			var vmSig = v.voicemails.map(function(m) { return m.id + ':' + (m.read ? '1' : '0'); }).join('|');
			var vmIdsSig = v.voicemails.map(function(m) { return m.id; }).join('|');
			if (vmSig !== this.lastVmSig) {
				var vbox = document.getElementById('u60-vc-vm-box');
				var playingAud = false;
				if (vbox) {
					vbox.querySelectorAll('audio').forEach(function(a) {
						if (!a.paused && !a.ended) playingAud = true;
					});
				}
				if (vbox && playingAud && vmIdsSig === this.lastVmIdsSig) {
					var readMap = {};
					v.voicemails.forEach(function(m) { readMap[m.id] = !!m.read; });
					vbox.querySelectorAll('.u60-vm-card').forEach(function(c) {
						var cid = c.getAttribute('data-vmid') || '';
						if (cid in readMap) {
							c.style.borderColor = readMap[cid] ? 'var(--uv-border)' : 'rgba(239,68,68,0.4)';
						}
					});
					vbox.querySelectorAll('.u60-vm-badge').forEach(function(b) {
						var bid = b.getAttribute('data-vmid') || '';
						if (bid in readMap) {
							b.style.background = readMap[bid] ? '#64748b' : '#ef4444';
							b.textContent = readMap[bid] ? '已读' : '新留言';
						}
					});
					this.lastVmSig = vmSig;
				} else {
					this.lastVmSig = vmSig;
					this.lastVmIdsSig = vmIdsSig;
					if (vbox) dom.content(vbox, this.buildVoicemailList(v.voicemails));
				}
			}
		}

		if (Array.isArray(v.history)) {
			var hSig = (this.histFilter || 'all') + '|' + v.history.length + ':' + (v.history[0] ? (v.history[0].time + v.history[0].number + v.history[0].duration_sec) : '');
			if (hSig !== this.lastHistSig) {
				this.lastHistSig = hSig;
				var hbox = document.getElementById('u60-vc-hist-box');
				if (hbox) dom.content(hbox, this.buildHistList(v.history));
			}
		}
	},

	refreshVoice: function() {
		var self = this;
		return fs.exec('/usr/bin/u60-ctl', [ 'voice-status' ]).then(function(res) {
			var v = {};
			try { v = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
			self.updateLiveUi(v);
		});
	},

	saveAllConfig: function(toastMsg) {
		var self = this;
		var getChk = function(id, defVal) {
			var el = document.getElementById(id);
			return el ? !!el.checked : defVal;
		};
		var getVal = function(id, defVal) {
			var el = document.getElementById(id);
			return el ? el.value : defVal;
		};
		var cfg = {
			enabled: getChk('u60-vc-master-en', true),
			sip_enabled: getChk('u60-sip-en', true),
			sip_user: String(getVal('u60-sip-user', '1001')).trim() || '1001',
			sip_pass: String(getVal('u60-sip-pass', '')).trim(),
			sip_lan_trust: getChk('u60-sip-trust', false),
			bark_incoming: getChk('u60-vc-bark-in', false),
			bark_missed: getChk('u60-vc-bark-miss', true),
			vm_enabled: getChk('u60-vm-en', true),
			vm_ring_sec: Number(getVal('u60-vm-ring', '20') || 20),
			vm_carrier_num: String(getVal('u60-vm-cnum', '')).trim(),
			volume: Number(getVal('u60-vc-vol', '85') || 85)
		};
		return fs.exec('/usr/bin/u60-ctl', [ 'voice-set', JSON.stringify(cfg) ]).then(function(res) {
			var j = {};
			try { j = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
			self.updateLiveUi(j);
			if (toastMsg) toastInfo(toastMsg);
		});
	},

	render: function(vInit) {
		var self = this;
		var v = vInit || {};
		self.lastVoice = v;
		self.activeTab = 'phone';
		self.histFilter = 'all';
		self.contactSearch = '';
		self.contacts = loadContacts();
		self.lastVmSig = null;
		self.lastVmIdsSig = Array.isArray(v.voicemails) ? v.voicemails.map(function(m) { return m.id; }).join('|') : '';
		self.lastHistSig = null;

		gVoiceAudio.onUiSync = function() {
			self.syncDialBtnAppearance();
			self.syncAudioCardUi();
		};

		var host = location.hostname || '192.168.0.1';
		var secOk = !!window.isSecureContext;
		var ringSecVal = String(v.vm_ring_sec != null ? v.vm_ring_sec : 20);
		var unrInit = Number(v.vm_unread || 0);

		poll.add(function() {
			return self.refreshVoice();
		}, 2);

		var wrapper = E('div', { 'id': 'u60-voice-app', 'class': detectDarkTheme() ? 'uv-dark' : '' }, [
			E('style', {}, [ VOICE_CSS ])
		]);

		// Top Navigation Tabs
		var tabBar = E('div', { 'class': 'uv-tabs' }, [
			E('button', {
				'class': 'uv-tab-btn is-active',
				'data-uv-tab': 'phone',
				'click': function() { self.switchTab('phone'); }
			}, [ '网页电话' ]),
			E('button', {
				'class': 'uv-tab-btn',
				'data-uv-tab': 'voicemail',
				'click': function() { self.switchTab('voicemail'); }
			}, [
				'语音信箱',
				E('span', {
					'id': 'u60-tab-vm-badge',
					'class': 'uv-tab-badge',
					'style': unrInit > 0 ? '' : 'display:none;'
				}, [ String(unrInit) ])
			]),
			E('button', {
				'class': 'uv-tab-btn',
				'data-uv-tab': 'contacts',
				'click': function() { self.switchTab('contacts'); }
			}, [ '联系人' ]),
			E('button', {
				'class': 'uv-tab-btn',
				'data-uv-tab': 'history',
				'click': function() { self.switchTab('history'); }
			}, [ '通话记录' ]),
			E('button', {
				'class': 'uv-tab-btn',
				'data-uv-tab': 'settings',
				'click': function() { self.switchTab('settings'); }
			}, [ 'SIP 分机 & 设置' ])
		]);
		wrapper.appendChild(tabBar);

		var body = E('div', { 'class': 'uv-body' });
		wrapper.appendChild(body);

		// =====================================================================
		// PANE 1: 网页电话 (Web Phone - Reference Two-Column Layout)
		// =====================================================================
		var panePhone = E('div', { 'class': 'uv-pane', 'data-uv-pane': 'phone' }, [
			E('div', { 'class': 'uv-page-head' }, [
				E('div', {}, [
					E('div', { 'class': 'uv-page-title' }, [ '网页电话' ]),
					E('p', { 'class': 'uv-page-sub' }, [ '通过当前浏览器的麦克风和扬声器接打 5G VoNR / VoLTE 蜂窝电话。' ])
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' }, [
					E('span', { 'id': 'u60-vc-ims-pill', 'class': 'uv-pill' }, [
						E('span', { 'class': 'uv-dot' }),
						v.ims_voice_full ? ((v.ims_tech === 'VoNR/VoLTE' ? '5G VoNR' : (v.ims_tech || '5G VoNR')) + ' 已就绪') : 'IMS 检测中'
					]),
					E('span', { 'id': 'u60-vc-sip-pill', 'class': 'uv-pill' }, [
						E('span', { 'class': 'uv-dot' }),
						v.sip_registered ? 'SIP 在线' : 'SIP 未注册'
					])
				])
			]),

			!secOk ? E('div', {
				'style': 'margin-bottom:18px;padding:12px 16px;border-radius:12px;background:rgba(245,158,11,0.10);border:1px solid rgba(245,158,11,0.32);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;'
			}, [
				E('span', { 'style': 'font-size:13px;color:var(--uv-text);' }, [ '当前为 HTTP 访问，浏览器安全策略要求在 HTTPS 下启用网页麦克风。' ]),
				E('button', {
					'class': 'uv-btn uv-btn-primary',
					'style': 'height:34px;font-size:12.5px;',
					'click': function() {
						location.href = 'https://' + location.hostname + location.pathname + location.search + location.hash;
					}
				}, [ '切换至 HTTPS 安全连接' ])
			]) : '',

			E('div', { 'class': 'uv-phone-grid' }, [
				// Left Card: Dialer
				E('div', { 'class': 'uv-card uv-dial-card' }, [
					// Dynamic Incoming / Voicemail Banner
					E('div', { 'id': 'u60-ring-banner', 'class': 'uv-ring-banner', 'style': 'display:none;' }, [
						E('div', { 'id': 'u60-ring-banner-txt', 'style': 'font-size:13.5px;font-weight:600;' }, [ '收到来电' ]),
						E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;' }, [
							E('button', {
								'id': 'u60-vc-ans-btn',
								'class': 'uv-btn uv-btn-success',
								'style': 'flex:1;',
								'click': function() {
									gVoiceAudio.dialGuardUntil = Date.now() + 6000;
									var audP = window.isSecureContext
										? startLuciWebAudio(function(j) { self.updateLiveUi(j); }, gVoiceAudio.manualHold)
										: Promise.resolve(false);
									return fs.exec('/usr/bin/u60-ctl', [ 'voice-answer' ]).then(function() {
										gVoiceAudio.dialGuardUntil = Date.now() + 6000;
										return audP;
									}).then(function() {
										return self.refreshVoice();
									});
								}
							}, [ '接听来电' ]),
							E('button', {
								'id': 'u60-vc-divert-vm-btn',
								'class': 'uv-btn',
								'click': function() {
									return fs.exec('/usr/bin/u60-ctl', [ 'voice-divert-vm' ]).then(function() {
										toastInfo('已将来电转入语音信箱自动答录');
										return self.refreshVoice();
									});
								}
							}, [ '转语音信箱' ])
						])
					]),

					E('div', { 'class': 'uv-dial-main' }, [
						// Status Header
						E('div', { 'class': 'uv-dial-status' }, [
							E('div', { 'id': 'u60-dial-circle', 'class': 'uv-status-circle' }, [
								makeSvg(ICONS.phone, 20)
							]),
							E('div', {}, [
								E('div', { 'id': 'u60-dial-status-title', 'style': 'font-size:16px;font-weight:700;color:var(--uv-text);' }, [
									callLabel(v.call_state || 'idle', !!v.vm_active, gVoiceAudio.active)
								]),
								E('div', { 'id': 'u60-dial-slot-sub', 'style': 'font-size:12.5px;color:var(--uv-muted);margin-top:2px;' }, [
									v.own_number
										? (v.own_number + (v.ims_voice_full ? (' · ' + (v.ims_tech === 'VoNR/VoLTE' ? '5G VoNR' : (v.ims_tech || '5G VoNR'))) : ''))
										: (v.ims_voice_full ? ((v.ims_tech === 'VoNR/VoLTE' ? '5G VoNR' : (v.ims_tech || '5G VoNR')) + ' 已就绪') : '5G VoNR / VoLTE 语音通道')
								])
							])
						]),

						// Phone Number Input
						E('div', { 'class': 'uv-num-wrap' }, [
							E('div', { 'class': 'uv-num-label-row' }, [
								E('span', {}, [ '电话号码' ]),
								E('span', { 'id': 'u60-vc-matched-contact', 'style': 'color:var(--uv-primary);font-weight:600;' }, [])
							]),
							E('div', { 'class': 'uv-num-row' }, [
								E('button', {
									'class': 'uv-text-btn',
									'title': '退格',
									'click': function() {
										var inp = document.getElementById('u60-vc-num');
										if (inp && inp.value) {
											inp.value = inp.value.slice(0, -1);
											self.syncDialBtnAppearance();
										}
									}
								}, [ makeSvg(ICONS.backspace, 16) ]),
								E('input', {
									'id': 'u60-vc-num',
									'class': 'uv-num-input',
									'type': 'tel',
									'placeholder': '电话号码',
									'autocomplete': 'off',
									'input': function() { self.syncDialBtnAppearance(); },
									'keydown': function(ev) {
										if (ev.key === 'Enter') {
											ev.preventDefault();
											self.triggerDialOrHangup();
										}
									}
								}),
								E('button', {
									'class': 'uv-text-btn',
									'click': function() {
										var inp = document.getElementById('u60-vc-num');
										if (inp) {
											inp.value = '';
											self.syncDialBtnAppearance();
											inp.focus();
										}
									}
								}, [ '清空' ])
							])
						]),

						// 3x4 Keypad
						E('div', { 'class': 'uv-keypad' },
							KEYPAD_ITEMS.map(function(item) {
								return E('button', {
									'class': 'uv-key',
									'type': 'button',
									'click': function() {
										var inp = document.getElementById('u60-vc-num');
										if (inp) {
											inp.value += item.d;
											self.syncDialBtnAppearance();
										}
										playLocalKeyTone(item.d);
										var curSt = (self.lastVoice && self.lastVoice.call_state) || 'idle';
										if ([ 'dialing', 'alerting', 'active' ].indexOf(curSt) >= 0) {
											fs.exec('/usr/bin/u60-ctl', [ 'voice-dtmf', item.d ]);
										}
									}
								}, [
									E('span', { 'class': 'uv-key-d' }, [ item.d ]),
									E('span', { 'class': 'uv-key-sub' }, [ item.sub ])
								]);
							})
						),

						E('div', { 'style': 'text-align:center;font-size:12px;color:var(--uv-muted);margin-bottom:14px;' }, [
							'输入电话号码；通话中可发送按键音。'
						]),

						// Primary Dial / Hangup Pill Button
						E('button', {
							'id': 'u60-vc-dial-btn',
							'class': 'uv-dial-pill is-soft',
							'type': 'button',
							'click': function() { self.triggerDialOrHangup(); }
						}, [
							makeSvg(ICONS.phone, 17),
							'拨号'
						])
					]),

					// Bottom Quick Navigation Buttons
					E('div', { 'class': 'uv-sub-actions' }, [
						E('button', {
							'class': 'uv-btn',
							'type': 'button',
							'click': function() { self.switchTab('contacts'); }
						}, [ makeSvg(ICONS.users, 15), '联系人' ]),
						E('button', {
							'class': 'uv-btn',
							'type': 'button',
							'click': function() { self.switchTab('history'); }
						}, [ makeSvg(ICONS.history, 15), '通话记录' ])
					])
				]),

				// Right Card: Audio Connection & Track Controls
				E('div', { 'class': 'uv-card uv-audio-card' }, [
					E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:6px;' }, [
						E('div', { 'style': 'display:flex;align-items:center;gap:8px;font-size:16px;font-weight:700;' }, [
							makeSvg(ICONS.mic, 18),
							'音频连接'
						]),
						E('span', { 'id': 'u60-audio-conn-pill', 'class': 'uv-pill' }, [
							E('span', { 'class': 'uv-dot' }),
							'未连接'
						])
					]),
					E('p', { 'style': 'margin:0 0 16px 0;font-size:12.5px;color:var(--uv-muted);' }, [
						'连接当前浏览器的麦克风与扬声器（拨号或接听时也会自动连接）。'
					]),

					E('div', { 'style': 'display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:4px;' }, [
						E('button', {
							'id': 'u60-btn-audio-conn',
							'class': 'uv-btn uv-btn-primary',
							'type': 'button',
							'click': function() {
								startLuciWebAudio(function(j) { self.updateLiveUi(j); }, true);
							}
						}, [ '连接麦克风' ]),
						E('button', {
							'id': 'u60-btn-audio-disc',
							'class': 'uv-btn',
							'type': 'button',
							'disabled': true,
							'click': function() {
								stopLuciWebAudio();
								toastInfo('已断开网页麦克风音频连接');
							}
						}, [ '断开连接' ])
					]),

					// Mic Input Track Card
					E('div', { 'class': 'uv-track-card' }, [
						E('div', { 'class': 'uv-track-top' }, [
							E('span', { 'style': 'font-weight:600;' }, [ '麦克风输入' ]),
							E('span', { 'id': 'u60-mic-track-state', 'style': 'font-size:12px;color:var(--uv-muted);' }, [ '暂无音轨' ])
						]),
						E('div', { 'class': 'uv-track-row' }, [
							E('div', { 'class': 'uv-meter' }, [
								E('div', { 'id': 'u60-meter-ul', 'class': 'uv-meter-fill' })
							]),
							E('button', {
								'id': 'u60-btn-mic-mute',
								'class': 'uv-btn',
								'style': 'height:32px;padding:0 12px;font-size:12px;',
								'type': 'button',
								'click': function() {
									var cur = !!(self.lastVoice && self.lastVoice.muted) || gVoiceAudio.localMicMuted;
									var next = !cur;
									gVoiceAudio.localMicMuted = next;
									fs.exec('/usr/bin/u60-ctl', [ 'voice-mute', next ? '1' : '0' ]).then(function() {
										return self.refreshVoice();
									});
									self.syncAudioCardUi();
								}
							}, [ '关闭麦克风' ])
						])
					]),

					// Speaker Output Track Card
					E('div', { 'class': 'uv-track-card' }, [
						E('div', { 'class': 'uv-track-top' }, [
							E('span', { 'style': 'font-weight:600;' }, [ '扬声器输出' ]),
							E('span', { 'id': 'u60-spk-track-state', 'style': 'font-size:12px;color:var(--uv-muted);' }, [ '暂无音轨' ])
						]),
						E('div', { 'class': 'uv-track-row' }, [
							E('div', { 'class': 'uv-meter' }, [
								E('div', { 'id': 'u60-meter-dl', 'class': 'uv-meter-fill' })
							]),
							E('button', {
								'id': 'u60-btn-spk-mute',
								'class': 'uv-btn',
								'style': 'height:32px;padding:0 12px;font-size:12px;',
								'type': 'button',
								'click': function() {
									gVoiceAudio.spkMuted = !gVoiceAudio.spkMuted;
									self.syncAudioCardUi();
								}
							}, [ '关闭扬声器' ])
						])
					]),

					// Collapsible Accordions
					E('details', { 'class': 'uv-details' }, [
						E('summary', {}, [ '通话音频增益与参数' ]),
						E('div', { 'style': 'padding-top:10px;display:flex;flex-direction:column;gap:8px;font-size:12.5px;color:var(--uv-muted);' }, [
							E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;' }, [
								E('span', {}, [ '硬件 DSP 通话音量增益' ]),
								E('b', { 'id': 'u60-vol-val-lbl', 'style': 'color:var(--uv-text);' }, [ String(v.volume || 85) + '%' ])
							]),
							E('input', {
								'id': 'u60-vc-vol',
								'type': 'range',
								'min': '5',
								'max': '100',
								'value': String(v.volume || 85),
								'style': 'width:100%;accent-color:var(--uv-primary);',
								'input': function(ev) {
									var lbl = document.getElementById('u60-vol-val-lbl');
									if (lbl) lbl.textContent = ev.target.value + '%';
								},
								'change': function() {
									self.saveAllConfig('已更新 DSP 通话音量增益');
								}
							}),
							E('div', {}, [ '采样规格：8000 Hz / 16-bit 单声道 PCM · 浏览器回声消除 (AEC) 与降噪已默认开启。' ])
						])
					]),

					E('details', { 'class': 'uv-details' }, [
						E('summary', {}, [ '开始通话前' ]),
						E('div', { 'style': 'padding-top:8px;font-size:12.5px;line-height:1.65;color:var(--uv-muted);' }, [
							'1. 网页直连麦克风需使用 HTTPS 访问本页并允许麦克风权限；',
							E('br'),
							'2. 来电超过设定秒数无人接听时，会自动转入本机语音信箱录制留言；',
							E('br'),
							'3. 也可在手机或电脑上注册本机 SIP 分机（UDP 5060）后台常驻接打电话。'
						])
					]),

					E('div', { 'style': 'margin-top:auto;padding-top:14px;border-top:1px solid var(--uv-border);display:flex;flex-direction:column;gap:6px;' }, [
						E('a', {
							'id': 'u60-footer-vm-link',
							'href': '#',
							'style': 'font-size:13px;font-weight:600;color:var(--uv-primary);text-decoration:none;',
							'click': function(ev) {
								ev.preventDefault();
								self.switchTab('voicemail');
							}
						}, [ unrInit > 0 ? ('查看语音信箱 (' + unrInit + ' 条未读)') : '管理语音信箱' ]),
						E('span', { 'style': 'font-size:12px;color:var(--uv-muted);' }, [ '通话期间请保持此页面打开。' ])
					])
				])
			])
		]);
		body.appendChild(panePhone);

		// =====================================================================
		// PANE 2: 语音信箱 (Voicemail Center)
		// =====================================================================
		var paneVm = E('div', { 'class': 'uv-pane', 'data-uv-pane': 'voicemail', 'style': 'display:none;' }, [
			E('div', { 'class': 'uv-page-head' }, [
				E('div', {}, [
					E('div', { 'class': 'uv-page-title' }, [ '语音信箱' ]),
					E('p', { 'class': 'uv-page-sub' }, [ '无人接听来电本地自动答录与 WAV 语音留言管理（正常接听或去电绝不录音）。' ])
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' }, [
					E('span', { 'id': 'u60-vm-sec-badge', 'class': 'uv-pill' }, [
						'共 ' + ((v.voicemails && v.voicemails.length) || 0) + ' 条留言'
					]),
					E('button', {
						'class': 'uv-btn',
						'click': function() {
							return fs.exec('/usr/bin/u60-ctl', [ 'voice-vm-read', 'all' ]).then(function(res) {
								var j = {};
								try { j = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
								self.lastVmSig = '';
								self.updateLiveUi(j);
								toastInfo('已将所有留言标为已读');
							});
						}
					}, [ '全部标为已读' ]),
					E('button', {
						'class': 'uv-btn uv-btn-danger',
						'click': function() {
							return fs.exec('/usr/bin/u60-ctl', [ 'voice-vm-delete', 'all' ]).then(function(res) {
								var j = {};
								try { j = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
								self.lastVmSig = '';
								self.lastVmIdsSig = '';
								self.updateLiveUi(j);
								toastInfo('已清空全部语音留言');
							});
						}
					}, [ '清空留言' ])
				])
			]),

			E('div', { 'class': 'uv-card', 'style': 'margin-bottom:18px;padding:18px 20px;' }, [
				E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit, minmax(210px, 1fr));gap:14px;align-items:end;' }, [
					E('label', { 'style': 'display:inline-flex;align-items:center;gap:8px;font-weight:600;font-size:14px;cursor:pointer;height:38px;' }, [
						E('input', { 'id': 'u60-vm-en', 'type': 'checkbox', 'checked': (v.vm_enabled !== false) ? '' : null }),
						'启用无人接听自动答录'
					]),
					E('div', {}, [
						E('label', { 'style': 'display:block;font-size:12px;color:var(--uv-muted);margin-bottom:5px;' }, [ '转入语音信箱振铃等待时长' ]),
						E('select', { 'id': 'u60-vm-ring', 'class': 'uv-select' }, [
							E('option', { 'value': '0',  'selected': ringSecVal === '0'  ? '' : null }, [ '立即转入 (0 秒 · 免打扰)' ]),
							E('option', { 'value': '15', 'selected': ringSecVal === '15' ? '' : null }, [ '响铃 15 秒未接后转入' ]),
							E('option', { 'value': '20', 'selected': ringSecVal === '20' ? '' : null }, [ '响铃 20 秒未接后转入 (推荐)' ]),
							E('option', { 'value': '30', 'selected': ringSecVal === '30' ? '' : null }, [ '响铃 30 秒未接后转入' ]),
							E('option', { 'value': '45', 'selected': ringSecVal === '45' ? '' : null }, [ '响铃 45 秒未接后转入' ])
						])
					]),
					E('div', {}, [
						E('label', { 'style': 'display:block;font-size:12px;color:var(--uv-muted);margin-bottom:5px;' }, [ '运营商语音信箱接入号 (选填)' ]),
						E('input', { 'id': 'u60-vm-cnum', 'class': 'uv-input', 'placeholder': '如 13800100186', 'value': v.vm_carrier_num || '' })
					]),
					E('button', {
						'class': 'uv-btn uv-btn-primary',
						'click': function() { self.saveAllConfig('语音信箱配置已保存'); }
					}, [ '保存答录设置' ])
				])
			]),

			E('div', { 'id': 'u60-vc-vm-box' }, [ self.buildVoicemailList(v.voicemails || []) ])
		]);
		body.appendChild(paneVm);

		// =====================================================================
		// PANE 3: 联系人 (Quick Contacts)
		// =====================================================================
		var paneContacts = E('div', { 'class': 'uv-pane', 'data-uv-pane': 'contacts', 'style': 'display:none;' }, [
			E('div', { 'class': 'uv-page-head' }, [
				E('div', {}, [
					E('div', { 'class': 'uv-page-title' }, [ '联系人' ]),
					E('p', { 'class': 'uv-page-sub' }, [ '管理常用电话号码，来电振铃、语音信箱与通话记录将自动匹配联系人姓名。' ])
				]),
				E('div', { 'style': 'min-width:220px;' }, [
					E('input', {
						'class': 'uv-input',
						'placeholder': '搜索姓名或号码...',
						'input': function(ev) {
							self.contactSearch = ev.target.value || '';
							self.renderContactsSection();
						}
					})
				])
			]),

			E('div', { 'class': 'uv-card', 'style': 'margin-bottom:18px;padding:18px 20px;' }, [
				E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit, minmax(190px, 1fr));gap:12px;align-items:end;' }, [
					E('div', {}, [
						E('label', { 'style': 'display:block;font-size:12px;color:var(--uv-muted);margin-bottom:5px;' }, [ '联系人姓名' ]),
						E('input', { 'id': 'u60-ct-name', 'class': 'uv-input', 'placeholder': '例如：家里 / 快递' })
					]),
					E('div', {}, [
						E('label', { 'style': 'display:block;font-size:12px;color:var(--uv-muted);margin-bottom:5px;' }, [ '电话号码' ]),
						E('input', { 'id': 'u60-ct-num', 'class': 'uv-input', 'type': 'tel', 'placeholder': '输入手机号或固话' })
					]),
					E('div', {}, [
						E('label', { 'style': 'display:block;font-size:12px;color:var(--uv-muted);margin-bottom:5px;' }, [ '备注 (选填)' ]),
						E('input', { 'id': 'u60-ct-note', 'class': 'uv-input', 'placeholder': '选填备注说明' })
					]),
					E('button', {
						'class': 'uv-btn uv-btn-primary',
						'click': function() {
							var nEl = document.getElementById('u60-ct-name');
							var pEl = document.getElementById('u60-ct-num');
							var mEl = document.getElementById('u60-ct-note');
							var name = (nEl && nEl.value || '').trim();
							var num = (pEl && pEl.value || '').trim();
							var note = (mEl && mEl.value || '').trim();
							if (!name || !num) {
								toastInfo('请填写联系人姓名与电话号码', 'warning');
								return;
							}
							self.contacts.unshift({
								id: 'c_' + Date.now(),
								name: name,
								number: num,
								note: note
							});
							saveContacts(self.contacts);
							if (nEl) nEl.value = '';
							if (pEl) pEl.value = '';
							if (mEl) mEl.value = '';
							self.renderContactsSection();
							self.lastVmSig = '';
							self.lastHistSig = '';
							self.updateLiveUi(self.lastVoice);
							toastInfo('已添加联系人：' + name);
						}
					}, [ '添加联系人' ])
				])
			]),

			E('div', { 'id': 'u60-vc-contacts-box' }, [ self.buildContactsBox() ])
		]);
		body.appendChild(paneContacts);

		// =====================================================================
		// PANE 4: 通话记录 (Call History)
		// =====================================================================
		var histFilters = [
			{ id: 'all', label: '全部通话' },
			{ id: 'missed', label: '未接来电' },
			{ id: 'in', label: '呼入通话' },
			{ id: 'out', label: '呼出通话' },
			{ id: 'vm', label: '语音留言' }
		];
		var paneHist = E('div', { 'class': 'uv-pane', 'data-uv-pane': 'history', 'style': 'display:none;' }, [
			E('div', { 'class': 'uv-page-head' }, [
				E('div', {}, [
					E('div', { 'class': 'uv-page-title' }, [ '通话记录' ]),
					E('p', { 'class': 'uv-page-sub' }, [ '最近 5G VoNR / VoLTE 去电、来电及语音信箱应答历史记录。' ])
				]),
				E('div', { 'style': 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;' }, [
					E('button', {
						'class': 'uv-btn uv-btn-danger',
						'click': function() {
							return fs.exec('/usr/bin/u60-ctl', [ 'voice-clear-history' ]).then(function(res) {
								var j = {};
								try { j = JSON.parse((res && res.stdout) || '{}'); } catch (e) {}
								self.lastHistSig = '';
								self.updateLiveUi(j);
								toastInfo('通话记录已清空');
							});
						}
					}, [ '清空通话记录' ])
				])
			]),

			E('div', { 'class': 'uv-filter-bar', 'style': 'margin-bottom:16px;' },
				histFilters.map(function(f) {
					return E('button', {
						'class': 'uv-chip' + (f.id === 'all' ? ' is-active' : ''),
						'data-hist-chip': f.id,
						'click': function(ev) {
							self.histFilter = f.id;
							var chips = document.querySelectorAll('#u60-voice-app [data-hist-chip]');
							for (var k = 0; k < chips.length; k++)
								chips[k].classList.toggle('is-active', chips[k] === ev.currentTarget);
							self.lastHistSig = '';
							var hbox = document.getElementById('u60-vc-hist-box');
							if (hbox) dom.content(hbox, self.buildHistList((self.lastVoice && self.lastVoice.history) || []));
						}
					}, [ f.label ]);
				})
			),

			E('div', { 'id': 'u60-vc-hist-box' }, [ self.buildHistList(v.history || []) ])
		]);
		body.appendChild(paneHist);

		// =====================================================================
		// PANE 5: SIP 分机 & 设置 (SIP Gateway, Bark Push & Master Switch)
		// =====================================================================
		var paneSettings = E('div', { 'class': 'uv-pane', 'data-uv-pane': 'settings', 'style': 'display:none;' }, [
			E('div', { 'class': 'uv-page-head' }, [
				E('div', {}, [
					E('div', { 'class': 'uv-page-title' }, [ 'SIP 分机网关 & 语音服务设置' ]),
					E('p', { 'class': 'uv-page-sub' }, [ '配置骁龙 X75 基带语音总开关、标准 SIP 软电话服务器（UDP 5060）与 Bark 消息推送。' ])
				])
			]),

			E('div', { 'style': 'display:flex;flex-direction:column;gap:18px;' }, [
				// IMS Registration Status & Re-register Card
				E('div', { 'class': 'uv-card' }, [
					E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:8px;' }, [
						E('div', { 'style': 'font-size:16px;font-weight:700;' }, [ 'IMS 语音注册状态与控制' ]),
						E('button', {
							'class': 'uv-btn uv-btn-primary',
							'id': 'u60-ims-switch-enable',
							'type': 'button',
							'click': function() { return self.readImsSwitch(true); }
						}, [ '开启 IMS 注册' ])
					]),
					E('div', { 'style': 'display:flex;gap:24px;flex-wrap:wrap;font-size:13.5px;margin-bottom:6px;' }, [
						E('span', {}, [ '基带注册开关：', E('strong', { 'id': 'u60-ims-switch-value' }, [ '读取中…' ]) ]),
						E('span', {}, [ '运营商注册状态：', E('strong', { 'id': 'u60-ims-registration-state' }, [
							v.enabled === false ? '语音服务已关闭' : ([ '未注册', '注册中', '已注册', '受限注册' ][v.ims_registration_status] || '等待基带回报')
						]) ])
					]),
					E('p', { 'style': 'margin:0;font-size:13px;color:var(--uv-muted);line-height:1.6;' }, [
						'当切卡、漫游或运营商 IMS 会话失步导致语音无法拨打时，可点击右侧按钮触发基带重新向运营商 IMS 核心网发起注册。'
					])
				]),

				// Master Switch Card
				E('div', { 'class': 'uv-card' }, [
					E('div', { 'style': 'display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px;margin-bottom:8px;' }, [
						E('div', { 'style': 'font-size:16px;font-weight:700;' }, [ '蜂窝语音通话总开关' ]),
						E('label', { 'style': 'display:inline-flex;align-items:center;gap:8px;font-weight:600;cursor:pointer;' }, [
							E('input', {
								'id': 'u60-vc-master-en',
								'type': 'checkbox',
								'checked': (v.enabled !== false) ? '' : null,
								'change': function(ev) {
									var en = ev.target.checked;
									toastInfo(en ? '正在启用基带 5G VoNR/VoLTE 与 AudioReach DSP 语音服务...' : '正在关闭语音模块并恢复纯流量卡模式...');
									return fs.exec('/usr/bin/u60-ctl', [ 'voice-toggle', en ? '1' : '0' ]).then(function() {
										return self.refreshVoice();
									});
								}
							}),
							'启用蜂窝语音通话功能'
						])
					]),
					E('p', { 'style': 'margin:0 0 12px 0;font-size:13px;color:var(--uv-muted);line-height:1.6;' }, [
						'开启后自动激活骁龙 X75 原生 IMS 5G VoNR / 4G VoLTE 注册与 AudioReach DSP 音频桥接；若使用纯流量物联卡，关闭此开关即可恢复仅数据/短信模式。'
					]),
					E('div', { 'style': 'padding-top:10px;border-top:1px solid var(--uv-border, rgba(148,163,184,0.2));' }, [
						E('label', { 'style': 'display:inline-flex;align-items:center;gap:8px;font-size:13.5px;font-weight:600;cursor:pointer;' }, [
							E('input', {
								'id': 'u60-vc-prefer-data',
								'type': 'checkbox',
								'checked': (v.prefer_data !== false) ? '' : null,
								'change': function(ev) {
									var box = ev.target;
									var cfg = { prefer_data: box.checked };
									box.disabled = true;
									fs.exec('/usr/bin/u60-ctl', [ 'voice-set', JSON.stringify(cfg) ]).then(function(res) {
										var state = JSON.parse((res && res.stdout) || '{}');
										if (!res || res.code || !state.ok || state.prefer_data !== cfg.prefer_data)
											throw Error();
										self.updateLiveUi(state);
										toastInfo(cfg.prefer_data ? '已设为数据中心优先（抑制语音回落 4G）' : '已恢复标准语音优先选网策略');
									}).catch(function() {
										box.checked = !cfg.prefer_data;
										ui.addNotification(null, E('p', '未能保存语音偏好设置'), 'danger');
									}).finally(function() { box.disabled = false; });
								}
							}),
							'优先维持 5G SA 数据驻留（抑制基带为语音回落 4G）'
						])
					])
				]),

				// SIP & Bark Card
				E('div', { 'class': 'uv-card' }, [
					E('div', { 'style': 'font-size:16px;font-weight:700;margin-bottom:6px;' }, [ '标准 SIP 软电话服务器 & Bark 推送' ]),
					E('p', { 'style': 'margin:0 0 16px 0;font-size:13px;color:var(--uv-muted);' }, [
						'支持 Linphone、Groundwire、MicroSIP、Zoiper 等标准客户端通过局域网 UDP G.711 (PCMU/PCMA) + RFC4733 DTMF 注册分机收发电话。'
					]),
					E('div', { 'style': 'display:grid;grid-template-columns:repeat(auto-fit, minmax(220px, 1fr));gap:14px;margin-bottom:16px;' }, [
						E('div', {}, [
							E('label', { 'style': 'display:block;font-size:12px;color:var(--uv-muted);margin-bottom:5px;' }, [ 'SIP 服务器地址 (Domain / Proxy)' ]),
							E('div', { 'style': 'display:flex;gap:6px;' }, [
								E('input', { 'class': 'uv-input', 'readonly': true, 'value': host + ':' + (v.sip_port || 5060), 'style': 'font-family:monospace;' }),
								E('button', {
									'class': 'uv-btn',
									'click': function() {
										if (navigator.clipboard) navigator.clipboard.writeText(host + ':' + (v.sip_port || 5060));
										toastInfo('已复制 SIP 服务器地址');
									}
								}, [ '复制' ])
							])
						]),
						E('div', {}, [
							E('label', { 'style': 'display:block;font-size:12px;color:var(--uv-muted);margin-bottom:5px;' }, [ 'SIP 分机账号 (Username)' ]),
							E('input', { 'id': 'u60-sip-user', 'class': 'uv-input', 'value': v.sip_user || '1001', 'style': 'font-family:monospace;' })
						]),
						E('div', {}, [
							E('label', { 'style': 'display:block;font-size:12px;color:var(--uv-muted);margin-bottom:5px;' }, [ 'SIP 认证密码 (Password)' ]),
							E('div', { 'style': 'display:flex;gap:6px;' }, [
								E('input', { 'id': 'u60-sip-pass', 'class': 'uv-input', 'type': 'text', 'value': v.sip_pass || '', 'style': 'font-family:monospace;' }),
								E('button', {
									'class': 'uv-btn',
									'click': function() {
										var p = document.getElementById('u60-sip-pass');
										if (p && navigator.clipboard) navigator.clipboard.writeText(p.value);
										toastInfo('已复制 SIP 认证密码');
									}
								}, [ '复制' ])
							])
						])
					]),
					E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:20px;margin-bottom:18px;font-size:13.5px;' }, [
						E('label', { 'style': 'display:inline-flex;align-items:center;gap:7px;cursor:pointer;' }, [
							E('input', { 'id': 'u60-sip-en', 'type': 'checkbox', 'checked': (v.sip_enabled !== false) ? '' : null }),
							'启用 SIP 分机网关 (UDP 5060)'
						]),
						E('label', { 'style': 'display:inline-flex;align-items:center;gap:7px;cursor:pointer;' }, [
							E('input', { 'id': 'u60-sip-trust', 'type': 'checkbox', 'checked': v.sip_lan_trust ? '' : null }),
							'局域网免密直连模式'
						]),
						E('label', { 'style': 'display:inline-flex;align-items:center;gap:7px;cursor:pointer;' }, [
							E('input', { 'id': 'u60-vc-bark-in', 'type': 'checkbox', 'checked': v.bark_incoming ? '' : null }),
							'来电振铃实时消息推送'
						]),
						E('label', { 'style': 'display:inline-flex;align-items:center;gap:7px;cursor:pointer;' }, [
							E('input', { 'id': 'u60-vc-bark-miss', 'type': 'checkbox', 'checked': (v.bark_missed !== false) ? '' : null }),
							'未接来电与语音信箱新留言实时消息推送'
						])
					]),
					E('button', {
						'class': 'uv-btn uv-btn-primary',
						'click': function() { self.saveAllConfig('SIP 分机与推送设置已保存'); }
					}, [ '保存全部配置' ])
				])
			])
		]);
		body.appendChild(paneSettings);

		window.setTimeout(function() { self.updateLiveUi(v); }, 40);
		return wrapper;
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
