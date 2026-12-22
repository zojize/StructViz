/** A flat array viewed as a 3x3 grid: the @viz-layout annotation tells the
 *  visualizer to render board[9] as rows of 3. Fill it row-major, then sum
 *  the diagonal (indices 0, 4, 8). */
int main() {
  /** @viz-layout grid 3 */
  int board[9];
  for (int i = 0; i < 9; i++) {
    board[i] = i + 1;
  }
  int diagonal = 0;
  for (int i = 0; i < 3; i++) {
    diagonal = diagonal + board[i * 3 + i];
  }
  breakpoint();
  return 0;
}
