---
title: 'PTP 在 FPGA + Linux 上的实现：从 MII 侦听到 ptp4l'
description: '顺着一条时间戳走完全程：FPGA 里的 TSU 侦听 MII 并锁存时间戳，mii_timestamper 驱动把它交给内核，网络核心与 SO_TIMESTAMPING 把它送进 socket，最后 ptp4l 拿它算偏差。以 ZHAW InES 的 IP 核和主线 ptp_ines.c 为例。'
pubDate: '2026-12-29'
lang: 'zh-Hans'
translationKey: 'ptp-fpga-linux'
tags: ['PTP', 'FPGA']
---

[上一篇](/blog/ptp-basics/)讲的是协议本身：延迟请求—响应机制怎么用四个时间戳算出路径延迟和时钟偏差，以及五种核心报文的格式。那一篇里有个前提没展开——**精度取决于时间戳在哪儿打、以及它怎么一路送到用户态**。

这一篇就顺着一条时间戳走完全程。硬件侧以 ZHAW InES 的 PTP 时间戳 IP 核为例，软件侧以主线内核里的 `ptp_ines.c` 为例，顺带说明 MAC 和 PHY 打时间戳这两条更常见的路。

## 一条时间戳的完整路径

| 环节 | 谁负责 | 关键接口 |
| --- | --- | --- |
| 锁存时间戳 | FPGA 里的 TSU | 侦听 MII/GMII，在帧起始定界符处锁存硬件时钟 |
| 把 skb 交给时间戳驱动 | 网络核心 / MAC 驱动 | 收：`skb_defer_rx_timestamp()`；发：`skb_tx_timestamp()` |
| 把时间戳交还内核 | `mii_timestamper` 驱动 | `rxtstamp()` + `netif_rx()`；`txtstamp()` + `skb_complete_tx_timestamp()` |
| 打开硬件时间戳 | `ethtool` / `ioctl` | `SIOCSHWTSTAMP`、`hwtstamp_config` |
| 送进 socket | `SO_TIMESTAMPING` | 收：`recvmsg()` 的 `SCM_TIMESTAMPING`；发：socket 错误队列 |
| 调整硬件时钟 | PHC 驱动 | `struct ptp_clock_info` → `/dev/ptpN` |
| 跑协议、调钟 | 用户态 | `ptp4l`、`phc2sys` |

后面按这个顺序展开。

## 时间戳打在哪：四个位置

硬件时间戳可以在从 MAC 到网线的若干个点上打，越靠近网线，误差越小：

| 位置 | 实现者 | 例子 | 特点 |
| --- | --- | --- | --- |
| MAC 内 | MAC 驱动 | ZynqMP GEM（`macb_ptp.c`） | 最常见；时间戳点是 MAC 的收发 FIFO 边界 |
| PHY 内 | PHY 驱动 | TI DP83640（`dp83640.c`） | 最靠近网线，精度最好；需要 PHY 支持 |
| MII 总线侦听 | 独立的 `mii_timestamper` 驱动 | ZHAW InES IP 核（`ptp_ines.c`） | 旁挂在 MII/GMII 上，不动 MAC 也不动 PHY |
| DSA 交换芯片 | 交换机驱动 | 各种 DSA switch | 报文经过交换芯片时打戳，PHC 叠加在网卡之上 |

MII 侦听这一路的价值在于**它对已有设计是零侵入的**：MAC 和 PHY 都不用改，TSU 作为一个旁路模块挂在总线上，把经过的帧和锁存的时间戳一起记下来。代价是它只能看到 MII 上的字节，需要自己重新解析报文，才能把时间戳和某个 skb 对上——这一点后面会看到。

## FPGA 一侧：ZHAW InES 的 PTP 时间戳 IP 核

<img src="/images/ptp-fpga-linux/zhaw-ines-tsu-core.png" alt="ZHAW InES PTP 时间戳 IP 核的框图：GMII 进入 MID 与 TSU 模块，再接到 PTP Slave clock，最后引出 Timing I/O；下方是 VHDL 实现的 PTPv2 Stack，包含 PTP engine、UDP I/F、TS I/F 和 Clock I/F。" width="702" height="434" loading="lazy" decoding="async" style="background-color: white;" />

*图 1：ZHAW InES PTP 时间戳 IP 核的框图。*

从驱动里能读出这个核的规格：

