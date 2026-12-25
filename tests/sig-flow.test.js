// Run with node tests/sig-flow.test.js from the repository root.
'use strict';
const assert = require('node:assert/strict');
const {buildFlow,quality,source,renderMetrics} = require('../rootfs-overlay/www/u60/sig-flow.js');
const r = (seq, name, dir='uplink', more={}) => ({seq, capture_id:'one', recv_mono_ms:1000+seq,
  rat:'NR', layer:'RRC', direction:dir, decoded:true, name, ...more});
const nas = (seq, name, direction='uplink', more={}) => r(seq,name,direction,{layer:'NAS',channel:'5GMM',...more});
const a = r(1,'rrcSetupRequest');
const b = r(2,'rrcSetup','downlink',{rrc_tx:0});
const c = r(4,'rrcSetupComplete / Registration request','uplink',{rrc_name:'rrcSetupComplete',rrc_tx:0,
  embedded_nas:[{name:'Registration request',protocol:'5GMM',decoded:true,direct_seq:3}]});
const direct = nas(3,'Registration request','uplink',{parent_seq:4});
const accept = nas(5,'Registration accept','downlink');
const complete = nas(6,'Registration complete');
const header = r(9,'RRC','unknown',{diag_observed:true});
let model = buildFlow([complete,header,b,c,accept,direct,a]);
assert.deepEqual(model.events.map(e=>e.seq),[1,2,4,4,5,6]);
assert.deepEqual(model.procedures.map(p=>p.status),['complete','complete']);
assert.equal(model.events[3].parentSeq,4);
assert.deepEqual(model.events[3].refs,[3]);
assert.equal(model.events[0].ms,0);
assert.equal(model.hiddenHeaders,1);
assert.equal(model.procedures[1].duration,2);
assert.equal(buildFlow([direct]).events.length,1); // parent fell outside the list
assert(!buildFlow([a,b,{...c,rrc_tx:1}]).procedures.some(p=>p.status==='complete'));
assert(!buildFlow([a,b,r(3,'rrcRelease','downlink'),c]).procedures.some(p=>p.status==='complete'));
assert(!buildFlow([direct,accept,{...complete,recv_mono_ms:22000}]).procedures.some(p=>p.status==='complete'));
assert(!buildFlow([direct,{...accept,capture_id:'two'},complete]).procedures.some(p=>p.status==='complete'));
assert(!buildFlow([direct,{...accept,direction:'uplink'},complete]).procedures.some(p=>p.status==='complete'));
for (const bad of [{truncated:true},{incomplete_segments:true},{decoded:false},{nas_encrypted:true},{diag_observed:true}])
  assert(!buildFlow([direct,{...accept,...bad},complete]).procedures.some(p=>p.status==='complete'));
assert.equal(buildFlow([direct,nas(5,'Registration reject','downlink')]).procedures[0].status,'rejected');
const enc = r(12,'ulInformationTransfer','uplink',{nas_encrypted:true,paired_plain_nas:true,inferred_name:'Registration complete',
  embedded_nas:[{name:'NAS',decoded:true,nas_encrypted:true,protocol:'5GMM'}]});
