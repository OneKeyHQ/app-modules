#include "RNCScrollRestoration.h"
#include <assert.h>
#include <stdio.h>

int main(void)
{
  // Content shrank while the page was inactive. Restoring twice must be stable.
  double restored = RNCClampRestoredOffset(513.67 - 108, 132, 708, 108, 532);
  assert(restored == -44);
  assert(RNCClampRestoredOffset(restored, 132, 708, 108, 532) == restored);
  assert(RNCClampRestoredOffset(600, 2400, 708, 108, 0) == 600);
  assert(RNCClampRestoredOffset(-160, 132, 708, 108, 532) == -160);
  assert(RNCClampRestoredOffset(600, 0, 0, 108, 0) == 600);
  assert(RNCClampRestoredOffset(600, 0, -1, 108, 0) == 600);
  assert(RNCClampRestoredOffset(20, 100, 400, 44, 0) == -44);
  assert(RNCClampRestoredOffset(80, 400, 400, 0, 7.5) == 7.5);
  puts("PagerView scroll restoration passed");
}