- 最多 **3 个端口**（`INES_N_PORTS = 3`），每个端口侦听一条独立的 MII/GMII 总线。
- 寄存器空间共 `0x80` 字节：一组全局寄存器（`id`、`test`、`global`、`version`、`test2`、`int_stat`、`int_msk`、`buf_stat`），加上 3 组端口寄存器，从偏移 `0x20` 开始、每组 `0x20` 字节。
- 每组端口寄存器只有 6 个字：`port_conf`、`p_delay`、`ts_stat_tx`、`ts_stat_rx`、`ts_tx`、`ts_rx`。也就是说，**时间戳是通过一个 FIFO 读出来的**，不是中断里直接给一个值。
- 收、发各有一个 FIFO，深度 `INES_FIFO_DEPTH = 90`。`ts_stat_rx` / `ts_stat_tx` 里的 `TS_ENABLE`（bit 15）控制开关，`DISCARDED_EVENTS`（bit 4–7）统计被丢掉的事件。

`port_conf` 是每个端口的行为开关：

- `PTP_MODE`（bit 0–1）：`0` = BC_PTP_V1、`1` = BC_PTP_V2、`2` = TC_E2E_PTP_V2、`3` = TC_P2P_PTP_V2。驱动复位时默认写 `BC_PTP_V2`。
- `P2P_DELAY_WR_POS`（bit 2–3）：对等延迟机制下，往帧里写延迟值的位置。
- `PHY_SPEED`（bit 4–5）：10 / 100 / 1000 Mbps，驱动默认按 1000 初始化，之后由 `link_state` 回调按实际协商结果改写。
- `CM_ONE_STEP`（bit 6）：一步模式。

这一步模式值得单独说。**一步（one-step）意味着硬件要在帧发出去的同时，把精确时间戳写进帧里**，也就是在数据通路上插一个会改写字节的逻辑；两步（two-step）则只把时间戳记在 FIFO 里，之后由软件用 Follow_Up 补发。FPGA 里前者要多花逻辑资源，但省掉了一半报文。

## 设备树：把 TSU 挂到 PHY 上

MII 侦听设备不属于 MAC 也不属于 PHY，它是一个独立的控制器，靠设备树告诉内核"哪个 PHY 的 MII 总线对应控制器的哪个通道"。

控制节点本身（`Documentation/devicetree/bindings/ptp/ptp-ines.txt`）：

```text
tstamper: timestamper@60000000 {
	compatible = "ines,ptp-ctrl";
	reg = <0x60000000 0x80>;
};
```

然后在 **PHY 节点**里用 `timestamper` 属性把它挂上（`Documentation/devicetree/bindings/ptp/timestamper.txt`）：

```text
ethernet@80000000 {
	...
	mdio {
		...
		ethernet-phy@3 {
			...
			timestamper = <&tstamper 0>;
		};
	};
};
```

`timestamper = <&tstamper 0>` 里，第二个数是 IP 核里的端口索引。一个控制器可以同时挂在多个 PHY 上，分别对应不同通道。

内核里的装配发生在 MDIO 总线枚举阶段。`drivers/net/mdio/fwnode_mdio.c` 的 `fwnode_find_mii_timestamper()` 解析 PHY 节点上的 `timestamper` 属性（一个 phandle 加一个参数），然后调 `register_mii_timestamper(arg.np, arg.args[0])`。`register_mii_timestamper()` 在已注册的控制器链表里按 `device->of_node` 找到那个控制器，调它的 `probe_channel(device, port)` 拿到一个 `struct mii_timestamper *`，再赋给 `phy->mii_ts`。

有两处细节容易踩：

- 如果 PHY 驱动自己已经给 `phy->mii_ts` 赋过值，设备树来的这个不会覆盖它。
- 找不到对应控制器时返回的是 `ERR_PTR(-EPROBE_DEFER)`，也就是让 PHY 延迟重试。所以设备树里 phandle 写错的话，现象是 PHY 一直探测不上，而不是报一个明显的错。

## 内核一侧：mii_timestamper

`include/linux/mii_timestamper.h` 定义了两套接口。驱动实现的是下面这个回调集：

```c
struct mii_timestamper {
	bool (*rxtstamp)(struct mii_timestamper *mii_ts,
			 struct sk_buff *skb, int type);

	void (*txtstamp)(struct mii_timestamper *mii_ts,
			 struct sk_buff *skb, int type);

	int  (*hwtstamp_set)(struct mii_timestamper *mii_ts,
			     struct kernel_hwtstamp_config *kernel_config,
			     struct netlink_ext_ack *extack);

	int  (*hwtstamp_get)(struct mii_timestamper *mii_ts,
			     struct kernel_hwtstamp_config *kernel_config);

	void (*link_state)(struct mii_timestamper *mii_ts,
			   struct phy_device *phydev);

	int  (*ts_info)(struct mii_timestamper *mii_ts,
			struct kernel_ethtool_ts_info *ts_info);

	struct device *device;
};
```

