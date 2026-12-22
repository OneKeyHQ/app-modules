# AutoSizeInput

## Scope and ownership

Status — implemented on iOS and Android. Runtime validation is tracked separately.

The existing controlled and multiline APIs remain the default.
This view is for iOS and Android. Web uses the caller's
own input. Each view owns its single-line text layout, focus, selection and
transient animation on the UI thread. The consumer owns the keypad, accepted
text, precision, validation and paste policy. The view knows no asset or currency.

## Public contract

- Omit `keypadState` for the ordinary `text`, `editable`, `onChangeText` and
  `mostRecentEventCount` flow. Mount a separate single-line view for keypad mode.
  Multiline takes precedence. An editable keypad suppresses the software
  keyboard. Optional `keypadAutoFocus` defaults to true. When false, entering
  keypad mode and attaching to a window must not request focus. Taps and
  explicit focus still work. Changing the flag alone does not move focus.
  On Android, suppress automatic IME activation during window focus
  dispatch for keypad fields only. Preserve the actual focus and selection
  without synthetic blur or focus events. The newest focus target and
  selection win, and a real blur fires once. Restore normal editor queries
  on the next UI turn and cancel pending work on window loss or detach.
  A focused single-line keypad keeps the accepted caret visible as the text
  overflows or shrinks. Equal fontSize and minFontSize fix the size while
  the field scrolls horizontally. Preserve the full text and selection.
  With `editable={false}`, render the same
  fitted digits and transitions as a display only. Do not focus the field,
  show a caret or forward external edits. Mount a separate view when switching
  between display and interactive keypad roles.
- `keypadState: {value, caret, revision, animated}` supplies the accepted string
  and collapsed UTF-16 offset together. The caller increments revision for a new
  edit that preserves the string. A repeated value, revision and caret leaves a
  user selection alone. When a new revision or caret preserves the value,
  report the applied collapsed caret so a temporary range from a request
  cannot outlive acceptance. Clamp offsets to the string and default invalid offsets
  to the end. An empty value displays the placeholder.
- Optional `keypadSelectAllOnEntry` defaults to false. When true, select
  the full UTF-16 range of a nonempty editable value on entry to single-line
  keypad mode. The initial range takes precedence over the caret. Preserve
  it through first focus without reporting an intermediate collapsed caret.
  Empty or display-only fields use the ordinary caret. A later commit,
  including a new revision of the same value, cancels pending selection
  even before focus. Repeated renders and flag changes alone leave the live
  range untouched. Refocus and reattachment follow platform caret behavior
  without selecting again. Exiting keypad mode clears the request.
  The caller initializes its own matching selection before native events.
- On iOS, a single tap in an interactive keypad places the caret at the nearest
  insertion point in the visible text, including when the text scrolls horizontally.
  While editing, a tap changes the live caret directly to that point without
  reporting a provisional word boundary or scheduling a second selection change.
  Double tap, long press and range selection stay under UIKit control.
  `onKeypadSelection(value, start, end)` reports native selection changes.
  `onKeypadInput(text, paste)` reports external edits for acceptance by the
  caller. Empty text denotes deletion. A paste can be one digit. A rejected key
  leaves the displayed value unchanged. Missing listeners ignore requests.
  On Android, Cut copies the selected plain text and requests deletion while
  the original range is still selected. An empty selection or a clipboard
  write failure does not request deletion. Only the caller can accept the edit.
  Android accessibility Set Text requests whole-amount validation through
  the paste callback. Replacement and clear both target the full range.
  Re-report the live selection after any explicit Android range request
  so a rejected edit leaves the next input at its original target. Forward
  Delete targets the selection or the character after the caret and does
  nothing at the end. Report the target range before requesting deletion.
  On iOS, report UIKit's UTF-16 deletion range before the empty input
  callback for Backspace, forward Delete and selection deletion. Ignore
  empty or invalid deletion ranges. Leave the native text and caret intact
  until the caller accepts the edit. After the request, report the live
  selection again so a rejected deletion cannot retarget the next key.
  Range deletions require both the selection and input listeners.
- Use the ordinary input for normal typing. Keypad state and ordinary text
  must not be supplied together. Ship the keypad with its matching native build.

## Lifecycle, limits and failure handling

