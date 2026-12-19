---
title: 'FPGA and ASIC Reset Design: Asynchronous vs Synchronous'
description: 'Compare reset design in FPGAs and ASICs, from synchronization and recovery/removal timing to FPGA resources, standard-cell area, and implementation trade-offs.'
pubDate: '2026-11-23'
lang: 'en'
translationKey: 'fpga-reset-design'
tags: ['FPGA', 'RTL']
---

Should an FPGA or ASIC design use synchronous or asynchronous reset? In FPGA circles, the quick rule of thumb is by vendor: Xilinx recommends synchronous reset, Altera recommends asynchronous reset. For ASICs, you often hear that an asynchronous-reset flip-flop uses fewer transistors than a synchronous-reset one.

Those rules of thumb can hold on specific devices or cell libraries, but they are not universal. An FPGA maps onto a fixed fabric and a standard-cell ASIC maps into a chosen cell library, so what actually matters is which hardware resources or cells you have, what the full path costs, and which part of the reset path you are talking about.

Before choosing a reset strategy, separate three questions:

1. Does the destination register have a synchronous or asynchronous reset input?
2. Does the reset signal arrive synchronously or asynchronously relative to that register's clock?
3. How should the design enter reset and resume operation?

These questions are related, but they are not interchangeable.

In this article, “assertion” means driving the reset signal to its active level, and “release” means returning it to its inactive level. Assertion does not necessarily mean driving the signal high: an active-high reset asserts high, while an active-low reset asserts low. The `PRE` pins in the diagrams are still called “preset” inputs, meaning they set the register output to `1`.

## Synchronous-reset and asynchronous-reset registers

Let's start with the first question: “Does the destination register have a synchronous or asynchronous reset input?” Consider a register with an active-high asynchronous reset:

```verilog
always @(posedge clk or posedge arst) begin
    if (arst) begin
        data <= 1'b0;
    end else if (cen) begin
        data <= din;
    end
end
```

Asserting `arst` clears `data` without waiting for a clock edge. This normally maps to a register with an asynchronous clear input, subject to the FPGA's available primitives or the ASIC's standard-cell library. Releasing `arst` does not itself load `din`; normal data capture resumes on subsequent clock edges.

A synchronous reset looks slightly different:

```verilog
always @(posedge clk) begin
    if (rst) begin
        data <= 1'b0;
    end else if (cen) begin
        data <= din;
    end
end
```

Here, `rst` is sampled only on the rising edge of `clk`. It has priority over the clock enable, but it cannot reset the register while the clock is stopped, and it must meet setup and hold timing. Depending on the target architecture and cell library, synthesis may use a dedicated synchronous reset pin or fold the reset logic into the data path for optimization.

Switching from the first coding style to the second only changes the register's reset type; it does not synchronize the reset signal itself. Feeding an unsynchronized external reset straight into the second example just puts an asynchronous input into a synchronous circuit.

## Asynchronous reset still has timing requirements

“Asynchronous reset does not need timing analysis” is a common misconception. For the register itself, asserting an asynchronous reset does not require a clock edge: the register enters its reset state as long as the minimum pulse width and other reset requirements are met. However, releasing reset too close to an active clock edge can violate recovery or removal requirements. The register may become metastable, or different registers may leave reset on different cycles.

<img src="/images/fpga-reset-design/fpga-async-timing.drawio.png" alt="An asynchronous-clear register and a timing diagram showing removal after one rising clock edge and recovery before the next." width="643" height="193" loading="lazy" decoding="async" style="background-color: white;" />

*Recovery and removal checks constrain asynchronous reset release.*

- **Recovery**: the minimum interval between reset release and the next active clock edge. Think of it as similar to setup time.
- **Removal**: the minimum interval for which reset must remain asserted after an active clock edge before it can be released. Think of it as similar to hold time.

The reset pulse also has to meet the register's minimum pulse-width requirement. People often ask: if asynchronous reset does not need a clock, why does timing matter at all? Only assertion taking effect is clock-independent; release is still checked against the clock edge. So both synchronous and asynchronous resets need timing closure, just with different checks.

If the system allows it, you can also stop the clock cleanly, assert and release reset, and then restart the clock. By keeping reset release well away from the last edge before stopping and waiting until release reaches every register with enough recovery margin before restarting, timing becomes much easier to close. Just remember to verify arrival times at the actual register pins rather than relying on the order the controller drives its outputs.

## When the reset source is asynchronous

Now for the second question: “Does the reset signal arrive synchronously or asynchronously relative to this register's clock?”

If the reset signal is already synchronous to the destination clock and meets timing at the registers, there is no reason to add another synchronizer. You still need to constrain the clocks and reset paths properly so the tools run the right checks.

