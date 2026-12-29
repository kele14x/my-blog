---
title: 'PTP Basics: The Delay Request-Response Mechanism and Message Formats'
description: 'Starting from setting a wristwatch, see how IEEE 1588 turns four timestamps into a path delay and a clock offset, then take the common header and the five core messages apart field by field.'
pubDate: '2026-12-29'
lang: 'en'
translationKey: 'ptp-basics'
tags: ['PTP']
---

When I was a kid, every day at 7 pm the older people in my family would sit down in front of the television. Left arm raised, right hand on the crown of a wristwatch, they would move the minute hand to 12 and wait. On the last of the three beeps from CCTV-1 they would press the crown in, and the watch would start ticking again. A successful time check: the watch was back in sync with international time.

Cheap watches needed that ritual every few days. Otherwise they would drift by tens of seconds or minutes a day, and within a month you might miss a train. That is time synchronization in its oldest form. The heavy pendulum clocks in some households were the opposite: they chimed on the hour, looked clumsy, and yet were so accurate they might go a year without needing more than a second or two of correction.

By the smartphone era nobody needed to check a watch against the television. A brand-new phone boots with the right time already set. Part of that is the real-time clock (RTC): a small battery or the main battery keeps it running while the device is off, it is calibrated at the factory, and it can hold time for months or a year. The other part is the network. Even if the RTC is wrong at power-on, the device connects, asks a server, and gets the right time. The protocol that does this is almost always NTP.

## What PTP is for

NTP is good enough for most things, but its ceiling is structural. NTP timestamps are usually taken in software, after a packet has already gone through interrupts, queueing and scheduling. The resulting jitter is tens to hundreds of microseconds, and it moves with CPU load. Milliseconds are fine for correlating server logs; they are not fine for 5G base stations, industrial control, broadcast, or financial matching.

PTP — the Precision Time Protocol — moves the timestamping from software into hardware. The network adapter or PHY latches the hardware clock at the instant a packet crosses the wire. Jitter then depends on the hardware, not on the scheduler. With hardware timestamps, PTP reaches sub-microsecond synchronization on a LAN, and tens of nanoseconds under good conditions.

So understanding PTP means answering two questions:

1. How does the protocol work out "how far off am I from the master"? That is the **mechanism**.
2. What do the messages actually look like on the wire? That is the **format**.

This post takes them in that order. Who takes the timestamps and where, and what Linux and the FPGA each contribute, is the subject of [a separate post](/blog/ptp-fpga-linux-en/).

## Versions

PTP is defined by IEEE 1588:

- **IEEE 1588-2002 (PTPv1)** — the original. It is **not compatible** with v2 and now survives mainly on old equipment.
- **IEEE 1588-2008 (PTPv2)** — the version in widest deployment. The message formats below follow it.
- **IEEE 1588-2019** — often called v2.1. It keeps `versionPTP = 2`, so it interoperates with v2. Its changes are mostly that several reserved header fields were given meaning, plus work on security and manageability.

## Clock roles

A PTP domain contains several roles:

- **Grandmaster (GM)** — the time source for the whole domain, usually locked to GPS or an atomic clock.
- **Master / Slave** — relative to a pair of ports. The master port sends time; the slave port follows.
- **Ordinary Clock (OC)** — a single PTP port, acting either as master or as slave.
- **Boundary Clock (BC)** — several ports. One side acts as a slave to an upstream master, the other side acts as a master downstream. It relays time rather than letting packets pass through.
- **Transparent Clock (TC)** — lets PTP packets through, but writes how long the packet spent inside it into `correctionField`, so downstream nodes can subtract that error.

Which clock becomes the grandmaster is decided by the **Best Master Clock Algorithm (BMCA)**. Every port in the domain periodically sends an Announce message carrying its own clock quality: `priority1`, `clockClass`, `clockAccuracy`, `offsetScaledLogVariance`, `priority2` and so on. Everyone compares using the same rules and picks the best. That is what Announce is for: **it carries no time, only "how good am I."**

## The delay request-response mechanism

PTP has two delay measurement mechanisms. The common one is the **delay request-response mechanism**, also called end-to-end (E2E):

<img src="/images/ptp-basics/ptp-e2e.png" alt="Timing diagram of the delay request-response mechanism: the master sends Sync at t1 and the slave receives it at t2; the master then sends Follow_Up; the slave sends Delay_Req at t3 and the master receives it at t4; finally the master sends Delay_Resp. A column on the right lists the timestamps the slave knows at each stage." width="487" height="445" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 1: The four timestamps of the delay request-response mechanism (IEEE 1588-2008, Figure 34).*

