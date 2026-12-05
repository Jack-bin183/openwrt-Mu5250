# ZTE U60 Pro (`MU5250`) OpenWrt 25.12.6 移植源码工程

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)

面向中兴 **U60 Pro (`MU5250`，骁龙 X75 + WCN7851)** 的单用户态无损接管 **OpenWrt `25.12.6`** 完整开源构建工程。本仓库**仅提供源代码与构建脚本，不分发预编译二进制固件**，用户可在 Linux 环境下自行完整编译打包。

---

## 一、界面预览

### 1. 网页管理后台与可视化小屏主题工作台

![网页端状态总览](./docs/assets/web-overview.jpg)

![机身屏幕管理与小屏主题工作台](./docs/assets/web-theme-studio.jpg)

### 2. 原生 60 FPS 触控小屏 (`320 × 480` 纯 C + FreeType 矢量渲染)

| 锁屏封面与通知 | 主屏仪表盘 | 5G 射频与 8 日流量 | Wi-Fi 7 与扫码一碰连 |
| :---: | :---: | :---: | :---: |
| <img src="./docs/assets/screen-cover.png" width="180" alt="锁屏封面" /> | <img src="./docs/assets/screen-home.png" width="180" alt="主屏仪表盘" /> | <img src="./docs/assets/screen-network.png" width="180" alt="网络详情" /> | <img src="./docs/assets/screen-wifi.png" width="180" alt="Wi-Fi 7" /> |
| **下拉控制与通知中心** | **网络制式 / 搜网 / APN** | **5G NR / 4G 频段锁定** | **电池健康与旁路直供** |
| <img src="./docs/assets/screen-shade.png" width="180" alt="下拉控制中心" /> | <img src="./docs/assets/screen-netmode.png" width="180" alt="网络制式与APN" /> | <img src="./docs/assets/screen-bandlock.png" width="180" alt="频段锁定" /> | <img src="./docs/assets/screen-battery.png" width="180" alt="电池与供电管理" /> |

---

## 二、核心特性与架构亮点

1. **零刷写分区、双系统随时无损切换（Single-Userspace Takeover）**
   - 不改动 `boot` / `modem` / `rootfs` 等任何只读闪存分区，保留原厂 `Linux 5.15-perf` 签名内核与底层硬件初始化，在 `S98postboot` 阶段通过挂载命名空间隔离与 `PR_SET_CHILD_SUBREAPER` 补丁版 `procd` 完整接管用户态。
   - 内置 **90 秒启动健康看门狗**（自动校验网桥、`SSH :22` 与 `Web :80`）、**首次 `once` 安全试运行自动转常驻**、**Reset 复位孔强制回原厂**，以及**机身小屏电源菜单双向一键切换原厂系统 / OpenWrt**。
2. **满血高通 SDX75 5G-A 数据面与射频工具链**
   - 基于 `libqmi-glib` + `libqrtr-glib` 的常驻 IPv4/IPv6 双栈拨号守护进程（`src/u60-qmi-wwan.c`），完整保留硬件 `QMAPv5` 上下行校验与聚合卸载。
   - 支持 **5G/4G 制式切换、手动/自动运营商搜网驻留、自定义 APN 与单双栈承载控制**（`src/u60-nas-ctl.c`）。
   - 基于 `libdiag` 内存回调流的**零磁盘写入实时 4G/5G 邻区监测**、NR/LTE 物理小区锁定（`PCI + ARFCN`）、载波聚合明细及 `5QI / Session-AMBR` 签约速率读取（`src/u60-qmi-diag.c`）。
3. **WCN7851 Wi-Fi 7 三频管理与无线中继（WISP）**
   - 内存态无损解除原厂 `6 GHz (320 MHz EHT)` 频段限制，支持 `2.4G / 5G / 6G` 双 MAC 并发组合、功率/国家码调节、NFC 一碰连、二维码扫码连接及无客户端自动休眠省电（`rootfs-overlay/usr/sbin/u60-wifi-mgr`）。
   - 支持不断网扫描连接上级 Wi-Fi 热点并发射本地热点（WISP 省流量模式）。
4. **5G VoNR / VoLTE 高清语音、自动语音信箱与 SIP 分机**
   - 对接高通 AudioReach `agm_server` / `csd_server` 硬件音频链路，内置 HTTPS/WebSocket 浏览器网页电话、标准局域网 SIP 分机服务、未接来电提醒与自动语音留言录制（`src/u60-voiced.c`），同时支持中英文长短信收发与 Bark 推送。
