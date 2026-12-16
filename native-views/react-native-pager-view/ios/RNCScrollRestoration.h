#pragma once

// Only cap the upper bound. A negative pull offset must survive restoration.
static inline double RNCClampRestoredOffset(
  double offset,
  double contentHeight,
  double viewportHeight,
  double topInset,
  double bottomInset
)
{
  if (viewportHeight <= 0) return offset;
  double bottom = contentHeight - viewportHeight + bottomInset;
  double maximum = -topInset > bottom ? -topInset : bottom;
  return offset < maximum ? offset : maximum;
}
