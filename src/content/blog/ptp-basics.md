---
title: 'PTP 基础：延迟请求—响应机制与报文格式'
description: '从对表说起，理解 IEEE 1588 的延迟请求—响应机制、四个时间戳如何算出路径延迟与时钟偏差，再逐字段拆解通用头和五种核心报文的格式。'
pubDate: '2026-12-29'
lang: 'zh-Hans'
translationKey: 'ptp-basics'
tags: ['PTP']
---

不知道大家是否有这种经历：我还小的时候，每天到了下午 7 点，家里的老人们就会端坐在电视面前。左手横抬着，右手捏着手表的旋钮把分针调到 12 的位置。只等到 CCTV-1 滴滴滴的三声响的最后一声的时候，瞬间按下手表的旋钮，手表又重新开始走字。于是老人们完成了一次成功的对时，手表又重新同步到了国际时间。

以前的手表质量不大行，隔三差五就需要和 CCTV 同步这么一次，不然一天就可能会差出来几十秒甚至几分钟，一个月下来就可能赶不上火车了。这其实就是一种古朴的"时间同步"过程。以前有些家里还有那种笨重的大摆锤钟，每到整点就会当当当响那么几下。反而这些看起来就很笨重的家伙时间很精确，有时候一年下来也不需要重新调几秒。

到了智能手机时代，大家手上的手机都不需要有事儿没事儿和 CCTV 对那么一下了。新买来的手机第一次开机时间就是对的。一方面是因为现在的电子设备基本都集成了实时时钟（RTC）模块，靠小电池或主机电池供电，关机的时候也能维持走时，出厂时校准一次，能撑几个月甚至一年。另一方面，智能设备基本都是联网的，开机之后即便 RTC 里的时间不准，也能很快连上网，从网络服务器上拿到正确的时间。这里最常见的协议叫 NTP。

## PTP 要解决什么

NTP 够用，但它的精度上限摆在那里。NTP 的时间戳通常在操作系统里打，报文要经过中断、排队、调度才能被取到，抖动动辄几十到上百微秒，而且随 CPU 负载波动。对于"服务器日志对得上"这类需求，毫秒级足够；但对于 5G 基站、工业控制、广播电视、金融撮合这些场景，毫秒甚至微秒都不够。

PTP（Precision Time Protocol，精确时间协议）的思路是：**把打时间戳这件事从软件挪到硬件**。让网卡或 PHY 在报文进出网口的瞬间，把硬件时钟的当前值锁存下来。这样时间戳的抖动只取决于硬件，而不是操作系统的调度。配合硬件时间戳，PTP 在局域网里可以做到亚微秒级同步，条件好的时候能到几十纳秒。

所以理解 PTP 的关键是两个问题：

1. 协议本身怎么算出"我比主时钟差多少"——这是**机制**。
2. 报文在网线上到底长什么样——这是**格式**。

本文就按这个顺序来。至于时间戳具体由谁在哪儿打、Linux 和 FPGA 各负责哪一层，那是[另一篇](/blog/ptp-fpga-linux/)的内容。

## 版本

PTP 由 IEEE 1588 定义，版本演进如下：

- **IEEE 1588-2002（PTPv1）**：最早的版本，与 v2 **不兼容**，现在基本只在老设备上见到。
- **IEEE 1588-2008（PTPv2）**：目前部署最广的版本。本文讲的报文格式都以它为准。
- **IEEE 1588-2019**：常被叫作 v2.1。它保持了 `versionPTP = 2` 不变（所以和 v2 互通），主要改动是报文头里几个保留字段被重新启用，以及安全机制、可管理性方面的增强。

## 时钟角色

一个 PTP 域里有几种角色：

- **祖父时钟（Grandmaster, GM）**：整个域的时间源头，通常锁定到 GPS 或原子钟。
- **主时钟 / 从时钟（Master / Slave）**：这是相对一对端口而言的。主端口发时间，从端口跟着调。
- **普通时钟（Ordinary Clock, OC）**：只有一个 PTP 端口，要么当主、要么当从。
- **边界时钟（Boundary Clock, BC）**：有多个端口，一侧当从（跟着上游调），另一侧当主（往下游发）。它把时间"接力"下去，不让报文穿过自己。
- **透明时钟（Transparent Clock, TC）**：让 PTP 报文穿过自己，但把报文在自己内部停留了多久写进 `correctionField`，下游据此扣除这段误差。