model=buildFlow([enc]);
assert.equal(model.events[0].level,'ok');
assert.equal(model.events[1].level,'warn');
assert.equal(model.procedures.length,0);
assert.match(model.events[0].hint,/非解密/);
const request = nas(1,'UL NAS transport','uplink',{outer_name:'UL NAS transport',inner_name:'PDU session establishment request',psi:1,pti:7});
const answer = nas(3,'DL NAS transport','downlink',{outer_name:'DL NAS transport',inner_name:'PDU session establishment accept',psi:1,pti:7,inner_seq:4});
const copy = nas(4,answer.inner_name,'downlink',{channel:'5GSM',psi:1,pti:7,parent_seq:3});
model = buildFlow([request,answer,copy]);
assert.equal(model.procedures.length,1);
assert.equal(model.procedures[0].status,'complete');
assert.equal(model.events[3].layer,'5GSM');
assert.deepEqual(model.events[3].refs,[4]);
assert(!buildFlow([request,{...answer,pti:9}]).procedures.some(p=>p.status==='complete'));
assert(!buildFlow([request,{...answer,psi:3}]).procedures.some(p=>p.status==='complete'));
assert(!buildFlow([request,{...answer,pti:null}]).procedures.some(p=>p.status==='complete'));
assert.deepEqual(buildFlow([r(7,'paging'),r(9,'measurementReport')]).events.map(e=>e.group),['寻呼','测量']);
assert.equal(source({source:'diag_dci'}),'DCI');
assert.equal(quality({truncated:true,rrc_prefix_type:'ueCapabilityInformation'})[0],'仅前缀识别');
const lte = [nas(1,'Attach request'),nas(2,'Attach accept','downlink'),nas(3,'Attach complete')].map(e=>({...e,rat:'LTE',channel:'EMM'}));
assert.equal(buildFlow(lte).procedures[0].status,'complete');
const {timeline,evidence} = require('../rootfs-overlay/www/u60/sig-flow.js');
const precise = buildFlow([
  {...a,recv_mono_us:1084321,clock_status:'estimated',modem_relative_us:3000,clock_epoch:0,clock_domain:'NR:zlog'},
  {...b,recv_mono_us:1084011,clock_status:'estimated',modem_relative_us:2000,clock_epoch:1,clock_domain:'NR:zlog'},
  {...c,recv_mono_us:1084100,qxdm_backstep:true,embedded_nas:[{...c.embedded_nas[0],
    direct_seq:undefined,evidence:'embedded',observation_seq:9,observation_link:'candidate'}]},
  {...header,recv_mono_us:1084900,candidate_parent_seq:4,candidate_name:'Registration request'}
]);
assert.deepEqual(precise.events.map(e=>e.seq),[2,4,4,1]);
assert.equal(precise.events[1].ms,0.089);
assert.match(precise.events[1].hint,/回退/);
assert.equal(precise.events[2].observationSeq,9);
assert.equal(precise.hiddenHeaders,1);
assert.equal(precise.counts.candidates,1);
assert.equal(precise.counts.embedded,1);
assert.deepEqual(timeline(precise.events,'seq').map(e=>e.seq),[1,2,4,4]);
assert.deepEqual(timeline(precise.events,'NR:zlog / 0').map(e=>e.seq),[1]);
assert.equal(timeline(precise.events,'NR:zlog / 1')[0].ms,2);
assert.match(evidence({...header,candidate_parent_seq:4,candidate_name:'Registration request'}),/非正文匹配/);
const netModel = buildFlow([{...header,network_events:[
  {source:'state_sample',at_us:1008000,baseline:true,changes:{registered:true,wan_up:false,wds_session:'ready46',pci:0}},
  {source:'wds_indication',at_us:1010000,status:'disconnected',family:4,reason:7}
]}]);
assert.equal(netModel.events.length,0);
assert.equal(netModel.procedures.length,0);
assert.deepEqual(netModel.network.map(n=>n.ms),[-1,1]);
assert.match(netModel.network[0].label,/已注册.*PCI 0.*双栈.*WAN 未就绪/);
assert.match(netModel.network[1].label,/已断开.*原因码 7/);
const radio = {summary:'measId 3',measurement:{id:3,cells:[]},match:{report_seq:1,event:'A3'}};
model = buildFlow([r(1,'rrcReconfiguration','downlink'),r(2,'measurementReport','uplink',{radio})]);
assert.equal(model.events[1].radio.match.event,'A3');
assert.match(evidence({...a,radio}),/measId 3/);
assert(!buildFlow([{...a,radio,truncated:true}]).events[0].radio);
const edge = {psi:2,qfi:1,drb:2,lcid:5,group_id:0,drb_seq:1,lcid_seq:1};
model=buildFlow([{...a,bearer_chain:[edge],network_events:[
  {at_us:1000000,source:'nas_snapshot',registration:'not-registered-searching',ps_attach:'detached'},
  {at_us:1000010,source:'wds_indication',family:6,status:'disconnected',verbose_text:'低功耗或关机'}]}]);