The four timestamps are:

| Symbol | Meaning | Taken by |
| --- | --- | --- |
| $t_1$ | Sync leaves the master | master |
| $t_2$ | Sync arrives at the slave | slave |
| $t_3$ | Delay_Req leaves the slave | slave |
| $t_4$ | Delay_Req arrives at the master | master |

Note the "timestamps known by slave" column. When Sync arrives the slave knows only $t_2$; Follow_Up supplies $t_1$. After sending Delay_Req it has $t_3$. Only when Delay_Resp delivers $t_4$ are all four available.

### The calculation

Let $\theta$ be the slave's offset from the master (slave reading minus master reading), $d_{ms}$ the master-to-slave path delay, and $d_{sm}$ the slave-to-master path delay. Then:

$$
t_2 - t_1 = \theta + d_{ms}
$$

$$
t_4 - t_3 = -\theta + d_{sm}
$$

Two equations, three unknowns. PTP adds one assumption: **the path is symmetric**, so $d_{ms} = d_{sm} = d$. Adding the two equations cancels $\theta$; subtracting them cancels $d$:

$$
\text{meanPathDelay} = \frac{(t_2 - t_1) + (t_4 - t_3)}{2}
$$

$$
\text{offsetFromMaster} = (t_2 - t_1) - \text{meanPathDelay} = \frac{(t_2 - t_1) - (t_4 - t_3)}{2}
$$

The standard also gives the equivalent form $\frac{(t_2 - t_3) + (t_4 - t_1)}{2}$.

**That symmetry assumption is the main ceiling on PTP accuracy.** If the two directions really do have different delays — different lengths of fibre, or a queue in a middle device that is more congested one way — the computed offset absorbs half the asymmetry, and no amount of protocol cleverness removes it. Either balance the two directions physically, or use a mechanism that measures one-way delay, such as a transparent clock with peer delay.

### One-step and two-step

Why does Sync need a Follow_Up at all?

Because the timestamp only exists at the moment the frame actually leaves the port. By then the whole frame is already in the MAC, and software cannot go back and patch a field in it. Hence two approaches:

- **Two-step**: the `originTimestamp` in Sync is only an estimate (it may be 0), and the precise $t_1$ arrives separately in the Follow_Up message's `preciseOriginTimestamp`. `twoStepFlag` is TRUE.
- **One-step**: the hardware writes the precise timestamp into the frame as it goes out, or writes the difference between the real transmit time and the field's value into `correctionField`. No Follow_Up is needed and `twoStepFlag` is FALSE.

One-step saves a message, which matters at high message rates, but it requires hardware that can rewrite a frame on the fly, which is more expensive. Note that `twoStepFlag` is only meaningful for Sync and Pdelay_Resp; on other messages the bit is reserved.

### The peer delay mechanism

The other mechanism is the **peer delay mechanism**, or P2P. It measures the delay of a **single link between two adjacent devices** rather than the end-to-end path: both ends exchange Pdelay_Req and Pdelay_Resp, each computes the delay of that hop, and each corrects for it.

The differences from E2E are not just message names:

- E2E measures the whole path, so the devices in between can be plain switches or transparent clocks. P2P requires **every** device on the path, switches included, to support it.
- Under P2P switches take part in the measurement, so topology changes are absorbed faster.
- E2E uses Delay_Req / Delay_Resp and the multicast address `01-1B-19-00-00-00`; P2P uses Pdelay_Req / Pdelay_Resp and `01-80-C2-00-00-0E`.

Every clock on a PTP communication path must use the same mechanism. If one end only understands Delay_Req and the other only answers Pdelay_Resp, they will never converge.

## Transport

PTP messages are independent of the layer that carries them. The standard defines several mappings:

- **PTP over IEEE 802.3 / Ethernet (raw Ethernet)** — carried directly in an Ethernet frame with EtherType `0x88F7`. No IP involved, so the delay is smallest and high accuracy is easiest, but it only works inside one layer-2 broadcast domain.
- **PTP over UDP over IPv4** — event messages use destination port **319**, general messages use **320**. The multicast addresses are `224.0.1.129` (everything except peer delay) and `224.0.0.107` (peer delay). The UDP checksum may be set to 0, and IPv4 options shall not be used.
- **PTP over UDP over IPv6** — as above with a different address family.