谁是祖父时钟由**最佳主时钟算法（BMCA）**决定。域里每个端口周期性地发 Announce 报文，里面带着自己的时钟质量（`priority1`、`clockClass`、`clockAccuracy`、`offsetScaledLogVariance`、`priority2` 等）。大家按同一套规则比较，选出质量最好的那个作为祖父时钟。这就是 Announce 报文的意义——**它不携带时间，只携带"我有多好"**。

## 延迟请求—响应机制

PTP 有两套延迟测量机制。最常用的是**延迟请求—响应机制（Delay Request-Response）**，也叫端到端（E2E）机制：

<img src="/images/ptp-basics/ptp-e2e.png" alt="延迟请求—响应机制的时序图：主时钟在 t1 发出 Sync，从时钟在 t2 收到；主时钟随后发出 Follow_Up；Slave 在 t3 发出 Delay_Req，Master 在 t4 收到；最后 Master 发回 Delay_Resp。右侧列出从时钟在各阶段已知的时间戳。" width="487" height="445" loading="lazy" decoding="async" style="background-color: white;" />

*图 1：延迟请求—响应机制中的四个时间戳（IEEE 1588-2008 图 34）。*

四个时间戳分别是：

| 记号 | 含义 | 谁打的 |
| --- | --- | --- |
| $t_1$ | Sync 报文离开主时钟的时刻 | 主时钟 |
| $t_2$ | Sync 报文到达从时钟的时刻 | 从时钟 |
| $t_3$ | Delay_Req 报文离开从时钟的时刻 | 从时钟 |
| $t_4$ | Delay_Req 报文到达主时钟的时刻 | 主时钟 |

注意图右侧那一列"从时钟已知的时间戳"：从时钟刚收到 Sync 时只知道 $t_2$，还差 $t_1$；等 Follow_Up 到了才凑齐 $t_1, t_2$；发出 Delay_Req 后有了 $t_3$；最后 Delay_Resp 把 $t_4$ 送回来，四个齐了才能算。

### 怎么算

设从时钟相对主时钟的偏差为 $\theta$（从时钟读数减去主时钟读数），主到从的路径延迟为 $d_{ms}$，从到主的路径延迟为 $d_{sm}$。那么：

$$
t_2 - t_1 = \theta + d_{ms}
$$

$$
t_4 - t_3 = -\theta + d_{sm}
$$

两个式子里有 $\theta$、$d_{ms}$、$d_{sm}$ 三个未知数，解不出来。PTP 做了一个假设：**往返路径对称**，即 $d_{ms} = d_{sm} = d$。于是两式相加可以把 $\theta$ 消掉，两式相减可以把 $d$ 消掉：

$$
\text{meanPathDelay} = \frac{(t_2 - t_1) + (t_4 - t_3)}{2}
$$

$$
\text{offsetFromMaster} = (t_2 - t_1) - \text{meanPathDelay} = \frac{(t_2 - t_1) - (t_4 - t_3)}{2}
$$

第二个等式的另一种写法 $\frac{(t_2 - t_3) + (t_4 - t_1)}{2}$ 在标准里也给了，两种形式代数上等价。

**对称性假设是 PTP 精度的主要天花板。** 如果两个方向的实际延迟不对称（比如收发走不同长度的光纤、或者中间设备的队列在某个方向上更挤），算出来的偏差里就会混进一半的不对称量，这个误差是算法本身消不掉的。遇到这种链路，要么在工程上把两个方向配平，要么改用能测出单向延迟的机制（比如带 Pdelay 的透明时钟）。

### 一步与两步

为什么 Sync 之后还要跟一个 Follow_Up？

因为时间戳是在报文**真正离开网口**的那一刻才产生的，而那时候整帧已经交给 MAC 了，软件来不及回头改包里的时间戳字段。于是有了两种做法：

- **两步（Two-step）**：Sync 报文里的 `originTimestamp` 只是个估计值（可以是 0），精确的 $t_1$ 放在随后单独发送的 Follow_Up 报文的 `preciseOriginTimestamp` 里。`twoStepFlag` 置 1。
- **一步（One-step）**：硬件在报文发出的同时，直接把精确时间戳写进帧里（或者把"实际发送时刻 − 字段里的值"这个差写进 `correctionField`）。这样就不需要 Follow_Up，`twoStepFlag` 为 0。