assert.equal(model.events.length,1);
assert.match(model.network[0].label,/搜索中.*已分离/);
assert.match(model.network[1].label,/低功耗或关机/);
assert.match(evidence({...a,bearer_chain:[edge]}),/PDU 2 → QFI 1 → DRB 2 → LCID 5/);
assert.equal(model.events[0].chain[0].lcid,5);
const ctxA={index:1,pci:0,arfcn:620000,plmn:'46011'};
const ctxB={index:2,pci:1,arfcn:500000,plmn:'46000'};
const multi=buildFlow([{...a,radio_context:ctxB},{...b,radio_context:ctxA},{...c,radio_context:ctxB},
  r(5,'dlInformationTransfer','downlink',{radio_context:ctxB,embedded_nas:[{name:'Registration reject',protocol:'5GMM',cause_code:27,decoded:true}]}),
  {...accept,seq:6,radio_context:ctxA}]);
assert(!multi.procedures.some(p=>p.status==='complete'));
assert.deepEqual(multi.procedures.find(p=>p.status==='rejected').refs,[4,5]);
assert.equal(multi.procedures.find(p=>p.status==='rejected').cell.plmn,'46000');
assert.match(evidence({...a,radio_context:ctxA}),/C1 · 46011 · PCI 0/);

const {captureCapacity,cellOf,cellOptions,matchesCell,qualityGroups,renderCapture,strategyHint} = require('../rootfs-overlay/www/u60/sig-flow.js');
const status = {running:true,started_ts:10,updated_ts:20,duration_sec:15,remaining_sec:5,
  max_records:100,count:25,byte_limit:4000,output_bytes:2000,raw_bytes:10};
assert.deepEqual(captureCapacity(status),{records:{used:25,limit:100,percent:25},
  bytes:{used:2000,limit:4000,percent:50},eta:10,timer:5});
assert.equal(captureCapacity({...status,count:80}).eta,3);
assert.equal(captureCapacity({...status,capacity_eta_sec:7}).eta,7);
assert.equal(captureCapacity({...status,capacity_eta_sec:null}).eta,null);
assert.equal(captureCapacity({...status,count:0,output_bytes:0}).eta,null);
assert.equal(captureCapacity({...status,running:false,capacity_eta_sec:7}).eta,null);
assert.equal(captureCapacity({...status,duration_sec:0}).timer,null);
assert.equal(captureCapacity({...status,count:1000}).records.percent,100);
assert.equal(captureCapacity({...status,count:1000}).eta,0);
assert.deepEqual(captureCapacity(),{records:null,bytes:null,eta:null,timer:null});

const first = {...a,radio_context:ctxA};
const other = {...b,radio_context:{...ctxA,index:2,plmn:'00101'}};
const fallback = {...c,pci:0,arfcn:42};
const unassigned = {...direct,pci:0,arfcn:620000};
const cells = [first,other,fallback,unassigned,header];
assert.deepEqual(cellOptions(cells).plmn.map(x=>x[0]),['00101','46011','unknown']);
assert.deepEqual(cellOptions(cells).pci.map(x=>x[0]),['0','unknown']);
assert.deepEqual(cells.filter(r=>matchesCell(r,{plmn:'46011',pci:'0',arfcn:620000,index:'1'})),[first]);
assert.deepEqual(cells.filter(r=>matchesCell(r,{plmn:'46011',index:2})),[]);
assert.deepEqual(cells.filter(r=>matchesCell(r,{pci:0,arfcn:'42'})),[fallback]);
assert.deepEqual(cells.filter(r=>matchesCell(r,{pci:'unknown'})),[unassigned,header]);
assert.deepEqual(cells.filter(r=>matchesCell(r,{index:'unknown'})),[fallback,unassigned,header]);
assert.equal(cellOf({...fallback,rat:'LTE',pci:504}).pci,null);
assert.equal(cellOf({...fallback,arfcn:0}).pci,null);
assert.equal(cellOf({...fallback,opaque:true}).pci,null);
assert.equal(cellOf({...fallback,rat:'LTE',pci:503}).pci,503);
assert(!buildFlow([first,other,{...c,radio_context:ctxA}]).procedures.some(p=>p.status==='complete'));
assert(!buildFlow([{...a,pci:0,arfcn:42},{...b,pci:0,arfcn:43},fallback]).procedures.some(p=>p.status==='complete'));
assert.deepEqual(buildFlow(cells.filter(r=>matchesCell(r,{index:'2'}))).events.map(e=>e.seq),[2]);
const groups = qualityGroups([...cells,{...first,seq:20,truncated:true},{...first,seq:21,decoded:null},
  {...other,seq:22,decode_status:'failed'},{...first,capture_id:'two',seq:23}]);
