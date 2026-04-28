# Build an array of 5 ints in .data, then load and sum them.
# SPIM-compatible: stores live in the .data segment via a `.word` directive
# and `la` (load address). The subset's parser doesn't handle `la`, so this
# template is for the MIPS (SPIM) runner only.
#
# array-sum.s is the subset variant — uses absolute address 100, which the
# subset's flat memory accepts but real MIPS rejects (Exception 7).

.data
arr:    .word 0, 0, 0, 0, 0      # 5 ints, all zero-initialized

.text
.globl main
main:
      la   $s0, arr              # array base address (in .data segment)
      li   $t0, 0                # i = 0
      li   $t1, 5                # n = 5

      # ---- Fill: arr[i] = (i + 1) * 10  for i in 0..4
fill:
      slt  $t2, $t0, $t1         # i < n?
      beq  $t2, $zero, sum_init
      addi $t3, $t0, 1           # t3 = i + 1
      add  $t5, $zero, $zero
      # multiply by 10 by repeated addition (no MUL in MVP ISA)
      add  $t5, $t5, $t3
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
      add  $t6, $t6, $t6         # t6 = i * 4
      add  $t7, $s0, $t6         # &arr[i]
      sw   $t5, 0($t7)
      addi $t0, $t0, 1
      j    fill

      # ---- Sum: sum = arr[0] + arr[1] + ... + arr[4]
sum_init:
      li   $t0, 0                # i = 0
      li   $s1, 0                # sum = 0
sum_loop:
      slt  $t2, $t0, $t1
      beq  $t2, $zero, done
      add  $t6, $t0, $t0
      add  $t6, $t6, $t6         # t6 = i * 4
      add  $t7, $s0, $t6         # &arr[i]
      lw   $t8, 0($t7)
      add  $s1, $s1, $t8
      addi $t0, $t0, 1
      j    sum_loop

done:
      move $a0, $s1              # syscall arg = sum (10+20+30+40+50 = 150)
      li   $v0, 1                # syscall: print int
      syscall
      li   $v0, 10               # syscall: exit
      syscall
