# CMCC RAX3000Ze · OpenWrt 适配总纲

生成：2026-12-20 · 基于 zte-e2631-openwrt（Zlion-Y，v1.9.1）+ 本机实测取证
状态：**适配文件就绪，打包器字节级验证通过；未构建、未刷写（等 UART）**

## 0. 可行性结论

ZX279128R 与 ZX279128S **同晶圆同封装**（厂商官网口径，社区文档 B 级证据），
外设按 S 处理。社区 sanechips target（内核 6.18.55，官方 PR #25469 在审）
已解决平台驱动/mt76 WiFi/软浮点用户态。Ze 适配 = **改 DTS + 加 device 定义
+ 换打包格式**，不是写驱动。

## 1. 证据分级状态表

### A 级（真机实测 / 字节级验证）
| 项 | 值 | 来源 |
|---|---|---|
| SoC | ZX279128R，2×A9 rev1，**无 VFP**（软浮点强制） | /proc/cpuinfo |
| 内存 | 512MB（MemTotal 496036kB，uboot memsize=512M） | /proc/meminfo + env |
| 闪存 | 128MB SPI-NAND，擦除块 128KiB | /proc/mtd |
| 分区表 | 12 条，偏移见 DTS（kernel0@400000/kernel1@900000/rootfs0@e00000/rootfs1@2e00000…） | /proc/mtd |
| WiFi | MT7916，PCIe 14c3:7906 + 14c3:790a（与 E2631 完全一致） | /sys/bus/pci |
| 串口 | ttyAMA0 115200n8 @94404000，getty 常驻 | cmdline + inittab |
| 网口 | WAN=交换端口0(eth0 按需创建)，LAN=端口1/2/3(eth1-3 进 br0) | brctl + capability |
| MAC | paramtag TLV 存 8 个（AA..B1），br0=AA | paramtag dump |
| kernel 容器 | 480B CMCC 头 + 标准 uImage（load/entry 0x40008000） | 备份逆向 |
| 头校验 | +0x60=CRC32(uImage)，+0x6C=CRC32(rootfs+00填充至128K边界) | **打包器自检 9/9 字节级复现** |
| 尺寸字段 | +0x58=uImage全长，+0x64=rootfs对齐128K，+0x68=容器对齐64，+0x54=两者和 | 同上 |
| uboot | CMCRV5.1.0；env@uboot分区+0x180000；bootdelay=1；TFTP 救砖 ipaddr=192.168.1.1/serverip=192.168.1.100/fullfile=upgrade.bin；开机按 1 进升级 | env dump + strings |
| zxvid | =板级 vid 132192(0x20460)，存 others+0x80000（魔数 ZXICVID），与 boardtype 一致 | 分区 dump + proc |
| 槽位机制 | BCB（configfile=zxic_pubconfig.bcb）+ bootargs mtdblock5/6 变体 | env + strings |
| 软件版本 | RAX3000Ze-ZXW.ZD.01 / HW ZXW.02.01 / ODM CH / prov JSU | middleware API |

### 待首启验证（UNVERIFIED，DTS 中已标注）
- MDIO 地址 0xa..0xd（沿用 E2631/H3600，首启 `ls /sys/bus/mdio_bus/devices` 核对）
- WiFi reset/enable GPIO（暂借 E2631 gpio3 5/7；lspci 无 14c3 时先查这里）
- LED/按键 GPIO（Ze 无 /proc/zte/ledkey_m；**首启前不接 gpio-keys，failsafe 走串口**；
  严禁在原厂系统下读 GPIO bank 寄存器——E2631 文档实测会挂死+看门狗重启）
- NAND 颗粒型号（dmesg 已回绕；UART 下看 uboot 启动日志 manuid/chipid）
- WiFi 校准供给方式（Ze 是 jffs2 文件 MT7916_EEPROM.bin，非 E2631 的裸分区；
  需 hotplug 脚本挂载 mtd9 拷贝给 mt76，文件名以首启 dmesg 请求为准）
- BCB 结构/切槽命令语法（UART 下 `help`、`zxvid`、bcb 相关命令实测）
- 构建系统产出的 uImage load 地址是否 0x40008000（打包器会告警）

## 2. 文件清单