Multicast MAC addresses for the raw Ethernet mapping:

<img src="/images/ptp-basics/multicast-mac.png" alt="Table of multicast MAC addresses: 01-1B-19-00-00-00 for all messages except peer delay mechanism messages, and 01-80-C2-00-00-0E for peer delay mechanism messages." width="523" height="78" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 2: Multicast MAC addresses for the raw Ethernet mapping (IEEE 1588-2008, Table F.1).*

### transportSpecific

The high nibble of the first header byte is `transportSpecific`, and its meaning comes from the transport layer:

- **Ethernet**: 0 means PTP messages used by IEEE 1588; 1 means messages used by IEEE 802.1AS (Ethernet AVB, i.e. gPTP).
- **UDP/IPv4**: the low bit exists for compatibility with PTPv1-era hardware — when set, the UDP payload of PTP event messages must be padded to at least 124 octets. The other three bits are reserved.
- **UDP/IPv6**: receivers ignore the field.

In practice the field is usually 0. linuxptp's `transportSpecific` configuration option defaults to 0, and you only change it to `0x1` in the config file when running gPTP.

## The common header (34 octets)

**Every** PTP message starts with the same 34-octet common header:

<img src="/images/ptp-basics/common-header.png" alt="Table of PTP common message header fields, listing transportSpecific, messageType, versionPTP, messageLength, domainNumber, flagField, correctionField, sourcePortIdentity, sequenceId, controlField and logMessageInterval with their bit widths, octet counts and offsets." width="725" height="404" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 3: The common message header (IEEE 1588-2008, Table 18).*

Field by field:

| Field | Offset | Octets | Notes |
| --- | --- | --- | --- |
| `transportSpecific` | 0 (high nibble) | 4 bits | transport dependent, see above |
| `messageType` | 0 (low nibble) | 4 bits | message type enumeration, see below |
| `versionPTP` | 1 (low nibble) | 4 bits | 2 for PTPv2 |
| `messageLength` | 2 | 2 | total octets of the PTP message, from the first header octet to the last octet of the message |
| `domainNumber` | 4 | 1 | PTP domain, 0 for the default domain |
| `flagField` | 6 | 2 | flag bits, see below |
| `correctionField` | 8 | 8 | correction, with a resolution of $2^{-16}\ \text{ns}$ |
| `sourcePortIdentity` | 20 | 10 | identity of the sending port: 8-octet `clockIdentity` plus 2-octet `portNumber` |
| `sequenceId` | 30 | 2 | sequence number, used to match up messages after loss or reordering |
| `controlField` | 32 | 1 | a legacy field kept for PTPv1 compatibility; in PTPv2 `messageType` is what identifies the message |
| `logMessageInterval` | 33 | 1 | log of the message interval; the real interval is $2^{\text{logMessageInterval}}$ seconds |

Two fields deserve a note.

**`correctionField`** is not in nanoseconds. Its unit is $2^{-16}$ ns. A transparent clock adds the time a packet spent inside it to this field, and downstream nodes subtract it when computing the delay. The $2^{-16}$ ns resolution means it can express amounts finer than 1 ns — 2.5 ns, for example, is encoded as `0x0000000000028000`.

**`sourcePortIdentity`** carries a `clockIdentity` that is usually derived from the port's MAC address by inserting `ff:fe` into the middle of the 6 octets to make 8. MAC `64:57:a6:a8:f6:9f` becomes `clockIdentity` `64:57:a6:ff:fe:a8:f6:9f`. The standard defines other construction methods for devices without a MAC address.

### messageType

`messageType` is the message type enumeration:

<img src="/images/ptp-basics/message-type.png" alt="Table of messageType values: Sync=0, Delay_Req=1, Pdelay_Req=2 and Pdelay_Resp=3 are event messages; Follow_Up=8, Delay_Resp=9, Pdelay_Resp_Follow_Up=0xA, Announce=0xB, Signaling=0xC and Management=0xD are general messages." width="525" height="380" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 4: Values of `messageType` (IEEE 1588-2008, Table 19).*

The important column here is **Message class**:

- **Event** messages must be timestamped on ingress and egress: Sync, Delay_Req, Pdelay_Req, Pdelay_Resp.
- **General** messages need no timestamp: Follow_Up, Delay_Resp, Announce and the rest.

This distinction is what the hardware is built around. A timestamping unit only has to watch for event messages and can pass general messages straight through. It also explains why Sync is split into Sync plus Follow_Up: Sync is an event message and gets timestamped, Follow_Up is a general message and does not.