assert(groups.windowOnly);
assert.deepEqual(groups.groups.map(c=>[c.plmn,c.total,c.success,c.failed,c.pending,c.truncated,c.unknown]),[
  ['46011',3,1,0,1,1,0],['00101',2,1,1,0,0,0],[null,1,1,0,0,0,0],[null,2,1,0,0,0,1]]);
const summary = {capture_id:'one',groups:groups.groups,index_pending:true};
assert(!qualityGroups([],summary,'one').windowOnly);
assert(qualityGroups([],summary,'two').windowOnly);
assert(qualityGroups(cells,{...summary,groups_omitted:true}).windowOnly);

// Dependency-free DOM fixture: ensure telemetry stays separate, updates in
// place and falls back to the current window when the capture ID changes.
const doc = {getElementById:()=>null,createElement:tag=>({tag,children:[],classList:{add(){}},
  appendChild(child){this.children.push(child);},setAttribute(k,v){this[k]=v;},ownerDocument:doc})};
doc.head=doc.createElement('head');
const metricsRoot=doc.createElement('div');
const labels={mode:'全量 RRC + NAS',bytes:'6.6 KiB',profile:'高性能',strategy:'关键事件优先'};
const sample={count:49,global_gap_samples:73318,global_gap_p50_us:276,global_gap_p99_us:619,
  global_gap_max_us:19299,idle_wait_us:0,dci_enabled:true,dci_records:0,
  by_log_id:{B821:{zlog_records:48,dci_records:0,aux_records:0,diag_observed:0}}};
renderMetrics(metricsRoot,sample,labels);
const met=metricsRoot.__metrics, logRow=met.logs.rows[0];
assert.deepEqual(met.timing.rows[0].cells.map(e=>e.textContent),['全局槽间隔','276','619','19,299','73,318']);
assert.deepEqual(logRow.cells.map(e=>e.textContent),['B821','48','0','0','—','—']);
met.detail.open=true;
renderMetrics(metricsRoot,{...sample,errors:1,diag_enabled:true,diag_delay_p50_ms:-8,diag_delay_p99_ms:9,
  by_log_id:{B821:{diag_observed:4,zlog_matched:4,zlog_missed:0}}},labels);
assert(met.detail.open && met.logs.rows[0]===logRow);
assert.deepEqual(logRow.cells.slice(4).map(e=>e.textContent),['4','0']);
assert.match(met.diagnostics[0].value.textContent,/-8 ms/);
renderMetrics(metricsRoot,{},labels);
assert(met.detail.hidden && logRow.tr.hidden && met.extra.hidden);
const root=doc.createElement('div');
const q = {saved:2,bytes:152,quota_records:20,quota_bytes:800,repeats:1,changes:0,quota_filtered:4};
renderCapture(root,{...status,strategy:'smart',filtered:4,unmatched:0,truncated:2,app_dropped:1,
  ungrouped_rrc:3,sources:{dci:{state:'degraded',reason:'callback_busy',records:0},zlog:{state:'active',records:5},aux:{state:'waiting',reason:'starting',records:0}},
  paging:q,sib:q,reserve_records:40,reserve_bytes:1600,cell_capture:[{...ctxA,rat:'NR',seen:4,saved:2,filtered:2}]},cells,summary);
const panel=root.__capture;
assert.match(panel.time.textContent,/容量预计剩余 10 s · 定时剩余 5 s/);
assert.match(panel.counts.textContent,/主动过滤 4 · 未匹配 0 · 截断 2 · 应用丢弃 1/);
assert.match(panel.dci.textContent,/DCI 降级 · 0 · 回调忙/);
assert.match(panel.aux.textContent,/等待首条/);
assert.match(panel.capture.info.textContent,/未归属 RRC 3/);
assert.match(panel.quota.info.textContent,/独立 SIB5/);
assert.match(panel.quota.info.textContent,/预留 40[^]*Paging[^]*SIB[^]*配额过滤 4/);
assert.match(panel.capture.info.textContent,/C1 · 46011 · PCI 0/);
assert.match(panel.quality.info.textContent,/索引中/);
assert(panel.storage.panel.hidden && panel.blocked.hidden);
assert.match(strategyHint('smart'),/20%.*40%.*2 s.*未匹配 AUX.*首份 MIB\/SIB.*测量/);
assert.match(strategyHint('priority'),/5%.*80%.*5 s/);
assert.equal(strategyHint('raw'),'');
assert.doesNotMatch(strategyHint('smart',{running:true,strategy:'smart'}),/最短间隔|聚合/);

