# Reverse a string in place with two byte pointers that walk toward each
# other, swapping as they go. lb/sb operate on single bytes of .data.

.data
str:    .asciiz "visualize"

.text
.globl main
main:
      la   $t0, str              # left pointer
      move $t1, $t0
find_end:
      lb   $t2, 0($t1)           # walk to the NUL terminator
      beq  $t2, $zero, found
      addi $t1, $t1, 1
      j    find_end
found:
      addi $t1, $t1, -1          # right pointer = last char
swap_loop:
      slt  $t9, $t0, $t1         # left < right ?
      beq  $t9, $zero, print
      lb   $t2, 0($t0)
      lb   $t3, 0($t1)
      sb   $t3, 0($t0)
      sb   $t2, 0($t1)
      addi $t0, $t0, 1
      addi $t1, $t1, -1
      j    swap_loop
print:
      la   $a0, str
      li   $v0, 4                # print_string -> "ezilausiv"
      syscall
      li   $v0, 10
      syscall