```
ze-adaptation/
├── ZE-ADAPTATION.md                  本文档
├── apply-ze.sh                       安装到仓库+基树
├── host/ze-pack.mjs                  CMCC 容器打包器（自检通过）
├── seed/ze.config                    构建种子配置
├── seed/ze-header-template.bin       480B 头模板（取自本机原厂，勿分发）
├── overlay/target/linux/sanechips/
│   ├── dts/zx279128s-cmcc-rax3000ze.dts
│   └── image/Makefile.ze
└── .github/workflows/ze-firmware.yml 云端构建
```

## 3. 构建（二选一）

**A. GitHub Actions（推荐，Mac 无 Linux 环境）**
1. GitHub fork `Zlion-Y/zte-e2631-openwrt`
2. 把 ze-adaptation/ **整个目录**复制进 fork 根目录（模板 bin 放 seed/local/，**不提交**——
   工作流只产出 uImage+squashfs，打包在本地做）
3. Actions → "Build experimental RAX3000Ze firmware" → Run workflow
4. 下载 artifact（uImage 内核 + squashfs + sysupgrade.bin）

**B. Linux/WSL 本地**
```
git clone <你的fork> && cd zte-e2631-openwrt
make bootstrap          # 克隆基树 openwrt-sanechips-mirror @ db8b8d4（固定SHA）
bash apply.sh           # 应用 E2631 overlay（平台驱动/补丁）
bash ze-adaptation/apply-ze.sh
cp ze-adaptation/seed/ze.config ../openwrt/.config
make build              # 首次约40分钟，12GB磁盘
```

## 4. 本地打包（Node ≥ 20.15，Mac 已有 v26）

```
# 自检（ anytime，用原厂备份验证打包器）
node host/ze-pack.mjs selftest backups/mtd3_kernel0.bin backups/mtd5_rootfs0.bin

# 打包 OpenWrt 产物 → 槽1 镜像
node host/ze-pack.mjs pack <构建出的uImage> <构建出的squashfs> \
     seed/local/ze-header-template.bin kernel1.bin rootfs1.bin
```
产出：kernel1.bin（480B头+uImage，FF填充）、rootfs1.bin（squashfs+00填充至128K边界）。

## 5. 刷写计划（**UART 前置，未满足绝不执行**）

硬件：USB-TTL **3.3V** 适配器，接 ttyAMA0 TX/RX/GND（拆机找焊盘，
参考 Ze 拆机图；115200 8N1）。

1. **救砖演练（先于一切写操作）**：PC 设 192.168.1.100，TFTP 服务放
   用**原厂 payload** 打包的 upgrade.bin；uboot 下验证恢复链路可用。
2. 侦察：`help` / `printenv` / `zxvid get` / nand 命令 / BCB 命令语法。
3. 写槽1：kernel1.bin → flash 0x900000（5M），rootfs1.bin → 0x2e00000（32M），
   用 uboot `upgrade kernel 2` / `upgrade rootfs 2` 或 nand write（语法以 help 为准）。
4. 切槽启动：BCB 命令或 bootcmd 覆盖（root=/dev/mtdblock6 + kernel1 加载），
   串口全程监控首启。
5. 首启核对清单：控制台登录 → `lspci`(14c3:7906/790a) → mdio 0-000a..d →
   /proc/mtd 与 DTS 一致 → 网口 link → WiFi cal 加载（dmesg）→ LuCI。
6. 回滚：切回槽0（原厂未动一字节）；最坏 TFTP 恢复。

**铁律**：永不写 kernel0/rootfs0/parameter-tags/wlan/others；
无串口不刷写；paramtag 与无线校准备份（~/router-ze-recon/backups/）是命根子。

## 6. 后续迭代项

- [ ] ze-fwslot 工具（BCB 切槽 + 槽状态查询，对标 e2631-fwslot）
- [ ] WiFi cal hotplug 脚本（jffs2 wlan → mt76 firmware）
- [ ] paramtag MAC 读取脚本（替换 DTS 固定 MAC）
- [ ] LED/按键 GPIO 实测补全
- [ ] NAND 坏块策略核对（参照 E2631 known-issues 的批次问题）
- [ ] 向社区回馈（仓库 issue 区已有人问其他型号，Ze 适配受欢迎）