---
title: 'PTP on FPGA + Linux: From MII Snooping to ptp4l'
description: 'Follow one timestamp all the way through: an FPGA timestamping unit snoops the MII bus, the mii_timestamper driver hands it to the kernel, the network core and SO_TIMESTAMPING carry it into a socket, and ptp4l turns it into a clock offset. Using the ZHAW InES IP core and mainline ptp_ines.c as the worked example.'
pubDate: '2026-12-29'
lang: 'en'
translationKey: 'ptp-fpga-linux'
tags: ['PTP', 'FPGA']
---

[The previous post](/blog/ptp-basics-en/) covered the protocol itself: how the delay request-response mechanism turns four timestamps into a path delay and a clock offset, and what the five core messages look like on the wire. One premise was left hanging there — **accuracy depends on where the timestamp is taken, and on how it reaches user space**.

This post follows a single timestamp the whole way. On the hardware side the example is the ZHAW InES PTP timestamping IP core; on the software side it is mainline `ptp_ines.c`. MAC and PHY timestamping, the two more common arrangements, come up along the way.

## The whole path of one timestamp

| Stage | Who does it | Key interface |
| --- | --- | --- |
| Latch the timestamp | the TSU in the FPGA | snoops MII/GMII, latches the hardware clock at the start-of-frame delimiter |
| Hand the skb to the timestamping driver | network core / MAC driver | RX: `skb_defer_rx_timestamp()`; TX: `skb_tx_timestamp()` |
| Give the timestamp back | the `mii_timestamper` driver | `rxtstamp()` + `netif_rx()`; `txtstamp()` + `skb_complete_tx_timestamp()` |
| Turn hardware timestamping on | `ethtool` / `ioctl` | `SIOCSHWTSTAMP`, `hwtstamp_config` |
| Deliver it to a socket | `SO_TIMESTAMPING` | RX: `SCM_TIMESTAMPING` from `recvmsg()`; TX: the socket error queue |
| Discipline the hardware clock | the PHC driver | `struct ptp_clock_info` → `/dev/ptpN` |
| Run the protocol | user space | `ptp4l`, `phc2sys` |

The rest of the post takes these in order.

## Where the timestamp is taken: four positions

Hardware timestamps can be taken at several points between the MAC and the wire. The closer to the wire, the smaller the error:

| Position | Implemented by | Example | Notes |
| --- | --- | --- | --- |
| Inside the MAC | MAC driver | ZynqMP GEM (`macb_ptp.c`) | most common; the timestamp point is the MAC's RX/TX FIFO boundary |
| Inside the PHY | PHY driver | TI DP83640 (`dp83640.c`) | closest to the wire, best accuracy; needs PHY support |
| MII bus snooping | a standalone `mii_timestamper` driver | ZHAW InES IP core (`ptp_ines.c`) | taps the MII/GMII bus, touches neither MAC nor PHY |
| DSA switch chip | switch driver | various DSA switches | stamps packets as they pass through the switch; the PHC is stacked on top of the NIC |

The value of MII snooping is that **it is non-invasive for an existing design**: neither the MAC nor the PHY has to change. The TSU hangs off the bus as a side module and records both the frame and the latched timestamp. The cost is that it only sees the bytes on the MII bus, so it has to re-parse the packet itself in order to associate a timestamp with a particular skb — more on that below.

## The FPGA side: the ZHAW InES PTP timestamping IP core

<img src="/images/ptp-fpga-linux/zhaw-ines-tsu-core.png" alt="Block diagram of the ZHAW InES PTP timestamping IP core: GMII feeds a MID and TSU block, which connects to a PTP Slave clock with Timing I/O brought out; below it is the VHDL PTPv2 Stack containing a PTP engine, UDP I/F, TS I/F and Clock I/F." width="702" height="434" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 1: Block diagram of the ZHAW InES PTP timestamping IP core.*

The driver's view of the core gives its specification:

