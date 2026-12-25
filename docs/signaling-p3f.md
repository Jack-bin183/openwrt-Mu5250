# P3-F.1 信令保存与质量统计

移动页和 LuCI 新采集默认 `smart`；旧 CLI/API 不传策略仍为 `raw`。示例：

```sh
u60-ctl signaling start 120 2000 all eco '' smart
u60-ctl signaling status
u60-ctl signaling list 300
u60-ctl signaling stop
```

最后一个位置参数和 `sig_start` 的 `strategy` 取值相同；原生桥使用 `U60_SIGNALING_STRATEGY`。策略只影响本次写入，不改变日志订阅、DCI 的 LTE 范围、AUX/ZLOG 关联窗口或解码能力。

| 策略 | Paging | SIB | 专用预留 |
|---|---:|---:|---:|
| `raw` 原始完整 | 无 | 无 | 无 |
| `smart` 智能精简 | 20% | 20% | 40% |
| `priority` 关键事件优先 | 5% | 5% | 80% |

### F09–F14：仅 `smart` / `priority` 启用

| 规则 | 智能精简 | 关键事件优先 |
|---|---:|---:|
| Paging 最短采样间隔（每小区） | 2 秒 | 5 秒 |
| 无正文 AUX 最短间隔（每日志 ID） | 3 秒 | 10 秒 |
| 无正文 AUX 总上限 | 10% | 3% |
| 测量报告上限（条数向下取整） | 10% | 3% |

- 比较相邻完整观测来统计内容变化；Paging 按上次实际保存的内容判断重复。采样窗口内跳过的变化，窗口结束后再次收到仍可保存。`paging_sampled_out` 只计限频。无正文 AUX 保留样本，`retention_v2.aux_by_log` 按日志 ID 统计保存与聚合量，`unmatched` 不因聚合而减少。AUX 明文不按占位行处理。
- 公共区条数和字节各留约三分之一给各小区首次可识别的 MIB、SIB1 和其他 SIB 子类型。首份可越过 SIB 分类上限，不能越过公共区、文件或总条数上限。`first_system_blocked` 计未能写入的首份尝试，容量很小时不能保证所有小区都有首份。按 UPER 前缀识别，SI 列表按首项归类，比较完整载荷，未知子类型回退到信道级。不是完整 ASN.1 校验。
- 仅将可识别的 LTE / NR UL_DCCH 测量报告按独立子配额限量；它们仍属专用区，其他专用记录不受此限。原始完整不做上述识别和过滤，也不输出 `retention_v2`。`categories` 给出各类实际保存数、过滤数、JSONL 字节及采集开始以来的平均字节/秒，未满一秒速率为空。`critical` 代表除已识别测量报告外的专用记录，不代表已解码或已证明是注册事件。

- 按记录数和实际 JSONL 字节数（默认 8 MiB）同时限制。条数向上取整，极小容量以预留为先。非专用记录合计不得超过总容量减预留；NAS 正文、CCCH/DCCH、独立重配置及无线承载配置可用全部剩余容量。未识别信道、MIB 和无正文观测不能占用预留。只收到广播时，可能持续采集但文件不再增长；不回收预留或覆写旧数据。估算用已写入量与单调时钟计算全程平均速度，取条数、字节数两者的较早上限，不等于定时停止时间；不足一秒、无写入、已停止时为空。
- 原始完整仍按现有逻辑处理相同物理记录、跨源重复和分段。另两种模式对 PCCH、BCCH_DL_SCH（含 NB）与 SIB5 在同小区同信道比较最近一次完整载荷；不比较时间头。A→B→A 算两次变化，不做 ASN.1 语义等价推断。截断、缺段、无有效坐标等不据此过滤，仍受配额限制。64 个轮换内容槽；被替换后下一次视为首次。`comparison_skipped` 为不能安全比较的次数。
- `filtered` 是策略抑制（重复、分类配额或预留）；`cross_duplicates` 为原跨源去重；`unmatched` 为到期未配到 ZLOG 的 AUX 观测，可能仍写占位行；`truncated` 为载荷截断加已去重截断错误；`app_dropped` 包括队列溢出、写入失败及停止后未消费的原始槽。这些是不同维度，不能相加推导空口丢包率。来源状态反映本次启用、实际收件与故障；等待或结束零条不证明基带不支持。AUX 同时含明文和仅头部观测。
- `cell_capture` 统计可归属的 RRC 候选，最多 128 个物理小区，超限或坐标不明计 `ungrouped_rrc`。仅已验证的 NR B821 v26 提供 PLMN 和本次采集内的上下文编号，编号按首次入盘顺序分配。其他可用 RRC 按 RAT/PCI/ARFCN 分组，不推断独立 NAS 或仅日志头归属。解码器 `cell_quality` 统计已索引的已存记录，区分成功、失败、待解码、截断或缺片、未知；缺少全量摘要时 UI 标明仅当前窗口。四个筛选条件在列表窗口内取交集，影响原始列表与流程，不修改采集或导出文件。

回归：Linux 执行 `python3 tests/test-signaling-retention.py`，再跑 `capture_test.py`、`signaling_decode_test.py`、`test-diag-aux-regression.py`、`test-rrc-truncated-prefix.py`、`test-signaling-improvements.py`；前端执行 `node tests/sig-flow.test.js`。真机验收时对照三种模式的保存条数、字节数与每小区计数；注册期间检查专用消息能否在公共区满后继续写入，勿将不同采集窗口的业务差异当作策略收益。