If reset comes from an external pin, another clock domain, or a PLL lock signal, you cannot treat it as synchronous. For synchronous-reset inputs, both assertion and release need synchronization; for asynchronous-reset inputs, assertion can stay asynchronous as long as release is safe (or handled with the controlled clock-stop sequence above). The point is to meet timing at the destination registers, not to blindly drop a synchronizer on every reset.

Two common synchronization approaches are useful here.

### Asynchronous assertion, synchronous release

<img src="/images/fpga-reset-design/fpga-async-rst-async.drawio.png" alt="A chain of registers with ARST_IN connected to every asynchronous preset input, zero feeding the first data input, and the final output driving ARST_OUT." width="781" height="281" loading="lazy" decoding="async" style="background-color: white;" />

*The reset asserts through the preset pins and releases through the clocked register chain.*

In this active-high circuit, `ARST_IN` drives the asynchronous preset input of every synchronizer stage. Asserting reset sets the stages and `ARST_OUT` to `1` without waiting for `CLK`. After the input reset is released, zeros propagate through the chain on successive clock edges until `ARST_OUT` becomes `0`.

The extra stages give metastability time to settle. Two stages is the usual minimum, and adding more raises mean time between failures (MTBF) at the cost of extra release latency. A synchronizer never eliminates metastability physically; it just pushes the failure probability low enough to be acceptable in practice.

