// Web layout of one native tab bar item. iOS and Android apply the same rules
// in their own layout code.

export const DEFAULT_TAB_ITEM_MIN_WIDTH = 44;

// Segmented items split the track equally, so a caller minimum must not force
// them wider than their share; other variants use the caller value when valid.
export function resolveTabItemMinWidth(
  variant: string,
  itemMinWidth: number | undefined
): number {
  if (variant === "segmented") return DEFAULT_TAB_ITEM_MIN_WIDTH;
  return itemMinWidth !== undefined &&
    Number.isFinite(itemMinWidth) &&
    itemMinWidth >= 0
    ? itemMinWidth
    : DEFAULT_TAB_ITEM_MIN_WIDTH;
}

// Extra top and bottom padding that moves a centered label by labelOffsetY
// (positive is down) without moving the item.
export function resolveTabLabelPadding(labelOffsetY: number | undefined): {
  top: number;
  bottom: number;
} {
  const offset =
    labelOffsetY !== undefined && Number.isFinite(labelOffsetY)
      ? labelOffsetY
      : 0;
  return { top: Math.max(0, 2 * offset), bottom: Math.max(0, -2 * offset) };
}