- Up to **3 ports** (`INES_N_PORTS = 3`), each snooping an independent MII/GMII bus.
- A register space of `0x80` octets: one bank of global registers (`id`, `test`, `global`, `version`, `test2`, `int_stat`, `int_msk`, `buf_stat`) plus 3 port banks starting at offset `0x20`, `0x20` octets each.
- Each port bank has only 6 words: `port_conf`, `p_delay`, `ts_stat_tx`, `ts_stat_rx`, `ts_tx`, `ts_rx`. In other words, **timestamps are read out of a FIFO**, not handed over as a value in an interrupt handler.
- There is one FIFO for RX and one for TX, depth `INES_FIFO_DEPTH = 90`. `TS_ENABLE` (bit 15) in `ts_stat_rx` / `ts_stat_tx` turns them on, and `DISCARDED_EVENTS` (bits 4–7) counts the events that were dropped.

`port_conf` is the per-port behaviour switch:

- `PTP_MODE` (bits 0–1): `0` = BC_PTP_V1, `1` = BC_PTP_V2, `2` = TC_E2E_PTP_V2, `3` = TC_P2P_PTP_V2. The driver writes `BC_PTP_V2` at reset.
- `P2P_DELAY_WR_POS` (bits 2–3): where in the frame the delay value is written under the peer delay mechanism.
- `PHY_SPEED` (bits 4–5): 10 / 100 / 1000 Mbps. The driver initialises it to 1000 and the `link_state` callback rewrites it from the negotiated result.
- `CM_ONE_STEP` (bit 6): one-step mode.

One-step deserves a note. **One-step means the hardware writes the precise timestamp into the frame as it goes out**, which requires logic in the data path that rewrites bytes. Two-step only records the timestamp in the FIFO and leaves software to send it later in a Follow_Up. In an FPGA the first costs more logic, the second costs twice the packets.

## Devicetree: attaching the TSU to a PHY

An MII snooping device belongs to neither the MAC nor the PHY. It is a separate controller, and devicetree is what tells the kernel "the MII bus of this PHY corresponds to channel N of that controller".

The control node itself (`Documentation/devicetree/bindings/ptp/ptp-ines.txt`):

```text
tstamper: timestamper@60000000 {
	compatible = "ines,ptp-ctrl";
	reg = <0x60000000 0x80>;
};
```

Then attach it inside the **PHY node** with the `timestamper` property (`Documentation/devicetree/bindings/ptp/timestamper.txt`):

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

In `timestamper = <&tstamper 0>` the second number is the port index inside the IP core. One controller can be attached to several PHYs, each on a different channel.

The wiring happens during MDIO bus enumeration. `fwnode_find_mii_timestamper()` in `drivers/net/mdio/fwnode_mdio.c` parses the `timestamper` property on the PHY node (a phandle plus one argument) and calls `register_mii_timestamper(arg.np, arg.args[0])`. `register_mii_timestamper()` walks the list of registered controllers, matches on `device->of_node`, calls that controller's `probe_channel(device, port)` to get a `struct mii_timestamper *`, and assigns it to `phy->mii_ts`.

Two details are easy to trip over:

- If the PHY driver has already assigned `phy->mii_ts` itself, the devicetree one does not override it.
- When no controller matches, the return value is `ERR_PTR(-EPROBE_DEFER)` — that is, the PHY is asked to retry later. So a wrong phandle shows up as "the PHY never finishes probing" rather than as an obvious error.

## The kernel side: mii_timestamper

`include/linux/mii_timestamper.h` defines two interfaces. This is the callback set a driver implements:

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

The contract is spelled out in the header comments and it is the key to the whole path:

- `rxtstamp()`: requests an RX timestamp for `skb`. **If the driver returns `true`, it has taken ownership of the skb** and promises to deliver it with `netif_rx()` once the timestamp is available. Returning `false` means "not mine" and the upper layers carry on as usual.
- `txtstamp()`: requests a TX timestamp for `skb`. The driver promises to hand it back with `skb_complete_tx_timestamp()`.
- The `type` argument is a `PTP_CLASS_*` value computed by the kernel with `ptp_classify_raw()`; the driver uses it to decide whether this is a packet it should stamp.