契约写在头文件的注释里，是理解整条路径的关键：

- `rxtstamp()`：请求为 `skb` 取一个接收时间戳。**如果驱动返回 `true`，就表示 skb 已经被接管**，驱动承诺在拿到时间戳之后用 `netif_rx()` 把它送回去。返回 `false` 则表示这个 skb 不归我管，上层照常处理。
- `txtstamp()`：请求为 `skb` 取一个发送时间戳。驱动承诺在拿到时间戳之后用 `skb_complete_tx_timestamp()` 交还。
- `type` 参数是一个 `PTP_CLASS_*` 值，由内核用 `ptp_classify_raw()` 算出来，驱动据此判断"这是不是我要打戳的报文"。

控制器侧则是另一套：

```c
struct mii_timestamping_ctrl {
	struct mii_timestamper *(*probe_channel)(struct device *device,
						 unsigned int port);
	void (*release_channel)(struct device *device,
				struct mii_timestamper *mii_ts);
};
```

驱动在 `probe()` 里调一次 `register_mii_tstamp_controller(&pdev->dev, &ctrl)`，把这个控制器登记进全局链表 `mii_timestamping_devices`；之后每次有 PHY 挂上来，内核就反过来调 `probe_channel()`。`ptp_ines.c` 里 `ines_ptp_probe_channel()` 做的事就是按 `index` 找到对应的 `struct ines_port`，把六个回调填进 `port->mii_ts` 再返回。

### 5.15 和主线已经不一样了

如果你的参考代码来自 PetaLinux 2022.2 / linux-xlnx 5.15 那一代，会发现接口对不上：

| 5.15 | 主线 |
| --- | --- |
| `int (*hwtstamp)(struct mii_timestamper *, struct ifreq *)` | 拆成 `hwtstamp_set()` / `hwtstamp_get()` |
| `struct hwtstamp_config`（UAPI 结构） | `struct kernel_hwtstamp_config` |
| 无 | 多了 `struct netlink_ext_ack *extack` |
| `struct ethtool_ts_info *` | `struct kernel_ethtool_ts_info *` |

变化的原因是内核把 ethtool 的时间戳配置逐步搬到了 netlink 上，驱动不再直接碰 UAPI 结构。这一层转换现在由 PHY 核心代劳：`phy_mii_ioctl()` 处理 `SIOCSHWTSTAMP` 时，先 `copy_from_user()` 拿到 UAPI 的 `struct hwtstamp_config`，用 `hwtstamp_config_to_kernel()` 转成内核结构，交给 `mii_ts->hwtstamp_set()`，再 `hwtstamp_config_from_kernel()` 转回去、`copy_to_user()` 写回——因为**内核可能把请求收窄**：比如你请求 `HWTSTAMP_FILTER_PTP_V2_L2_SYNC`，驱动支持不了，实际生效的是 `HWTSTAMP_FILTER_PTP_V2_EVENT`，用户态需要知道这个结果。

## 网络核心要做的配合

MII 侦听驱动不主动去抓报文，它是被动的。收和发两个方向分别由不同的地方触发。

**发方向**由 MAC 驱动触发。MAC 在把描述符交给硬件之前调 `skb_tx_timestamp(skb)`，它在 `net/core/timestamping.c` 里展开成：

```c
static inline void skb_tx_timestamp(struct sk_buff *skb)
{
	skb_clone_tx_timestamp(skb);
	if (skb_shinfo(skb)->tx_flags & (SKBTX_SW_TSTAMP | SKBTX_BPF))
		skb_tstamp_tx(skb, NULL);
}
```

`skb_clone_tx_timestamp()` 先用 `classify()` 判断这是不是一个需要打戳的 PTP 报文（只有 `skb->dev->phydev && skb->dev->phydev->mii_ts` 都在时才分类），然后用 `skb_clone_sk()` 克隆一份 skb 交给 `mii_ts->txtstamp()`。**克隆而不是交出原 skb**，是因为原 skb 还要继续发给硬件；时间戳回来时走的是这份克隆。

**收方向**则不在 MAC 驱动里，而在网络核心。`net/core/dev.c` 的 `netif_receive_skb_internal()` 一进来就调 `skb_defer_rx_timestamp(skb)`：

```c
static int netif_receive_skb_internal(struct sk_buff *skb)
{
	int ret;

	net_timestamp_check(READ_ONCE(net_hotdata.tstamp_prequeue), skb);

	if (skb_defer_rx_timestamp(skb))
		return NET_RX_SUCCESS;
	...
```

