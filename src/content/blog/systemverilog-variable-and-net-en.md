---
title: 'SystemVerilog Variables and Nets'
description: 'How SystemVerilog separates a data object from a data type, and how to read wire a and reg b once you know the implicit rules.'
pubDate: '2026-11-23'
lang: 'en'
translationKey: 'systemverilog-variable-and-net'
tags: ['RTL']
---

## Verilog

Back in college, my digital circuit design teacher showed me how to use `wire` and `reg` in Verilog code. I am still not sure whether he did not explain it clearly or I was just too slow, but for a long time I believed that `wire` models combinational logic while `reg` models sequential logic (a register in hardware). It took me a few years to learn that this is actually a common beginner's mistake.

I later read the [Verilog HDL LRM](https://ieeexplore.ieee.org/document/1620780) carefully, and it actually explains this fairly well: it defines many data types and groups them into two main categories, **net** and **variable**. In real designs, `wire` is the most commonly used *net* type, and `reg` is the most commonly used *variable* type. The LRM distinguishes the two by **whether they can store a value**: a *variable* can, a *net* cannot, so a net's value always depends on whatever drives it.

This is also why a net can have multiple drivers. A net does not hold a value of its own; its value is resolved from everything connected to it, just like a physical wire. Two drivers pushing different levels onto the same wire is a real situation that the language needs to represent:

```system-verilog
wire w;
assign w = a;
assign w = b;
```

This is legal in the language. How it resolves depends on the net type. For the default `wire`, the simulator computes `w` according to the table below (each row is a value of `a`, each column a value of `b`):

| `a` \ `b` | `0` | `1` | `x` | `z` |
| --------- | --- | --- | --- | --- |
| **`0`**   | `0` | `x` | `x` | `0` |
| **`1`**   | `x` | `1` | `x` | `1` |
| **`x`**   | `x` | `x` | `x` | `x` |
| **`z`**   | `0` | `1` | `x` | `z` |

Of course, legal syntax does not mean good practice. In most designs, multiple drivers are a bug: a wire driven from two places usually means two blocks of logic fighting each other. Because it is normal net semantics, simulators and lint tools often let it pass; synthesis tools may report an error, or just emit an easy-to-miss warning. On top of that, a default `wire` in conflict only resolves to `x`, which is useless in real hardware. If you genuinely want multiple drivers (wired-AND or wired-OR), use an explicit net type with a defined resolution rule like `wand` or `wor`, which gives a definite `0` or `1`.

A variable, on the other hand, *is* the stored value, so it is meant to have a single writer. In Verilog, a `reg` (a variable) cannot be assigned with `assign` at all. What if two `always` blocks both write the same `reg`? That is syntactically legal, but unlike a net it does not resolve by a table: whichever block runs last wins, producing a **race** where the simulated value depends on execution order:

```system-verilog
reg r;
always @(*) if (e) r = a;   // two procedural blocks write the same reg
always @(*) if (e) r = b;   // => a race, the last writer wins
```

When two procedural blocks write the same `reg`, the last writer usually wins in simulation. That is obviously unreliable, so many lint and synthesis tools report an error on the code above. In short, a variable makes it much harder to accidentally create multiple drivers. That property is very useful, and we will come back to it in the recommendations at the end.

It seems natural, then, to map `wire` onto combinational logic and `reg` onto real registers in hardware. A `wire` does model a connection, which in the circuit you design is combinational logic. But this does not hold for `reg`: depending on how you write the code, a `reg` can become combinational logic, a register, or even a latch:

```system-verilog
output reg q_comb, q_ff, q_latch;

// 1. assigned on any input change => combinational logic
always @(*) q_comb = a & b;

// 2. assigned on a clock edge => a real register
always @(posedge clk) q_ff <= en ? a : b;

// 3. level-sensitive, and the 'if' has no 'else' => a latch
always @(*) begin
    if (en) q_latch = a;
end
```

All three are declared as `reg`, yet only the second one is a register. The third one deserves special care: it is legal in the language and usually synthesizes, but most lint and synthesis tools will warn about it. A missing `else` means the value must be held when `en` is low, and holding a value is what a latch does. Most of the time a latch is just a forgotten `else`, so tools typically warn you with `LATCH: Latch inferred for signal 'q_latch' (not all control paths of combinational always assign a value)`.

So the biggest mistake the Verilog LRM made was the name `reg` itself, because it is far too easy to associate with a register in hardware.

## SystemVerilog

SystemVerilog tries to clean this up. The [SV-LRM](https://ieeexplore.ieee.org/document/8299595) separates the **data object** from the **data type**:

> **data object:** A named entity that has a data value associated with it. Examples of data objects are nets, variables, and parameters.

> **data type:** Roughly speaking, which values something can take, and which operations can be performed on it. Examples of data types are `logic`, `real`, and `string`.

### Nets

To declare a net, the simplified syntax is:

```system-verilog
<net_type> <data_type> <net_identifier>;
```

`wire` is one of the built-in net types. For example:

```system-verilog
wire logic w;
```

SystemVerilog has many built-in data types, and the most used is `logic`. The line above declares a data object named `w`: a *net* with net type `wire` and data type `logic`.

### Variables

To declare a variable, the simplified syntax is:

```system-verilog
var <data_type> <variable_identifier>;
```

The new keyword `var` explicitly declares a variable. For example:

```system-verilog
var logic v; // same as var reg v;
```

This declares a data object named `v`: a *variable* with data type `logic`. There is no such thing as a "variable type"; a variable is characterized only by its data type.

As in Verilog, a *variable* can become combinational logic, a register, or a latch, depending on the code around it.

What about `reg`? In fact, `reg` and `logic` are the same data type. `reg` is kept only for backward compatibility with Verilog, and it is best avoided in new designs because the name is so misleading.

### Implicit rules

So far things are straightforward: `wire` means net, `var` means variable, and both carry a data type such as `logic` or `reg`. The difference stays the same: a *net* does not store a value, while a *variable* does.

Things get confusing when you still see `wire a` and `reg b` in a SystemVerilog file. This is common because many designers come from Verilog, and SystemVerilog lets you omit `var` and `logic`.

So what are `wire a` and `reg b` in SystemVerilog? Per the LRM, `wire a` has an implicit data type of `logic`, so `wire a` is equivalent to `wire logic a`.

For `reg b` it is not that simple, because the default depends on **where** it is declared:

- **Inside a module body**, `reg b` is a variable, equivalent to `var logic b`.
- **In a port declaration**, the default kind depends on the direction. For `input` and `inout` ports, an omitted port kind defaults to a **net**, so `input reg b` is equivalent to `input wire logic b`. For `output` ports, an omitted port kind defaults to a **variable**, so `output reg b` is equivalent to `output var logic b`.

This direction-dependent rule is a common trap: the same `reg b` is a net on an input, but a variable on an output.

### Example

Here is a simple example that puts those cases together:

```system-verilog
module variables_and_nets(only_input);
    input only_input;        // a net input port
    wire only_wire;
    wire logic wire_logic;
    // wire reg wire_reg;    // illegal: a net type keyword cannot be followed by 'reg'
    var only_var;            // a variable
    reg only_reg;            // same as 'var logic only_reg'
    logic only_logic;        // same as 'var logic only_logic'
    var reg var_reg;
    var logic var_logic;
endmodule
```

The commented-out `wire reg` is illegal purely by lexical rules: the LRM forbids a net type keyword from being followed directly by `reg`, both to avoid confusion with net types like `trireg` and to nudge designers toward `logic`.

### Recommendations

My recommendations:

1. For port declarations, write `var` explicitly when you want a variable. That makes the port a variable, so tools will catch multi-drive issues right away.
2. Use `logic` as your default data type. Inside a module body it gives you a variable, so an accidental second driver raises an error instead of being silently resolved.
3. Stop using `reg`. The name is misleading and `logic` replaces it.
4. Use `wire` when you actually need a net.
5. Set `default_nettype` to `none` in every source file. This forces you to write `wire` explicitly when you want a net, and prevents a typo from silently creating an implicit net (without it, synthesis tools usually only emit an easy-to-miss warning).