一步模式省一个报文，对高报文率场景更友好，但要求硬件能实时改包，成本更高。所以 `twoStepFlag` 只对 Sync 和 Pdelay_Resp 有意义，别的报文上这个位是保留的。

### 对等延迟机制

另一套机制是**对等延迟机制（Peer Delay Mechanism）**，也叫 P2P。它测的是**相邻两个设备之间那一段链路**的延迟，而不是端到端的：链路两端互相发 Pdelay_Req / Pdelay_Resp，各自算出这一跳的延迟，然后各自修正。

它和 E2E 的区别不只是报文名字：

- E2E 测的是整条路径，所以中间必须都是普通设备或者透明时钟；P2P 要求路径上**每个**设备都支持 P2P，包括交换机。
- P2P 下交换机会参与延迟测量，所以拓扑变化（比如某条链路断了换了条路）能被更快吸收。
- E2E 用 Delay_Req / Delay_Resp 和组播地址 `01-1B-19-00-00-00`；P2P 用 Pdelay_Req / Pdelay_Resp 和 `01-80-C2-00-00-0E`。

一条 PTP 通信路径上所有时钟必须用同一套机制，否则一个只认 Delay_Req、一个只回 Pdelay_Resp，就对不上话了。

## 承载方式

PTP 报文本身和承载层无关，标准定义了几种映射：

- **PTP over IEEE 802.3 / Ethernet（裸以太网）**：直接塞在以太网帧里，EtherType 为 `0x88F7`。不经 IP，延迟最小、也最容易做到高精度，但只能在同一个二层广播域内用。
- **PTP over UDP over IPv4**：事件报文的目的端口是 **319**，通用报文的目的端口是 **320**。组播地址是 `224.0.1.129`（除对等延迟机制外的所有报文）和 `224.0.0.107`（对等延迟机制报文）。标准允许把 UDP 校验和置 0，也要求不使用 IPv4 选项。
- **PTP over UDP over IPv6**：和 IPv4 类似，只是地址族不同。

裸以太网封装下的组播 MAC 地址：

<img src="/images/ptp-basics/multicast-mac.png" alt="组播 MAC 地址表：除对等延迟机制外的所有报文用 01-1B-19-00-00-00，对等延迟机制报文用 01-80-C2-00-00-0E。" width="523" height="78" loading="lazy" decoding="async" style="background-color: white;" />

*图 2：裸以太网封装下的组播 MAC 地址（IEEE 1588-2008 表 F.1）。*

### transportSpecific

报文头第一个字节的高 4 位是 `transportSpecific`，它的含义由承载层决定：

- **以太网封装**：0 表示按 IEEE 1588 使用的 PTP 报文，1 表示按 IEEE 802.1AS（Ethernet AVB，也就是 gPTP）使用的报文。
- **UDP/IPv4 封装**：最低位用于兼容 PTPv1 时代的硬件——置位时，PTP 事件报文的 UDP 负载需要补齐到至少 124 字节；其余三位保留。
- **UDP/IPv6 封装**：接收端忽略这个字段。

实际工程里这个字段经常是 0。linuxptp 的 `transportSpecific` 配置项默认值就是 0；跑 gPTP 时才在配置文件里改成 `0x1`。

## 通用头（34 字节）

**所有** PTP 报文都以同一个 34 字节的通用头开头：

<img src="/images/ptp-basics/common-header.png" alt="PTP 通用报文头字段表，列出 transportSpecific、messageType、versionPTP、messageLength、domainNumber、flagField、correctionField、sourcePortIdentity、sequenceId、controlField、logMessageInterval 的位宽、字节数和偏移量。" width="725" height="404" loading="lazy" decoding="async" style="background-color: white;" />

*图 3：通用报文头（IEEE 1588-2008 表 18）。*

逐字段说明：

