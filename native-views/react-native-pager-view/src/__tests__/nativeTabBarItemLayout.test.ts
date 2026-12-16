import {
  DEFAULT_TAB_ITEM_MIN_WIDTH,
  resolveTabItemMinWidth,
  resolveTabLabelPadding,
} from "../nativeTabBarItemLayout";

describe("native tab bar item layout on Web", () => {
  it("uses a valid caller minimum and falls back to 44 otherwise", () => {
    expect(resolveTabItemMinWidth("underline", undefined)).toBe(44);
    expect(resolveTabItemMinWidth("underline", 0)).toBe(0);
    expect(resolveTabItemMinWidth("text", 60)).toBe(60);
    expect(resolveTabItemMinWidth("pill", -1)).toBe(DEFAULT_TAB_ITEM_MIN_WIDTH);
    expect(resolveTabItemMinWidth("underline", Number.NaN)).toBe(44);
    expect(resolveTabItemMinWidth("underline", Number.POSITIVE_INFINITY)).toBe(44);
  });

  it("ignores the caller minimum for segmented items so they share the track", () => {
    // Three 160px minimums would overflow a 320px segmented track and clip
    // the last segments behind its hidden overflow.
    expect(resolveTabItemMinWidth("segmented", 160)).toBe(44);
    expect(resolveTabItemMinWidth("segmented", 0)).toBe(44);
  });

  it("moves the label with asymmetric padding of twice the offset", () => {
    expect(resolveTabLabelPadding(undefined)).toEqual({ top: 0, bottom: 0 });
    expect(resolveTabLabelPadding(-4)).toEqual({ top: 0, bottom: 8 });
    expect(resolveTabLabelPadding(3)).toEqual({ top: 6, bottom: 0 });
    expect(resolveTabLabelPadding(Number.NaN)).toEqual({ top: 0, bottom: 0 });
  });
});