const category = (saved,bytes,bytes_per_sec,filtered=0) => ({saved,bytes,bytes_per_sec,filtered});
const categories = {paging:category(2,152,10,4),sib:category(2,152,10),mib:category(1,48,4),
  aux:category(1,48,4,9),measurement:category(4,400,12,7),critical:category(15,1200,60),other:category(0,0,0)};
const retention = {paging_interval_ms:2000,paging_sampled_out:3,aux_aggregated:9,aux_quota_records:5,aux_quota_bytes:200,
  measurement_filtered:7,first_system_saved:3,first_system_blocked:1,system_hold_records:4,system_hold_bytes:160,categories};
const smart = {...status,strategy:'smart',paging:q,sib:q,reserve_records:40,reserve_bytes:1600,retention_v2:retention};
renderCapture(root,smart,[first],summary);
assert(!panel.storage.panel.hidden && !panel.blocked.hidden);
assert.match(panel.blocked.textContent,/保底未能保存 1 条/);
assert.match(panel.quota.info.textContent,/预留 40[^]*Paging 最短间隔 2 s[^]*采样过滤 3.*AUX 聚合 9.*测量过滤 7/);
assert.match(panel.quota.info.textContent,/样本上限 5 条 \/ 200 B[^]*保底 4 条 \/ 160 B[^]*首份已保存 3/);
const distribution = panel.storage.info.textContent;
assert.match(distribution,/Paging · 已存 2 条 \(8\.0%\) · 过滤 4\n文件 152 B \(7\.6%\) · 增长 10 B\/s \(10\.0%\)/);
assert.match(distribution,/SIB · 已存[^]*MIB · 已存[^]*AUX · 已存[^]*测量 · 已存[^]*关键专用信令 · 已存 15 条[^]*其他 · 已存 0 条/);
panel.storage.panel.open=true;
const priority = {...smart,strategy:'priority',retention_v2:{...retention,paging_interval_ms:5000,first_system_blocked:0}};
renderCapture(root,priority,[],summary);
assert(panel.blocked.hidden && panel.storage.panel.open);
assert.match(panel.quota.info.textContent,/最短间隔 5 s/);
assert.equal(panel.storage.info.textContent,distribution);
assert.match(strategyHint('priority',{...priority,retention_v2:{...retention,paging_interval_ms:5500}}),/5\.5 s/);
renderCapture(root,{...smart,count:0,output_bytes:0,retention_v2:{categories:{paging:category(0,0,0)}}});
assert.match(panel.storage.info.textContent,/文件 0 B \(—\) · 增长 0 B\/s \(—\)/);
assert.doesNotMatch(panel.storage.info.textContent+panel.quota.info.textContent,/NaN|Infinity|undefined/);
for (const old of [{...smart,strategy:'raw'},{...smart,retention_v2:null},{...smart,retention_v2:undefined}]) {
  renderCapture(root,old);
  assert(panel.storage.panel.hidden && panel.blocked.hidden);
  assert.equal(panel.storage.info.textContent+panel.blocked.textContent,'');
  assert.doesNotMatch(panel.quota.info.textContent,/聚合|保底|最短间隔/);
  assert.match(panel.quota.info.textContent,/预留 40[^]*独立 SIB5/);
}
panel.quality.panel.open=true;
renderCapture(root,{running:false},cells,null);
assert(panel.time.hidden && panel.sources.hidden && panel.grid.hidden && panel.quota.panel.hidden);
assert(panel.quality.panel.open && root.children.length===1);
assert.match(panel.quality.info.textContent,/当前未筛选窗口/);
console.log('Signal flow tests passed');