5. **纯原生 C + FreeType 2.13 触控小屏 UI（仅占 ~`1.6 MiB` 内存）**
   - 彻底抛弃高内存占用的网页渲染方案，使用纯 C 2D 矢量抗锯齿渲染引擎直驱 DRM 双缓冲帧存（`native-screen/`），支持锁屏封面、PIN 锁、双击唤醒（DT2W）、浅睡/深睡零雪花屏唤醒及网页端可视化主题制作工坊。
6. **电源、旁路直供与反向快充管理**
   - 支持电池充电保护（旁路直供停充）、OTG 供电 + USB 有线网络并发、18W 纯充电宝快充输出模式，以及 macOS / Windows / iOS / Android 免驱 USB 网卡自适应。

---

## 三、仓库目录结构

| 目录 / 文件 | 说明 |
| :--- | :--- |
| `boot-takeover/` | 原厂 `/etc/rc.common` 早期分流钩子、启动判定、90 秒看门狗拉起脚本、双系统切换工具 `u60-bootctl` 及一键安装模板 `u60-install.sh.in` |
| `src/` | 核心 C 守护进程源码：`u60-ipa-ctl.c`、`u60-qmi-wwan.c`、`u60-nas-ctl.c`、`u60-qmi-diag.c`、`u60-voiced.c`、`u60-nsmount.c` |
| `native-screen/` | `320 × 480` 原生 60 FPS 触控屏 UI（`u60-screen-ui`）、开机画面（`u60-bootsplash`）及原厂小屏切回按钮注入库（`stock_hook.c`）源码 |
| `patches/` | OpenWrt `procd` 非 PID 1 容器子进程收养补丁（`900-u60-subreaper-init.patch`） |
| `configs/` | OpenWrt `25.12` (`armsr/armv8` `aarch64_generic` musl) 构建配置文件 |
| `rootfs-overlay/` | LuCI 扩展视图（`luci-app-u60`）、移动端 WebApp（`/www/u60/`）、`u60-modemd` / `u60-ctl` / `u60-wifi-mgr` / `u60-bark` 等系统服务脚本 |
| `scripts/` | 全自动源码构建脚本 `build-from-source.sh` 与通用安装包打包器 `package-installer.py` |
| `LICENSE` | GNU General Public License v3.0 开源许可证全文 |

---

## 四、从源码完整编译指南

推荐使用 **Ubuntu 22.04 / 24.04 LTS**（`x86_64` 或 `arm64`，预留至少 `35 GB` 磁盘空间）。

### 1. 安装基础编译依赖

```bash
sudo apt update
sudo apt install -y build-essential clang flex bison g++ gawk gcc-multilib g++-multilib \
  gettext git libncurses5-dev libssl-dev python3 python3-setuptools python3-pyelftools \
  rsync swig unzip zlib1g-dev file wget curl xz-utils pkg-config
```

### 2. 克隆本仓库并执行一键全量构建

```bash
git clone https://github.com/Jack-bin183/openwrt-Mu5250.git
cd openwrt-Mu5250

# 全自动拉取 OpenWrt 25.12 源码、打补丁、编译基础 Rootfs + FreeType + 全部自定义 C 组件并打包
./scripts/build-from-source.sh
```

> **增量重编提示**：完成首次全量编译后，若仅修改了本仓库 `src/`、`native-screen/` 或 `rootfs-overlay/` 中的代码，可执行快速增量重编（仅需数秒）：
> ```bash
> ./scripts/build-from-source.sh --bins-only
> ```

编译完成后，会在 `dist/` 目录下生成可直接安装的产物：
- `dist/u60pro-openwrt-25.12.6-universal.tar.gz`：通用脱敏系统与引导归档包
- `dist/u60pro-openwrt-25.12.6-universal.tar.gz.sha256`：SHA256 校验文件
- `dist/u60-install.sh`：WebSSH 一键安装 / 保留配置升级 / 无损卸载脚本

---

## 五、刷入设备与日常维护说明

### 1. 前提条件
- **适用机型**：国行中兴 U60 Pro（`MU5250`），原厂固件 `CN_ZTE_MU5250V1.0.0B27 / B28 / B31` 等 `Linux 5.15-perf` 同代底包均可直接安装。
- **准备条件**：目标设备已开启 **WebSSH（`root` 权限）**，且 `/data` 分区可用空间 `>= 280 MB`。

### 2. 局域网直连一键安装（推荐）
1. 将电脑通过 **USB 数据线** 或 **原厂 Wi-Fi** 连接至目标 U60 Pro（假设电脑获取到的局域网 IP 为 `192.168.0.x`）。
2. 在电脑编译产物的 `dist/` 目录启动临时 HTTP 服务：
   ```bash
   cd dist && python3 -m http.server 8000
   ```