返回 `true` 就直接 `NET_RX_SUCCESS` 收工——skb 归时间戳驱动了，协议栈这条路不用再走。等驱动拿到时间戳、填进 `skb_hwtstamps(skb)->hwtstamp`、调 `netif_rx()`，它才重新进一次这条路径。

`skb_defer_rx_timestamp()` 里有个小细节：它先 `__skb_push(skb, ETH_HLEN)` 把以太网头推回去，分类完再 `__skb_pull()` 拉回来。所以**不管 MAC 驱动有没有提前剥掉以太网头，分类都能正常工作**。

还有一点值得注意：两个函数现在都会先看 `skb->dev->hwprov`（hwtstamp provider）。一个网卡上可能同时挂着多个能打戳的 PHY，只有被选中的那个才真正接管报文；没有 `hwprov` 时退回到"默认时间戳 PHY"（`phy_is_default_hwtstamp()`）。

## 把硬件时间戳配置打开：hwtstamp_config

硬件默认是不打戳的，得先配置。`struct hwtstamp_config` 两个字段：

- `tx_type`：`HWTSTAMP_TX_OFF` 关闭；`HWTSTAMP_TX_ON` 打开；`HWTSTAMP_TX_ONESTEP_SYNC` / `HWTSTAMP_TX_ONESTEP_P2P` 打开并启用一步插入。
- `rx_filter`：`HWTSTAMP_FILTER_NONE` 关闭；`HWTSTAMP_FILTER_PTP_V2_EVENT` 之类按报文类型过滤。

`ines_hwtstamp_set()` 的处理很能说明问题：

```c
switch (cfg->rx_filter) {
case HWTSTAMP_FILTER_NONE:
	ts_stat_rx = 0;
	break;
case HWTSTAMP_FILTER_ALL:
case HWTSTAMP_FILTER_PTP_V1_L4_EVENT:
case HWTSTAMP_FILTER_PTP_V1_L4_SYNC:
case HWTSTAMP_FILTER_PTP_V1_L4_DELAY_REQ:
	return -ERANGE;
case HWTSTAMP_FILTER_PTP_V2_L4_EVENT:
	...
case HWTSTAMP_FILTER_PTP_V2_EVENT:
case HWTSTAMP_FILTER_PTP_V2_SYNC:
case HWTSTAMP_FILTER_PTP_V2_DELAY_REQ:
	ts_stat_rx = TS_ENABLE;
	cfg->rx_filter = HWTSTAMP_FILTER_PTP_V2_EVENT;
	break;
default:
	return -ERANGE;
}
```

- 所有 PTPv1 过滤器和 `HWTSTAMP_FILTER_ALL` 一律 `-ERANGE`：**硬件只认事件报文**，它没法给任意报文打戳。
- 请求 `HWTSTAMP_FILTER_PTP_V2_L2_SYNC`（只要 Sync）时，硬件只能做到"所有 PTPv2 事件报文"，于是把 `cfg->rx_filter` 改写成 `HWTSTAMP_FILTER_PTP_V2_EVENT` 再返回 0。
- 不认识的过滤值返回 `-ERANGE` 而不是 `-EINVAL`——语义上这是"超出了可表示的范围"，而不是参数本身非法。

发方向同理，只接受 `OFF` / `ON` / `ONESTEP_P2P`，其余 `-ERANGE`。

驱动同时通过 `ts_info()` 把能力报给 ethtool：

```c
info->so_timestamping =
	SOF_TIMESTAMPING_TX_HARDWARE |
	SOF_TIMESTAMPING_TX_SOFTWARE |
	SOF_TIMESTAMPING_RX_HARDWARE |
	SOF_TIMESTAMPING_RAW_HARDWARE;

info->tx_types =
	(1 << HWTSTAMP_TX_OFF) |
	(1 << HWTSTAMP_TX_ON) |
	(1 << HWTSTAMP_TX_ONESTEP_P2P);

info->rx_filters =
	(1 << HWTSTAMP_FILTER_NONE) |
	(1 << HWTSTAMP_FILTER_PTP_V2_EVENT);
```

注意这里**没有填 `phc_index`**，下一节会说为什么。

## PHC：ptp_clock_info

时间戳只是一半。另一半是**得有个时钟能被调**。这就是 PHC（PTP Hardware Clock），内核里由 `struct ptp_clock_info` 描述：