| 字段 | 偏移 | 字节 | 说明 |
| --- | --- | --- | --- |
| `transportSpecific` | 0（高 4 位） | 4 bit | 承载层相关，见上一节 |
| `messageType` | 0（低 4 位） | 4 bit | 报文类型枚举，见下节 |
| `versionPTP` | 1（低 4 位） | 4 bit | PTPv2 填 2 |
| `messageLength` | 2 | 2 | 整条 PTP 报文的字节数，从通用头第一个字节算起，到报文最后一个字节为止 |
| `domainNumber` | 4 | 1 | PTP 域编号，默认域为 0 |
| `flagField` | 6 | 2 | 标志位，见下文 |
| `correctionField` | 8 | 8 | 修正量，分辨率是 $2^{-16}\ \text{ns}$ |
| `sourcePortIdentity` | 20 | 10 | 发送端口的身份：8 字节 `clockIdentity` + 2 字节 `portNumber` |
| `sequenceId` | 30 | 2 | 序号，报文丢了或者乱序时靠它对上号 |
| `controlField` | 32 | 1 | 为兼容 PTPv1 保留的旧字段；PTPv2 里判断报文类型以 `messageType` 为准 |
| `logMessageInterval` | 33 | 1 | 报文发送间隔的对数，实际间隔是 $2^{\text{logMessageInterval}}$ 秒 |

两个值得单独说的字段：

**`correctionField`** 的单位不是纳秒，而是 $2^{-16}$ 纳秒。透明时钟把报文在自己内部的驻留时间累加进这个字段，下游在算延迟时把它扣掉。分辨率为 $2^{-16}\ \text{ns}$ 意味着能表示比 1 ns 更细的量——比如 2.5 ns 会被编码成 `0x0000000000028000`。

**`sourcePortIdentity`** 里的 `clockIdentity` 通常由端口的 MAC 地址生成：在 6 字节 MAC 中间插入 `ff:fe`，得到 8 字节。比如 MAC `64:57:a6:a8:f6:9f` 对应的 `clockIdentity` 是 `64:57:a6:ff:fe:a8:f6:9f`。如果设备没有 MAC 地址，标准也定义了其他生成方式。

### messageType

`messageType` 是报文类型的枚举值：

<img src="/images/ptp-basics/message-type.png" alt="messageType 字段取值表：Sync=0、Delay_Req=1、Pdelay_Req=2、Pdelay_Resp=3 为事件报文；Follow_Up=8、Delay_Resp=9、Pdelay_Resp_Follow_Up=0xA、Announce=0xB、Signaling=0xC、Management=0xD 为通用报文。" width="525" height="380" loading="lazy" decoding="async" style="background-color: white;" />

*图 4：`messageType` 的取值（IEEE 1588-2008 表 19）。*

这张表里最重要的一列是 **Message class**：

- **Event（事件报文）**：进出端口时**必须打时间戳**。包括 Sync、Delay_Req、Pdelay_Req、Pdelay_Resp。
- **General（通用报文）**：不需要时间戳。包括 Follow_Up、Delay_Resp、Announce 等。

这个区分直接决定了硬件要做什么：时间戳单元只需要盯住事件报文，通用报文直接放行。这也解释了为什么 Sync 要拆成 Sync + Follow_Up 两个报文——Sync 是事件报文要打时间戳，Follow_Up 是通用报文不需要。

日常调试最常打交道的五种报文：

| 报文 | 方向 | `messageType` | 类别 |
| --- | --- | --- | --- |
| Announce | M→S | `0xB` | 通用 |
| Sync | M→S | `0x0` | **事件** |
| Follow_Up | M→S | `0x8` | 通用 |
| Delay_Req | S→M | `0x1` | **事件** |
| Delay_Resp | M→S | `0x9` | 通用 |

### flagField

<img src="/images/ptp-basics/flag-field.png" alt="flagField 取值表：第 0 字节的 alternateMasterFlag、twoStepFlag、unicastFlag 和两个 profile 专用位，以及第 1 字节的 leap61、leap59、currentUtcOffsetValid、ptpTimescale、timeTraceable、frequencyTraceable。" width="763" height="616" loading="lazy" decoding="async" style="background-color: white;" />

*图 5：`flagField` 的取值（IEEE 1588-2008 表 20）。*

常用的几位：

- **`twoStepFlag`**（第 0 字节 bit 1，仅 Sync / Pdelay_Resp）：两步时钟为 TRUE，一步时钟为 FALSE。
- **`unicastFlag`**（第 0 字节 bit 2，所有报文）：目的地址是单播时为 TRUE，组播时为 FALSE。
- **`alternateMasterFlag`**（第 0 字节 bit 0）：发送端口处于 alternate master 状态时为 TRUE。
- **`currentUtcOffsetValid`**（第 1 字节 bit 2，仅 Announce）：`currentUtcOffset` 字段是否有效。
- **`ptpTimescale`**（第 1 字节 bit 3，仅 Announce）：时间尺度是 PTP（即 TAI）还是 ARB。
- **`timeTraceable`**（第 1 字节 bit 4，仅 Announce）：时间是否可溯源到主参考时间源。
- **`frequencyTraceable`**（第 1 字节 bit 5，仅 Announce）：频率是否可溯源到主参考时间源。

