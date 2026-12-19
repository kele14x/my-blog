---
title: 'SystemVerilog 中的 variable 与 net'
description: 'SystemVerilog 如何把「数据对象」与「数据类型」分开，以及掌握隐含规则后如何读懂 wire a 和 reg b。'
pubDate: '2026-11-23'
lang: 'zh-Hans'
translationKey: 'systemverilog-variable-and-net'
tags: ['RTL']
---

## Verilog

上大学的时候，数字电路设计课老师教我在 Verilog 代码里怎么用 `wire` 和 `reg`。但是不知道是老师没说清楚还是我太菜，很长一段时间里我都以为 `wire` 表示组合逻辑，而 `reg` 表示时序逻辑，也就是硬件里的寄存器。几年之后我才知道，这实际是新手常见的一个错误。

后来我仔细读了 [Verilog HDL LRM](https://ieeexplore.ieee.org/document/1620780)，手册里其实说得挺清楚：它定义了很多数据类型，分成两大类——**net** 和 **variable**。实际设计里，`wire` 是最常用的 *net* 类型，`reg` 是最常用的 *variable* 类型。LRM 区分二者的标准很简单，就是**能不能保存一个值**：*variable* 可以，*net* 不可以，所以 net 的值必须靠驱动它的东西来维持。

这也正好解释了为什么 net 允许多个驱动。net 自己不保存值，它的电平由所有连在它上面的驱动共同决定，就像一根真实的导线那样。两个驱动同时往一根导线上推不同的电平，是物理上真实存在、语言里也需要能表达出来的情况：

```system-verilog
wire w;
assign w = a;
assign w = b;
```

这在语法上是合法的。具体怎么决议，取决于 net 的类型。对默认的 `wire` 来说，仿真器会按下表算出 `w` 的值（每行是 `a` 取不同的值，每列是 `b` 取不同的值）：

| `a` \ `b` | `0` | `1` | `x` | `z` |
| --------- | --- | --- | --- | --- |
| **`0`**   | `0` | `x` | `x` | `0` |
| **`1`**   | `x` | `1` | `x` | `1` |
| **`x`**   | `x` | `x` | `x` | `x` |
| **`z`**   | `0` | `1` | `x` | `z` |

不过语法允许归允许，实际写代码时多驱动多半是 bug，一根线被两处同时驱动通常意味着逻辑打架了。偏偏这是 net 的正常语义，仿真器和 lint 工具很可能不拦你；综合工具遇到这类冲突，可能报错，也可能只给一条容易漏看的 warning。而且默认 `wire` 冲突时只会算出 `x`，对实际电路没意义；真需要多驱动的场景（比如线与、线或）应该显式用 `wand`、`wor` 这类带明确决议规则的 net 类型，它们给出的是确定的 `0` 或 `1`。

而 variable 本身就是那个被保存的值，所以按理说只能有一个写入者。在 Verilog 里，`reg`（variable）根本不能用 `assign` 赋值。那如果两个 `always` 块都去写同一个 `reg` 呢？语法上居然也是合法的，但它不像 net 那样按表决议，而是谁后执行谁生效，结果变成**竞争（race）**，仿真值完全看执行顺序：

```system-verilog
reg r;
always @(*) if (e) r = a;
always @(*) if (e) r = b;
```

两个过程块写同一个 reg，仿真上通常最后写入者生效。但是这一听都不靠谱，所以上面的代码很多 lint 和综合工具都会报 error。总之 variable 没那么容易写出多驱动。这个特性很有用，我们在最后的建议里还会再回到它。

这样看来，把 `wire` 对应到组合逻辑、把 `reg` 对应到硬件里真实的寄存器，似乎很自然。`wire` 确实建模的是一个连接，在设计的电路里就是组合逻辑。但这对 `reg` 不成立，看你怎么写代码，一个 `reg` 可以是组合逻辑、可以是寄存器，甚至可以是锁存器（latch）：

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

三个都声明成 `reg`，但只有第二个才是真正的寄存器。第三个要特别小心：语法合法，通常也能综合出来，但大部分 lint 和综合工具都会报 warning。因为少了 `else`，`en` 为低时必须把原来的值保持住，干这事的正是锁存器。写代码时多半不是故意要 latch，而是漏了 `else` 的笔误，所以工具通常会提醒你 `LATCH: Latch inferred for signal 'q_latch' (not all control paths of combinational always assign a value)`。

这么看来 Verilog LRM 犯的最大的错误就是 `reg` 这个名字起得太糟糕，实在太容易让人联想到硬件里的寄存器。

## SystemVerilog

到了 SystemVerilog，标准想把这个历史遗留问题理顺。于是 [SV-LRM](https://ieeexplore.ieee.org/document/8299595) 决定把**数据对象（data object）**和**数据类型（data type）**拆开：

> **数据对象（data object）**：一个有名字、并且关联着一个数据值的实体。数据对象的例子包括 net、variable 和 parameter。

> **数据类型（data type）**：字面意义上决定这个数如何取值，以及这个数可以执行什么运算。数据类型的例子包括 `logic`、`real` 和 `string`。

### Nets

声明一个 net，简化语法是：

```system-verilog
<net_type> <data_type> <net_identifier>;
```

`wire` 就是内建的 net 类型之一。例如：

```system-verilog
wire logic w;
```

SystemVerilog 有很多内建数据类型，最常用的是 `logic`。上面这行声明了一个叫 `w` 的数据对象，它是 *net*，net 类型为 `wire`，数据类型为 `logic`。

### Variables

声明一个 variable，简化语法是：

```system-verilog
var <data_type> <variable_identifier>;
```

这里多了一个新关键字 `var`，用来显式声明 variable。例如：

```system-verilog
var logic v; // same as var reg v;
```

它声明了一个叫 `v` 的数据对象，是数据类型为 `logic` 的 *variable*。注意不存在“variable 类型”这种说法，variable 只由它的数据类型来决定。

和 Verilog 一样，*variable* 可以是组合逻辑、寄存器，甚至锁存器。

那 `reg` 呢？其实 `reg` 和 `logic` 是同一个数据类型，`reg` 只是为了兼容 Verilog 才留着的。新设计里不建议再用，这个名字太容易误导人了。

### 隐含规则

到目前为止一切都很直接：看到 `wire` 就知道是 net，看到 `var` 就知道是 variable，它们各自带 `logic`、`reg` 这样的数据类型。*net* 和 *variable* 的区别还是那句：net 不保存值，variable 保存值。

但当你在一个 SystemVerilog 文件里仍然看到 `wire a` 和 `reg b` 时，事情就开始让人犯迷糊了。这种情况很常见，因为很多设计者是从 Verilog 过来的，而在 SystemVerilog 里 `var` 和 `logic` 都可以省掉。

那在 SystemVerilog 里，`wire a` 和 `reg b` 到底算什么？按 LRM，`wire a` 省略的数据类型默认是 `logic`，所以 `wire a` 等价于 `wire logic a`。

`reg b` 就麻烦一点，它的默认含义取决于**声明的位置**：

- **在 module 内部**，`reg b` 是 variable，等价于 `var logic b`。
- **在端口声明中**，默认的 port kind 看方向：`input` 和 `inout` 端口省略时默认为 **net**，所以 `input reg b` 等价于 `input wire logic b`；`output` 端口省略时默认为 **variable**，所以 `output reg b` 等价于 `output var logic b`。

这个跟方向挂钩的规则挺坑的：同样写 `reg b`，放在输入端口上是 net，放在输出端口上就成了 variable。

### 例子

下面这个例子把上面几种情况凑在一起：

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

被注释掉的 `wire reg` 之所以非法，纯粹是词法规则不允许：LRM 规定 net 类型关键字后面不能直接跟 `reg`，一方面避免跟 `trireg` 这类 net 类型搞混，另一方面也是推着大家改用 `logic`。

### 建议

我的建议是：

1. 声明端口时，想要 variable 就显式写出 `var`。这样端口就是 variable，不允许多驱动，出问题工具能直接报出来。
2. 默认用 `logic`。在 module 内部它会给你一个 variable，不小心写出第二个驱动会直接报错，不会被悄悄决议掉。
3. 别再用 `reg`。名字容易误导，而且已经被 `logic` 取代了。
4. 确实需要 net 的时候再用 `wire`。
5. 在所有源文件里把 `default_nettype` 设为 `none`。这样需要 net 时必须显式写 `wire`，也能防止信号名拼错时工具悄悄给你造个隐式 net（不加这条指令，综合工具通常只给一条很容易忽略的 warning）。
