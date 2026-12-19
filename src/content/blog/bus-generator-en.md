---
title: 'Bus Generator: Generating AXI4-Lite Register Blocks from SystemRDL'
description: 'The motivation behind Bus Generator, its SystemRDL-to-Verilog/C-header/testbench workflow, and the design ideas for AXI4-Lite channel decoupling, cross-target ordering, external RAM adapters, and simulation verification.'
pubDate: '2026-12-05'
lang: 'en'
translationKey: 'bus-generator'
tags: ['RTL', 'FPGA', 'Tooling']
---

In FPGA and ASIC development, you almost always need a control and status register (CSR) block to talk to upper-layer software. Writing CSR `.v` files by hand is tedious, error-prone, and low on signal-to-noise ratio when you go back to read them. You also cannot expect software engineers to read raw Verilog, so you end up writing separate docs for them to translate into C headers. Once an offset or bit width changes, the Verilog address decode, firmware C macros, and testbench all have to be updated in lockstep—miss one place and you are in for a debugging session.

[Bus Generator](https://github.com/kele14x/bus-generator) is a Python command-line tool I wrote to turn [SystemRDL](https://www.accellera.org/downloads/standards/systemrdl) register maps (`.rdl`) into synthesizable Verilog AXI4-Lite slave modules, firmware C headers, and matching self-checking testbenches.

## Motivation

The two real companies I worked at each maintained an internal register generator, both closed-source. Since almost every hardware project runs into the same problem and you obviously cannot bring a company's internal tool into personal projects, I decided to build one from scratch.

Both internal tools used Excel spreadsheets as the register source of truth. Filling out a spreadsheet is intuitive enough, but it feels awful in version control: it is a binary format, so Git cannot diff or code-review it cleanly, and merge conflicts across a team are basically unsolvable. Even opening a sheet to check a value or tweaking a cell's formatting can change the file contents and timestamps, polluting the commit history with meaningless diffs.

After looking around, I picked SystemRDL as the input format. It has been around for a while, it is plain text that fits normal Git review workflows, its semantics cover typical register and memory maps well, and plenty of commercial chip teams actually use it.

As for why I wrote my own generator instead of just using an existing open-source tool like PeakRDL, it came down to a few engineering trade-offs:

- **Generate Verilog**: Even in 2026, SystemVerilog support across quite a few FPGA and ASIC synthesis and simulation tools is still a pile of 💩. Plain `.v` files are much less painful for compatibility, and when something goes wrong it is easier to read the generated code directly and trace timing paths.
- **Bring external RAM along**: Behind a control bus you often have both scattered CSRs and a few on-chip SRAM or BRAM blocks. I wanted to declare those with `external mem` in the same `.rdl` file and let the generator handle read/write arbitration and response ordering, instead of writing glue bridges outside.
- **Keep complexity bounded**: Lock down a practical subset of features, keep the implementation simple, and leave room to grow later.

## Workflow

The Python side stays lightweight, with only `systemrdl-compiler` and `jinja2` as runtime dependencies. A single command generates all outputs at once:

```bash
uv run bus-generator samples/gpio.rdl \
  -o out \
  -t axi4l c_header tb_axi4l
```

The flow is straightforward: `systemrdl-compiler` parses and elaborates the `.rdl` file into a full address map tree; a constraint check runs before any rendering to catch unsupported constructs or obvious mistakes early; then the tool extracts metadata for registers, fields, and external memories and feeds it to Jinja2 templates to emit Verilog, C headers, and testbenches.

## RTL Microarchitecture

On paper, AXI4-Lite looks simple: it models both read and write buses as request-response pairs over valid-ready handshakes, with write address and write data split into two separate channels. Once I actually started writing it, though, following the protocol strictly across every corner case turned out to be much harder than expected, and I ran into a few bus concepts I had not paid much attention to before:

- **Outstanding**: The state of a request that has been issued while its response has not come back yet. The number of outstanding transactions is how many such requests are in flight at once, and most bus masters and slaves cap how many they can support.
- **In-order / out-of-order**: Whether responses return in the exact order requests were issued. AXI4-Lite requires reads to return in order and writes to return in order, while reads and writes may overtake each other—so if you issue a read and then a write, the write response can legally come back first.

In my first version, I stuffed `AW`, `W`, and `B` into one FSM, and `AR` and `R` into another. On the write side, the FSM accepted the address, accepted the data, wrote the register, and sent the `B` response; reads worked the same way. That kept the code short and hard to break, but throughput was low because it pinned max outstanding to 1. Later I added FIFOs to each channel, and quickly noticed that if the response channel stays backpressured, the request channel cannot keep accepting transactions blindly or results have nowhere to go and get dropped. After reading up on it, I added a credit mechanism so backpressure on the response side propagates cleanly back to the request side.

### Channel Decoupling and Cross-Target Ordering

<figure class="diagram-figure">
<img src="/images/bus-generator/axi4l-datapath.svg" alt="Microarchitecture diagram of the AXI4-Lite register block generated by Bus Generator, showing AW/W/AR request FIFOs, read/write issue slots, decode and gating, local CSR and external RAM adapters, response merge, and B/R response FIFOs." width="1500" height="805" loading="lazy" decoding="async" />
<figcaption>Figure 1: Full datapath of the AXI4-Lite register block — independent read and write engines sharing the local CSR path and optional external RAM adapters.</figcaption>
</figure>

The current version splits reads and writes into two independent paths, with small FIFOs at both the inputs and outputs to decouple the channels. On the write side, `AW` and `W` buffer independently and pair up once both are available; after address decode, requests go either to local CSRs or to an external RAM, and completed responses merge into the response FIFOs for the AXI master.

Two design points are unavoidable here:

- **Backpressure with credits**: Each direction tracks how much room is left on the response side and only issues a new request when the response FIFO can hold the result. If the master stalls `B` or `R`, the input side stalls cleanly without dropping data.
- **Preserving order across target switches**: Local CSRs respond in a single cycle, whereas an external RAM may take several cycles. If a read hits a multi-cycle RAM and the next read hits a local CSR, issuing both concurrently would let the CSR response overtake the RAM and break AXI4-Lite's in-order rule. The fix is simple: when the same channel switches to a different target, pause briefly until all pending responses from the previous target have landed in the response FIFO. You do not have to wait for the AXI master to drain them, and the opposite direction can keep running undisturbed.

## Local CSRs and External RAM Adapters

### Local CSR Behavior

Local CSR reads and writes can fire on the same clock edge: the read returns the value from before the edge, and the write updates the register on the edge. If software needs to read back a newly written value, it just waits for the write response first as usual.

A couple of practical details make daily use easier:

- **Byte-level write strobes (`WSTRB`)**: Write updates are expanded per byte lane, so packing multiple 8-bit or 16-bit registers into a single 32-bit word works out of the box. For fields writable by both software and hardware, software writes only overwrite the strobed bytes while unstrobed bytes keep sampling hardware input.
- **Error and edge-case handling**: Unmapped addresses and permission violations (writing read-only or reading write-only registers) return `SLVERR` (with invalid reads returning 0). A write with `WSTRB = 0` to a valid writable RAM returns `OKAY` directly without sending a physical write to the RAM.

### External RAM Adapter

<figure class="diagram-figure">
<img src="/images/bus-generator/external-ram-adapter.svg" alt="Microarchitecture diagram of the external RAM adapter, showing the round-robin read/write arbiter, command formatting, Tag FIFO, zero-latency bypass, completion decode, and registered response outputs." width="1480" height="802" loading="lazy" decoding="async" />
<figcaption>Figure 2: External RAM adapter microarchitecture — single-port round-robin arbitration with a Tag FIFO and zero-latency bypass for in-order response routing.</figcaption>
</figure>

Every `external mem` declared in the `.rdl` gets its own adapter exposing a simple single-port synchronous interface. To support combinational lookups, single-cycle BRAMs, and multi-cycle pipelined SRAMs alike, the contract on the external RAM is minimal: every accepted request (read or write) returns one `valid` in order, and writes wait for that `valid` before returning the AXI `B` response instead of acknowledging early.

Inside, the adapter solves two problems:

- **Single-port arbitration**: Because the RAM only has one command port, simultaneous reads and writes alternate via round-robin arbitration so neither side starves, while the losing side waits one cycle at the issue slot.
- **In-order response routing with zero-latency support**: The external RAM returns a single shared completion signal, so the adapter keeps a small queue recording whether each in-flight command was a read or a write and routes returning responses to the matching AXI channel. If the attached RAM responds on the very same cycle (zero latency), a bypass path handles it directly, letting zero-latency and multi-cycle pipelined RAMs share the same logic.

One small optimization: aligning an external RAM's base address to the next power of two of its size (for example, 16-byte alignment for 3 or 4 32-bit words) lets synthesis slice the low address bits directly and drop the subtractor. Unaligned bases still work fine, and the generator just prints a warning.

## C Headers and Two-Layer Verification

The C header output stays intentionally minimal: every field maps onto an aligned 32-bit word with address, mask, offset, width, and default macros (plus base address and size for external RAMs), along with comments noting the SystemRDL hierarchy path and access permissions.

The biggest hazard in writing a register generator is fixing one corner case and quietly breaking another access pattern. Verification is split into two layers, both driven by `pytest` and `cocotb` (supporting Icarus Verilog and Verilator):

- **Auto-generated self-checking testbench**: For any `.rdl`, the tool can emit a Verilog testbench covering reset, normal reads and writes, byte strobes, mixed software/hardware writes, `SLVERR` checks, and external RAM access with a latency model.
- **Hand-written cocotb regression and stress suite**: Covers packed narrow registers, RAM boundaries and alignment, throughput across different latencies, and randomized stress testing focused on interleaved reads/writes, backpressure, and cross-target ordering.

## A Complete Example: `samples/gpio.rdl`

The repository includes a GPIO example modeled after Linux's `basic-mmio-gpio` driver, with a `data` register writable by both software and hardware and a `direction` register written by software and read by hardware:

```systemrdl
addrmap gpio {
    default sw = rw;
    default hw = r;

    reg {
        field {
            sw = rw;
            hw = rw;
        } data[31:0] = 0x0;
    } data @ 0x0;

    reg {
        field {
            sw = rw;
            hw = r;
        } direction[31:0] = 0x0;
    } direction @ 0x4;
};
```

Running:

```bash
uv run bus-generator samples/gpio.rdl \
  -o out \
  -t axi4l c_header tb_axi4l
```

produces three files under `out/`: `gpio_regs.v` with the full AXI4-Lite slave interface and hardware ports, `gpio.h` with the register and field macros, and `tb_gpio_regs.v` ready to drop straight into a simulator for basic checks.

## Current Limitations and Next Steps

A few things are intentionally left out or still on the list:

- **Unimplemented SystemRDL features**: Side-effect properties like read-clear and write-1-to-clear (`onread`/`onwrite`), `singlepulse`, and write-once (`rw1`/`w1`) currently warn and are skipped; hardware write precedence, hardware write enables, register aliases sharing storage, and signal-referenced reset values are also not implemented yet.
- **Width limits**: Only registers fitting within a single 32-bit AXI word and 32-bit-wide external RAMs are supported for now; multi-word registers and 8/16-bit memories are not.
- **Name collision checks**: Hierarchy paths are flattened with underscores, so distinct paths like `a.b_c` and `a_b.c` can collide; a uniqueness check before code generation is still needed.
