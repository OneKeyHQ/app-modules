#import "RNCCollapsiblePagerReleasedStatePolicy.h"
#import "RNCScrollRestoration.h"

CGFloat RNCLimitRestoredScrollOffset(
  CGFloat offset,
  CGFloat contentHeight,
  CGFloat viewportHeight,
  CGFloat topInset,
  CGFloat bottomInset
)
{
  return RNCClampRestoredOffset(offset, contentHeight, viewportHeight, topInset, bottomInset);
}

void RNCPruneReleasedPageStates(
  NSMutableDictionary *releasedStates,
  NSArray<NSString *> *validPageKeys
)
{
  NSSet<NSString *> *validKeys = [NSSet setWithArray:validPageKeys];
  for (NSString *pageKey in releasedStates.allKeys) {
    if (![validKeys containsObject:pageKey]) {
      [releasedStates removeObjectForKey:pageKey];
    }
  }
}