## 五种报文

### Announce（`0xB`）

Announce 报文用来向域里其他时钟**通告自己的时间同步能力**——当前时间、时钟身份、支持的同步方式等。它由祖父时钟周期性发出，域内所有时钟都会收到。BMCA 选主靠的就是它。

<img src="/images/ptp-basics/announce-fields.png" alt="Announce 报文字段表：通用头 34 字节，originTimestamp 10 字节，currentUtcOffset 2 字节，保留 1 字节，grandmasterPriority1、grandmasterClockQuality 4 字节、grandmasterPriority2、grandmasterIdentity 8 字节、stepsRemoved 2 字节、timeSource。" width="601" height="294" loading="lazy" decoding="async" style="background-color: white;" />

*图 6：Announce 报文字段（IEEE 1588-2008 表 25）。*

| 字段 | 偏移 | 字节 | 说明 |
| --- | --- | --- | --- |
| `originTimestamp` | 34 | 10 | 一般是 0，或者是发送时刻的一个估计值 |
| `currentUtcOffset` | 44 | 2 | TAI 与 UTC 的差，目前是 37 秒 |
| `grandmasterPriority1` | 47 | 1 | BMCA 第一优先级，数值越小越优先 |
| `grandmasterClockQuality` | 48 | 4 | `clockClass` 1 字节 + `clockAccuracy` 1 字节 + `offsetScaledLogVariance` 2 字节 |
| `grandmasterPriority2` | 52 | 1 | BMCA 第二优先级 |
| `grandmasterIdentity` | 53 | 8 | 祖父时钟的 `clockIdentity` |
| `stepsRemoved` | 61 | 2 | 到祖父时钟经过了几跳 |
| `timeSource` | 63 | 1 | 时间来源，如 `0x20` 表示 GPS |

整条 Announce 报文固定 64 字节。

### Sync（`0x0`）与 Delay_Req（`0x1`）

这两个报文的结构完全一样：通用头 + 10 字节 `originTimestamp`。

<img src="/images/ptp-basics/sync-delay-req-fields.png" alt="Sync 与 Delay_Req 报文字段表：通用头 34 字节加 originTimestamp 10 字节。" width="591" height="138" loading="lazy" decoding="async" style="background-color: white;" />

*图 7：Sync 与 Delay_Req 报文字段（IEEE 1588-2008 表 26）。*

整条报文 44 字节。两者虽然结构相同，语义上却是反的：

- **Sync** 由主时钟发出。一步模式下 `originTimestamp` 是精确的 $t_1$；两步模式下它只是估计值，精确值在 Follow_Up 里。
- **Delay_Req** 由从时钟发出，`originTimestamp` 一般填 0——它需要的不是自己发出的时刻（那是 $t_3$，自己知道），而是主时钟收到它的时刻 $t_4$，那个值由主时钟在 Delay_Resp 里送回来。

### Follow_Up（`0x8`）

<img src="/images/ptp-basics/follow-up-fields.png" alt="Follow_Up 报文字段表：通用头 34 字节加 preciseOriginTimestamp 10 字节。" width="587" height="132" loading="lazy" decoding="async" style="background-color: white;" />

*图 8：Follow_Up 报文字段（IEEE 1588-2008 表 27）。*

通用头 + 10 字节 `preciseOriginTimestamp`，整条 44 字节。里面装的就是对应 Sync 报文的精确发送时刻 $t_1$。它的 `sequenceId` 与配对的 Sync 报文相同，靠这个把两者对上。

### Delay_Resp（`0x9`）

<img src="/images/ptp-basics/delay-resp-fields.png" alt="Delay_Resp 报文字段表：通用头 34 字节，receiveTimestamp 10 字节，requestingPortIdentity 10 字节。" width="577" height="163" loading="lazy" decoding="async" style="background-color: white;" />