```c
struct ptp_clock_info {
	struct module *owner;
	char name[PTP_CLOCK_NAME_LEN];
	s32 max_adj;
	int n_alarm;
	int n_ext_ts;
	int n_per_out;
	int n_pins;
	int n_per_lp;
	int pps;
	unsigned int supported_perout_flags;
	unsigned int supported_extts_flags;
	struct ptp_pin_desc *pin_config;

	int (*adjfine)(struct ptp_clock_info *ptp, long scaled_ppm);
	int (*adjphase)(struct ptp_clock_info *ptp, s32 phase);
	s32 (*getmaxphase)(struct ptp_clock_info *ptp);
	int (*adjtime)(struct ptp_clock_info *ptp, s64 delta);
	int (*gettime64)(struct ptp_clock_info *ptp, struct timespec64 *ts);
	int (*gettimex64)(struct ptp_clock_info *ptp, struct timespec64 *ts,
			  struct ptp_system_timestamp *sts);
	int (*getcrosststamp)(struct ptp_clock_info *ptp,
			      struct system_device_crosststamp *cts);
	int (*settime64)(struct ptp_clock_info *p, const struct timespec64 *ts);
	int (*getcycles64)(struct ptp_clock_info *ptp, struct timespec64 *ts);
	int (*getcyclesx64)(struct ptp_clock_info *ptp, struct timespec64 *ts,
			    struct ptp_system_timestamp *sts);
	int (*getcrosscycles)(struct ptp_clock_info *ptp,
			      struct system_device_crosststamp *cts);
	int (*enable)(struct ptp_clock_info *ptp,
		      struct ptp_clock_request *request, int on);
	int (*verify)(struct ptp_clock_info *ptp, unsigned int pin,
		      enum ptp_pin_function func, unsigned int chan);
	long (*do_aux_work)(struct ptp_clock_info *ptp);
	int (*perout_loopback)(struct ptp_clock_info *ptp, unsigned int index,
			       int on);
};
```

几个必须实现的回调：

- `adjfine()`：调频率，`scaled_ppm` 带 16 位二进制小数位。**同步稳态靠的是它**——`ptp4l` 每秒都用算出来的偏差微调频率，而不是不停地跳时间。
- `adjtime()`：整体平移时间，单位纳秒。开机第一次对齐时用。
- `gettimex64()`：读硬件时钟，可以顺带读一对系统时钟时间戳。`gettime64()` 已被标记为废弃，新驱动应该实现 `gettimex64()`。
- `settime64()`：直接设时间。
- `enable()`：开关告警、外部时间戳、周期输出这些辅助功能。**不支持的功能返回 `-EOPNOTSUPP`**，不要返回别的错误码。
- `verify()`：告诉内核某个引脚能不能承担某个功能。

注册和注销：

```c
extern struct ptp_clock *ptp_clock_register(struct ptp_clock_info *info,
					    struct device *parent);
extern int ptp_clock_unregister(struct ptp_clock *ptp);
```

`ptp_clock_register()` 成功返回有效指针，失败返回 `PTR_ERR`；**如果内核没开 `CONFIG_PTP_1588_CLOCK`，它返回 `NULL`**，驱动必须能优雅地处理这种情况，不能直接解引用。

注册成功后内核会创建 `/dev/ptpN`，`N` 可以用 `ptp_clock_index()` 查到。这个设备节点可以直接当 POSIX 时钟 id 用，`clock_gettime(phc_fd, ...)`、`clock_settime()` 都能作用在硬件时钟上——`phc2sys` 就是这么把 PHC 的时间同步到系统时钟的。

写 PHC 驱动时最容易忽略的是**重入**：这些回调可能同时从 `ioctl`、网络收包路径和内核工作队列里被调用。读写寄存器组要像 `ptp_ines.c` 那样用 `spin_lock_irqsave()` / `spin_unlock_irqrestore()` 包起来。

### 主线的 ptp_ines.c 没有注册 PHC

这是一个容易踩坑的地方。`drivers/ptp/ptp_ines.c` 里**从头到尾没有调用过 `ptp_clock_register()`**，它只调了 `register_mii_tstamp_controller()`。`ines_ts_info()` 也没有填 `phc_index`。

也就是说，用主线这个驱动：

- `ethtool -T eth0` 会告诉你支持硬件收发时间戳，但 `PTP Hardware Clock` 那一行是空的；
- 没有 `/dev/ptpN`；
- `ptp4l` 能拿到时间戳、能算出偏差，但**没有任何办法把偏差喂回 FPGA 里的时钟**。

要闭环，FPGA 侧必须把时钟寄存器暴露出来，再写一个 PHC 驱动（可以是独立的 platform driver，也可以把 `ptp_clock_info` 挂进 `ptp_ines.c` 一起注册）。这也符合 IP 核的定位：它的框图里 TSU 和 PTP Slave clock 是两个模块，驱动只接了前者。