The controller side is a second interface:

```c
struct mii_timestamping_ctrl {
	struct mii_timestamper *(*probe_channel)(struct device *device,
						 unsigned int port);
	void (*release_channel)(struct device *device,
				struct mii_timestamper *mii_ts);
};
```

The driver calls `register_mii_tstamp_controller(&pdev->dev, &ctrl)` once in `probe()` to put the controller on the global `mii_timestamping_devices` list; from then on, whenever a PHY is attached, the kernel calls back into `probe_channel()`. In `ptp_ines.c`, `ines_ptp_probe_channel()` looks up the `struct ines_port` for the given `index`, fills the six callbacks into `port->mii_ts`, and returns it.

### 5.15 and mainline have diverged

If your reference code comes from the PetaLinux 2022.2 / linux-xlnx 5.15 generation, the interface will not line up:

| 5.15 | mainline |
| --- | --- |
| `int (*hwtstamp)(struct mii_timestamper *, struct ifreq *)` | split into `hwtstamp_set()` / `hwtstamp_get()` |
| `struct hwtstamp_config` (the UAPI struct) | `struct kernel_hwtstamp_config` |
| absent | `struct netlink_ext_ack *extack` added |
| `struct ethtool_ts_info *` | `struct kernel_ethtool_ts_info *` |

The reason is that the kernel has been moving ethtool's timestamping configuration onto netlink, so drivers no longer touch the UAPI structs directly. That conversion is now done by the PHY core: when `phy_mii_ioctl()` handles `SIOCSHWTSTAMP` it `copy_from_user()`s the UAPI `struct hwtstamp_config`, converts with `hwtstamp_config_to_kernel()`, passes it to `mii_ts->hwtstamp_set()`, converts back with `hwtstamp_config_from_kernel()`, and `copy_to_user()`s the result — because **the kernel may have narrowed the request**. Ask for `HWTSTAMP_FILTER_PTP_V2_L2_SYNC` and the driver may only be able to deliver `HWTSTAMP_FILTER_PTP_V2_EVENT`; user space needs to see what actually took effect.

## What the network core has to do

An MII snooping driver never grabs packets itself; it is passive. The two directions are triggered from different places.

**TX** is triggered by the MAC driver. Before handing the descriptor to hardware it calls `skb_tx_timestamp(skb)`, which in `net/core/timestamping.c` expands to:

```c
static inline void skb_tx_timestamp(struct sk_buff *skb)
{
	skb_clone_tx_timestamp(skb);
	if (skb_shinfo(skb)->tx_flags & (SKBTX_SW_TSTAMP | SKBTX_BPF))
		skb_tstamp_tx(skb, NULL);
}
```

`skb_clone_tx_timestamp()` first uses `classify()` to decide whether this is a PTP packet worth stamping (classification only happens when both `skb->dev->phydev` and `skb->dev->phydev->mii_ts` are present), then clones the skb with `skb_clone_sk()` and hands the clone to `mii_ts->txtstamp()`. **A clone, not the original**, because the original still has to go to the hardware; the timestamp comes back attached to the clone.

**RX** is not in the MAC driver at all — it is in the network core. `netif_receive_skb_internal()` in `net/core/dev.c` calls `skb_defer_rx_timestamp(skb)` as its very first step:

```c
static int netif_receive_skb_internal(struct sk_buff *skb)
{
	int ret;

	net_timestamp_check(READ_ONCE(net_hotdata.tstamp_prequeue), skb);

	if (skb_defer_rx_timestamp(skb))
		return NET_RX_SUCCESS;
	...
```

A `true` return ends the function with `NET_RX_SUCCESS`: the skb now belongs to the timestamping driver and the stack path is skipped. Only after the driver has the timestamp, filled `skb_hwtstamps(skb)->hwtstamp` and called `netif_rx()`, does the frame re-enter this path.

There is a small detail inside `skb_defer_rx_timestamp()`: it does `__skb_push(skb, ETH_HLEN)` to put the Ethernet header back, classifies, and then `__skb_pull()`s it off again. So **classification works whether or not the MAC driver has already stripped the Ethernet header**.