iOS uses UITextField and Android uses EditText. The native control supplies the
cursor, selection, edit menu and glyph positions. JS does not drive animation frames.
Animate a change of up to 64 ASCII digits and decimal points over 200 ms when
both the previous and current states request animation. This applies to
both the default width and content auto-width. Enabling animation
mounts the current characters at rest. A mode-only change preserves the
selection. Match the reference typing animation with cubic Bézier control
points (0.215, 0.61) and (0.355, 1). Preserve the common prefix and suffix.
Move retained digits and both side labels horizontally together, using the
new fitted font size immediately. Fade inserted digits in from one font size
below the line at their destination X. Each insertion keeps its original
distance and start time if subsequent edits move it or resize its font.
Fade removed digits down from opacity one at their last X. Keep earlier
exits running for their own 200 ms, retaining the most recent 128 at most.
Retarget only changed horizontal destinations, starting from the current
position. Use the same curve for horizontal motion, opacity and translation.
On iOS, sample each frame at the display link's target presentation time,
matching the reference scheduler. The previous refresh time would delay
the motion by one frame.
For single-line auto-width keypad mode, measure individual glyphs at maximum
size and floor the proportional fit after reserving gaps and two logical
units. Constrain the Android keypad font to the available line height,
using the same units as the rendered text. Keep within the configured limits.
Use the actual field layout for the final positions so that the caret follows native font metrics. Android
reserves a separate advance for each numeric character in the editable text,
matching the reference's per-character pixel rounding. The string and UTF-16
selection indices remain unchanged. On iOS, match React Native text measurement
by rounding each maximum-size advance up to a display pixel after adding
0.001 pt, then scaling the result by the fitted-to-maximum size ratio.
Apply the same advances to fitted numeric input and its overlay. Leave
room for the trailing caret outside the measured group, so UIKit does not
scroll the last glyph under the cursor. Position the overlay at glyph origins.
Keep the native selection at the accepted offset throughout. For a fitted
line, anchor the overlay to the final alignment within the input slot. It
must hand off to native text without a horizontal jump.
A single numeric placeholder participates as display text only. It never
becomes editable text. Display instantly on first mount, reduced motion,
invalid geometry or unsupported input. Text itself is never truncated by
the animation limit. On Android, honor both the transition scale used by
Reanimated and the system animator setting. On iOS, use the system Reduce
Motion preference. Touch and detachment cancel the transition and restore
native text, placeholder and label positions.
All state is per view. No disk, network, global caches or background work.
No performance guarantee is inferred from simulator runs.

## Acceptance

Run `tests/DigitTransitionTests.swift` with `ios/DigitTransition.swift` for
character mapping, timing and retargeting. Run `tests/KeypadTextFieldTests.swift`
in an iOS XCTest target with AutoSizeInput and Reduce Motion off to check
glyph origins, scaled text, selection, interruption, detach and input views.
On the simulator, tap inside `0.5029` after the second zero. Inserting `8`
must give `0.50829`. Backspace must restore the original text and caret.
While focused, tap several positions in a long fitting number and verify that
each tap reports only its intended insertion point. With a fixed-width overflowing
number, tap the visible right edge when scrolled to the end and append a digit.
Test the visible start, middle and right edge from different scroll positions.
Verify that native double tap and long press can still select text.

Run the Android `KeypadEditTest` with Robolectric to check Cut with the
selection toolbar open, reversed ranges, forward deletion, accessibility
edits, short containers and animation at both widths. On Android, background
and resume a keypad with a range selected. Verify that the IME stays hidden,
including when refocusing or switching fields during window focus dispatch.

Check initial selection with a localized value, both before and after
attachment. Confirm first focus preserves the range, a repeated render
keeps a user caret, refocus does not reselect, and a commit collapses the range.
Check manual focus on entry and reattachment, then focus explicitly.
At equal font bounds, enter a value wider than the field, move the caret
back to the start and shorten the value. Verify both ends remain reachable.

Verify the Nitro contract against both AutoSizeInput implementations. Test the
digit mapping and offset bounds. Exercise focus, long press, middle insertion,
backspace, one-digit paste, rejected edits, rapid updates, prefix/suffix travel,
empty edits, reduced motion, resize, unmount and ordinary input on both
platforms. Report device and build coverage separately from source checks.