3. 在 U60 Pro 的 **WebSSH** 中执行：
   ```bash
   U="http://192.168.0.x:8000" && wget -qO- "$U/u60-install.sh" | sh -s -- --base-url "$U"
   ```
   *(也可将 `dist/` 下的两个文件传入设备 `/data/` 目录后执行离线安装：`sh /data/u60-install.sh --file /data/u60pro-openwrt-25.12.6-universal.tar.gz`)*

### 3. 安装后默认入口
- **Wi-Fi 名称与密码**：自动继承该台 U60 Pro 原厂的 Wi-Fi 名称与密码
- **Web 管理后台 (LuCI)**：`http://192.168.0.1`
- **移动端触控控制台**：`http://192.168.0.1/u60/`
- **5G VoNR / VoLTE 网页电话**：`https://192.168.0.1/cgi-bin/luci/admin/modem/voice`
- **SSH 登录**：`ssh root@192.168.0.1`（密码为安装时设置的密码，未输入则默认为 `admin`）

### 4. 安裝外插實體 eUICC 後端

完成本專案的 OpenWrt 25.12.6 建置後，使用同一棵工具鏈建置選用的後端。

```bash
OPENWRT_DIR=./build/work/openwrt bash scripts/build-euicc.sh
```

將 `dist/u60-euicc-backend.tar.gz` 傳至裝置 `/tmp`，在 OpenWrt 安裝。

```sh
tar -xzf /tmp/u60-euicc-backend.tar.gz -C /
u60-euicc --available && u60-euicc profile list
```

LuCI 的「蜂窩與基帶 → eUICC」可查看外部卡槽的 Profile、用 LPA 啟用碼下載，以及選擇要啟用的 Profile。下載完成後可確認清單，再啟用新 Profile。透過 Wi-Fi 中繼連線時，路由器的 IPv4 預設出口為 `wlan0` 才會綁定中繼下載。

下載前可依發卡方選擇 SM-DP+ 的 TLS 憑證組。預設使用 GSMA 消費型根憑證（DigiCert、WISeKey）與系統公用 CA；也可單獨使用中國 eSIM CI（泰爾、中國移動、中國聯通）、Entrust eSIM CI 或系統公用 CA。附帶的正式根憑證來自 [Osmocom CI 目錄](https://euicc-manual.osmocom.org/docs/pki/ci/)。所有選項都驗證伺服器名稱及憑證鏈。eUICC 卡片本身支援的 CI 仍由卡片決定。

「卡片資訊」顯示 EID、韌體與 RSP 版本、卡片回報的驗證及簽章 CI 金鑰識別碼，以及卡片提供的認證與服務地址。EID 預設只顯示末四碼。製造商依 [Osmocom EUM 目錄](https://euicc-manual.osmocom.org/docs/pki/eum/) 的已知 EID 前綴識別，查無資料時顯示未知。

每筆 Profile 的「詳細資料」顯示完整 ICCID、名稱、電信業者、類型、狀態，以及卡片回報的暱稱和 ISD-P AID。已啟用的 Profile 可從外部卡槽讀取 IMSI，停用項目會顯示可讀取的條件。列表只顯示 ICCID 末四碼。

「匯入 QR 圖片」支援 8 MiB 以內的 PNG、JPEG 和 WebP。瀏覽器用 [jsQR](https://github.com/cozmo/jsQR) 在本機解析，並將 LPA 啟用碼填入表單。點選下載才會發送啟用碼給後端。jsQR 授權見 [Apache 2.0](./LICENSES/jsQR-1.4.0.txt)。

後端的 LPAC、libqmi、cURL 和各自補丁遵循各原始元件的授權。OpenWrt 來源壓縮檔與校驗值在建置腳本中固定。

### 5. 双系统切换与无损卸载还原
- **切换回中兴原厂系统**：长按小屏电源键点击 **【切回原厂系统】**，或终端执行 `u60-bootctl stock && reboot`
- **从原厂切回 OpenWrt**：在原厂系统长按电源键点击小屏底部的 **【重启至 OpenWrt】**，或原厂 WebSSH 执行 `/data/openwrt-custom/bin/u60-bootctl persistent && reboot`
- **彻底卸载并还原出厂引导与基带参数**：
  ```bash
  sh u60-install.sh --uninstall
  ```

---

## 六、开源协议与免责声明

本项目基于 **[GNU General Public License v3.0 (GPL-3.0-or-later)](./LICENSE)** 协议开源（仓库内引用的第三方开源组件如 LuCI 模板与 `qrcodegen` 保留其各自兼容的 Apache-2.0 / MIT 许可声明）。本项目仅供无线通信与嵌入式 Linux 技术学习研究使用；请严格遵守所在地法律法规使用无线电与通信设备，使用者需自行承担编译、修改与运行本项目所产生的一切风险。