Use the target tool's recognized synchronizer implementation, attributes, and timing guidance. For example, AMD's [XPM_CDC_ASYNC_RST](https://docs.amd.com/r/en-US/ug974-vivado-ultrascale-libraries/XPM_CDC_ASYNC_RST) provides asynchronous assertion and synchronous release. Even though it can stretch the output pulse, the asynchronous input must still meet the minimum pulse-width requirement.

This approach is useful when reset must take effect before the clock starts or while it is stopped. Release waits for clock activity. Because **only the release is synchronized, while assertion remains asynchronous**, we call this approach “asynchronous assertion, synchronous release.” Registers with asynchronous reset commonly use this method to synchronize their reset signal.

### Synchronize both assertion and release

<img src="/images/fpga-reset-design/fpga-async-rst-sync.drawio.png" alt="A clocked register chain with ARST_IN feeding only the first data input, reset pins tied inactive, and the final stage driving RST_OUT." width="781" height="281" loading="lazy" decoding="async" style="background-color: white;" />

*This is just an ordinary single-bit synchronizer.*

Here, `ARST_IN` enters the first stage's data input instead of the stages' asynchronous control pins. Both assertion and release propagate through the chain under `CLK`, so after the synchronization delay, both transitions of `RST_OUT` are triggered by clock edges.

This avoids asynchronous assertion at the output of the chain, but introduces different requirements:

- The destination clock must run before either assertion or release can propagate.
- The input must remain asserted long enough to be sampled reliably. A short pulse can be missed.
- Startup must ensure a known reset state reaches the destination before normal operation is enabled; an uninitialized chain is not a power-on reset guarantee.

A synchronized output can drive either synchronous-reset or asynchronous-reset registers, as long as each destination meets its own timing checks and minimum pulse width. Static timing analysis still has to account for the synchronizer's clock-to-Q delay plus reset-tree and clock-tree skew; passing through a synchronizer does not mean downstream timing is automatically clean.

Also, a synchronizer only changes the timing behavior of the reset signal—it does not turn a register's asynchronous reset pin into a synchronous one, or vice versa.

## System-level reset design

Next, consider the third question: “How should the design enter reset and resume operation?” Let's first look at a problem that a synchronizer does not solve.

Consider an asynchronously reset register whose reset input is driven by an asynchronous-assertion, synchronous-release circuit. Its data output feeds logic that is not being reset:

<img src="/images/fpga-reset-design/fpga-async-issue.drawio.png" alt="A reset-release synchronizer drives Register A's asynchronous preset; Register A feeds Register B, whose preset is tied inactive. All registers share CLK." width="732" height="381" loading="lazy" decoding="async" style="background-color: white;" />

*Asserting reset can change Register A's output between clock edges, even though A and B share a clock.*

The assertion can propagate along this path:

`ARST` → synchronizer preset → synchronizer output → Register A preset → Register A output → Register B data input.

Register B's preset is tied inactive in this example. It can therefore sample a reset-induced transition at its data input near a clock edge. A release synchronizer alone does not protect that path.

Of course, that does not mean every asynchronously reset pipeline is broken. Whether there is real risk depends on what downstream logic stays active, how much skew is on the reset tree, and whether reset-time data can touch control state or memory writes. Where there is risk, reset, pause, or isolate the downstream logic.

## FPGA recommendations: Xilinx/AMD and Altera

Each vendor's advice comes from its own architecture, so you cannot apply it blindly.

Xilinx/AMD, in the [UltraFast Design Methodology Guide (UG949)](https://docs.amd.com/r/en-US/ug949-vivado-design-methodology/Synchronous-Reset-vs.-Asynchronous-Reset), recommends synchronous resets when a reset is needed mainly for resource mapping: registers inside DSP48 slices and block RAMs support synchronous reset only, so putting an asynchronous reset on a pipeline register can keep synthesis from packing it into the hard block.

Altera, in section 3.3.1.3 of the [Quartus Prime Pro Edition User Guide: Design Recommendations](https://docs.altera.com/r/docs/683082/current), leans toward asynchronous assertion with synchronous release for global resets, using the asynchronous reset resources while keeping release timing under control (not fanning an unsynchronized external reset across the chip).

Altera's own Hyperflex architecture is a notable exception. Section 1.1.2 of [AN 917: Reset Design Techniques for Hyperflex Architecture FPGAs](https://docs.altera.com/r/docs/683539/current) notes that Hyper-Registers do not have asynchronous resets, so you need synchronous reset if you want retiming to use them.

On a related note, resetting a block's output register is not the same as clearing its memory. Writing a loop to reset every element of a RAM array in RTL will usually stop synthesis from inferring block RAM, and switching that loop from asynchronous to synchronous reset will not fix it.

So rather than going by vendor name alone, check the target device family, primitives, and IP documentation.

## ASICs: standard cells, area, and reset architecture

In a standard-cell ASIC, there is no fixed FPGA fabric to accommodate. Instead, the reset style determines which library cells and surrounding logic synthesis can use. The timing and synchronization principles above still apply, but the area and system-level trade-offs need a different assessment.

### Does asynchronous reset use fewer transistors?

It may save a bit in some libraries, but "asynchronous reset always uses fewer transistors" does not hold in general. You have to compare the full circuit:

- Asynchronous reset uses a flip-flop cell with built-in asynchronous reset circuitry.
- Synchronous reset uses a plain flip-flop plus reset logic on the data input, or a dedicated synchronous-reset flip-flop if the library has one.

For a single bit reset to zero without a clock enable, the synchronous input is just `D_eff = D & ~rst`—it does not necessarily need a full mux, and synthesis can often merge it into existing upstream logic. Conversely, building asynchronous reset into a flip-flop takes internal area too. Once you factor in transistor sizing, drive strength, layout, scan-cell variants, and reset-tree routing, transistor count is not the same as final area. Running synthesis and comparing mapped area, power, and timing is much more reliable.

Cummings, Mills, and Golson discuss this distinction in [*Asynchronous & Synchronous Reset Design Techniques—Part Deux*](https://trilobyte.com/pdf/CummingsSNUG2003Boston_Resets_rev1_2.pdf#1#5#1), sections 4.2–4.3: synchronous-reset logic can use a smaller register, while the added combinational logic can offset that saving; not every ASIC library provides a dedicated synchronous-reset cell. The conclusion is library-dependent, not that either style always wins on area.

### Why choose asynchronous reset in an ASIC?

In practice, engineers pick asynchronous reset for two reasons that have little to do with transistor count:

- **It works without a clock.** As long as the domain is powered, asynchronous reset can put the circuit into a known state before the clock starts or while it is gated off. Synchronous reset requires the startup sequence to supply clock edges while reset is held.
- **It keeps reset logic off the D path.** A dedicated asynchronous-reset cell moves that logic out of the external data path. That often helps critical paths, though you still need to check the cell's own setup and clock-to-Q delays.

Sections 4.3 and 5.3 of the same paper cover these trade-offs. They make asynchronous assertion with synchronous release very practical in ASICs, while synchronous reset remains a solid choice wherever clocks and the cell library support it.

## Choosing a reset strategy

Instead of memorizing which combinations are "allowed" or "forbidden," work from your actual constraints:

- **Must reset without a clock**: use asynchronous-reset registers with a proper assertion path, and synchronize release to each destination clock (or use the controlled clock-stop sequence).
- **Can wait for a running clock**: if resources and IP allow, a synchronized reset driving synchronous-reset registers is simple and clean.
- **Clock is gated or paused**: synchronous reset will not act while the clock is off, though it still works if the startup controller turns the clock on and holds reset for several cycles before letting logic run.
- **Multiple clock domains**: give each destination clock domain its own synchronizer—a reset synced to clock A is not safe for an unrelated clock B. When blocks depend on each other, sequence their release or use handshakes instead of assuming they wake up together.
- **Care about resource inference, area, or retiming**: check the post-synthesis and post-implementation reports. For ASICs, include the cell library and scan cells; for FPGAs, check hard-block inference and retiming limits. And only reset state that actually needs it—resetting control state and valid flags is often enough to keep uninitialized datapath values from being used.

Finally, double-check minimum pulse widths, clock availability, release order, and the routed reset tree. When you add a timing exception on the raw asynchronous input to a synchronizer, make sure you do not accidentally disable recovery/removal or setup/hold checks on the downstream reset paths.

Mixing synchronous and asynchronous resets on the same chip is completely normal. There is no need to force uniformity—just make sure you know exactly how every block enters and exits reset.
