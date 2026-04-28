# Build an array of 5 ints on the stack via sw, then load and sum them.
# Demonstrates memory operations: lw, sw, signed offsets.
# Note: address 100 is in the subset's flat 16KB memory; SPIM will assemble
# this but the runtime sw to that low address may not write where SPIM
# expects (it uses real MIPS address space). Subset is the canonical
# runner for this template.

.text
.globl main
main:
      # Reserve 20 bytes (5 ints) at base 100
      li   $s0, 100         # array base address
      li   $t0, 0            # i = 0
      li   $t1, 5            # n = 5

      # ---- Fill: arr[i] = (i + 1) * 10  for i in 0..4
fill:
      slt  $t2, $t0, $t1    # i < n?
      beq  $t2, $zero, sum_init
      addi $t3, $t0, 1       # t3 = i + 1
      addi $t4, $zero, 10
      add  $t5, $zero, $zero
      # multiply by 10 by repeated addition (no MUL in MVP ISA)
      add  $t5, $t5, $t3     # 1*x
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      add  $t5, $t5, $t3
      # offset = i * 4
      add  $t6, $t0, $t0
      add  $t6, $t6, $t6     # t6 = i * 4
      add  $t7, $s0, $t6     # &arr[i]
      sw   $t5, 0($t7)
      addi $t0, $t0, 1
      j    fill

      # ---- Sum: sum = arr[0] + arr[1] + ... + arr[4]
sum_init:
      li   $t0, 0            # i = 0
      li   $s1, 0            # sum = 0
sum_loop:
      slt  $t2, $t0, $t1
      beq  $t2, $zero, done
      add  $t6, $t0, $t0
      add  $t6, $t6, $t6     # t6 = i * 4
      add  $t7, $s0, $t6     # &arr[i]
      lw   $t8, 0($t7)
      add  $s1, $s1, $t8
      addi $t0, $t0, 1
      j    sum_loop

done:
      move $a0, $s1          # syscall arg = sum (10+20+30+40+50 = 150)
      li   $v0, 1
      syscall
      li   $v0, 10
      syscall
