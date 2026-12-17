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
  Multiline takes precedence. Keep `editable` false for older binaries.
- `keypadState: {value, caret, revision, animated}` supplies the accepted string
  and collapsed UTF-16 offset together. The caller increments revision for a new
  edit that preserves the string. A repeated value, revision and caret leaves a
  user selection alone. Clamp offsets to the string and default invalid offsets
  to the end. An empty value displays the placeholder.
- The field gains focus on entry and suppresses the software keyboard.
  `onKeypadSelection(value, start, end)` reports native selection changes.
  `onKeypadInput(text, paste)` reports external edits for acceptance by the
  caller. Empty text denotes deletion. A paste can be one digit. A rejected key
  leaves the displayed value unchanged. Missing listeners ignore requests.
- Use the ordinary input for normal typing. Keypad state and ordinary text
  must not be supplied together. Older native binaries require a caller fallback.

## Lifecycle, limits and failure handling

iOS uses UITextField and Android uses EditText. The native control supplies the
cursor, selection, edit menu and glyph positions. JS does not drive animation frames.
Animate a change of up to 64 ASCII digits and decimal points over 200 ms when
both the previous and current states request animation. Enabling animation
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
For single-line auto-width keypad mode, measure individual glyphs at maximum
size and floor the proportional fit after reserving gaps and two logical
units. Keep within the configured limits. Use the actual field layout for
the final positions so that the caret follows native font metrics. Android
reserves a separate advance for each numeric character in the editable text,
matching the reference's per-character pixel rounding. The string and UTF-16
selection indices remain unchanged.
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

Verify the Nitro contract against both AutoSizeInput implementations. Test the
digit mapping and offset bounds. Exercise focus, long press, middle insertion,
backspace, one-digit paste, rejected edits, rapid updates, prefix/suffix travel,
empty edits, reduced motion, resize, unmount and ordinary input on both
platforms. Report device and build coverage separately from source checks.
