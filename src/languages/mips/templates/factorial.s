# Recursive factorial. Each call pushes $ra and its argument onto the stack
# (watch the stack column appear and grow), recurses, then multiplies on the
# way back up. fact(5) = 120.

.data
msg:    .asciiz "5! = "

.text
.globl main
main:
      li   $a0, 5
      jal  fact
      move $s0, $v0              # save result across syscalls
      la   $a0, msg
      li   $v0, 4                # print_string
      syscall
      move $a0, $s0
      li   $v0, 1                # print_int
      syscall
      li   $v0, 10
      syscall

# int fact(n): n < 2 ? 1 : n * fact(n - 1)
fact:
      addi $sp, $sp, -8          # push frame: $ra + saved n
      sw   $ra, 4($sp)
      sw   $a0, 0($sp)
      li   $t0, 2
      slt  $t1, $a0, $t0         # n < 2 ?
      beq  $t1, $zero, recurse
      li   $v0, 1                # base case
      addi $sp, $sp, 8
      jr   $ra
recurse:
      addi $a0, $a0, -1
      jal  fact
      lw   $a0, 0($sp)           # restore n
      lw   $ra, 4($sp)
      addi $sp, $sp, 8
      mul  $v0, $a0, $v0         # n * fact(n-1)
      jr   $ra