One more thing worth knowing: both functions consult `skb->dev->hwprov` (the hwtstamp provider) first. Several timestamping-capable PHYs can sit behind one NIC, and only the selected one actually takes the packet; without a `hwprov` the code falls back to the "default timestamping PHY" (`phy_is_default_hwtstamp()`).

## Turning hardware timestamping on: hwtstamp_config

Hardware timestamping is off by default and has to be configured. `struct hwtstamp_config` has two fields:

- `tx_type`: `HWTSTAMP_TX_OFF` to disable, `HWTSTAMP_TX_ON` to enable, `HWTSTAMP_TX_ONESTEP_SYNC` / `HWTSTAMP_TX_ONESTEP_P2P` to enable plus one-step insertion.
- `rx_filter`: `HWTSTAMP_FILTER_NONE` to disable, or something like `HWTSTAMP_FILTER_PTP_V2_EVENT` to filter by message type.

`ines_hwtstamp_set()` is instructive:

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

- Every PTPv1 filter and `HWTSTAMP_FILTER_ALL` gets `-ERANGE`: **the hardware only recognises event messages**, it cannot stamp arbitrary traffic.
- Asking for `HWTSTAMP_FILTER_PTP_V2_L2_SYNC` (Sync only) can only be honoured as "all PTPv2 event messages", so `cfg->rx_filter` is rewritten to `HWTSTAMP_FILTER_PTP_V2_EVENT` and 0 is returned.
- An unrecognised filter value returns `-ERANGE` rather than `-EINVAL` — semantically "out of the representable range", not "malformed argument".

TX behaves the same way: only `OFF` / `ON` / `ONESTEP_P2P` are accepted, everything else is `-ERANGE`.

The driver also reports its capabilities to ethtool through `ts_info()`:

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

Note that **`phc_index` is never filled in** here. The next section explains why.

## PHC: ptp_clock_info

Timestamps are only half the story. The other half is **having a clock that can be disciplined**. That is the PHC (PTP Hardware Clock), described in the kernel by `struct ptp_clock_info`:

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

The callbacks that matter most:

- `adjfine()` adjusts frequency; `scaled_ppm` carries a 16-bit binary fractional field. **This is what steady-state synchronisation runs on** — `ptp4l` nudges the frequency every second with the computed offset rather than stepping the time repeatedly.
- `adjtime()` shifts the time as a whole, in nanoseconds. Used for the initial alignment at start-up.
- `gettimex64()` reads the hardware clock and can optionally read a pair of system clock timestamps alongside it. `gettime64()` is marked deprecated; new drivers should implement `gettimex64()`.
- `settime64()` sets the time outright.
- `enable()` turns ancillary features — alarms, external timestamps, periodic outputs — on and off. **Unsupported features must return `-EOPNOTSUPP`**, not some other error code.
- `verify()` tells the core whether a given pin can perform a given function.

Registration and teardown:

```c
extern struct ptp_clock *ptp_clock_register(struct ptp_clock_info *info,
					    struct device *parent);
extern int ptp_clock_unregister(struct ptp_clock *ptp);
```

`ptp_clock_register()` returns a valid pointer on success and `PTR_ERR` on failure; **if the kernel was built without `CONFIG_PTP_1588_CLOCK` it returns `NULL`**, and the driver has to handle that case gracefully rather than dereferencing it.

On success the kernel creates `/dev/ptpN`, where `N` can be obtained with `ptp_clock_index()`. That device node can be used directly as a POSIX clock id, so `clock_gettime(phc_fd, ...)` and `clock_settime()` act on the hardware clock — which is exactly how `phc2sys` slaves the system clock to the PHC.

The easiest thing to miss when writing a PHC driver is **reentrancy**: these callbacks can be entered concurrently from an `ioctl`, from the network receive path and from a kernel workqueue. Guarding the register bank with `spin_lock_irqsave()` / `spin_unlock_irqrestore()`, the way `ptp_ines.c` does, is not optional.

