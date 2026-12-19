---
title: '8b/10b Encoding: DC Balance, Code Tables and State Machines'
description: 'Starting from how UART and SPI stay in sync, see why high-speed serial links need 8b/10b, then understand how it works through DC balance, clock recovery and a worked encoding example.'
pubDate: '2026-11-20'
lang: 'en'
translationKey: '8b10b-encoding'
tags: ['RTL', 'FPGA']
---

## Starting with UART and SPI

If you have ever used a microcontroller, you have probably printed debug messages over UART or read a sensor over SPI. Splitting a byte into 8 bits and sending them one at a time does not sound complicated. But the receiver still needs to know one more thing: **when should it sample, so that it knows which bit it is currently reading?**

UART and SPI answer that question in different ways:

- **SPI sends a clock alongside the data.** The master tells the receiver when to sample through the `SCK` clock line, and both sides read and write data on the agreed clock edge. Even if a long run of zeros appears on the data line, the clock is still telling the receiver, "here comes the next bit."
- **UART re-aligns once per frame.** It has no clock line travelling with the data; instead, both sides agree in advance on a baud rate and a frame format. Take the common 8N1 format as an example: a frame consists of 1 start bit, 8 data bits and 1 stop bit. The receiver detects the edge of the start bit, then samples the remaining data using its local clock; the stop bit marks the end of the frame. The two clocks only need to stay close enough for the duration of that one frame, and the start bit of the next frame offers another chance to re-time.

Neither of them uses block coding like 8b/10b: the data bits go out as-is, and timing is handled by the clock line or frame structure. UART's 8N1 also takes 10 bits to carry a byte, but it just wraps the original byte in a start bit and a stop bit instead of remapping it to a specially chosen 10-bit codeword.

## Why do high-speed links rewrite the data?

Many high-speed serial links skip the separate clock line and let the receiver recover its sampling clock directly from transitions in the data. Dropping the clock line saves routing and avoids dealing with clock-to-data skew, which gets much harder to manage as bit periods shrink at high speeds.

If you send a long stream of `0x00` bytes directly, though, the line sits flat at zero with no transitions. The receiver's local clock keeps running, but it loses the edges it needs to stay aligned. Guaranteeing a transition every few bits makes clock recovery much easier.

High-speed links are also often AC-coupled through capacitors or transformers, which do not handle signals that stay biased toward one level for long. If zeros and ones fall far out of balance, the receiver's baseline drifts and slicing errors go up. So we also want the counts of zeros and ones to stay roughly even over time, known as **DC balance**.

Those are two distinct requirements: frequent transitions let the receiver recover the clock, while DC balance keeps AC coupling and signal quality healthy. Equal totals of zeros and ones do not prevent a long run of zeros, and frequent transitions do not guarantee equal totals. A line code has to take care of both.

## What does 8b/10b do?