## ptp_ines.c 里的一条实际路径

### 收方向

`skb_defer_rx_timestamp()` 调 `ines_rxtstamp()`：

```c
static bool ines_rxtstamp(struct mii_timestamper *mii_ts,
			  struct sk_buff *skb, int type)
{
	struct ines_port *port = container_of(mii_ts, struct ines_port, mii_ts);
	struct skb_shared_hwtstamps *ssh;
	u64 ns;

	if (!port->rxts_enabled)
		return false;

	ns = ines_find_rxts(port, skb, type);
	if (!ns)
		return false;

	ssh = skb_hwtstamps(skb);
	ssh->hwtstamp = ns_to_ktime(ns);
	netif_rx(skb);

	return true;
}
```

`ines_find_rxts()` 先调 `ines_rxfifo_read()` 把硬件 FIFO 里攒着的时间戳全部读出来，挂进 `port->events` 链表（每个事件带一个 `jiffies + HZ` 的超时，一秒后作废），然后遍历链表找匹配的。

**匹配不上就返回 `false`**：这个 skb 回到 `netif_receive_skb_internal()` 继续走正常路径，只是没有硬件时间戳而已。帧不会丢，只是精度退回到软件时间戳。

### 发方向

`skb_clone_tx_timestamp()` 调 `ines_txtstamp()`：

```c
static void ines_txtstamp(struct mii_timestamper *mii_ts,
			  struct sk_buff *skb, int type)
{
	...
	if (!port->txts_enabled || ines_txts_onestep(port, skb, type)) {
		kfree_skb(skb);
		return;
	}

	spin_lock_irqsave(&port->lock, flags);
	if (port->tx_skb)
		old_skb = port->tx_skb;
	port->tx_skb = skb;
	spin_unlock_irqrestore(&port->lock, flags);

	kfree_skb(old_skb);

	schedule_delayed_work(&port->ts_work, 1);
}
```

三件事：

- 一步模式下（`CM_ONE_STEP` 置位且这是 Sync 或 Pdelay_Resp），时间戳已经由硬件写进帧里了，这份克隆直接 `kfree_skb()` 扔掉。
- 驱动**只保留一个待处理 skb**（`port->tx_skb`），新的进来就把旧的释放掉。也就是说它不支持并发的发送时间戳请求——这也是为什么 PTP 的事件报文间隔通常以秒计。
- 用 `schedule_delayed_work(&port->ts_work, 1)` 推迟一个 jiffy 再去读 FIFO，给硬件留出把时间戳写进 FIFO 的时间。

工作队列函数 `ines_txtstamp_work()` 读 FIFO、匹配、填 `skb_shared_hwtstamps`，最后调 `skb_complete_tx_timestamp(skb, &ssh)` 交还。

### 怎么把时间戳和报文对上

时间戳从 FIFO 读出来是一串裸数据：`tag`、`sec`、`nsec`、`clkid`、`portnum`、`seqid`。`ines_match()` 用 skb 里的 PTP 头逐个比对：

```c
if (tag_to_msgtype(ts->tag & 0x7) != msgtype) ... return false;
if (ts->clkid != clkid)                     ... return false;
if (ts->portnum != portn)                   ... return false;
if (ts->seqid != seqid)                     ... return false;
```

也就是靠 **`messageType` + `clockIdentity` + `portNumber` + `sequenceId`** 四元组。四个字段必须全部对上，因为 TSU 不知道哪个 skb 对应哪条时间戳，它只知道"第 N 号端口上出现过一条 Sync，序号 13625"。

这也解释了上一篇为什么强调 `sequenceId` 和 `sourcePortIdentity` 是配对用的：它们不只是协议字段，在硬件时间戳的实现里，它们就是**关联表**。

`tag_to_msgtype()` 负责把硬件的 `tag` 低 3 位翻译成 `messageType`：

| `tag` | `messageType` |
| --- | --- |
| 1 | Sync |
| 2 | Pdelay_Req |
| 3 | Pdelay_Resp |
| 4 | Delay_Req |

其它值一律映射成 `0xf`，必然匹配失败。

## 时间戳怎么回到 socket：SO_TIMESTAMPING

到这一步，时间戳已经在 skb 上了。用户态要拿到它，用的是 `SO_TIMESTAMPING`。

`setsockopt()` 打开方式大致是：

```c
int flags = SOF_TIMESTAMPING_RX_HARDWARE |
	    SOF_TIMESTAMPING_TX_HARDWARE |
	    SOF_TIMESTAMPING_RAW_HARDWARE;
setsockopt(fd, SOL_SOCKET, SO_TIMESTAMPING, &flags, sizeof(flags));
```