*图 9：Delay_Resp 报文字段（IEEE 1588-2008 表 28）。*

| 字段 | 偏移 | 字节 | 说明 |
| --- | --- | --- | --- |
| `receiveTimestamp` | 34 | 10 | 主时钟收到 Delay_Req 的时刻，也就是 $t_4$ |
| `requestingPortIdentity` | 44 | 10 | 发出那条 Delay_Req 的端口身份 |

整条 54 字节。`requestingPortIdentity` 是必须的：Delay_Resp 通常是组播发出去的，域里所有从时钟都会收到，必须靠这个字段确认"这是回给我的"，再结合 `sequenceId` 才能把 $t_4$ 和自己发出的那一条对上。

## 逐字节拆一条 Announce

把上面这些串起来，看一条真实的 Announce 报文：

<img src="/images/ptp-basics/announce-capture.png" alt="Wireshark 抓包截图：78 字节的以太网帧，EtherType 0x88f7，Precision Time Protocol，解析出 Announce 报文，右侧是十六进制字节流。" width="1012" height="527" loading="lazy" decoding="async" style="background-color: white;" />

*图 10：一条 Announce 报文的抓包。*

十六进制部分按 16 字节一行：

```text
0000  01 1b 19 00 00 00 64 57 a6 a8 f6 9f 88 f7 0b 02
0010  00 40 00 00 00 3c 00 00 00 00 00 00 00 00 00 00
0020  00 00 64 57 a6 ff fe a8 f6 9f 00 01 35 39 05 01
0030  00 00 00 00 00 00 00 00 00 00 00 25 00 80 06 20
0040  4e 5d 80 64 57 a6 ff fe a8 f6 9f 00 00 20
```

先看前 14 字节的以太网头：

- 目的 MAC `01:1b:19:00:00:00`——PTP 组播地址，对上了图 2。
- 源 MAC `64:57:a6:a8:f6:9f`。
- EtherType `88 f7`——裸以太网封装的 PTP。

PTP 报文从第 14 字节开始，通用头 34 字节：

| 偏移 | 字节 | 字段 | 解读 |
| --- | --- | --- | --- |
| 0 | `0b` | `transportSpecific` / `messageType` | 高 4 位 0、低 4 位 `0xB`，Announce |
| 1 | `02` | 保留 / `versionPTP` | `versionPTP = 2` |
| 2–3 | `00 40` | `messageLength` | 0x40 = 64 字节 |
| 4 | `00` | `domainNumber` | 默认域 0 |
| 5 | `00` | 保留 | 1588-2019 里是 `minorSdoId` |
| 6–7 | `00 3c` | `flagField` | 见下 |
| 8–15 | 全 0 | `correctionField` | 0，没有透明时钟修正 |
| 16–19 | 全 0 | 保留 | 1588-2019 里是 `messageTypeSpecific` |
| 20–29 | `64 57 a6 ff fe a8 f6 9f 00 01` | `sourcePortIdentity` | `clockIdentity` = `64:57:a6:ff:fe:a8:f6:9f`，`portNumber` = 1 |
| 30–31 | `35 39` | `sequenceId` | 0x3539 = 13625 |
| 32 | `05` | `controlField` | 5 = Other Message |
| 33 | `01` | `logMessageInterval` | $2^1 = 2$ 秒发一次 |

`clockIdentity` 正好是源 MAC 中间插了 `ff:fe`，和前面说的一致。

`flagField` = `0x003c`。第 0 字节是 `0x00`——`alternateMasterFlag`、`twoStepFlag`、`unicastFlag` 全为 0，说明是组播发送（`unicastFlag` = 0）。第 1 字节是 `0x3c` = `0011 1100b`，于是：

- bit 2 `currentUtcOffsetValid` = 1
- bit 3 `ptpTimescale` = 1
- bit 4 `timeTraceable` = 1
- bit 5 `frequencyTraceable` = 1

也就是：UTC 偏移有效、时间尺度是 PTP、时间与频率都可溯源。这是一个锁定在卫星上的健康祖父时钟该有的样子。

再看后面 30 字节的 Announce 报文体：

