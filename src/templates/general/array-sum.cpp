/** Same algorithm as the MIPS "array-sum" template — use the ↔ button to
 *  compare the abstract-machine view with the register-level view. */
int main() {
  int arr[5];
  for (int i = 0; i < 5; i++) {
    arr[i] = (i + 1) * 10;
  }
  int sum = 0;
  for (int i = 0; i < 5; i++) {
    sum = sum + arr[i];
  }
  breakpoint();
  return 0;
}
