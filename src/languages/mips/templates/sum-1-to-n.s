# Sum 1 to 10, print result, exit.
# Demonstrates: registers, arithmetic, comparison, branches, syscalls.

.text
.globl main
main:
      li $t0, 1          # i = 1
      li $t1, 0          # sum = 0
      li $t2, 10         # n = 10
loop:
      slt $t3, $t2, $t0  # if n < i, exit loop
      bne $t3, $zero, done
      add $t1, $t1, $t0  # sum += i
      addi $t0, $t0, 1   # i += 1
      j loop
done:
      move $a0, $t1      # syscall arg = sum
      li $v0, 1          # syscall: print int
      syscall
      li $v0, 10         # syscall: exit
      syscall
