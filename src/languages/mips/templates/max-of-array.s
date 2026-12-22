# Linear scan for the maximum of five words: keep a running best in $s1 and
# replace it whenever arr[i] is larger.

.data
arr:    .word 12, 7, 91, 3, 45

.text
.globl main
main:
      la   $s0, arr
      li   $t0, 1                # i = 1
      li   $t1, 5                # n
      lw   $s1, 0($s0)           # best = arr[0]
loop:
      slt  $t9, $t0, $t1         # i < n ?
      beq  $t9, $zero, done
      sll  $t2, $t0, 2
      add  $t2, $s0, $t2
      lw   $t3, 0($t2)           # arr[i]
      slt  $t9, $s1, $t3         # best < arr[i] ?
      beq  $t9, $zero, next
      move $s1, $t3              # new best
next:
      addi $t0, $t0, 1
      j    loop
done:
      move $a0, $s1
      li   $v0, 1                # print_int -> 91
      syscall
      li   $v0, 10
      syscall