The five messages you will meet most often:

| Message | Direction | `messageType` | Class |
| --- | --- | --- | --- |
| Announce | M→S | `0xB` | General |
| Sync | M→S | `0x0` | **Event** |
| Follow_Up | M→S | `0x8` | General |
| Delay_Req | S→M | `0x1` | **Event** |
| Delay_Resp | M→S | `0x9` | General |

### flagField

<img src="/images/ptp-basics/flag-field.png" alt="Table of flagField values: octet 0 carries alternateMasterFlag, twoStepFlag, unicastFlag and two profile-specific bits; octet 1 carries leap61, leap59, currentUtcOffsetValid, ptpTimescale, timeTraceable and frequencyTraceable." width="763" height="616" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 5: Values of `flagField` (IEEE 1588-2008, Table 20).*

The bits you will actually read:

- **`twoStepFlag`** (octet 0, bit 1; Sync and Pdelay_Resp only) — TRUE for a two-step clock, FALSE for a one-step clock.
- **`unicastFlag`** (octet 0, bit 2; all messages) — TRUE when the transport address is unicast, FALSE when it is multicast.
- **`alternateMasterFlag`** (octet 0, bit 0) — TRUE when the sending port is in the alternate master state.
- **`currentUtcOffsetValid`** (octet 1, bit 2; Announce only) — whether `currentUtcOffset` is valid.
- **`ptpTimescale`** (octet 1, bit 3; Announce only) — whether the timescale is PTP (that is, TAI) or ARB.
- **`timeTraceable`** (octet 1, bit 4; Announce only) — whether the time is traceable to a primary reference time source.
- **`frequencyTraceable`** (octet 1, bit 5; Announce only) — whether the frequency is traceable to a primary reference time source.

## The five messages

### Announce (`0xB`)

Announce advertises a clock's time synchronization capabilities to the rest of the domain: current time, clock identity, supported synchronization modes. The grandmaster sends it periodically and every clock in the domain receives it. This is the message BMCA runs on.

<img src="/images/ptp-basics/announce-fields.png" alt="Table of Announce message fields: 34-octet header, 10-octet originTimestamp, 2-octet currentUtcOffset, 1 reserved octet, grandmasterPriority1, 4-octet grandmasterClockQuality, grandmasterPriority2, 8-octet grandmasterIdentity, 2-octet stepsRemoved and timeSource." width="601" height="294" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 6: Announce message fields (IEEE 1588-2008, Table 25).*

| Field | Offset | Octets | Notes |
| --- | --- | --- | --- |
| `originTimestamp` | 34 | 10 | usually 0, or an estimate of the local transmit time |
| `currentUtcOffset` | 44 | 2 | TAI minus UTC, currently 37 seconds |
| `grandmasterPriority1` | 47 | 1 | first BMCA priority, lower wins |
| `grandmasterClockQuality` | 48 | 4 | 1-octet `clockClass`, 1-octet `clockAccuracy`, 2-octet `offsetScaledLogVariance` |
| `grandmasterPriority2` | 52 | 1 | second BMCA priority |
| `grandmasterIdentity` | 53 | 8 | the grandmaster's `clockIdentity` |
| `stepsRemoved` | 61 | 2 | number of hops to the grandmaster |
| `timeSource` | 63 | 1 | source of time, for example `0x20` for GPS |

An Announce message is always 64 octets.

### Sync (`0x0`) and Delay_Req (`0x1`)

These two share a structure: the common header plus a 10-octet `originTimestamp`.

<img src="/images/ptp-basics/sync-delay-req-fields.png" alt="Table of Sync and Delay_Req message fields: 34-octet header plus 10-octet originTimestamp." width="591" height="138" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 7: Sync and Delay_Req message fields (IEEE 1588-2008, Table 26).*

The message is 44 octets. Same layout, opposite meaning:

- **Sync** is sent by the master. In one-step mode `originTimestamp` is the precise $t_1$; in two-step mode it is only an estimate and the precise value lives in Follow_Up.
- **Delay_Req** is sent by the slave, and `originTimestamp` is usually 0. What the slave needs is not its own transmit time — that is $t_3$, which it already has — but the moment the master received it, $t_4$, which the master returns in Delay_Resp.

### Follow_Up (`0x8`)