The name [8b/10b](https://en.wikipedia.org/wiki/8b/10b_encoding) is literal: every 8-bit byte becomes a 10-bit symbol on the wire. It is neither compression nor encryption—just a [line code](https://en.wikipedia.org/wiki/Line_code) that puts the bits into a form better suited for transmission. The receiver reverses the same rules to get the bytes back.

This article covers IBM's classic scheme from A. X. Widmer and P. A. Franaszek's 1983 paper [*A DC-Balanced, Partitioned-Block, 8B/10B Transmission Code*](https://ieeexplore.ieee.org/document/5390392). Using the current byte and the encoder's running state, it picks a 10-bit codeword that gives us three things:

- **Clock recovery**: a valid stream has at most 5 consecutive zeros or ones, giving the receiver regular edges to track timing.
- **DC balance**: the cumulative difference between ones and zeros stays tightly bounded, suppressing DC and low-frequency content for AC or transformer coupling and limiting baseline drift.
- **Partial error detection**: the receiver can catch invalid codewords and codewords that violate the running state, though it cannot detect every error or correct any.

The trade-off is straightforward: every 8 payload bits take 10 bits on the wire, adding `(10 - 8) / 8 = 25%` overhead (so data accounts for `8 / 10 = 80%` of the line bits before protocol control characters). In short, 8b/10b spends 25% bandwidth overhead to get a signal that is much easier to transmit and sample.

With the reason for those two extra bits settled, let's look at how the encoder chooses codewords. The full code tables are collapsed by default, and there is no need to memorize them up front; if you would rather see a concrete encoding first, feel free to jump straight to the `0xDEAD` example further down.

## The encoder

An 8-bit byte is written as `HGFEDCBA`, and the resulting 10-bit symbol as `abcdeifghj`, transmitted in the order `a, b, c, d, e, i, f, g, h, j`. Of these:

- the low 5 bits `EDCBA` are encoded into the 6 bits `abcdei`;
- the high 3 bits `HGF` are encoded into the 4 bits `fghj`.

Beyond data bytes, a link also sends **control characters** for synchronization and framing, with exact meanings defined by the upper-layer protocol. The encoder takes a byte plus an `isK` flag: `isK = 0` for normal data, `isK = 1` for a control character (it only selects the lookup table, not a ninth bit of arbitrary payload).

Data characters are written `D.x.y`, with `x` from `0–31` and `y` from `0–7` (256 total). Control characters are written `K.x.y`, and only 12 are defined (see the collapsed table below); when `isK = 1`, the input must be one of those 12.

The output depends on history as well as the current input. The encoder tracks a two-state **running disparity (RD)** of `-1` or `+1`. Rather than a raw running sum of `ones - zeros` starting from zero (before any data is sent the actual difference is 0, yet by convention we start at `RD = -1`), RD is simply the state bit that selects which column of the code table to use next.

Below is the overall flow of the encoder. The code is only pseudocode, and loop ranges are inclusive:

```text
rd = -1
for i = 0 to length(instream) - 1
    input = instream[i]
    [sym, rd] = encode_8b10b(input.data, input.isK, rd)
    outstream[i] = sym
end
```

A single 8b/10b encoding can be split into two steps. Bit slices below are also inclusive; `data[4:0]` means `EDCBA`, `data[7:5]` means `HGF`, and `concat` joins them in transmission order:

```text
function encode_8b10b(data, isK, rd)
    [six_bits, rd] = encode_5b6b(data[4:0], isK, rd)
    [four_bits, rd] = encode_3b4b(data[4:0], data[7:5], isK, rd)
    sym = concat(six_bits, four_bits)
    return [sym, rd]
end
```

Note that **the 3b/4b encoding uses the RD updated by the 5b/6b encoding**, and that it depends not only on the high 3 bits but also on the low 5 bits.

### Which scheme do these tables apply to?

The tables below use the **classic 8b/10b scheme proposed by IBM's Widmer and Franaszek in 1983**.

Some specialized protocols or variants adjust the mappings for their own needs and may not match IBM's tables. Do not mix up implementation style with the wire mapping: whether you build the encoder with a ROM lookup, combinational logic, or a pipeline does not matter as long as it outputs the same codewords. If a protocol defines a different on-wire table, however, both ends have to follow that protocol's spec—swapping tables on one side will just produce wrong bytes or decode errors.

All bit strings in the tables are written in transmission order; where the two RD states share a codeword, both columns repeat it. The tables are there for reference — you do not need to memorize them to follow the example below.

### 5b/6b encoding table

In this table, RD refers to the state *before* the 6-bit sub-block is encoded, that is, the entry state of the whole 10-bit symbol.

<details>
<summary>Show the full 5b/6b encoding table</summary>

<div style="overflow-x: auto;">

| Symbol | EDCBA | abcdei at RD = -1 | abcdei at RD = +1 |
| --- | --- | --- | --- |
| D.0.y | `00000` | `100111` | `011000` |
| D.1.y | `00001` | `011101` | `100010` |
| D.2.y | `00010` | `101101` | `010010` |
| D.3.y | `00011` | `110001` | `110001` |
| D.4.y | `00100` | `110101` | `001010` |
| D.5.y | `00101` | `101001` | `101001` |
| D.6.y | `00110` | `011001` | `011001` |
| D.7.y | `00111` | `111000` | `000111` |
| D.8.y | `01000` | `111001` | `000110` |
| D.9.y | `01001` | `100101` | `100101` |
| D.10.y | `01010` | `010101` | `010101` |
| D.11.y | `01011` | `110100` | `110100` |
| D.12.y | `01100` | `001101` | `001101` |
| D.13.y | `01101` | `101100` | `101100` |
| D.14.y | `01110` | `011100` | `011100` |
| D.15.y | `01111` | `010111` | `101000` |
| D.16.y | `10000` | `011011` | `100100` |
| D.17.y | `10001` | `100011` | `100011` |
| D.18.y | `10010` | `010011` | `010011` |
| D.19.y | `10011` | `110010` | `110010` |
| D.20.y | `10100` | `001011` | `001011` |
| D.21.y | `10101` | `101010` | `101010` |
| D.22.y | `10110` | `011010` | `011010` |
| D.23.y | `10111` | `111010` | `000101` |
| D.24.y | `11000` | `110011` | `001100` |
| D.25.y | `11001` | `100110` | `100110` |
| D.26.y | `11010` | `010110` | `010110` |
| D.27.y | `11011` | `110110` | `001001` |
| D.28.y | `11100` | `001110` | `001110` |
| D.29.y | `11101` | `101110` | `010001` |
| D.30.y | `11110` | `011110` | `100001` |
| D.31.y | `11111` | `101011` | `010100` |
| K.28.y | `11100` | `001111` | `110000` |

</div>

</details>

The 6b mappings of `D.23.y`, `D.27.y`, `D.29.y` and `D.30.y` are also reused for `K.23.7`, `K.27.7`, `K.29.7` and `K.30.7` (and only those four valid control characters).

If we call `number of ones - number of zeros` within a sub-block the disparity of that sub-block, the encoding results fall into three kinds: `+2`, `-2` and `0`.

### 3b/4b encoding table

In this table, RD refers to the state **after the 6b sub-block has been encoded and before the 4b sub-block is encoded**.

<details>
<summary>Show the full 3b/4b encoding table</summary>

<div style="overflow-x: auto;">

| Symbol | HGF | fghj at RD = -1 | fghj at RD = +1 |
| --- | --- | --- | --- |
| D.x.0 | `000` | `1011` | `0100` |
| D.x.1 | `001` | `1001` | `1001` |
| D.x.2 | `010` | `0101` | `0101` |
| D.x.3 | `011` | `1100` | `0011` |
| D.x.4 | `100` | `1101` | `0010` |
| D.x.5 | `101` | `1010` | `1010` |
| D.x.6 | `110` | `0110` | `0110` |
| D.x.P7 | `111` | `1110` | `0001` |
| D.x.A7 | `111` | `0111` | `1000` |
| K.x.0 | `000` | `1011` | `0100` |
| K.x.1 | `001` | `0110` | `1001` |
| K.x.2 | `010` | `1010` | `0101` |
| K.x.3 | `011` | `1100` | `0011` |
| K.x.4 | `100` | `1101` | `0010` |
| K.x.5 | `101` | `0101` | `1010` |
| K.x.6 | `110` | `1001` | `0110` |
| K.x.7 | `111` | `0111` | `1000` |

</div>

</details>

For a data character `D.x.7` there is a primary encoding `D.x.P7` and an alternate encoding `D.x.A7`. The alternate encoding exists to satisfy the run-length and synchronization constraints after the sub-blocks are concatenated, and it cannot be chosen freely. A7 is used in only the following two cases; all other data `.7` characters use P7:

- the 4b sub-block entry has `RD = -1`, and `x` is `17, 18 or 20`;
- the 4b sub-block entry has `RD = +1`, and `x` is `11, 13 or 14`.

The 6b sub-blocks for these values of `x` are all balanced encodings, so under the conditions above the entry RD of the 4b sub-block happens to equal the entry RD of the whole symbol. Control characters `.7` use the `K.x.7` row in the table. The disparity of the 3b/4b output likewise falls into `+2`, `-2` and `0`.

### Control symbols

Below is the complete encoding of all 12 control characters. **Here RD refers to the state before the whole 10-bit symbol is encoded** — do not confuse it with the entry RD of the 3b/4b table above.

<details>
<summary>Show the encoding of all 12 control characters</summary>

<div style="overflow-x: auto;">

| Symbol | Decimal | Hex | HGF EDCBA | abcdei fghj at RD = -1 | abcdei fghj at RD = +1 |
| --- | --- | --- | --- | --- | --- |
| K.28.0 | 28 | `1C` | `000 11100` | `001111 0100` | `110000 1011` |
| K.28.1 | 60 | `3C` | `001 11100` | `001111 1001` | `110000 0110` |
| K.28.2 | 92 | `5C` | `010 11100` | `001111 0101` | `110000 1010` |
| K.28.3 | 124 | `7C` | `011 11100` | `001111 0011` | `110000 1100` |
| K.28.4 | 156 | `9C` | `100 11100` | `001111 0010` | `110000 1101` |
| K.28.5 | 188 | `BC` | `101 11100` | `001111 1010` | `110000 0101` |
| K.28.6 | 220 | `DC` | `110 11100` | `001111 0110` | `110000 1001` |
| K.28.7 | 252 | `FC` | `111 11100` | `001111 1000` | `110000 0111` |
| K.23.7 | 247 | `F7` | `111 10111` | `111010 1000` | `000101 0111` |
| K.27.7 | 251 | `FB` | `111 11011` | `110110 1000` | `001001 0111` |
| K.29.7 | 253 | `FD` | `111 11101` | `101110 1000` | `010001 0111` |
| K.30.7 | 254 | `FE` | `111 11110` | `011110 1000` | `100001 0111` |

</div>

</details>

### Encoder state machine

The encoder updates RD at the boundary of each 6b or 4b sub-block. This article starts from `RD = -1`, and the update rules are:

- if the sub-block disparity is `+2`, RD becomes `+1`;
- if the sub-block disparity is `-2`, RD becomes `-1`;
- if the sub-block disparity is `0`, RD is unchanged.

When the entry is `RD = -1`, only sub-blocks with disparity `+2` or `0` are emitted; when the entry is `RD = +1`, only sub-blocks with disparity `-2` or `0` are emitted. This choice bounds the accumulated disparity, and it is why the coded stream can stay DC balanced over the long term.

More precisely, between any two complete 10-bit symbol boundaries in a valid stream, the cumulative difference between ones and zeros stays within ±2 (an arbitrary bit window can be slightly wider). That is what keeps the stream DC balanced over the long run.

One easy pitfall: even when a sub-block has equal numbers of ones and zeros (disparity 0), it may still have two different codewords depending on entry RD. Examples include `D.7.y` (`111000` vs. `000111`), `D.x.3` (`1100` vs. `0011`), and control sub-blocks like `K.x.1`. They do not flip RD, but picking the right one is still needed to enforce the run-length limit.

### A worked example

Let's encode `0xDEAD`, sending `0xDE` first and `0xAD` second (both as data characters):

- `0xDE = 11011110`, which corresponds to `D.30.6`;
- `0xAD = 10101101`, which corresponds to `D.13.5`.

Starting from the initial `RD = -1` and looking up the tables step by step:

<div style="overflow-x: auto;">

| Step | Input sub-block | Output | RD change |
| --- | --- | --- | --- |
| 1 | D.30.y of DE | `011110` | `-1 → +1` |
| 2 | D.x.6 of DE | `0110` | `+1 → +1` |
| 3 | D.13.y of AD | `101100` | `+1 → +1` |
| 4 | D.x.5 of AD | `1010` | `+1 → +1` |

</div>

The final result is:

```text
011110 0110 101100 1010
```

Sent from left to right; the spaces only separate the sub-blocks, and what actually goes on the wire is two consecutive 10-bit symbols.

## The decoder

Given the boundaries of the 10-bit symbols, the decoder can recover the byte and the data/control flag by reverse lookup of the complete codeword. You cannot take any two individually valid 6b and 4b sub-blocks, concatenate them, and assume they form a valid 10b symbol.

### Locating symbols

`K.28.1`, `K.28.5` and `K.28.7` contain the "comma" patterns used for synchronization, and can help locate 10-bit symbol boundaries. Which control character to use, when to send it, and whether to send it periodically, are all decided by the higher-layer protocol — they are not interchangeable synchronization symbols.

`K.28.7` deserves particular care: concatenated with certain adjacent codewords it can form a misaligned false comma, so it needs extra synchronization handling. You cannot re-align unconditionally on a short comma pattern alone, nor send several `K.28.7` in a row. When implementing this, follow the control character and synchronization rules of the protocol you are using.

### Decoder state machine

If you only care about recovering bytes from complete, valid codewords, the decoder need not keep any RD history. But to check whether a codeword obeys the current running disparity rules, it must maintain and update RD.

Invalid-codeword checks and RD checks complement each other, though passing both still does not guarantee error-free data: certain bit errors can turn one valid codeword into another valid codeword that happens to match the current RD.

## A real application: CPRI

One place where 8b/10b shows up all the time in practice is CPRI (Common Public Radio Interface). Inside a base station, it links the baseband unit to the radio unit, carrying I/Q samples along with control and sync traffic.

Different CPRI rate options use different line codes. From CPRI Specification V7.0:

<div style="overflow-x: auto;">

| CPRI line rate option | Line bit rate (Gbit/s) | Line coding |
| --- | --- | --- |
| 1 | 0.6144 | 8b/10b |
| 3 | 2.4576 | 8b/10b |
| 7 | 9.8304 | 8b/10b |
| 8 | 10.1376 | 64b/66b |
| 10 | 24.33024 | 64b/66b |

</div>

For option 7, the line runs at 9.8304 Gbit/s; stripping out the 8b/10b overhead leaves 7.86432 Gbit/s of pre-encoding stream (which holds I/Q samples plus CPRI's own control and sync fields).

### From 8b/10b to 64b/66b

At higher line rates, 8b/10b's 25% overhead starts to hurt: every 8 bits of data cost 2 extra bits on the wire.

64b/66b packs 64 bits into 66, cutting the overhead down to `2 / 64 = 3.125%`. Carrying 64 bits of data takes 80 bits with 8b/10b versus 66 bits with 64b/66b, which is why CPRI options 8 and 10 switch to 64b/66b.

64b/66b uses a 2-bit sync header plus scrambling instead of byte-by-byte code tables. The goal is still making the stream easy to sync and recover a clock from, only at higher speeds bandwidth efficiency becomes much more valuable.

## Summary

IBM 8b/10b spends 25% extra line bits to buy DC balance, a 5-bit run-length cap, and a set of control characters, covering AC coupling, clock recovery, and symbol alignment. For the encoder, keep track of the entry RD for the 6b and 4b sub-blocks separately and follow the A7 rule; for the decoder, keep table lookup, comma alignment, and RD checking straight.

Finally, keep in mind that it is a line code with limited error detection, not an error-correcting code—link reliability still depends on upper-layer CRC, FEC, or retransmission.

## References

- A. X. Widmer and P. A. Franaszek: [A DC-Balanced, Partitioned-Block, 8B/10B Transmission Code](https://ieeexplore.ieee.org/document/5390392), *IBM Journal of Research and Development*, 27(5), 440–451, 1983. DOI: `10.1147/rd.275.0440`.
- Wikipedia: [8b/10b encoding](https://en.wikipedia.org/wiki/8b/10b_encoding), used to verify the codeword mappings and running disparity notes in this article.
- Wikipedia: [Line code](https://en.wikipedia.org/wiki/Line_code), background on line coding, DC components and clock recovery.
- IBM: [8B/10B presentation submitted to the IEEE 802.3 working group](https://grouper.ieee.org/groups/802/3/z/public/presentations/mar1996/JTtgep.txt), on the codewords, control characters and RD rules of the classic scheme.
- [CPRI Specification V7.0](https://www.cpri.info/downloads/CPRI_v_7_0_2015-10-09.pdf), 9 October 2015, section 4.2.1, on the line rate options and their corresponding coding schemes.