常用的标志：

- `SOF_TIMESTAMPING_RX_HARDWARE` / `SOF_TIMESTAMPING_TX_HARDWARE`：要硬件时间戳。
- `SOF_TIMESTAMPING_RAW_HARDWARE`：拿原始硬件时钟时间戳，而不是内核换算过的。
- `SOF_TIMESTAMPING_OPT_TSONLY`：只回时间戳，不回整个报文。
- `SOF_TIMESTAMPING_OPT_ID`：给每个时间戳一个序号（`ee_data`），方便和发出去的报文对应。
- `SOF_TIMESTAMPING_OPT_CMSG`：接收时间戳通过 cmsg 回。
- `SOF_TIMESTAMPING_TX_SCHED` / `TX_ACK` / `TX_COMPLETION`：分别要进队列、收到 ACK、发送完成时刻的时间戳。

**收方向**很简单：`recvmsg()` 的控制消息里找 `SCM_TIMESTAMPING`，它是一个 `struct timespec[3]`——`ts[0]` 软件、`ts[1]` 旧式变换后的硬件时间戳、`ts[2]` 原始硬件时间戳。

**发方向**要绕一下：发送时间戳不会出现在 `recvmsg()` 的正常返回里，而是**被塞进这个 socket 的错误队列**。应用需要用 `recvmsg(fd, ..., MSG_ERRQUEUE)` 去捞，并在控制消息里读 `sock_extended_err`：`ee_origin == SO_EE_ORIGIN_TIMESTAMPING` 表明这是一个时间戳，`ee_info` 是 `SCM_TSTAMP_SND`，`ee_data` 是序号。

内核这一侧的动作在 `skb_complete_tx_timestamp()` 里：

```c
static void __skb_complete_tx_timestamp(struct sk_buff *skb,
					struct sock *sk,
					int tstype,
					bool opt_stats)
{
	struct sock_exterr_skb *serr;
	int err;

	BUILD_BUG_ON(sizeof(struct sock_exterr_skb) > sizeof(skb->cb));

	serr = SKB_EXT_ERR(skb);
	memset(serr, 0, sizeof(*serr));
	serr->ee.ee_errno = ENOMSG;
	serr->ee.ee_origin = SO_EE_ORIGIN_TIMESTAMPING;
	serr->ee.ee_info = tstype;
	...
	err = sock_queue_err_skb(sk, skb);

	if (err)
		kfree_skb(skb);
}
```

`ee_errno = ENOMSG` 是个容易误判的地方：**错误队列里放的是时间戳，不是真的出错了**。只看 `errno` 的代码会以为发送失败。

还有个权限门槛。`skb_may_tx_timestamp()` 在没有 `SOF_TIMESTAMPING_OPT_TSONLY`、且 `net.core.tstamp_allow_data` 为 0 时，要求 socket 具备 `CAP_NET_RAW`。这是为了防止普通进程借发送时间戳探测网络时序。

## 用户态：ethtool、ptp4l、phc2sys

先确认硬件能力：

```bash
ethtool -T eth0
```

输出里要看三行：`Hardware Transmit Timestamp Modes`（有没有 `on` / `onestep-p2p`）、`Hardware Receive Filter Modes`（有没有 `ptp-v2-event`）、`PTP Hardware Clock`（有没有编号）。**没有编号就说明没有 PHC**，`ptp4l` 只能当只读的时间戳消费者。

`ptp4l` 的常用选项：

```bash
ptp4l -i eth0 -H -s -m
```

| 选项 | 含义 |
| --- | --- |
| `-i` | 网络接口 |
| `-H` | 硬件时间戳；`-S` 软件；`-L` 回环 |
| `-A` / `-E` / `-P` | 自动 / 端到端 / 对等延迟机制 |
| `-2` / `-4` / `-6` | 二层（IEEE 802.3）/ UDPv4 / UDPv6 |
| `-s` | 只做从时钟 |
| `-t` | 透明时钟模式 |
| `-f` | 配置文件 |
| `-m` | 打日志到标准输出；`-q` 不打 syslog |
| `-l` | 日志级别 |

gPTP（IEEE 802.1AS）要注意把 `transportSpecific` 改成 `0x1`，在 `gPTP.cfg` 里已经设好了。

`ptp4l` 把 PHC 调准之后，系统时钟还得跟着 PHC 走：

```bash
phc2sys -s eth0 -w
```

`-s` 指定源（也可以直接写 `/dev/ptp0`），`-w` 表示等 `ptp4l` 进入稳定状态再开始同步。