<img src="/images/ptp-basics/follow-up-fields.png" alt="Table of Follow_Up message fields: 34-octet header plus 10-octet preciseOriginTimestamp." width="587" height="132" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 8: Follow_Up message fields (IEEE 1588-2008, Table 27).*

Common header plus a 10-octet `preciseOriginTimestamp`, 44 octets in total. It carries the precise transmit time $t_1$ of the corresponding Sync. Its `sequenceId` matches the Sync it belongs to, which is how the two are paired.

### Delay_Resp (`0x9`)

<img src="/images/ptp-basics/delay-resp-fields.png" alt="Table of Delay_Resp message fields: 34-octet header, 10-octet receiveTimestamp and 10-octet requestingPortIdentity." width="577" height="163" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 9: Delay_Resp message fields (IEEE 1588-2008, Table 28).*

| Field | Offset | Octets | Notes |
| --- | --- | --- | --- |
| `receiveTimestamp` | 34 | 10 | when the master received the Delay_Req, that is $t_4$ |
| `requestingPortIdentity` | 44 | 10 | identity of the port that sent that Delay_Req |

The message is 54 octets. `requestingPortIdentity` is not optional decoration: Delay_Resp is normally multicast, so every slave in the domain receives it, and each needs this field to confirm "this one is for me" — together with `sequenceId`, to match $t_4$ against the Delay_Req it actually sent.

## Decoding an Announce byte by byte

Let us put the pieces together on a real Announce message:

<img src="/images/ptp-basics/announce-capture.png" alt="Wireshark capture of a 78-byte Ethernet frame with EtherType 0x88f7, dissected as Precision Time Protocol and shown as an Announce message, with the hex dump on the right." width="1012" height="527" loading="lazy" decoding="async" style="background-color: white;" />

*Figure 10: A captured Announce message.*

The hex dump, 16 octets per row:

```text
0000  01 1b 19 00 00 00 64 57 a6 a8 f6 9f 88 f7 0b 02
0010  00 40 00 00 00 3c 00 00 00 00 00 00 00 00 00 00
0020  00 00 64 57 a6 ff fe a8 f6 9f 00 01 35 39 05 01
0030  00 00 00 00 00 00 00 00 00 00 00 25 00 80 06 20
0040  4e 5d 80 64 57 a6 ff fe a8 f6 9f 00 00 20
```

The first 14 octets are the Ethernet header:

- Destination MAC `01:1b:19:00:00:00` — the PTP multicast address from Figure 2.
- Source MAC `64:57:a6:a8:f6:9f`.
- EtherType `88 f7` — PTP over raw Ethernet.

The PTP message starts at octet 14, and its common header is 34 octets:

| Offset | Octets | Field | Reading |
| --- | --- | --- | --- |
| 0 | `0b` | `transportSpecific` / `messageType` | high nibble 0, low nibble `0xB` → Announce |
| 1 | `02` | reserved / `versionPTP` | `versionPTP = 2` |
| 2–3 | `00 40` | `messageLength` | 0x40 = 64 octets |
| 4 | `00` | `domainNumber` | default domain 0 |
| 5 | `00` | reserved | `minorSdoId` in 1588-2019 |
| 6–7 | `00 3c` | `flagField` | see below |
| 8–15 | all zero | `correctionField` | 0, no transparent clock correction |
| 16–19 | all zero | reserved | `messageTypeSpecific` in 1588-2019 |
| 20–29 | `64 57 a6 ff fe a8 f6 9f 00 01` | `sourcePortIdentity` | `clockIdentity` = `64:57:a6:ff:fe:a8:f6:9f`, `portNumber` = 1 |
| 30–31 | `35 39` | `sequenceId` | 0x3539 = 13625 |
| 32 | `05` | `controlField` | 5 = Other Message |
| 33 | `01` | `logMessageInterval` | $2^1 = 2$ seconds between messages |

The `clockIdentity` is exactly the source MAC with `ff:fe` inserted, as described above.

`flagField` = `0x003c`. Octet 0 is `0x00`, so `alternateMasterFlag`, `twoStepFlag` and `unicastFlag` are all 0 — in particular `unicastFlag` = 0 confirms a multicast transmission. Octet 1 is `0x3c` = `0011 1100b`, so:

- bit 2 `currentUtcOffsetValid` = 1
- bit 3 `ptpTimescale` = 1
- bit 4 `timeTraceable` = 1
- bit 5 `frequencyTraceable` = 1

In other words: the UTC offset is valid, the timescale is PTP, and both time and frequency are traceable. That is what a healthy grandmaster locked to a satellite should look like.

