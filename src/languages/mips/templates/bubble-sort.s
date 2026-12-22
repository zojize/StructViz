# Bubble sort over five words in .data. Adjacent compare-and-swap ripples
# the largest value right on each outer pass; the sorted array is printed
# with print_int + print_char syscalls.

.data
arr:    .word 5, 1, 4, 2, 8
nl:     .asciiz "\n"

.text
.globl main
main:
      la   $s0, arr              # base address of arr
      li   $s1, 5                # n
      addi $s2, $s1, -1          # outer passes = n-1
      li   $t0, 0                # i = 0
outer:
      slt  $t9, $t0, $s2         # i < n-1 ?
      beq  $t9, $zero, print
      sub  $t1, $s2, $t0         # inner limit = n-1-i
      li   $t2, 0                # j = 0
inner:
      slt  $t9, $t2, $t1         # j < n-1-i ?
      beq  $t9, $zero, outer_next
      sll  $t3, $t2, 2           # j*4
      add  $t3, $s0, $t3         # &arr[j]
      lw   $t4, 0($t3)           # arr[j]
      lw   $t5, 4($t3)           # arr[j+1]
      slt  $t9, $t5, $t4         # arr[j+1] < arr[j] ?
      beq  $t9, $zero, no_swap
      sw   $t5, 0($t3)
      sw   $t4, 4($t3)
no_swap:
      addi $t2, $t2, 1
      j    inner
outer_next:
      addi $t0, $t0, 1
      j    outer

print:
      li   $t0, 0
print_loop:
      slt  $t9, $t0, $s1
      beq  $t9, $zero, done
      sll  $t3, $t0, 2
      add  $t3, $s0, $t3
      lw   $a0, 0($t3)
      li   $v0, 1                # print_int
      syscall
      li   $a0, 32               # ' '
      li   $v0, 11               # print_char
      syscall
      addi $t0, $t0, 1
      j    print_loop
done:
      li   $v0, 10               # exit
      syscall