### Mainline ptp_ines.c registers no PHC

This is a trap worth calling out. **`drivers/ptp/ptp_ines.c` never calls `ptp_clock_register()` anywhere** — it only calls `register_mii_tstamp_controller()`. `ines_ts_info()` does not fill in `phc_index` either.

So with the mainline driver:

- `ethtool -T eth0` reports hardware RX and TX timestamping support, but the `PTP Hardware Clock` line is empty;
- there is no `/dev/ptpN`;
- `ptp4l` can obtain timestamps and compute an offset, but **has no way to feed that offset back into the clock inside the FPGA**.

To close the loop, the FPGA has to expose the clock registers and something has to drive them: either a separate platform driver implementing `ptp_clock_info`, or an extension of `ptp_ines.c` that registers both. That also matches how the IP core is partitioned — in the block diagram the TSU and the PTP Slave clock are separate blocks, and the driver only wired up the first one.

## One real path through ptp_ines.c

### Receive

`skb_defer_rx_timestamp()` calls `ines_rxtstamp()`:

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

`ines_find_rxts()` first calls `ines_rxfifo_read()` to drain every timestamp sitting in the hardware FIFO onto the `port->events` list (each event carries a `jiffies + HZ` deadline and expires after one second), then walks the list looking for a match.

**No match means `false`**: the skb goes back to `netif_receive_skb_internal()` and continues down the normal path, just without a hardware timestamp. The frame is not dropped; the accuracy simply degrades to a software timestamp.

### Transmit

`skb_clone_tx_timestamp()` calls `ines_txtstamp()`:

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

Three things happen here:

- In one-step mode (`CM_ONE_STEP` set and this is a Sync or Pdelay_Resp), the hardware has already written the timestamp into the frame, so the clone is simply freed with `kfree_skb()`.
- The driver **keeps only one pending skb** (`port->tx_skb`); a new one frees the old. So concurrent TX timestamp requests are not supported — which is one reason PTP event message intervals are usually measured in seconds.
- `schedule_delayed_work(&port->ts_work, 1)` defers the FIFO read by one jiffy, giving the hardware time to write the timestamp in.

The work function `ines_txtstamp_work()` reads the FIFO, matches, fills a `skb_shared_hwtstamps` and finally hands it back with `skb_complete_tx_timestamp(skb, &ssh)`.

### Matching a timestamp to a packet

A timestamp comes out of the FIFO as raw words: `tag`, `sec`, `nsec`, `clkid`, `portnum`, `seqid`. `ines_match()` compares them one by one against the PTP header in the skb:

```c
if (tag_to_msgtype(ts->tag & 0x7) != msgtype) ... return false;
if (ts->clkid != clkid)                     ... return false;
if (ts->portnum != portn)                   ... return false;
if (ts->seqid != seqid)                     ... return false;
```

That is, the four-tuple **`messageType` + `clockIdentity` + `portNumber` + `sequenceId`**. All four have to agree, because the TSU has no idea which skb a timestamp belongs to; it only knows "port N saw a Sync with sequence 13625".

This is also why the previous post stressed that `sequenceId` and `sourcePortIdentity` exist for pairing. They are not just protocol fields — in a hardware timestamping implementation they *are* the association table.

`tag_to_msgtype()` translates the low three bits of the hardware `tag` into a `messageType`:

| `tag` | `messageType` |
| --- | --- |
| 1 | Sync |
| 2 | Pdelay_Req |
| 3 | Pdelay_Resp |
| 4 | Delay_Req |

Anything else maps to `0xf` and can never match.

## Getting the timestamp into a socket: SO_TIMESTAMPING

At this point the timestamp is on the skb. User space reads it with `SO_TIMESTAMPING`, enabled roughly like this:

```c
int flags = SOF_TIMESTAMPING_RX_HARDWARE |
	    SOF_TIMESTAMPING_TX_HARDWARE |
	    SOF_TIMESTAMPING_RAW_HARDWARE;
setsockopt(fd, SOL_SOCKET, SO_TIMESTAMPING, &flags, sizeof(flags));
```