## 换个位置打时间戳会怎样

MII 侦听只是四条路里的一条。换成别的位置，软件侧的接口会跟着变：

- **MAC 内**（如 ZynqMP GEM 的 `macb_ptp.c`）：时间戳由 MAC 硬件给，驱动直接实现 `ptp_clock_info` 和 `ndo_eth_ioctl`，收发都在 MAC 驱动的收包/发包路径里完成，不需要 `mii_timestamper` 这一层。发方向靠 `SKBTX_HW_TSTAMP` / `SKBTX_IN_PROGRESS` 标志告诉驱动"这个 skb 要打戳"，收方向靠 `skb_tstamp_tx()` / `skb_hwtstamps()`。优点是集成度高，缺点是时间戳点在 MAC 的 FIFO 边界，离网线还有 PHY 的收发延迟。
- **PHY 内**（如 TI DP83640 的 `dp83640.c`）：最靠近网线，精度最好。PHY 驱动通过 `phy_driver_register()` 注册，在 `config_init` / `probe` 阶段把 `mii_timestamper` 挂到 `phydev->mii_ts` 上——和设备树那条路是同一套接口，只是省掉了 `timestamper` 属性。
- **DSA 交换芯片**：PHC 叠加在网卡之上。一条链路上可能同时存在交换机、PHY、MAC 三个 PHC，用 `ethtool -T` 看到的 `phc_index` 只是其中一个，需要靠 `SOF_TIMESTAMPING_BIND_PHC` 之类的机制选对。

选哪条路，取决于你能不能改 PHY、能不能改 MAC、以及 FPGA 里有没有地方放 TSU。MII 侦听之所以值得单独做一个 IP 核，就是因为它在"两个都不能改"的时候仍然能用。

## 小结

- **FPGA 侧**：TSU 旁挂在 MII/GMII 上，在帧起始定界符处锁存硬件时钟，把 `messageType`/`clockIdentity`/`portNumber`/`sequenceId` 和时间戳一起写进 FIFO。
- **装配**：设备树用 `timestamper = <&ctrl N>` 把控制器的某个通道挂到 PHY 节点上，MDIO 枚举时 `register_mii_timestamper()` 找到控制器并调 `probe_channel()`。
- **内核侧**：`struct mii_timestamper` 的 `rxtstamp()` / `txtstamp()` 是被动回调；发方向由 MAC 驱动的 `skb_tx_timestamp()` 触发，收方向由 `netif_receive_skb_internal()` 的 `skb_defer_rx_timestamp()` 触发。
- **交还**：收方向填 `skb_hwtstamps()` 后 `netif_rx()`，发方向调 `skb_complete_tx_timestamp()`。匹配不上就返回 `false`，帧照常走，只是没有硬件时间戳。
- **socket**：`SO_TIMESTAMPING` 的接收时间戳走 `recvmsg()` 的 `SCM_TIMESTAMPING`，发送时间戳走错误队列——`ee_origin == SO_EE_ORIGIN_TIMESTAMPING`，`ee_errno == ENOMSG` 是正常的。
- **PHC**：`ptp_clock_register(struct ptp_clock_info *info, struct device *parent)` 之后才有 `/dev/ptpN`。主线 `ptp_ines.c` 没有注册 PHC，要闭环得自己补一个。

时间戳的质量由硬件决定，但能不能用起来，取决于这条链上每一层都接对了。这也是为什么这类设计里"驱动调通了"和"同步上了"完全是两件事。

## 参考资料

- [Linux 内核源码：`include/linux/mii_timestamper.h`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/include/linux/mii_timestamper.h)
- [Linux 内核源码：`drivers/net/phy/mii_timestamper.c`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/drivers/net/phy/mii_timestamper.c)
- [Linux 内核源码：`drivers/net/ptp/ptp_ines.c`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/drivers/net/ptp/ptp_ines.c)
- [Linux 内核源码：`include/linux/ptp_clock_kernel.h`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/include/linux/ptp_clock_kernel.h)
- [Linux 内核源码：`net/core/timestamping.c`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/net/core/timestamping.c)
- [设备树绑定：`Documentation/devicetree/bindings/ptp/timestamper.txt`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/Documentation/devicetree/bindings/ptp/timestamper.txt)
- [设备树绑定：`Documentation/devicetree/bindings/ptp/ptp-ines.txt`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/Documentation/devicetree/bindings/ptp/ptp-ines.txt)
- [The Linux PTP Project (linuxptp)](http://linuxptp.sourceforge.net/) — `ptp4l` 与 `phc2sys` 的选项说明。