Now the 30 octets of the Announce body:

| Offset | Octets | Field | Reading |
| --- | --- | --- | --- |
| 34–43 | all zero | `originTimestamp` | 0 |
| 44–45 | `00 25` | `currentUtcOffset` | 0x25 = 37 seconds |
| 46 | `00` | reserved | |
| 47 | `80` | `grandmasterPriority1` | 128 |
| 48–51 | `06 20 4e 5d` | `grandmasterClockQuality` | `clockClass` = 6, `clockAccuracy` = `0x20`, `offsetScaledLogVariance` = `0x4e5d` |
| 52 | `80` | `grandmasterPriority2` | 128 |
| 53–60 | `64 57 a6 ff fe a8 f6 9f` | `grandmasterIdentity` | the same clock as the sending port |
| 61–62 | `00 00` | `stepsRemoved` | 0, so the sender is the grandmaster |
| 63 | `20` | `timeSource` | `0x20` = GPS |

`clockClass` = 6 means the clock is synchronized to a primary reference time source and distributes the PTP timescale; such a clock cannot be a slave to any other clock in the domain. `clockAccuracy` = `0x20` means the time is accurate to within 25 ns.

The arithmetic checks out: 14 octets of Ethernet header plus a 64-octet PTP message is 78 octets, matching "78 bytes on wire" in the capture.

## What 1588-2019 changed in the common header

Read the same message against IEEE 1588-2019 and several "reserved" header fields have names:

| Offset | 1588-2008 | 1588-2019 |
| --- | --- | --- |
| 0 (high nibble) | `transportSpecific` | `majorSdoId` |
| 1 (high nibble) | reserved | `minorVersionPTP` |
| 5 | reserved | `minorSdoId` |
| 16–19 | reserved | `messageTypeSpecific` |

`majorSdoId` and `minorSdoId` identify the standards development organization that defined the PTP profile, so that traffic from different profiles on one physical network stays separate. gPTP (IEEE 802.1AS) sets `majorSdoId` to `0x1` and `minorSdoId` to `0x00` — which is exactly what `transportSpecific` = 1 meant for the Ethernet mapping in 1588-2008.

`minorVersionPTP` together with `versionPTP` indicates which revision of the standard a message follows: 2 and 0 for 1588-2008, 2 and 1 for 1588-2019.

The field names Wireshark shows in the capture above (`minorSdoId`, `messageTypeSpecific`, `minorVersionPTP`) come from the 2019 edition, but the octet layout is identical to 2008 and the values are still 0 — so the two revisions interoperate here.

## Summary

Back to the two questions from the start:

- **Mechanism**: the master sends Sync plus Follow_Up to establish $t_1$ and $t_2$; the slave sends Delay_Req and the master answers with Delay_Resp to establish $t_3$ and $t_4$. Assuming the round trip is symmetric separates the path delay from the clock offset. The offset drives the local clock, and the rest is convergence.
- **Format**: every message shares a 34-octet common header. In PTPv2 `messageType` identifies the message, and `sequenceId` plus the port identities pair requests with responses. Event messages (Sync, Delay_Req) must be timestamped; general messages need not be.

Getting this mechanism to sub-microsecond accuracy depends on two things: how precisely the timestamps are taken, and whether the devices in between cooperate. The first is hardware's job — the timestamp has to be latched by hardware at the moment a frame leaves or enters the wire. The second is the job of software and drivers — how a hardware timestamp reaches a user-space protocol stack.

The next post follows that chain: the timestamping unit in the FPGA, the timestamping and PHC drivers in the Linux kernel, and linuxptp in user space, and what each layer is responsible for.

## References

- IEEE Std 1588-2008, *IEEE Standard for a Clock Synchronization Protocol for Networked Measurement and Control Systems*. The message format tables (Figures 2–9) are taken from Clause 13 and Annex F of this standard.
- IEEE Std 1588-2019, *IEEE Standard for a Clock Synchronization Protocol for Networked Measurement and Control Systems*. The renamed common header fields follow Clause 13.3.2 of this edition.
- [The Linux PTP Project (linuxptp)](http://linuxptp.sourceforge.net/) — the source for the note that `transportSpecific` defaults to 0.
- [PTP (IEEE 1588/802.1AS) User's Guide](https://kernelkit.github.io/infix/26.05/ptp/) — mapping between the 1588-2019 header fields and the 1588-2008 reserved fields.