The flags you will actually use:

- `SOF_TIMESTAMPING_RX_HARDWARE` / `SOF_TIMESTAMPING_TX_HARDWARE`: ask for hardware timestamps.
- `SOF_TIMESTAMPING_RAW_HARDWARE`: the raw hardware clock timestamp rather than the kernel's transformed one.
- `SOF_TIMESTAMPING_OPT_TSONLY`: return only the timestamp, not the whole packet.
- `SOF_TIMESTAMPING_OPT_ID`: give each timestamp a sequence number (`ee_data`) so it can be tied back to the packet that was sent.
- `SOF_TIMESTAMPING_OPT_CMSG`: deliver RX timestamps as a cmsg.
- `SOF_TIMESTAMPING_TX_SCHED` / `TX_ACK` / `TX_COMPLETION`: timestamps at enqueue, at ACK, and at transmit completion respectively.

**RX** is simple: look for `SCM_TIMESTAMPING` in the `recvmsg()` control data. It is a `struct timespec[3]` — `ts[0]` software, `ts[1]` the legacy transformed hardware timestamp, `ts[2]` the raw hardware timestamp.

**TX** takes a detour. A transmit timestamp never appears in a normal `recvmsg()` return; it is **queued on the socket's error queue** instead. The application drains it with `recvmsg(fd, ..., MSG_ERRQUEUE)` and reads `sock_extended_err` from the control data: `ee_origin == SO_EE_ORIGIN_TIMESTAMPING` says this is a timestamp, `ee_info` is `SCM_TSTAMP_SND`, and `ee_data` is the sequence number.

The kernel side of that is `skb_complete_tx_timestamp()`:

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

`ee_errno = ENOMSG` is the easy misreading: **what lands in the error queue is a timestamp, not a failure**. Code that only checks `errno` will conclude the send went wrong.

There is a permission gate too. Without `SOF_TIMESTAMPING_OPT_TSONLY` and with `net.core.tstamp_allow_data` at 0, `skb_may_tx_timestamp()` requires the socket to have `CAP_NET_RAW`. That stops ordinary processes from using transmit timestamps to probe network timing.

## User space: ethtool, ptp4l, phc2sys

Start by confirming what the hardware claims:

```bash
ethtool -T eth0
```

Three lines matter: `Hardware Transmit Timestamp Modes` (is `on` / `onestep-p2p` listed), `Hardware Receive Filter Modes` (is `ptp-v2-event` listed), and `PTP Hardware Clock` (is there an index). **No index means no PHC**, and `ptp4l` can only be a read-only consumer of timestamps.

Common `ptp4l` options:

```bash
ptp4l -i eth0 -H -s -m
```

| Option | Meaning |
| --- | --- |
| `-i` | network interface |
| `-H` | hardware timestamping; `-S` software; `-L` loopback |
| `-A` / `-E` / `-P` | auto / end-to-end / peer delay mechanism |
| `-2` / `-4` / `-6` | layer 2 (IEEE 802.3) / UDPv4 / UDPv6 |
| `-s` | slave only |
| `-t` | transparent clock mode |
| `-f` | configuration file |
| `-m` | log to stdout; `-q` no syslog |
| `-l` | log level |

For gPTP (IEEE 802.1AS) remember to set `transportSpecific` to `0x1`; `gPTP.cfg` already does.

Once `ptp4l` has the PHC disciplined, the system clock still has to follow it:

```bash
phc2sys -s eth0 -w
```

`-s` names the source (you can also write `/dev/ptp0` directly) and `-w` waits until `ptp4l` has settled before starting to synchronise.

## What changes if you stamp somewhere else

MII snooping is only one of four routes. Move the timestamp point and the software interface changes with it:

- **Inside the MAC** (e.g. `macb_ptp.c` for ZynqMP GEM): the MAC hardware supplies the timestamp and the driver implements `ptp_clock_info` plus `ndo_eth_ioctl` directly, doing RX and TX in its own packet paths with no `mii_timestamper` layer in between. On TX the `SKBTX_HW_TSTAMP` / `SKBTX_IN_PROGRESS` flags tell the driver this skb needs stamping; on RX it uses `skb_tstamp_tx()` / `skb_hwtstamps()`. Well integrated, but the timestamp point is the MAC's FIFO boundary, so the PHY's own RX/TX latency is still in the measurement.
- **Inside the PHY** (e.g. `dp83640.c` for the TI DP83640): closest to the wire and the most accurate. The PHY driver registers with `phy_driver_register()` and attaches a `mii_timestamper` to `phydev->mii_ts` during `config_init` / `probe` — the same interface as the devicetree route, just without the `timestamper` property.
- **A DSA switch chip**: the PHC is stacked on top of the NIC. A single link can end up with three PHCs — switch, PHY, MAC — and the `phc_index` shown by `ethtool -T` is only one of them; picking the right one needs something like `SOF_TIMESTAMPING_BIND_PHC`.

Which route to take depends on whether you can change the PHY, whether you can change the MAC, and whether there is room in the FPGA for a TSU. The reason MII snooping gets its own IP core is that it still works when the answer to the first two questions is "no".

## Summary

- **FPGA**: the TSU taps MII/GMII, latches the hardware clock at the start-of-frame delimiter, and writes `messageType` / `clockIdentity` / `portNumber` / `sequenceId` into the FIFO alongside the timestamp.
- **Wiring**: devicetree attaches a controller channel to a PHY node with `timestamper = <&ctrl N>`; during MDIO enumeration `register_mii_timestamper()` finds the controller and calls `probe_channel()`.
- **Kernel**: `rxtstamp()` / `txtstamp()` on `struct mii_timestamper` are passive callbacks — TX is triggered by the MAC driver's `skb_tx_timestamp()`, RX by `skb_defer_rx_timestamp()` in `netif_receive_skb_internal()`.
- **Handing back**: RX fills `skb_hwtstamps()` and calls `netif_rx()`; TX calls `skb_complete_tx_timestamp()`. No match means `false` and the frame carries on without a hardware timestamp.
- **Sockets**: `SO_TIMESTAMPING` delivers RX timestamps through `SCM_TIMESTAMPING` on `recvmsg()` and TX timestamps through the error queue — `ee_origin == SO_EE_ORIGIN_TIMESTAMPING` with `ee_errno == ENOMSG` is the normal case.
- **PHC**: `/dev/ptpN` only exists after `ptp_clock_register(struct ptp_clock_info *info, struct device *parent)`. Mainline `ptp_ines.c` registers no PHC, so closing the loop needs one more piece.

The quality of the timestamp is decided by the hardware, but whether it is usable at all depends on every layer in this chain being wired up correctly. That is why, in designs like this, "the driver works" and "synchronisation works" are two entirely different statements.

## References

- [Linux kernel: `include/linux/mii_timestamper.h`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/include/linux/mii_timestamper.h)
- [Linux kernel: `drivers/net/phy/mii_timestamper.c`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/drivers/net/phy/mii_timestamper.c)
- [Linux kernel: `drivers/net/ptp/ptp_ines.c`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/drivers/net/ptp/ptp_ines.c)
- [Linux kernel: `include/linux/ptp_clock_kernel.h`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/include/linux/ptp_clock_kernel.h)
- [Linux kernel: `net/core/timestamping.c`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/net/core/timestamping.c)
- [Devicetree binding: `Documentation/devicetree/bindings/ptp/timestamper.txt`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/Documentation/devicetree/bindings/ptp/timestamper.txt)
- [Devicetree binding: `Documentation/devicetree/bindings/ptp/ptp-ines.txt`](https://git.kernel.org/pub/scm/linux/kernel/git/torvalds/linux.git/tree/Documentation/devicetree/bindings/ptp/ptp-ines.txt)
- [The Linux PTP Project (linuxptp)](http://linuxptp.sourceforge.net/) — the `ptp4l` and `phc2sys` option reference.
