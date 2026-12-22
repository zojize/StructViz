# Doubly-recursive Fibonacci — the classic call-tree explosion. fib(7) = 13
# takes 41 calls; watch $sp dive and climb as the tree is explored.

.data
msg:    .asciiz "fib(7) = "

.text
.globl main
main:
      li   $a0, 7
      jal  fib
      move $s0, $v0
      la   $a0, msg
      li   $v0, 4
      syscall
      move $a0, $s0
      li   $v0, 1
      syscall
      li   $v0, 10
      syscall

# int fib(n): n < 2 ? n : fib(n-1) + fib(n-2)
fib:
      addi $sp, $sp, -12         # push $ra, n, and fib(n-1)
      sw   $ra, 8($sp)
      sw   $a0, 4($sp)
      li   $t0, 2
      slt  $t1, $a0, $t0         # n < 2 ?
      beq  $t1, $zero, recurse
      move $v0, $a0              # base case: fib(0)=0, fib(1)=1
      addi $sp, $sp, 12
      jr   $ra
recurse:
      addi $a0, $a0, -1
      jal  fib                   # fib(n-1)
      sw   $v0, 0($sp)
      lw   $a0, 4($sp)
      addi $a0, $a0, -2
      jal  fib                   # fib(n-2)
      lw   $t0, 0($sp)
      add  $v0, $t0, $v0
      lw   $ra, 8($sp)
      addi $sp, $sp, 12
      jr   $ra