| 偏移 | 字节 | 字段 | 解读 |
| --- | --- | --- | --- |
| 34–43 | 全 0 | `originTimestamp` | 0 |
| 44–45 | `00 25` | `currentUtcOffset` | 0x25 = 37 秒 |
| 46 | `00` | 保留 | |
| 47 | `80` | `grandmasterPriority1` | 128 |
| 48–51 | `06 20 4e 5d` | `grandmasterClockQuality` | `clockClass` = 6、`clockAccuracy` = `0x20`、`offsetScaledLogVariance` = `0x4e5d` |
| 52 | `80` | `grandmasterPriority2` | 128 |
| 53–60 | `64 57 a6 ff fe a8 f6 9f` | `grandmasterIdentity` | 与发送端口是同一个时钟 |
| 61–62 | `00 00` | `stepsRemoved` | 0，说明自己就是祖父时钟 |
| 63 | `20` | `timeSource` | `0x20` = GPS |

`clockClass` = 6 表示这个时钟同步于主参考时间源（分发 PTP 时间尺度），这类时钟不能作为域里其他时钟的从时钟。`clockAccuracy` = `0x20` 表示时间精确到 25 ns 以内。

账对得上：14 字节以太网头 + 64 字节 PTP 报文 = 78 字节，和抓包里 "78 bytes on wire" 一致。

## 1588-2019 对通用头的改动

如果拿 1588-2019 的标准去读同一条报文，会发现通用头里几个"保留"字段有了名字：

| 偏移 | 1588-2008 | 1588-2019 |
| --- | --- | --- |
| 0（高 4 位） | `transportSpecific` | `majorSdoId` |
| 1（高 4 位） | 保留 | `minorVersionPTP` |
| 5 | 保留 | `minorSdoId` |
| 16–19 | 保留 | `messageTypeSpecific` |

`majorSdoId` 和 `minorSdoId` 用来标识定义该 PTP profile 的标准组织（QSDO），作用是让同一个物理网络上不同 profile 的 PTP 流量互相隔离。gPTP（IEEE 802.1AS）就把 `majorSdoId` 设为 `0x1`、`minorSdoId` 设为 `0x00`——这正好对应 1588-2008 里以太网封装下 `transportSpecific` = 1 的那个含义。

`minorVersionPTP` 和 `versionPTP` 一起表示遵循的标准版本：1588-2008 是 2 和 0，1588-2019 是 2 和 1。

上面那条抓包截图里 Wireshark 显示的字段名（`minorSdoId`、`messageTypeSpecific`、`minorVersionPTP`）就是按 2019 版命名的，但字节布局和 2008 版完全一样，值也还是 0——所以两个版本在这一点上是互通的。

## 小结

回到开头那两个问题：

- **机制**：主时钟发 Sync + Follow_Up 给出 $t_1$、$t_2$；从时钟发 Delay_Req，主时钟回 Delay_Resp 给出 $t_3$、$t_4$。假设往返路径对称，就能把路径延迟和时钟偏差分开。算出来的偏差用来调本地时钟，剩下的就是收敛。
- **格式**：所有报文共用 34 字节通用头，PTPv2 里靠 `messageType` 区分类型，靠 `sequenceId` 和端口身份把请求与响应对上号。事件报文（Sync、Delay_Req）必须打时间戳，通用报文不用。

这套机制要跑到亚微秒，取决于两件事：时间戳打得准不准，以及中间的设备配不配合。前者是硬件的活儿——时间戳要在报文离开或进入网线的那一刻由硬件锁存；后者是软件和驱动的活儿——硬件时间戳怎么交到用户态的协议栈手里。

下一篇就沿着这条链路往下走：FPGA 里的时间戳单元、Linux 内核的时间戳与 PHC 驱动，以及用户态的 linuxptp，各层分别负责什么。

## 参考资料

- IEEE Std 1588-2008, *IEEE Standard for a Clock Synchronization Protocol for Networked Measurement and Control Systems*。本文的报文格式表格（图 2–图 9）均截自该标准的 Clause 13 与 Annex F。
- IEEE Std 1588-2019, *IEEE Standard for a Clock Synchronization Protocol for Networked Measurement and Control Systems*。通用头字段改名的说明依据该版 Clause 13.3.2。
- [The Linux PTP Project (linuxptp)](http://linuxptp.sourceforge.net/)：`transportSpecific` 默认值的说明依据其配置项文档。
- [PTP (IEEE 1588/802.1AS) User's Guide](https://kernelkit.github.io/infix/26.05/ptp/)：1588-2019 头字段与 2008 版保留字段的对照。
