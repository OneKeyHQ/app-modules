# PagerView native scrolling contract

Existing PagerView and CollapsiblePagerView APIs are documented in README.md.
The sections below define native coordination boundaries and the optional
scroll-edge props.

## iOS 26 top scroll edge overlay

`CollapsiblePagerView` and standalone `NativeScroller` accept the optional
`topScrollEdgeEffect={ScrollEdgeEffect.Hard}` or `ScrollEdgeEffect.Soft` with a
fixed `topOverlay` React child. `ScrollEdgeEffect` is an exported string enum
(`Hard = "hard"`, `Soft = "soft"`); the corresponding string literals remain
valid prop values. Both the style and overlay are
disabled by default. On iOS 26 or newer, a local overlay remains fixed at the
top of the viewport while the owned vertical `UIScrollView` can draw behind it.
The component measures the overlay's Fabric layout height and owns the
corresponding top content inset.
For callers with a known initial height, `topOverlayHeightHint` reserves that
height on the first frame after the overlay is enabled, before Fabric delivers
`onLayout`. The measured height replaces the hint, and disabling the overlay
clears the measurement so a later enablement can use a new hint. The hint does
not enable the effect or reserve an inset without an active local overlay.
This uses the existing native `topOverlayHeight` prop without changing the
native interface. For native smooth local Hard mode, a complete Fabric mount
attaches the overlay slot synchronously before `didMount` returns; incomplete
slots retain the deferred fallback. It binds UIKit's
`UIScrollEdgeElementContainerInteraction` to that exact scroll view and selects
the requested top edge style. Hard has UIKit's dividing line; Soft has its
gradual blurred transition. A pager owns the effect and inset for its current page;
its nested NativeList or NativeScroller must not opt into another top overlay.
Invisible, noninteractive native labels let UIKit recognize the React-drawn
overlay and sticky header as scroll-edge elements. The pager does not add an
auxiliary full-area glass. It clips scrolling assets above
the fixed overlay boundary; during horizontal transitions it clips its owned
visible page hosts below the current sticky boundary so text cannot pass in
front of the fixed controls. Masked assets must not intercept their hit targets.
On iOS 27 or newer, a local smooth Hard pager with a valid shared-header mask
fades a bottommost overlay layer using the resolved opaque pager or ancestor
theme color as the real header collapses, without hard-coded colors or changing
UIKit's Hard style, owner or interactions. During temporary horizontal owner
transitions the layer holds its last opacity until geometry is valid again;
disabling the local overlay, changing style or recycling removes it.

For this iOS 27 local smooth Hard direct-pager case, an animated page command
uses `UIScrollView`'s native content-offset animation; UIKit determines its
duration. Both page commands and horizontal user drags transfer the source's
existing top and pinned sticky scroll-edge interactions, markers, hosts and
saved original style to the transition owner before the source page detaches.
The interactions remain bound to the source list on their
original hosts; the borrowed pinned sticky host stays inside the source list
while the shared controls move. Incoming pages use temporary interactions; a
drag prepares both adjacent pages so either direction can remain visible.
Participating pages retain their scroll-edge sampling area during the animation;
fixed controls still reserve their existing hit-test area. Completion or
cancellation releases temporary ownership, restores each list's prior style
and pinned host, and reattaches the settled page's normal owner before a queued
page command starts. A drag that returns to its source page follows the same
cleanup path. A new drag invalidates an older pending settlement before it can
release the new transition's owners.
If the direct pager viewport width changes while a native animated page command is pending, stop the old-coordinate animation before resizing its viewport. After the normal layout completes, settle the captured logical destination at its new physical offset through the original generation/transition-guarded completion path. This restores scrolling, releases temporary edge ownership and drains queued commands. Any width change, including a fractional-point change, is significant. Zero width completes the logical destination without retaining a disabled pending animation; a later positive-width idle layout realigns the current page. Height-only layout and horizontal user drags retain their existing paths. Late animation-end callbacks must not complete a newer command before its own current target has been reached.

Other pager modes retain their prior command and observer ordering. Recycling,
window detachment, slot replacement and disabling the style also release the
temporary resources. Conformance requires preserving the source interaction
and marker identities and prior style until settlement, releasing borrowed
resources on completion and cancellation, and rendered blur continuity in both
directions over long scrollable pages.

For an iOS 26 pager whose fixed header is rendered by a sibling in the same
React surface, `externalTopOverlayTag` may identify that header's native view.
The pager weakly observes its geometry in the same window, retaining its own
noninteractive native proxy for UIKit recognition without reparenting or
modifying the React header. The measured external header bottom supplies the
top inset and sticky anchor. A local `topOverlay` takes precedence. The tag
alone never enables the effect: either `topScrollEdgeEffect` enum value controls the
interaction, while valid external geometry can reserve the top inset before
the effect is enabled. Before the tag and height are ready, the caller keeps
its existing layout; an unresolved native tag has zero external height. An
outer PagerView transition
releases the current edge interaction before moving its shared headers and
applying visible-page masks; completion or cancellation reattaches the actual
settled owner. An inactive inner pager retains the external header inset while
its edge interaction is released. Without an outer PagerView, a standalone
external-overlay pager owns its edge interaction directly; page-activity and
transition gates apply only while an outer PagerView is registered.

`topOverlayColorScheme` is optional (`"light" | "dark"`) and coordinates the
fixed overlay's effective appearance with React theme commits. It does not
change the requested style, scroll owner, content inset or page identity.
When a smooth shared header reaches the overlay boundary, the existing sticky
React and native tab views move together into a view pinned to the active
scroll view. Their identities, scroll-view gesture ancestry and hit targets
remain intact; the collapsible header stays in the scrolling header host.
Without a local or external overlay, either scroll-edge style may protect
only the genuinely pinned sticky header; it must not consume a page as a
synthetic overlay slot or change the collapsible banner distance.
Changing pages, replacing the active list or recycling returns those views to
the shared host before their old scroll-edge interaction is released.
The measured overlay height is excluded from the collapsible header distance:
`header` remains collapsible and `stickyHeader` pins immediately below the
overlay. Selection, cancellation, reuse and disposal rebind or release the
interaction and restore any prior scroll-edge style. The existing owner-scoped native sticky-height callback also reaches NativeList hosts, so their React container slots clip below the same fixed viewport region and release it when the owner detaches. Native scroll/refresh
coordination continues on the main thread without per-frame JavaScript work.
Refresh retains the pager-owned `overlay + header + sticky` top inset but offsets
the indicator by `header + sticky`, so its spinner begins below the fixed overlay.

On iOS before 26, the external tag is not forwarded to native. On iOS before
26, Android and Web the new props have no scroll-edge effect.
The caller retains its existing layout on those platforms. Android generated
view managers accept the optional props as no-op setters without changing
their scroll or gesture behavior. Without a fixed overlay or pinned sticky
header, the current scroll/inset behavior is unchanged. A valid external tag
can reserve its measured geometry even while `topScrollEdgeEffect` is off.
Acceptance requires real iOS 26 scrolling, partial collapse, short/empty page,
refresh, page transition/cancellation, dynamic tabs and light/dark checks;
source and build checks alone do not establish visual correctness.

`CollapsiblePagerView` paints a cover at each owned
fixed-overlay or pinned-sticky boundary with one physical pixel of the nearest
opaque ancestor background color (system background if none is available).
These native layers do not receive touches, change insets, or clip glass shadows.
They are removed for Soft, disabled/detached effects, and recycling. This is a
visual workaround using public layer APIs, not a UIKit separator setting. While
the sticky header is pinned, only the top cover is hidden; it reappears on unpin,
and the sticky cover and both Hard interactions remain active. Standalone
NativeScroller and NativeList retain UIKit's unmodified Hard appearance.

Style selection crosses Fabric as the enum `none | hard | soft`, defaulting to
`none`, rather than a hard-effect boolean. Switching Hard ↔ Soft on an attached
owner updates UIKit without replacing the overlay or changing its inset,
logical scroll offset, or saved original style. Clearing the prop, detaching,
or recycling releases the interaction and restores that original style.
This bridge contract requires a matching native rebuild. Soft selection is
implemented in the public wrappers and native hosts. Focused JS tests cover
style forwarding, overlay retention and disabling; UIKit tests cover native
style switching and restoring the previous style. Rendered iOS acceptance must
be reported separately from type, codegen and build checks.

### iOS 27 local incoming transition hosts

Status: Implemented; scoped iOS 27 simulator runtime verified.

For the existing local smooth Hard direct-pager transition, incoming pages use
the external path's transparent, noninteractive per-page top/sticky interaction
hosts. Their horizontal origin follows each page's scroll viewport; vertical
geometry follows the existing overlay and sticky references. The actual local
overlay and source interaction/marker/borrowed-host identities remain unchanged.
No replacement material, background, public API or additional mask is added.
Existing completion, release-back-to-source, invalidation and recycle paths
release only owned temporary hosts.

Source-matched iOS 27 simulator checks passed for slow movement in both
directions, same-contact over-half return followed by UP, retained nonzero scroll
regions, light/dark header protection and actual toolbar sheet opening/closing.
Selected fixed-label anchors retained their geometry. This is scoped main-UI
native-view evidence; background runtime readiness and shared JS heaps are not
assumed. Continuous/rapid alternation remains unproven: the final recording
shows no discernible alternating page motion despite successful input ACKs.
True CANCEL, resize/orientation and native lifecycle test execution remain
unverified. The original physical-device recording's exact OS/build is unknown;
selected-frame results do not establish exhaustive frame or numeric-offset parity.
The run retains `normalDevSession=false` and its official launcher failure notice;
diagnostic compilation and strict-input installation are separate build evidence.
Market's equal-height secondary display-owner change is an independent consumer
companion, not a new SDK public guarantee or JS/native same-frame contract.

### iOS 27 pinned stand-in transition edges

Status: Implemented; iOS 27 simulator runtime verified for Wallet Home Spot ↔ History.

While a local smooth Hard pager's sticky header is pinned (`headerOffset >= headerHeight`),
every page participating in a horizontal transition keeps the Hard material behind the
fixed overlay and sticky header. An incoming page whose vertical list cannot render that
material itself — not mounted yet, not in the pager's window, laid out below the bars, or
resting at its top edge — receives a stand-in: an empty, noninteractive `UIScrollView`
placed at the page's origin in the container, sized to the overlay + sticky boundary and
offset past its top edge, with owned transparent top/sticky element hosts bound to it.
The stand-in draws only UIKit's Hard material; it carries no snapshot of header or page
content, and the page itself stays masked above the boundary. A page whose own list is
scrolled past its top and covers the bars keeps using its own temporary interactions.
When the header is not pinned no stand-in is created and the page keeps the previous
temporary interaction on its own list. The stand-in and its hosts live in the pager
container, so every scroll-edge mask update recomputes their frames from the current page
origin, page width and overlay + sticky boundary; they are hidden while that geometry is
empty. Release, completion and recycle
remove the stand-in with its owned hosts.

The fixed boundary separator covers stay in place for the whole transition, falling back to
the shared overlay and sticky hosts while no settled owner exists, so the Hard dividing line
does not flash between detach and reattach. On completion the settled page's normal owner is
attached before the previous transition owner's interactions are removed on the next run
loop. When a drag returns to its source and the source's adopted interaction still targets
the settled list on the shared overlay host, that interaction becomes the settled owner
again instead of being replaced, so the source keeps its material after cancellation.

Verified on an iOS 27 simulator: repeated half-drag cancellations followed by a full
Spot → History → Spot swipe, with frame-by-frame checks showing no black band, no hairline
flash and no header content above the boundary. Perps/DeFi/NFT pages and non-pinned
horizontal drags were not exercised at runtime.

### iOS 27 external-overlay interactive ownership

Status: Implemented in iOS source; runtime acceptance is reported separately.

For a direct native pager using smooth headers and a Hard top edge, an interactive horizontal drag may preserve scroll-edge ownership when the external overlay is resolved in the same window with a positive effective height. A registered outer pager must own the active page and must not be transitioning; an external overlay without an outer pager remains eligible.

Before detaching the source observer, transfer the source's existing top/sticky interactions, markers, original edge style and borrowed pinned host into the transition owner. Do not move or take ownership of the actual external React overlay. Interactive preparation is bounded to the source and its valid immediate neighbours.

Each newly prepared external incoming page owns separate transparent, noninteractive top/sticky interaction hosts inside that page. Their horizontal origin follows the page's scroll viewport rather than the fixed external overlay; their vertical positions and heights match the existing top/sticky geometry. Hosts and markers follow page-width changes. They add no replacement material or background. The source retains its existing host identities. Local-overlay ownership and external programmatic page commands keep their existing paths; this extension is selected only by interactive drag preparation.

Completion or release back to the source releases temporary interactions and markers, restores the captured original styles, removes only the owned temporary hosts, and reattaches normal ownership to the settled page. Existing cancellation, window removal, slot/recycle and external invalidation paths must release these resources as well. External identity/tag/effective-height changes and outer-owner inactivity or transition invalidate temporary ownership before references are updated. Never remove a borrowed pinned host, shared proxy, shared sticky view or actual external overlay as though it were an owned temporary host.

Rendering conformance requires real underlying content on both pages to remain blurred throughout the drag and release, with no premature whiteout, sharp penetration or frozen texture. Object registration and lifecycle tests do not establish visual conformance.


## Smooth shared-header and per-page body memory

With nativeSmoothHeaderScrollEnabled, the header collapse C is shared across all
pages and the available collapse distance is D. Each page separately remembers
its sticky-body reading distance B (unvisited pages default to zero). Outside
pull overscroll, the rendered whole-page distance is Q = C + effectiveB.
B denotes the saved reading position. For an owned vertical LinearLayoutManager
RecyclerView, restoration uses the first visible adapter position and its
decorated top relative to padding; scrollbar offset estimates MUST NOT decide
completion of that anchor restoration.
When C = D, selection restores the destination's saved B. When C < D, effectiveB
is zero while the previous saved B remains suspended. Horizontal selection by
tap, swipe or an existing programmatic command MUST preserve C throughout.

On iOS, a fresh page with no saved body offset and fully expanded shared header
aligns its raw offset to the newly applied negative top inset even while viewport
or content size is zero. The full restore remains pending until geometry is ready.
Deferred identity release and pages with retained body/header offsets keep their
existing restoration path. This prevents painting a new list at raw offset zero
before its first content measurement; it does not gate business-data insertion.

Alignment, prefetch, replacement, inset changes and pending restoration MUST NOT
commit new B. Actual consumed vertical scrolling takes over the visible body
position; reaching full collapse during that gesture MUST NOT resurrect the old
suspended B. Selecting a page anew at full collapse may restore its saved B.
Valid explicit native scroll commands, including same-offset commands, cancel
only their current owned restoration and take over body memory. Invalid commands
and stale owners do not affect another page. Existing command coordinate systems
are unchanged; in particular NativeScroller iOS uses physical offsets whereas
NativeList offset commands exclude the content-start inset.

Transitions use immutable destination memory and the source's actual displayed
position. Cancellation restores that source presentation, even when a cached B
was temporarily unreachable. Loading or zero geometry preserves pending intent;
a genuinely short page clamps its display without silently replacing saved B.
Cancelling a horizontal gesture invalidates queued callbacks, but preserves
unreachable reading intent until real vertical consumption or a valid command
takes over; later usable geometry may resume it.
Late callbacks cannot revive cancelled restoration or erase a newer request.
Observers and commands must match page key, view identity and generation.
Removed or recycled owners cannot apply callbacks to another page; recycling
resets owned memory.
The Web backend shares C and stores per-page B separately from absolute DOM
scrollTop. Selection aligns to C while expanded and C + B while fully collapsed;
programmatic alignment and geometry-only scrollend events MUST NOT erase the
suspended reading position. Real vertical input or a valid List command takes
over the current display. PageTop/StickyTop clear only the current B.

Legacy mode and pagers without a collapsible header retain their existing
behavior. Vertical scrolling, refresh, snapping and repeated-current-tab behavior
are unchanged. This state belongs to native UI instances, with no new React prop
or per-frame JavaScript synchronization.

## Per-page sticky header geometry

Status: implemented in source. iOS 26.5 simulator recordings cover Market
home taps and swipes and stock detail taps, including expanded and collapsed
headers with empty destinations. Swipe cancellation and filled positions
remain outside that runtime evidence.

On iOS, an optional `stickyHeaderHeights` array supplies the sticky height in
points for each child, in the same order as the children. The shared
`stickyHeaderHeight` is the default for any missing or invalid value. The
JavaScript wrapper sends at most one nonnegative integer per child. Android
and Web continue to use the shared height.

The native pager applies the destination's inset when preparing it for
display. During a horizontal transition, each page keeps its own inset and
the shared sticky slot uses the current page's height. Selection switches the
slot to the destination's height without changing the shared collapse
distance or the remembered body position. Cancelling a swipe restores the
source geometry. Updating the height array refreshes owned insets. Recycling
clears the array along with page identity.

Acceptance covers adjacent and distant taps, horizontal swipe completion and
cancellation, different heights at the top and after collapse, and a return
to the prior page without vertical drift.

## Current-page top commands

`scrollToPageTop(options?: Readonly<{ animated?: boolean }>)` restores the current
page to C = 0 and B = 0. `scrollToStickyTop(options?: Readonly<{ animated?: boolean }>)`
restores it to C = D and B = 0, including from a partially expanded header.
Animation defaults to true. Neither command clears another page's memory.
Both commands require a stable, attached current owner; horizontal transitions
or missing owners reject them rather than queueing a command for another page.
Acceptance cancels older owned list commands and pending restoration before the
new target is established. Same-target commands also take over old reading
intent. Real vertical consumption, a newer valid command, or owner detachment
releases the target. Existing NativeList and NativeScroller public coordinates
are unchanged. The same page-top/sticky-top destinations are available without smooth-header mode.

On Android, `CollapsiblePagerHost.tryScrollToTop(target, animated)` and
`isAwayFromPageTop()` are public and kept from minification because
`react-native-bottom-tabs` calls them by name on a tab double press, as neither
package depends on the other. `tryScrollToTop` returns true only after the
existing page-top command accepts a stable, attached current owner; invalid
targets, horizontal transitions, restoration and missing/stale owners return
false without queueing a command. Acceptance does not mean animation completion.
`isAwayFromPageTop` is true while the header offset is above zero, whatever the
body offset. iOS exposes the same `tryScrollToTop:animated:` Boolean result and
`isAwayFromPageTop` selector. Renaming either breaks that caller silently.
The existing Fabric `scrollToTop` command remains void on both platforms and
uses the same acceptance path; JavaScript commands and public refs are unchanged.
BottomTabs and Pager native sources must ship together for this entry point.
The acceptance-returning entry point is implemented in source; runtime
acceptance during horizontal transitions and owner loss remains pending.

## Current-page partial header command

`scrollHeaderBy(delta: number)` moves the current page's shared collapsible
header from its displayed offset C to `clamp(C + delta, 0, D)`.
`scrollHeaderToOffset(offset: number)` moves it to `clamp(offset, 0, D)`
regardless of intervening native keyboard or user scrolling. D is the latest
measured collapsible height. Inputs use logical points on iOS and Android and
CSS pixels on Web. Non-finite values are ignored. The header and current body move immediately
so a focused input becomes visible before the next keyboard frame. A valid command
clears only the current page's body reading position B; it never changes
another page's memory or adds permanent content/insets. It requires the same
stable attached current owner as the page-top commands and is a safe no-op
during horizontal transitions, before mount, or after disposal. A newer
command or real user vertical consumption takes ownership from an older one.
Dynamic header measurements clamp any in-flight target to the latest D.
This command allows a focused input inside the shared header to move above a
keyboard without replacing the pager's sole vertical scroll owner.

On Web, the header and sticky slot heights are layout heights, independent of
ancestor transforms: a measurement taken while a modal is still scaling in divides
the rendered rect by the element's scale, so the slot keeps the header's real
height (previously a 48 px header measured at 0.95 scale kept a 45.6 px slot and
clipped the header).

## Independent NativeScroller migration

Status: implemented in source. Both native builds pass. Android focused emulator
cases below and the iOS same-source UIKit harness pass; the full acceptance
matrix remains incomplete. Device evidence is scoped below.
NativeScroller keeps React children and their Fabric/Yoga layout, but owns its
vertical native scrolling implementation: AndroidX NestedScrollView on Android
and UIScrollView on iOS. It MUST NOT inherit ReactScrollView/RCTScrollView or
require rebuilding ReactAndroid. Web retains its existing implementation.

The initial compatibility contract covers existing Home callers: viewport style,
contentContainerStyle including padding and flexGrow, dynamically mounted React
children, vertical scroll enablement/indicator, stable pagerScrollKey, scroll
throttling, onScroll/onScrollBeginDrag/onScrollEndDrag and momentum callbacks,
content-size notification, and scrollTo/scrollToEnd commands. Standard RN
RefreshControl JSX remains a supported input; its props and onRefresh callback
are adapted to owned native refresh controls rather than mounting an RN-private
scroll-view implementation. Supported properties and intentional platform limits
MUST be explicit in the exported types. Unknown RN ScrollView features MUST NOT
be silently advertised as supported. No business data or Home-specific geometry
belongs in the native component.

This is a vertical, non-virtualized subset, not a drop-in implementation of every
ScrollView prop. Horizontal scrolling, sticky rows, snapping, zoom and automatic
keyboard insets are outside this contract. iOS owns bounces and decelerationRate;
Android retains AndroidX fling physics without a public friction override.
Keyboard persist-tap behavior is coordinated by the JS responder wrapper using
RN 0.86's TextInput registry, while native owns drag-to-dismiss. The RN-private
registry dependency and keyboard behavior need validation on RN upgrades.
Arbitrary custom refresh components are not supported.

On iOS the scroller ignores `scrollRectToVisible:animated:` for rects above
its content (negative y). That is where a collapsible pager attaches its shared
header, and the header's visibility belongs to the pager
(`scrollHeaderBy`/`scrollHeaderToOffset`). Before this rule, focusing a text
input in the shared header let UIKit reveal it by setting an offset past
`-contentInset.top`, which pushed the header and page down by about a keyboard
height. Content rects (y >= 0) still scroll into view as before. Acceptance:
`RNCNativeScrollerTests` `testSharedHeaderRectsDoNotScrollPastTheTopInset`, and
on the iOS simulator the Perps Pro amount input keeps the page offset when it
takes focus.

Native views, gestures, insets and refresh controllers belong to the UI thread.
React content layout remains Fabric-owned. Layout-size updates may cross the
bridge when dimensions change; native scrolling and header coordination MUST NOT
depend on per-frame JS updates. This is a main/UI component, with no background
runtime, persistent storage or cross-runtime heap state.

The wrapper mounts one non-collapsible React content View. Native MUST preserve
its Fabric-assigned frame and transform. A shared Fabric ShadowNode reads native
state describing local content displacement and separate ancestor displacement;
it MUST apply the ancestor displacement outside the content transform. UIKit
updates this state from contentOffset; Android updates it from content origin,
scroll position and pager consumption. Equal values are deduplicated, and a
replacement state wrapper is synchronized with the current native position.
These native state updates do not require per-frame JavaScript callbacks.
Fabric hit testing and descendant measureInWindow MUST include the displacement,
so measurement follows visible content after scroll, inset changes and page
return. Geometry acceptance MUST compare a measured React child with its visible
position, including the last child after scrollToEnd.

The automatic flexGrow minimum MUST use the native usable content viewport,
not the raw host height. An internal onContentViewportChange({height}) event
reports logical units only when static geometry changes; it is not a public
NativeScroller prop. Android reports viewport height minus caller/pager top
reservation and caller bottom inset. Its pager viewport already includes the
extra collapsible-header height. iOS reports bounds height minus caller top and
bottom insets and the sum of pager-owned sticky reservations. Both describe the
React area available with the shared header collapsed. The height MUST NOT
depend on contentSize, current header offset, refresh temporary insets or iOS
synthetic bottom fill, which would create a layout feedback loop. Owners MUST
remove their reservation on release. The current value MUST be delivered when
the view first becomes able to dispatch its event and after reattachment. An
event queued before its initial emitter is ready MUST be delivered when that
emitter becomes available. Replacing the emitter on the same attached view does
not require another event when the usable height is unchanged.

Before the first native viewport event, the wrapper contributes no positive
automatic minimum. It combines valid native height with an explicit numeric
caller minHeight using the greater value; nonnumeric explicit minima remain
untouched. Content padding remains part of Yoga layout. Long-to-short replacement
MUST clamp the local offset without leaving a pager-inset-sized artificial scroll
range or hiding the first React child. Tests and device acceptance MUST cover
long-to-empty/restore, page return, header/sticky resizing, refresh completion
without minimum-height changes, and an intentionally larger caller minimum.

Android MUST dispatch touch and non-touch nested scrolling continuously across
the content/header boundary. Content returns to its start before downward travel
expands the header; upward travel collapses the header before scrolling content.
Consumed and remaining distance MUST be accounted for once. Only touch pull can
trigger refresh; inertial movement MUST NOT trigger refresh. iOS MUST preserve a
single UIScrollView trajectory through the inset/header range. Existing Pager
refresh foreground placement and shared-header press cancellation remain in
force. NativeList and unrelated RN ScrollViews retain their implementations.

New touch, page deactivation, replacement of the mounted React content root and
detach MUST stop stale inertia. Every started drag/momentum sequence has one
terminal notification. An animated scrollTo/scrollToEnd command with a different
clamped target emits one momentum begin/end pair, including AndroidX's immediate
execution branch for closely spaced commands. A target equal to the current
position emits no new pair. A new command ends any previous active sequence
before starting its own, and non-animated movement does not start momentum;
recycled views MUST NOT emit into an old owner. Content shrink clamps unreachable
offsets without a blank tail; resize/inset changes MUST NOT accumulate offsets.
On Android, a pager offset restoration that is clamped because React content has
not reached native yet is reapplied on content layout until reached; a new touch,
drag, scroll command, content-root replacement or pager release cancels it.
Stopping an idle scroller MUST NOT start or end a non-touch nested scroll.
Refresh is controlled by the caller and emits once per qualifying gesture.
Android applies a refreshing value when it changes (or at first layout); later
layout passes do not reassert it over a gesture-started indicator.

Acceptance requires both native builds, focused contract checks and iOS/Android
recordings: expanded/collapsed Home Spot/Perps/DeFi, short/empty and dynamically
resized content, fast return through the header boundary, new-touch interruption,
adjacent/distant page changes, horizontal gestures versus row presses, pull from
header/content, refresh completion, retained-page return, imperative
animation/no-op/interruption, and React child measureInWindow versus visible
geometry. History/NFT and Market/Discover are regression controls. Source/type/build success alone is not
device acceptance. Implementation findings and remaining limits are recorded
after validation, before this section is promoted to runtime verified.

Android acceptance checkpoint (2026-09-28): the official local-shell/local-vendor
DevSession build passed, with custom Fabric descriptor registration verified.
On the dedicated emulator, native field inspection confirmed NativeScrollerView
and its AndroidX viewport. Home Spot/Perps/DeFi return gestures crossed the
content/header boundary. In the final short-fill binary, Perps content offset
1389 reached zero and the same non-touch momentum continued header offset
755 -> 648 -> 441 -> 217 -> 56 before natural exhaustion. This proves continuity,
not that every gesture must fully expand the header.

The first valid binary exposed an artificial 284 px short-content range. After the
usable-viewport correction, Gallery long-to-empty replacement had local offset 0
with short text visible; restoring rows and scrollToEnd reached the final child.
measureInWindow y746.7/h72.0 matched native visible bounds y1960/h189px at
pixel density2.625. Short-content refresh advanced the fixture counter once and
controlled completion removed the indicator. Home three-page refresh visibility,
History/NFT vertical scrolling and Market/Browser horizontal controls passed on
the preceding valid binary; these control implementations were unchanged by the
short-fill correction. Evidence is recorded in the app task's ignored
`ignore/independent-native-scroller/android-acceptance.md`, alongside screenshots,
recording chunks and native field samples.

This checkpoint does not cover a physical handset, keyboard/multi-touch/accessory
interactions, exhaustive event counts and command interruption, explicit larger
caller minHeight, header/sticky resizing or the full refresh matrix. Existing
development warnings were observed. Android evidence does not establish iOS
acceptance, and source/build success is not a substitute for its runtime cases.

iOS acceptance checkpoint (2026-09-28): the final official local-shell/local-vendor
build passed and launched on the dedicated external-image simulator. Nine
same-source UIKit harness methods and 36 assertions pass, including negative-pull
preservation during shrink, caller inset ownership, static usable height and
refresh/recycle interruption. This is UIKit execution, not a formal XCTest run.

On the final binary, Home Spot/Perps/DeFi horizontal transitions and top-positioned
refresh feedback passed. Gallery scrollToEnd reached the last React row;
measureInWindow y786/h72 matched its native frame. Long-to-empty replacement,
restoring rows, controlled refresh counter 0 -> 1 with indicator dismissal,
normal row press and retained-page return passed. History/NFT scrolling and
media, Discover Browser -> DeFi and Market vertical scrolling plus Trending ->
Stocks horizontal transition passed without unintended detail navigation.
The final device is left on expanded Home Spot. Evidence is in the app task's
`ignore/independent-native-scroller/ios-acceptance.md` and associated recordings.

These iOS gestures use public XCTest coordinate drags. Earlier private synthesized
pan attempts had inconsistent timing and are excluded; their cause is not proven.
Gallery's floating application tab bar overlaps part of the last row, so matching
coordinates do not establish an unobscured bottom viewport. Existing development
warnings were observed. Keyboard, multi-touch, physical-device performance and
the full lifecycle/interaction matrix remain unverified. These are local source
builds; the currently installed npm version does not yet contain this migration.

## Android removal-transition geometry retention

Status: implemented locally; unreleased. On the Android UI thread, during a
screen removal transition,
NativeList and CollapsiblePager layout entry points respect the RecyclerView
suppression state established by the screen-transition owner. The owner restores
the original state when its last transition ownership ends. In addition,
`CollapsiblePagerHost` disables `DefaultItemAnimator` on its internal
`ViewPager2` `RecyclerView` (`itemAnimator = null`) and skips pre-draw
(`layoutPagerIfRequested`) and host-driven `ViewPager2` layout passes when all
React page children have been removed from the adapter (`adapter.itemCount == 0`)
while previously rendered page `ViewHolder` views remain attached
(`attachedPageCount() > 0`), matching `PagerViewViewManagerImpl`'s unmount
guard. Initial empty measurement before any page is attached
(`attachedPageCount() == 0`) and subsequent page insertions (`adapter.itemCount > 0`)
still measure and lay out normally. This prevents unmount-time empty-adapter
layout passes from clearing visible exit frames or recycling attached
`ViewHolder` views held in `mDisappearingChildren` by `ViewGroup.startViewTransition`.
This adds no public API and does not change Web or iOS behavior.

If Fabric removes the current NativeScroller React child while its origin-frame
transition remains active, Android retains the already displayed native extent
for drawing. The current child and raw content dimensions still clear normally;
only native content measurement and layout use the retained effective extent.
The matching transition end or detach clears the private child and extent state
idempotently. Adding a new child cancels prior retention, and a late end for the
old child cannot alter the new content. Ordinary removal, size events and scroll
commands keep their existing semantics.

Local arm64 DevShell acceptance covered Base, CXO and Overview exit content,
normal scrolling, RecyclerView ownership and suppression cleanup for the
observed CXO exit, and NativeScroller raw-zero content dimensions with a
nonzero displayed origin followed by detach cleanup. Nested-owner and cancel
paths, Overview rebound/cancel, natural resize and new-child runtime cases,
and the full performance matrix remain unverified. SDK publication and
consumer version alignment are separate steps.

## iOS vertical-scroll press cancellation

Status: implemented in source. A source-identical `node_modules` build was
runtime verified on a dedicated iOS 26.5 HomePager simulator on 2026-09-30:
a slow drag from the Show more button did not activate it, a fling from the
same button scrolled the list, and a stationary tap activated it. The Pager
XCTest suite passed 47/47 tests on a separate iOS 26.5 simulator with its data
on the external drive on 2026-09-30.

In `CollapsiblePagerView` smooth-header mode, a single-finger
vertical drag beginning on React page content MUST cancel that Surface's active
React press before finger-up once vertical displacement reaches 10 points and
exceeds horizontal displacement. Cancellation MUST leave the native vertical
scroller's pan and momentum intact. Stationary taps, movement below the threshold,
horizontal drags, and multi-touch sequences MUST retain their existing behavior.
The iOS content press bridge owns cancellation on the UI thread; the pager's
existing horizontal-drag cancellation remains independent. The bridge MUST clear
per-touch state on end, cancellation, and reuse. Android and Web behavior is
unchanged. Acceptance requires a real iOS button-origin drag that does not fire
the button, a button-origin fling that scrolls, an ordinary tap that fires, and
focused native touch-delivery coverage.

## Smooth-header touch direction and press retention


Status: implemented in module source. Equivalent native gesture behavior was
independently verified in the Home consumer's recorded round3 simulator cases.
The module transplant preserves those decisions and excludes application-specific
acceptance probes. Package compilation and packaging are checked separately;
consumer evidence does not establish acceptance of a subsequently installed
release. Physical-device feel and semantic accessibility activation remain
unverified. No public API is added.

Existing smooth-header callers MUST receive this behavior automatically, with no
additional caller options.

On iOS and Android, smooth-header mode MUST distinguish pending intent from a
confirmed vertical or horizontal drag. A small horizontal start followed by
vertical movement MUST be allowed to become a vertical scroll while intent is
pending. A confirmed vertical drag MUST retain vertical ownership until end or
cancellation, even if later movement becomes horizontal. This applies to page
content, the shared header, and touches beginning on an inner horizontal banner.
Normal taps MUST remain functional. Press-retention behavior in application
controls belongs to the consuming responder implementation; the Pager package
does not contain or publish Tamagui helpers. The native application tab bar has
a separate contract in react-native-bottom-tabs/docs/SPEC.md.

On Android, smooth-touch coordination and nested interception share the same
native-gesture state. Once either path starts the gesture, later MOVE events
MUST NOT start it again before its end or cancellation clears that state.

A header MOVE can start Android forwarding only for the same DOWN received
with smooth scrolling enabled. A disabled press cannot inherit a previous
press when the setting changes. A terminal event also clears a pending press
when forwarding has not started.

After the Android header forwards DOWN to the selected page's scroller,
that scroller owns the stream through a single UP or CANCEL. Changing
`nativeSmoothHeaderScrollEnabled` applies to the next gesture. It cannot
strand the current scroller or redirect the remaining events to another
page. Removing or replacing that scroller, detaching the host or receiving
a new DOWN interrupts forwarding with CANCEL. A normal UP still permits
the scroller to fling. There is no idle or elapsed-time inference.

The Android `RNCCollapsiblePagerView` manager exports
`Constants.supportsForwardedHeaderTouchCompletion` for callers that depend
on this guarantee across JS updates. A missing constant is unsupported.
There is no new caller setting or per-frame JS event.

The current native implementation confirms horizontal intent after at least
32 points on iOS or 32 dp on Android, with horizontal displacement exceeding
vertical displacement. Vertical intent uses the native vertical scroll threshold
(Android touch slop; iOS guard 10 points) and vertical-dominant displacement.
There is no timed wait and no percentage-of-page-width threshold. After horizontal
intent is confirmed, page content may retain horizontal ownership: the contract
does not require transferring an already established page swipe to a vertical
scroller. Header forwarding can recover to the vertical list when vertical
movement becomes dominant. An inner horizontal viewport that can consume a
confirmed horizontal drag MUST have priority over the Home page pager.

On iOS, when a nested CollapsiblePagerView has an actual outer PagerView
ancestor, its existing outer-pager protector also covers touches that begin in
the inner page body. It may protect only a horizontal direction with another
inner page available. At the first or last inner page, an outward drag remains
available to the outer pager; vertical drags and ordinary taps are unchanged.
This body protection must not activate merely because nested scrolling is
enabled, since Home also enables nested scrolling without an outer PagerView.
The direction guard and its 32-point threshold remain unchanged. Android keeps
its existing nested gesture implementation.

This intent confirmation MUST NOT add a second lazy-mount progress threshold.
Once native horizontal dragging begins, the first nonzero page progress MUST
prepare the target page on both platforms, as specified below.

Acceptance MUST cover an initial small horizontal movement followed by vertical
scrolling from ordinary content, header buttons, Prime/support controls and inner
banners; vertical-first gestures that later turn horizontal; stationary taps;
normal page swipes; inner banner swipes; and iOS fixed-control drag cancellation.
Native logger traces and before/after frames MUST distinguish scrolling, unintended
page changes and unintended control activation. Simulator acceptance establishes only the recorded touch sequences; it does not
establish physical-device feel or untested multi-touch combinations.

On Smooth Home, Android NativeScrollerViewport MUST use the same pending /
vertical / horizontal direction decision on interception and on its own touch
path. It MUST deliver the original DOWN to NestedScrollView, defer pending and
horizontal MOVE scrolling, and retain confirmed vertical ownership until the
sequence ends. Header-forwarded DOWN MUST initialize this decision independently
of the refresh boundary. Dispatch MUST still observe child-owned movement; only
a confirmed vertical Smooth Home gesture may release the viewport's child
interception prohibition. Pending and horizontal movement MUST preserve it.

In smooth-header mode, Android's NativeScroller refresh boundary MUST retain a
confirmed horizontal or vertical direction until the touch sequence ends or is
cancelled. It MUST classify MOVE direction only while neither direction is confirmed,
and horizontal confirmation MUST include the 32 dp boundary, matching the
viewport. Later vertical movement after confirmed horizontal intent MUST NOT
start a refresh gesture. Non-smooth refresh direction behavior remains unchanged.

iOS nested horizontal ownership MUST include enabled nonpaging horizontal-only
ScrollViews, with content wider than bounds and no vertical content overflow.
Both pan holding and failure dependencies MUST use the same eligibility. A
failure dependency on the Pager guard MUST apply only to the horizontal pan,
both on the root Pager ScrollView and on eligible nested horizontal ScrollViews;
independent non-pan recognizers, including stationary native long presses, MUST
remain able to deliver their target actions before finger-up while Pager intent
is pending. A
second touch in the pending Pager guard fails recognition; an already active
Pager guard cancels and restores each held pan's original minimum touch count.

In iOS smooth-header mode, a confirmed horizontal guard displacement of at
least 32 points, exceeding vertical displacement, MUST cancel the active React
press on its one eligible content Surface before finger-up even when the pager
pan has not begun. The content observer stays non-recognizing and resets only
that Surface's already Began/Changed touch handler. Shared-header native controls,
stationary taps, pending small-horizontal-to-vertical gestures, and multi-touch
sequences retain their existing ownership. Cancellation is emitted at most once
for the tracked touch; end, cancellation, and reuse clear that touch's state.
The attached UIKit regression intentionally constrains the real pager pan to two
required touches to prove the no-pan path; it is distinct from natural Home OS
input, coalesced-event delivery, and physical-device acceptance.

## Native segmented tab bar

Status: implemented locally. Focused production-class iOS XCTest and Android
instrumentation checks pass; consuming App interaction acceptance is separate.
`nativeTabBar.style.variant` retains `"underline"` (the default) and
`"segmented"` on iOS and Android; the text variant is specified below. The optional
`nativeTabBar.style.contentPaddingVertical` is a nonnegative logical inset,
defaulting to zero. Omitting both fields preserves the existing content-width,
horizontally scrollable underline bar. Web ignores legacy `nativeTabBar` configurations and retains
its caller-rendered sticky header.

In segmented mode, the existing `height` is the entire tab slot. The track
fills the space inside `contentPaddingHorizontal` and
`contentPaddingVertical`, uses `backgroundColor`, and has a fully rounded
outline. Its visible items divide the track into equal-width segments in their
current order, including after item insertion, removal, relabeling, or resize.
The thumb uses `indicatorColor`, is inset two logical points from its segment,
and is fully rounded. Segment titles use the existing font and active/inactive
text colors, remain single-line with truncation, and retain their existing
accessibility labels, test IDs, and native press event keys. The segmented bar
does not scroll horizontally; `itemSpacing`, `indicatorHeight`, and
`indicatorBottom` apply only to underline mode. The pager's native fractional
page progress moves the thumb continuously between equal-width segments and
interpolates text emphasis without per-frame JavaScript updates. It settles at
the actual selected page after a completed or cancelled gesture. RTL reverses
physical segment order without changing logical page keys or indices.

Switching variants or removing the native tab bar clears the previous visual
state. The existing native press command, page callbacks, retention, vertical
header geometry, and Web behavior remain unchanged. Acceptance requires
focused native geometry/progress/press checks on iOS and Android, including
two or three segments, dynamic labels/items, RTL, narrow widths, and variant
switching. Type forwarding alone does not prove rendered behavior.

## Native tab-press animation default

Behavior change: previously an omitted `nativeTabPressAnimationEnabled` animated
every native tab press. Callers that relied on that default MUST pass `true`.

On iOS and Android, an omitted `nativeTabPressAnimationEnabled` MUST animate a
press to an adjacent page and jump directly to a non-adjacent page. Adjacency is
the absolute difference between the target index and the current page. While a
tab command that native has already received is in flight, its target is the
current page; otherwise it is the selected index. A request superseded before it
reached native is ignored. Explicit `true` continues to animate all
tab presses, and explicit `false` continues to jump for all tab presses.
Page retention, selection callbacks, swipe gestures, imperative `setPage` /
`setPageWithoutAnimation` commands and Web behavior retain their contracts.
Callers rendering their own JS tab bar choose the matching imperative command.

Status: implemented; focused native-wrapper tests cover both directions,
explicit overrides and in-flight/superseded command targets. Home applies this policy to its JS tab bar, with iOS and
Android simulator recordings verifying distant jumps and adjacent transitions.

## Native tab trailing control reservation

Status: implemented locally, unreleased. The focused Android host test passed
(1/1); iOS hit tests had 8 passes and 1 existing skip. iOS companion-app UI
acceptance remains unverified.
`nativeTabBar.style.trailingReservedWidth` is an optional logical trailing
reservation for a sibling React control in the full-width sticky header. It
defaults to zero. JavaScript normalizes non-finite or negative input to zero;
native also clamps the reservation to the actual tab viewport width. On Android
and iOS, only the native tab viewport shrinks from `W` to `W - R`: its frame
begins at zero in LTR and at `R` in RTL. The sticky React header, its height,
and page content keep their original full-width geometry. Touches in the
reserved region reach the sibling control, while native tab hit testing and
last-tab visibility use the reduced viewport. Changing the reservation updates
that viewport; removing it or recycling the pager restores the default zero.
Web does not render the native tab and ignores this style field. For a positive
reservation, the box-none sticky React control draws above the native tab so
its inward fade and toolbar hit area remain visible; zero preserves the old
native-tab foreground order. Acceptance requires focused native layout and hit
testing for zero, nonzero, reset, and RTL reservations; type forwarding alone
is insufficient.

## Native secondary header reservation and Android RTL

Status: implemented locally, unreleased. The native secondary header can share the sticky slot
with a trailing React control. The caller owns the control, its permissions,
accessibility and padding. The pager owns native item layout and scrolling.

On iOS and Android, `nativeSubHeader.style.trailingReservedWidth` reserves
logical points or dp at the trailing edge of the secondary header, including
its optional columns. Missing, negative and non-finite values mean zero.
The reservation is clamped to the current width. The remaining viewport
starts at zero in LTR and after the reservation in RTL. The primary tab
reservation, full-width sticky React view, heights and page offsets are
independent. The native secondary header must leave the reserved strip clear
for the sibling control, including hit testing when pinned or reparented.
Removing the configuration or recycling the view clears the reservation.
Web keeps the caller-rendered sticky content and ignores this native option.

Column labels use disjoint, nonnegative frames inside the remaining viewport
in either direction. Preserve the normal midpoint and trailing column width
when they fit. Otherwise fit the trailing column between the insets, then
limit the middle and leading labels to the space before the gap. Labels
truncate within their frames and can shrink to zero. The leading heading
aligns to the logical start of its frame and the other two to the logical
end. The header direction determines these edges for both Latin and RTL text.

On iOS a width change during secondary dragging or deceleration defers
selection centering until scrolling ends. End-of-drag without deceleration
and end-of-deceleration both complete a pending request. A manual scroll
without a pending request keeps its offset across unrelated layouts.

The width travels in the existing configuration JSON. Native
`onCollapsibleStateChanged` snapshots include
`supportsNativeSubHeaderReservation: true` when the installed view supports
this geometry and RTL behavior. Callers that need a sibling control must
keep their fallback until a native snapshot confirms support. Older binaries
ignore the JSON field and omit the flag. No new events, listeners, timers or
persistent state are required.

Scrollable Android tab bars and secondary headers lay out items from the
logical start. Buttons, indicator progress and the scroll target use the
same physical frames. Logical keys, press indices, pager direction and the
segmented layout stay unchanged. Selection remains reachable after viewport
or direction changes. Manual horizontal scrolling must not change pages or
reset on unrelated layout passes.

Acceptance covers zero, invalid, oversized and changing reservations, both
directions, long labels, separate last-item and sibling presses, a collapsed
header and an unchanged primary slot. Android additionally checks the
indicator and selection before and after paging and direction changes.

The focused iOS hit test and Android instrumentation tests exercise the native
views with a 320-point or 320-dp viewport. To build the Android tests from
`example/react-native/android`, pass
`-I ../../../native-views/react-native-pager-view/tests/android/pager-test.init.gradle`
to `./gradlew :onekeyfe_react-native-pager-view:assembleDebugAndroidTest`.
The init script opts the test target into the platform instrumentation runner.

## Native tab item minimum width and label offset

Status: implemented locally, unreleased. Focused iOS XCTest, Android
instrumentation and JS forwarding tests were added; the JS test passes
locally, and the native tests run in CI.

`nativeTabBar.style.itemMinWidth` is an optional logical width below which a
tab item does not shrink. A label narrower than it stays centered in the item.
It defaults to 44, the former fixed touch-target minimum, on iOS, Android and
Web. Missing, nonfinite or negative values use the default; zero sizes each
item to its label plus `itemPaddingHorizontal`, so labels keep exactly
`itemSpacing` between them. The underline indicator keeps the label width.
Segmented items still divide the track equally and ignore this field.

`nativeTabBar.style.labelOffsetY` is an optional logical offset that moves
each label from the vertical center of its item; positive is down. Missing or
nonfinite values mean zero. Only the label moves: the item frame, hit area,
indicator, bar height and sticky geometry keep their values. iOS applies it as
symmetric title edge insets, Android and Web as asymmetric vertical padding of
twice the offset on one side. Callers use it to place a label that sat
off-center in a former JavaScript tab bar, for example a label with 2 points
above it and 8 below in a 28 point bar uses `-4`.

Both fields travel in the native tab bar configuration JSON and update an
existing bar in place. Acceptance requires the focused native geometry checks
on iOS and Android for the default, zero and invalid minimum and for a
negative offset.

## Android refresh foreground coordination

Status: implemented; Android Home simulator placement verified on 2026-09-28.
The previous below-tab placement is not accepted: the Home header can place the
indicator in the middle of asset rows. In smooth-header mode the outermost
coordinator MUST draw the active primary scroller's native refresh indicator
above the shared headers at the coordinator's top. SwipeRefreshLayout retains
trigger, animation, native visibility and refresh-state ownership. The indicator
MUST NOT be reparented, and the coordinator MUST NOT reset progress offsets.

NativeScroller and NativeList use the same foreground drawing boundary. A native
View tag, `onekey_native_scroll_coordinator_refresh_inset`, reports only the
refresh controller's actual coordinator-applied inset. An absent tag means zero.
The outer drawer subtracts that inset once, preserving caller geometry and the
native indicator matrix. This is native drawing metadata, with no JS API or row
semantics. Nested owners MUST NOT draw duplicate indicators.

The coordinator suppresses only the indicator's original drawing and restores
its prior alpha when ownership ends, the target changes, or the pager detaches.
An inactive page MUST NOT appear in the foreground. The foreground must clear
when the indicator disappears. Native animation transformations MUST NOT be
advanced a second time during drawing. Focused policy checks and device evidence
must cover alpha restoration, nested ownership, page changes and dismissal.
All five Home tabs require top-positioned feedback and stable header position
through pull, release and refresh completion. Source/compile success is not
runtime acceptance. Existing iOS/Web behavior is unchanged.

The five Home tabs were recorded from both header and content origins: the
foreground arc appears at the coordinator top and dismisses normally. The fast
release reversal that previously changed header offset from 0 to 767 px now
consumes the pending pull fling and keeps the header expanded. These recordings
verify visual feedback, not downstream network completion or new callback counts.
Production-helper tests cover alpha restoration and combined native insets;
real nested-owner replacement, dynamic caller geometry and detach remain separate
acceptance work. Direct foreground View drawing preserves the native circle and
arc but does not reproduce the original RenderNode elevation shadow.

## Android refresh release settlement

Status: implemented; the captured release reversal passes a device A/B check.
A downward touch gesture that leaves unconsumed travel for the active
SwipeRefreshLayout is a pending native refresh pull. While that same gesture's
indicator is visible, the shared header is expanded, and primary content remains
at the top, the coordinator MUST consume nested pre-fling on release. A small
upward reversal before lifting must settle the pull instead of starting a
content fling and abruptly collapsing the header. SwipeRefreshLayout still owns
whether the release triggers or cancels refresh.

The same settlement rule applies while delivering a forwarded UP, even
when smooth mode has since been disabled for new gestures.

The pending target is weak, scoped to the current touch nested-scroll gesture,
and cleared at its stop or replacement. An old indicator's exit animation alone
is not a pending pull. Ordinary upward swipes, content scrolled away from the
top, inactive pages and non-smooth mode retain existing fling behavior. A pull
whose indicator is already hidden no longer qualifies. AndroidX can leave the
indicator visible when reverse travel exactly exhausts the pull; that same
gesture may still be settled instead of flung. Required regression cases include immediate reversal release,
a stationary release, below-threshold cancellation, ordinary upward fling and
header expansion before refresh. No JS timeout or data-refresh suppression is
introduced.

## Android downward scroll ownership

Status: implemented; Android Home History runtime verified on 2026-09-28.
Downward scrolling MUST move the active content back to its top before expanding
the shared header. A refresh wrapper forwarding nested scrolling MUST report its
child's ability to scroll upward; the wrapper's own scroll range is not evidence
that the content is at the top. SwipeRefreshLayout's public canChildScrollUp()
contract, including caller overrides, supplies this check. Other nested-scroll
targets retain their own canScrollVertically(-1) check.

The correction changes only the downward pre-scroll eligibility check. Existing
delta consumption, content-observer alignment, refresh ownership and release
settlement remain unchanged. Runtime comparison captured premature expansion
with content offset 1960 px before the fix. Afterward the header stayed collapsed
while content returned to zero, and expanded only at the top, without an observer
forced collapse. Debugger state traces prove ownership, not frame timing;
recordings with the debugger detached cover History rapid direction reversal
and top refresh.
Spot's scroll-then-refresh release-reversal sequence still jumps in both the
baseline and corrected builds; that existing NativeScroller case remains open.

## Superseded Android indicator placement

The alpha.257 approach translated the RN indicator below the shared tabs.
Its ten Home checks established visibility and event dispatch only. Subsequent
2026-09-28 feedback showed the indicator over asset rows; those checks do not
establish correct placement. The foreground coordination contract above replaces
that translation policy. NativeList keeps its controller offset internally and
publishes only its actual native inset for foreground drawing.

## iOS refresh indicator placement

Status: implemented; iOS Home pull-gesture visibility verified on 2026-09-27.
Spot, Perps and DeFi (RN NativeScroller), plus NFT and History (NativeList),
each pass header-origin and content-origin pulls: ten recordings show a visible
indicator above the shared header, one refresh event and normal disappearance.
This verifies UI feedback and event dispatch, not downstream request completion.
The Pager UIKit suite passes 14 tests, including six refresh-control cases
(native-tests run 36318243869). Rapid nested gestures and iPad geometry remain
separate acceptance work.
In smooth-header mode, the pager shifts the refresh control's sublayers upward
by its header-plus-sticky height. It does not change the refresh control frame,
bounds, scroll offset, refresh state or JavaScript callback. RN's caller-owned
`progressViewOffset` remains untouched, including dynamic updates whose bounds
origin could otherwise collide with a coordinator-applied value.

One internal state per UIRefreshControl combines weak pager-owner contributions.
It preserves the original sublayer transform and clipping setting. Repeated
attachment and header resizing replace an owner's contribution. Layer clipping
is disabled while coordinating so it cannot hide the translated indicator.
A control replacement, scroll-view release, pager recycling or destruction
removes only that owner's contribution and restores the baseline when none remain.
Controls installed after the scroller is attached are also coordinated. Native
UICollectionView controls and RN ScrollView controls use this same UIKit boundary.

Native layer observations reapply the contribution after an external sublayer
transform change, without observing or interpreting UIKit/RN bounds writes.
There is no per-frame JavaScript work. Acceptance must cover real UIKit pulling
and refresh completion, caller offset changes, late installation/replacement,
retained-page switching, clipping and nested-owner cleanup. Programmatic UIKit
unit tests do not substitute for real pull-gesture visibility acceptance.

When a smooth shared header is attached to the active iOS scroll view, UIKit's
temporary refresh top inset MUST keep the header and content aligned. Both are
children of that scroll view and move together with its content offset; the
pager MUST NOT apply a separate refresh translation to the header. The scroll
view's inset and offset, the refresh indicator, and refresh callback ownership
remain unchanged. Removing the refresh inset or control preserves this alignment
even without a scroll-offset event. Caller inset changes update the pager
baseline. The sticky tab row MUST pin against the baseline top inset; the
refresh control's temporary inset MUST NOT move it below the content, including
rapid direction reversals while the spinner is active. Detaching the header
restores its normal transform. This applies to RN NativeScroller and NativeList
pages; non-smooth and detached headers keep
their existing positioning. The 2026-09-30 Home Spot simulator checkpoint covers
shared header/content alignment and inset removal. A separate source-identical
local package build verified the sticky row during active-refresh vertical
reversals; published-package, other Home pages and physical-device acceptance
remain open.

## iOS shared-header hit testing

Smooth-header hit forwarding is restricted to the pager's own interactive
viewport. A collapsed header clipped above that viewport MUST NOT intercept
touches intended for a sibling toolbar. Hidden, disabled and effectively
transparent pagers do not forward touches. Fabric `pointerEvents="none"` and
`"box-only"` retain their superclass behavior; `"auto"` and `"box-none"` may
forward to visible shared-header children inside the pager.

The shared header's internal hit testing still supports sticky children that
have moved outside the header host's original bounds while remaining inside the
pager. Focused UIKit tests cover sibling-toolbar hit delivery, pinned-child
delivery, pointer-event modes and interaction flags. Device acceptance includes
toolbar taps with expanded and collapsed headers on retained pages.

## iOS cached-offset restoration after content shrink

When restoring a retained page's cached vertical offset, the pager limits only
the upper bound to the current content height, viewport and applied insets. A
cache captured before rows were removed MUST NOT restore an offset below the new
content bottom, including when removal occurs during a page transition. Valid
deep offsets and pull-overscroll behavior are preserved; smooth-header selection
follows the shared-header and per-page body-memory contract above.
This check runs only on explicit restoration, not on scroll frames; UIKit pull
overscroll and refresh settlement retain their existing ownership. An unmeasured
zero-height viewport defers this upper-bound limit to a later restoration.

The focused policy test covers shrink after the list has already corrected its
offset, valid deep offsets, negative pull offsets and an unmeasured viewport.
Runtime acceptance requires clearing a retained page during a page transition,
then returning without an extra drag to expose its header/empty/footer slots.


## Ancestor consumed-scroll contributions

Status: source implementation; real nested-pager runtime verification pending.
Android collapsible pagers consume header travel before the primary RecyclerView
receives content-scroll deltas. A leaf threshold observer needs both distances.
The coordinator publishes a non-negative physical-pixel contribution under its
own weak owner identity on the active primary RecyclerView. Nested coordinators
contribute independently; summing their values gives ancestor-consumed travel.

The native View tag named `onekey_native_scroll_coordinator_consumed_offsets`
stores a WeakHashMap with owner-view keys and integer pixel values. The optional
`onekey_native_scroll_coordinator_offset_listener` tag holds a Runnable owned by
the leaf. The publisher updates only its own entry and invokes the listener only
when that entry changes. An absent map/listener means zero/no observer.
This protocol depends only on Android View/resources and Java collections; the
pager MUST NOT depend on NativeList or infer Home/business semantics.

On switching the primary child, restoring insets, or detaching, the coordinator
removes only its own contribution. It MUST NOT retain an old RecyclerView or
another coordinator. Zero contributions may remain while the owner is attached;
weak keys prevent abandoned owners from becoming resource roots. The leaf owns
listener registration and cleanup. All operations occur on the UI thread; there
are no JavaScript scroll-frame callbacks in this protocol.

A new child receives current header travel before threshold evaluation. Native
list offsets remain local to the leaf, while consumers of this protocol add all
ancestor contributions exactly once. Programmatic scrolling/header restoration
must publish the resulting header offset through the same path.
Every NativeScroller viewport the coordinator owns, including adjacent pages it
translates, receives each header offset change, not only the observed page.
Content-offset observers are removed from the observer instance they were
registered on, and a removed page's scroller stops writing offsets immediately.

## Acceptance

The focused JVM helper test covers independent ancestor contributions and removal.
Required Android runtime cases are one/nested collapsible pagers, header-only
scrolling, reversal to expanded top, switching pages, native child replacement,
and detach/remount without stale offsets. iOS uses its existing normalized
UIScrollView offset and requires no equivalent tag protocol. Source/helper
checks do not establish the Android runtime acceptance above.


## Android Fabric NativeScroller content insets

A ReactScrollView's content root is laid out by Fabric. Native `setPadding(top)`
alone MUST NOT be used to reserve a collapsible header: ReactScrollView does not
perform the platform ScrollView child layout, so that leaves rows under the
header. For the supported RN 0.86 runtime, the coordinator uses
`setScrollAwayPaddingEnabledUnstable` to offset the content root and synchronize
Fabric content-origin/culling state. The equivalent inset is added to the native
scroll range at the bottom; it is not added a second time at the top. Ordinary
Android ScrollView and RecyclerView retain their existing inset paths.

Each coordinator replaces only its previous header-plus-sticky contribution.
Measured-height changes do not accumulate insets; detach restores the remaining
ScrollAway state and caller padding, including another native owner's inset.
Content-root replacement reapplies the native offset. No Home layout values,
new React props, or per-frame JS updates are introduced; iOS/Web are unchanged.

The focused JVM policy regression covers an existing inset, repeated application,
measured-header resize, nested-owner detach, and Fabric state reset. The API call
is compile-checked against the installed React Android 0.86.2 artifact. Runtime
acceptance requires first content below the expanded sticky tabs, collapse and
expand without overlap, retained-page switching, header height changes, and
reaching the actual final content without an extra header-sized blank footer.

RN's ScrollAway setter (including native state replay when Fabric culling flags
are enabled) resets physical padding to `(0, 0, 0, scrollAwayTop + scrollAwayBottom)`.
While owning an inset, the coordinator recognizes that exact native reset and
retains saved caller padding; other physical-padding updates remain observable.
The focused policy regression includes nonzero caller left/right/bottom padding,
nonzero prior native insets, explicit caller padding changes/clear, and initial
discovery before ownership. Current Home zero-padding behavior is unchanged by
this ownership guard.

## Weak padding-record cleanup

Status: Implemented. Android detach/reattach acceptance passed on the
pre-migration host described below. Remove-all and owned NativeScroller cleanup
have source and focused regression coverage; current-host device acceptance is
pending.

### Scope and ownership

This specification covers restoring child scroll insets when a collapsible pager
detaches or removes all React children. Other pager behavior remains documented
in the package README. Navigation animations belong to the consuming app.

The native host owns its temporary inset changes and original-padding records.
Android lifecycle callbacks and restoration run on the UI thread. Garbage
collection can clear weak child references independently of that thread.

### API, lifecycle, and identity

No public props, events, defaults, or serialization formats change. Detaching
and removing all children must restore the original insets of every still-live
tracked RecyclerView, native ScrollView, and owned NativeScroller viewport.
Restoration may remove entries from the tracking maps. Reattaching must remain supported.

Padding records are keyed by native child identity using weak references. The
host must not retain removed scroll children solely for later cleanup. A cleanup
snapshot temporarily holds surviving children strongly until restoration ends.

### Platforms and failure handling

Android uses WeakHashMap padding records. Its snapshot must tolerate keys being
collected between reading the collection size and enumerating it, including
single-entry and multiple-entry maps. Collected children require no restoration;
they must not cause NoSuchElementException. Live children must not be skipped
because restoration changes the map.

iOS uses weak-key NSMapTable records and keyEnumerator.allObjects snapshots in
restoreDetachedScrollInsets. Its implementation is unchanged. Web has no Android
native-padding records and is unaffected.

### Resource budget

Cleanup performs one snapshot and one restoration per surviving tracked child
on the UI thread. Temporary storage is proportional to the existing padding
records; no new persistent cache, retry, background task, or bridge traffic is
introduced. This change makes no frame-rate claim.

### Conformance and acceptance

- Source: android/src/main/java/com/reactnativepagerview/CollapsiblePagerHost.kt,
  removeAllReactChildren and onDetachedFromWindow.
- Focused JVM regression: tests/kotlin/WeakPaddingSnapshotTest.kt compiles
  the production snapshot helper used by both cleanup paths. It covers shrinking
  weak-key collections and restoration that removes snapshot entries.
- The earlier standalone collection reproduction passed on Android 36 ART
  using Kotlin 2.1.20. Device acceptance of the current host remains open.
- Android acceptance: build the native host, repeatedly navigate from a populated
  Market pager into stock/token details and back, and exercise modal dismissal.
  Check native fatal logs and pager scroll/header state after returning.
- Runtime evidence on 2026-10-08 against the pre-migration host (1e1809509):
  four NVDA detail visits and gesture returns,
  BTC detail, quick settings Sheet and chart settings modal dismissal, Market
  Perps tab entry/return, and header collapse/expand passed. The app retained its
  PID and produced no app-native fatal crash during this run.
- Source and JVM checks do not establish native device acceptance or iOS visual
  parity. Update runtime status only after the actual app has been exercised.

The newly merged NativeScroller viewport tracking uses the same weak-key
snapshot rule. Its cleanup has source and focused regression coverage; the
pre-migration runtime checks above do not establish its device acceptance.

## iOS lazy-page first-frame preparation

Status: implemented and runtime verified in the consuming app's local native
build on iOS 26.5 (2026-10-10). This package change preserves the same functional
source; app-specific diagnostic logs remain in that local build.

In smooth-header mode, a newly mounted, owned NativeScroller or live NativeList
on the current page, either adjacent page, or a programmatic destination MUST
receive its pager insets and restored offset in Fabric's did-mount callback,
before the next frame. This also applies during a horizontal drag or animation.
Preparation MUST NOT change the selected page, move the shared header out of its
transition owner, attach an offscreen page's observer, or repeatedly restore an
already managed scroll view.

A scroll view removed in a Fabric transaction MUST be excluded from discovery
until that transaction finishes. The exclusion uses weak native identities,
is cleared after did-mount and on recycle, and allows a moved view to be found
again in its next owner. A NativeList collection is usable only while its nearest
Fabric component owns it through contentView, has a registered tag, and retains
that content view as collection delegate. A disposed or unregistered NativeList
MUST NOT become a generic collection fallback.

Verified NativeList collections bypass the existing 0.5-second generic collection
fallback debounce, including replacement-state restoration. Other collection
fallbacks keep that safety delay. Caller insets and retained logical offsets
remain governed by the existing restoration policy.

A verified, mounted NativeList with usable vertical bounds is a scroll-owner
boundary. Its React container slots may contain independent Fabric scroll views,
NativeScroller views or nested pagers; those descendants MUST NOT replace that
NativeList as the enclosing page's owner or receive its shared header. Candidate
priority between sibling page owners remains unchanged, including an explicit
NativeScroller sibling. Pages without an enclosing NativeList retain nested-pager
active-owner delegation. This boundary does not change scroll offsets, insets,
shared-header collapse or per-page body memory.

Status: implemented and verified by production-native UIKit regressions on
iOS 27.1 for footer insertion, explicit-sibling priority and nested-pager
delegation. Full App and physical-device visual acceptance are reported separately.

A NativeOverlay host is a discovery boundary on iOS as well. Overlay content
(popover, sheet, dialog) stays mounted inside its host view until the overlay
window presents it, and the host can sit anywhere in a page's subtree, including
beside the page's NativeList. Scroll views inside a host belong to the overlay:
they MUST NOT be resolved as the page's vertical scroll owner or receive its
insets, logical offsets or shared header. Without this boundary a staged sheet's
Fabric scroll view outranks a NativeList sibling, takes the collapsed-header
offset, and the sheet opens scrolled past its content. The host is recognised by
its component class; discovery is unchanged when the overlay package is absent,
and a scroll view outside a host keeps its existing priority. Android owner
discovery is not changed by this boundary.

Status: implemented on iOS. Verified in the OneKey app on an iPhone SE (3rd
generation) simulator, iOS 26.5: with the Home header collapsed, a popover opened
from the History list showed an empty body before this boundary and its content
from the first frame after it. A UIKit regression covers the boundary; Android
was not inspected beyond the absence of the symptom.

When the active scroll owner is removed before its replacement becomes usable,
the pager MUST retain bounded recovery (at most 12 retries per recovery round,
spaced 100 ms apart). Clearing the completed mount's reattachment flag MUST NOT
cancel that recovery. A replacement that becomes usable during that round,
without another Fabric insertion, MUST receive the observer, shared headers,
insets and retained collapse state. Page selection changes and recycling
invalidate stale retry callbacks. Repeated mount attempts MUST NOT reset the
retry budget. Once all 12 retries have been scheduled, an Insert whose parent is
in the current page subtree MUST reopen recovery if that page retains a released
scroll owner, including when the final retry callback is still pending. Reopening
invalidates the old callback before clearing its scheduled state. The Insert
MUST be recorded during a horizontal drag or transition, while observer and shared
header attachment remain deferred until selection settles. Cancelling the drag
on the same page MUST retain the reopened recovery round. Empty transactions,
removals and inserts outside the current page MUST NOT reopen the budget. Owned
`NativeScroller` and `NativeList` hosts additionally emit push readiness
notifications when their vertical scroll views attach and obtain positive bounds
and resolve as the page's eligible vertical scroll owner so initial first-layout
attachment (while a coalesced slot/layout reconcile is still pending on the main
queue or a verified vertical `NativeList` becomes ready before the current page
has an observed owner) and late
replacements recover immediately even without another Fabric insertion or after
the retry budget expires; static pages with neither an unready scroll host nor a
released scroll owner do not schedule retry timers.

Status of transition-time and pending-final-retry recovery: implemented and
UIKit regression verified on iOS 26.5 (2026-10-27). Both new regressions fail
before the fix and pass afterward. Cancellation settles on the source page
before the replacement becomes usable; the pending-final-retry case makes the
replacement usable after the old timer's deadline. Observer and shared header
ownership stay detached during the drag, then recover with the retained collapse.
The full Pager suite executes 85 tests, with one iOS-27-only skip and no failures.

Status of exhausted-budget recovery: implemented and UIKit regression verified
on iOS 26.5 (2026-10-27). The regression exhausts the initial round, checks that
empty transactions, removals and offscreen inserts do not reopen it, then inserts
a current-page replacement whose scroller appears after did-mount. It fails
before the fix and passes afterward, including preservation of an active round
and restoration of the observer, shared headers and retained collapse. The full
Pager suite executes 83 tests, with one iOS-27-only skip and no failures.

Status of replacement recovery: implemented and runtime verified on iOS 26.5
(2026-10-23). The late-replacement UIKit regression fails before the fix and
passes afterward; the full Pager suite executes 82 tests, with one iOS-27-only
skip and no failures. In the consuming app based on x at b0789571d8 with SDK
6.7.0-9 and this local native change, two empty Favorites-to-Wallet-add-to-Market
cycles and a Trending/Favorites round trip keep the first row aligned with the
sticky header. The previously observed 212-point gap is absent.

This is a UI-thread, main-runtime native coordination change with no new props,
events, background-runtime work, persistence or retained strong view cache.
Android already prepares discovered scroll children before draw and is unchanged;
Web is unchanged. Consumers own the decision to lazily mount or prepare a target
page; this package does not import scene code or start business requests.

The Home consumer uses the same lazy-mount trigger on iOS and Android: after
entering the horizontal dragging state, the first received page-scroll progress
with nonzero displacement relative to the starting page MUST trigger early
mounting of the adjacent target page in that direction. There is no fixed
distance or percentage threshold. Measured trigger percentages, such as 0.65%,
are event samples rather than configured thresholds. Early mounting MUST NOT
change the selected page; selection follows the existing native selection event.

Conformance: RNCCollapsiblePagerViewComponentView.mm and the focused ownership /
first-frame XCTest cases. Consumer acceptance confirmed a cold Spot-to-Perps
swipe: the native skeleton received inset 340 and offset -340 at t=1791603349124
while transition=1, 427 ms before native drag settlement. Its window y=514 was
below the header bottom y=502. These values are measured evidence, not package
constants. Native view geometry is confirmed. Later finite consumer round3 simulator
cases additionally verified recorded refresh, header, restoration and gesture
paths; they do not establish every possible sequence or runtime acceptance of a
newly installed module release. Physical-device feel and semantic accessibility
activation remain unverified.


### Native Header stability snapshot

`onCollapsibleStateChanged` retains its existing diagnostic fields and reasons and adds native-only `pageKey: string` and `headerSettledAtTop: boolean`. The key is the actual mounted React child key, not an application tab identifier. Unattached, unknown, replaced or transitioning owners MUST report false. A mounted current owner emits an initial identity snapshot without requiring a first user scroll.

The Header is settled only when C is at its expanded top, the current attached view/key/index/generation still matches, and there is no actual drag, deceleration, scrolling command or horizontal transition. Offset/inset/content/header geometry MUST remain stable for 150ms before true is emitted. Motion or geometry changes revoke true promptly. Deferred reading memory alone MUST NOT be treated as active motion. Pull-to-refresh may settle at a normalized negative offset after drag, bounce and inset geometry stop; network refreshing alone is not a motion gate. Checks stop for collapsed, detached and recycled owners; delayed callbacks revalidate their captured identity. State changes are deduplicated; identity changes still publish an unknown/false snapshot.

The native Home Spotlight adapter consumes this snapshot in the main UI runtime and keeps unknown states paused. It MUST use the mounted page-key mapping and reject old page/source callbacks. Native snapshots already include the 150ms stabilization delay: consumers MUST NOT add another such delay. Legacy Tabs keep their existing normalized-offset and debounce behavior. Anchor measurement, guide qualification and the existing display delay remain independent gates.

### Android page mutation during horizontal transitions

Removing a page or clearing the page collection MUST cancel the active horizontal transition and its temporary display snapshots before notifying the adapter. Cancellation MUST NOT rewrite the shared Header collapse or surviving pages' saved body reading memory. The previous observed owner MUST be detached without committing an offset under a shifted page key.

An empty adapter MUST reject transition starts and transition completion without coercing an index into an empty range. The selected index uses zero as an empty-state sentinel; nonempty mutations clamp it to the remaining valid range. Readding pages MUST allow a fresh selection and MUST NOT resume a removed transition source. Conformance requires actual Android active-transition → zero-pages → readd/selection regression and remaining-page mutation checks; structural checks and compilation alone do not establish runtime behavior.


## Web parent-scroll owner identity

In the default Web overlay mode, Header and sticky overlays use the named scroll timeline only when the
browser supports every CSS property needed for that linkage. Otherwise, the
active scroll owner's offset drives the same clamped Header collapse in JS:
`C = min(max(scrollTop, 0), max(headerHeight, 0))`. The fallback keeps the
existing page owner, insets, body offset memory, and sticky anchor. It updates
when scrolling, selecting or restoring a page, replacing an owner, or changing
Header height, and releases its listener when that owner detaches. An inactive
page cannot move the visible Header. This is a Web-only compatibility path; no
native behavior or public prop changes.
When an overlay forwards a vertical wheel or touch scroll to the active owner,
the owner receives the same internal user-input notification used by route
restoration to cancel an obsolete pending offset.

On Web, an explicitly marked NativeScroller is selected before an implicit NativeList viewport. There is one vertical owner per page; callers using parent-owned NativeList pass that same scroll element as webScrollHost.

The existing NativeScroller pagerScrollKey identifies a Web page scroll owner. Changing the key invalidates that page body offset without remounting its React business content. The active owner also resets the shared header collapse and cancels queued old restore/top commands. Inactive owners invalidate their saved body offset without imperative scrolling; selection checks the current identity before restoring. A→B→A identity changes never revive a prior owner offset. Stable keys preserve ordinary page C+B restoration. Current-page top commands continue to affect only the selected page.

Identity notifications and DOM owner listeners are internal implementation details, removed when the pager root or owner is replaced/unmounted. No native behavior or public configuration is added.

### Web overlay input and keyed-page updates

- In overlay mode, overflow outside the sticky slot may remain visible without adding its portal height to page insets twice.
- Vertical wheel or touch input over those overlays transfers only to the active page scroll owner when no nested scrollable consumes it. Horizontal controls, editable inputs, and ordinary button/tap behavior retain their own events. Input originating inside the page owner follows native scrolling once.
- Reordering or removing keyed pages must save the previously configured key and owner, rather than resolving the old selected index against new children. Caller index synchronization preserves keyed body offsets and shared header collapse.
- For an explicit NativeScroller, Pager chrome insets apply to the existing ScrollView content element, not its viewport. Insets taller than the available window cannot enlarge the scroll viewport. Existing owner/content padding is preserved and restored separately from Pager insets; direct NativeList/page-host fallback retains its prior layout path.
- The Pager root clips without becoming a programmatically scrollable overflow box. Browser focus and descendant scrollIntoView cannot add a second horizontal page offset outside the selected-page transform.

### Web sticky header in the scroll owner

`stickyHeaderInScroll` is an optional Web-only boolean, read at mount and
defaulting to false. It applies to the self-scrolling pager. An explicitly
supplied `externalScrollHost`, including null, takes precedence.

The pager renders one shared Header and sticky slot into a stable DOM host.
The host follows the active vertical scroll owner on selection without
remounting its React children. Scroll containers inside the shared chrome are
excluded from page-owner discovery. A focused control inside the shared chrome
retains focus without scrolling the destination, including when the browser
cannot move the host atomically. Before an owner is available the host is
placed at the pager root. After unmount it is detached, and lifecycle
reconnection attaches it again. The existing insets reserve space once,
using inner-content padding with an explicit NativeScroller or the chrome
host's normal flow height when the owner has no separate inset target.

The host moves with the scroll owner until the Header has scrolled out. CSS
sticky positioning then holds the sticky slot at the owner's top boundary.
Vertical input over either slot goes to the enclosing scroll owner through
normal browser scrolling. On buttons and inputs of type `button`, `submit`,
`reset`, or `image`, Space remains available for activation and preserves
saved body offsets. Other uncanceled vertical scroll keys on those controls
take over the scroll position. Keys handled by text fields, other form input
controls, or editable content preserve saved body offsets. Ctrl+wheel zoom,
wheel events with no vertical delta, and already canceled key or wheel events
also preserve them.
A vertical touch drag over the chrome takes over the owner's restored offset
only when the owner can scroll in the drag's direction, even when horizontal
paging is disabled. A nested scroller that
can consume the drag retains its input. A stationary or outward drag at a
scroll boundary preserves suspended body memory. The same touch can take over
if it reverses into the scrollable range. Current-page top commands, shared
collapse, per-page body offsets, and route restoration retain their existing
semantics. The minimum scroll range allows a short page to collapse the
Header fully.

Programmatic page changes and horizontal swipe completion switch the body
immediately in sticky mode, keeping the shared chrome stationary at the
selection boundary. The overlay mode keeps its animated page transitions.

Conformance covers host identity and focus across page changes, nested
scroll containers, content registration and insets, input takeover and offset
restoration, transition timing, external owner precedence, and unmount cleanup.
Browser acceptance checks the interval between the sticky slot and the page
body during partial collapse, pinning at the collapse boundary, and subsequent
page-body scrolling while the slot is pinned.

### First paint of a Web collapsible pager

At mount measure the connected header and sticky content before paint. A
self-scrolling page must receive its current insets when its owner connects or
the measured heights change. On selection restore its saved offset in the
same commit and retry on the next frame under the existing cancellation and
identity checks. Keep resize observation, untransformed measurements, explicit
height precedence and external scroll ownership intact. Test before flushing
animation frames and after a selection. When a nested owner installs after
the layout commit, recheck the provisional owner on the next frame. In sticky
mode, measure the connected chrome again after its portal mounts. Native
scroll behavior is unchanged.

## Web page geometry and route restoration

Status: Implemented in Web source and focused tests; browser and native runtime acceptance remain separate.

`WebCollapsiblePagerView` is the existing Web `CollapsiblePagerView` class under an explicit root export. Its `isActive` prop defaults to true and represents route visibility, independently of the selected page. The Web-only `useWebCollapsiblePagerPage()` hook returns null outside a Web pager and otherwise exposes `isFocused`, `isRouteActive`, `owner`, `content`, optional `contentHeight`, `width`, `height`, content-relative `scrollTop`, `registerContent`, and read-only `pendingRouteScrollTop`. Native `CollapsiblePagerView`, its bridge, and its props are unchanged. The Web component rejects mounting without a DOM; importing the root or Web module alone must not access DOM globals.

Web callers may supply finite nonnegative `headerHeight` and `stickyHeaderHeight`. When omitted or invalid (negative, NaN, or infinite), the SDK measures the natural inner Header and sticky content with `ResizeObserver`; explicit valid values take precedence, including zero. An initial unmeasured zero is not ready for route restoration; a measured empty chrome element may legitimately have zero height. Measurement must not use the constrained slot height as its own input. Height changes update the owned insets before route restoration. Existing explicit-height callers retain their layout path.

Each page has one SDK-discovered vertical owner: explicit `NativeScroller`, then implicit NativeList viewport, then page host. Registration accepts a connected content element and optional finite nonnegative explicit height; invalid height metadata is ignored. It does not change DOM layout or make a pending target reachable. A later registration of the same element supersedes an earlier one, and stale cleanup cannot remove it. An explicit-height change schedules geometry measurement even if the element border box is unchanged. Metrics use owner client width; `pinnedBottom = ownerRect.top + max(0, headerHeight - owner.scrollTop) + stickyHeaderHeight`; `visibleTop = max(ownerRect.top, pinnedBottom, contentRect.top if present)`; visible height is `max(0, ownerRect.bottom - visibleTop)` and content-relative scroll top is `max(0, pinnedBottom - contentRect.top)`. Unregistered content falls back to the first owner child. Detached content and callbacks from old owners are ignored. One animation-frame measurement per page coalesces scroll, resize, registration, owner configuration, and active-page changes. Disposal releases observers, listeners, frames, and subscriptions.

On active-to-inactive transition, the Web pager freezes the selected logical React page key, `pagerScrollKey` identity, actual owner generation, and last valid raw DOM top. Inactive scroll/geometry changes cannot replace the snapshot. A second blur of the same pending identity preserves the original target. On focus, owner, content, chrome, or inset changes, the pager retries without a timer only when the route is active, that exact key/identity/owner remains selected and connected, the viewport has positive height, the pager has configured the expected insets, and real `scrollHeight - clientHeight` reaches the target. Short content keeps the target pending. Restoration clears pending before one instant scroll and synchronizes the existing shared Header C and per-page body B memory. An idempotent Web `restoreScrollPosition()` returns false while inactive or not ready and true when no target remains or it applies; normal callers need no polling.

Valid vertical wheel, scroll keys, scrollbar drag, overlay-forwarded input, accepted NativeList commands, and explicit page-top/sticky-top commands cancel pending route intent through the existing SDK takeover path. As in the prior Web app adapter, any owner `pointerdown` or `touchstart`, including a child target, cancels only route pending; this does not newly commit or clear SDK C+B memory. Geometry-only scroll/resize/scrollend cannot cancel intent. Valid same-offset commands cancel it; invalid or stale commands do not. A matching route target takes priority over automatic tab C+B restoration. Selection of a different key, owner identity reset (including A→B→A), genuine DOM owner replacement, or removal cancels pending; a same-key index reorder preserves it. A same-commit blur and Activity/Offscreen effect disconnect captures the current route target before releasing the owner; repeated disconnects preserve an existing pending target. A temporary React ref null or Activity/Offscreen effect disconnect followed by the identical connected owner preserves the logical route target and owner generation while releasing all observers, listeners, frames, and DOM configuration during disconnect. Restoration is unavailable while disconnected; reconnect remeasures automatic chrome before applying pending. A truly removed pager instance cannot transfer its pending target to a new instance. Older queued tab/top callbacks must validate generation before writing after route restoration or cancellation. The app owns navigation focus and business tab names; the SDK never infers them from escaped React child keys.

The same key and wheel exclusions used for sticky body offsets apply to
pending route restoration. Ignored inputs retain their normal control or
browser behavior.

Platform matrix: Web owns this DOM geometry, registration, route pending, and explicit Web export. iOS and Android keep native scrolling, restoration, and page coordination documented above, with no new prop, native bridge call, JS heap sharing, or process resource. The UI main runtime owns Web state; background runtimes do not deserialize it. Source/type tests establish only Web contract implementation, not browser rendering or native device behavior. Acceptance requires real Web/Desktop route blur, short content then growth, user takeover, dynamic chrome, key reset, and Home/Market scroll regressions.

## Native package entry isolation

The Native package entry exports the existing Native PagerView,
CollapsiblePagerView, NativeScroller, usePagerView and ScrollEdgeEffect APIs.
Native package resolution MUST NOT evaluate the Web pager or Web page-context
modules. The react-native field and conditional export resolve to a real Native
entry; the browser entry retains the Web runtime APIs. The generic declaration
entry preserves the existing shared Web value/type API for TypeScript callers.
This separates package initialization in the Native UI main runtime; it does not
add a bridge, share JS heaps with background, or change Native scroll commands.
Acceptance includes the actual Native dependency graph and unchanged startup
budgets, Web runtime/type exports, and package source/module/declaration entries.

## Text tabs, controlled selection and per-tab toolbar

Physical font-owner revision: Implemented from source-matched consumer candidates
and independently accepted for the scoped three-platform checks: iOS `e6dab83e`,
Android Header `c7fdbb4d` and Web `c75c725c`. Native compiled objects/classes,
archives/APKs and installed binaries are matched separately from runtime evidence.
iOS original-resolution bidirectional slow motion pairs body displacement with
normalized same-label glyph references across halfway, and actual adjacent and
nonadjacent clicks were reviewed. Supplemental same-contact out-and-back followed
by UP also passed on the same task device/source: one native path contains 244
events (1 DOWN, 242 MOVE, 1 UP). Selected-frame analysis of the 442-frame original
recording independently pairs body displacement with normalized glyphs across the outgoing and returning
halfway crossings, closing the out-and-back/UP evidence gap. An injected CANCEL
event remains untested. Image-derived progress has plus/minus two-physical-pixel
uncertainty; exact midpoint paint time is not claimed. Its authorized lower-level
runtime remains `normalDevSession=false` with the existing DeviceHub GUI limitation.

Android actual slow and reverse motion, clicks and same-contact out-and-back
input were reviewed with glyph/body evidence. The boundary estimate has a
plus/minus two-physical-pixel uncertainty; the cancel input settled on Perps, so
it is not evidence that cancellation returned to the source page. Web reviewed
actual release-time CSS motion, normalized glyph ownership and stable neighboring
tab geometry. Its existing touch path still moves the body after release. These
are scoped runtime passes, not full gesture, typography or accessibility coverage.
Two mounted DOM regressions exercise the physical-owner/semantic distinction and
inherited-family/mode cleanup; they do not replace browser/native pixel evidence.

Prior interaction revision evidence (retained for unchanged paths): Implemented
and synchronized from the source-matched consumer prototype. Targeted independent
runtime acceptance passed for Web (`f22adedb`),
iOS (`14ac191c`) and Android (Header `bafa2c02`, Host `f80156f7`). The consumer
records are `web-settled-review.json`, `ios-14ac-review.json` and
`android-bafa-review.json`; the unchanged Android Host/component/history evidence
is retained separately in `android-f801-review.json`.

Web exercised different/same SVG handoff, approximately 100 ms presence, pointer
cancellation/late UP, keyboard activation, resize/reattach and real Home menus.
iOS exercised fresh History-to-Spot settlement, route/owner return, different/same
SVG and no-entry Gallery controls, continuous actual-motion label colors, and a
50-to-100 History append with exact key/image prefix. Android's final background
build measured zero leaked badge pixels over 142 with-entry frames and a clean
slot over 84 no-entry frames, plus real pressed feedback and route/owner menus.
Its unchanged Host build separately exercised Gallery return, owner changes,
50-to-100 History append and retained viewport/key-image prefix.

These are main-UI/native-view checks; background initializes independently and no
shared JS heap/readiness is assumed. iOS verification used the authorized
lower-level launch with `normalDevSession=false`. Its unchanged vendor/session
payload followed an earlier OCI manifest HTTP 404 local-build fallback, so this
is not normal-launcher or clean cache-hit evidence. Existing debugger/Purchases
and Gallery warnings remain; no console-clean claim is made.

Native exact slow-drag/cancel and sub-150 ms tap storms, physical hover, complete
RTL/extreme-font coverage, live custom-RGBA composition and exact append commit
frame stability were not established by the final targeted builds. Earlier
component evidence remains scoped to unchanged paths, never relabeled as new
binary footage. Source/type/method-double checks and new native test drafts are
separate from runtime evidence; the new native host/Bitmap test additions have
not yet executed in the SDK host.

Earlier revision validation (retained baseline; not proof of the revision below):
Validation scope: Web exercised real content switching, toolbar menus and selected
feedback, drag cancellation, keyboard activation, sticky headers, localized narrow
labels, dark mode and the unchanged wide layout. iOS exercised real page contents,
medium/semibold labels and descenders, named SVG controls, 38-point button frames,
press/drag cancellation, filter menus, LP selected-background restoration and sticky
navigation. Android exercised real page contents, toolbar controls, native press
and drag cancellation, LP selected-background restoration and sticky scrolling.

Rich-data Home checks on all three targets expanded the token list from 6 to 50
items, loaded 785 NFT items, and reached 150 unique History entries through two
successive page appends. History checks included the companion consumer
content-generation update. Native append recordings showed no return to the
initial list top, and 10-fps samples showed no whole-column icon clearing.
Pixel-exact anchor stability and zero individual-image flicker were not measured.

VoiceOver/TalkBack speech and native hover were not exercised. An iOS Spot
accessibility-tree snapshot failure also occurs with the original Home JS tab
bar in the same binary; History snapshots succeed. This comparison does not
establish a full native baseline or resolve the separate accessibility issue.

The existing `nativeTabBar` additionally accepts the `text` style variant. It
uses scrollable, intrinsic-width labels, no indicator or track, and full-height
hit areas with sufficient font ascent/descent space. Text labels use 18-point medium by default, with semibold text for the visual
font owner defined below; consumers supply fontSize, fontFamily and
activeFontFamily for their bundled brand faces. Native width reserves the larger
medium/semibold label. Controlled Web text buttons use a private overlapping grid
with one visible label and two hidden normal/active face reservations, so a font
handoff does not resize the button or move its neighboring tabs. Hidden copies
are AX-hidden, noninteractive and unselectable; there remains one named button
and one visible label. The normal face keeps its inherited family when
fontFamily is omitted, and the active face falls back to that normal family.
On native text tabs, an omitted or empty `activeFontFamily` derives the active
semibold weight (600, or Android legacy bold) from the resolved normal face,
using the nearest available family weight on iOS.
A nonempty explicit active face takes precedence and retains its named weight;
an unavailable explicit iOS face retains the existing system-semibold fallback.
Invalid normal iOS faces resolve to system medium before deriving active weight;
Android family resolution retains ReactFontManager fallback behavior. Native
measurement and rendering use the same resolved active face. On iOS text bars,
the parent paints the full row background once and the inner scroll view is
transparent, including fractional-alpha colors and the fixed toolbar slot.
Other modes retain their existing structure and behavior. Existing underline and
segmented defaults remain unchanged.

`nativeTabBar.controlled` defaults to false. When true, a tab press emits its
stable item key without issuing a pager command. `selectedKey` identifies the
selected item independently of its visual index. Consumers own business routing
and call the existing pager commands when appropriate. With unique item/page
keys and every page matched, label colors follow actual pager progress, including
integer samples. Only the two page endpoints interpolate; extra non-page items
receive no transition emphasis. Config echoes and semantic selection callbacks
MUST NOT replace this actual progress with the target endpoint. Semantic selection,
including selectedKey, aria-selected/native selected traits and press callbacks,
continues to follow the existing controlled contract. Toolbar snapshot ownership,
activation and settlement are unchanged.

For valid controlled text tabs with an actual progress sample, only the visual
font owner follows the physical page: clamp raw page progress to the page range,
choose its source page below fraction 0.5 and its destination at or above 0.5,
then map that page key to its item. At 0.49 the source uses the active face; at
0.50 and 0.51 the destination does. Reversing actual progress uses the same rule.
Do not round interpolated item coordinates: an extra non-page item between the
two endpoints must never become the transition font owner. Both font weight and
normal/active font family use this owner, including native remeasurement and Web
render/RAF synchronization. Config or semantic echoes do not move the font owner
ahead of physical progress. Missing/invalid mappings, selected non-page items,
no actual sample, uncontrolled and non-text modes retain their existing semantic
or automatic fallback; stale valid mapping state must not survive a newly invalid
configuration. Label color interpolation is unchanged.


`nativeTabBar.toolbar` is one JSON-compatible dictionary indexed by stable tab
key. Each entry describes one `iconName` from the existing OneKeyImage named-SVG
pipeline, `selected`, `accessibilityLabel` and `testID`. Omitting `toolbar`
reserves zero width. Explicit `toolbar: {}` reserves 44 logical units. A nonempty
map reserves the largest resolved `contentWidth + trailingInset` across all its
entries, independent of the displayed owner. A missing selected entry has no
button, hit target or accessibility element while this fixed slot remains. Each toolbar entry accepts `iconColor`, `selectedBackgroundColor`, `hoverBackgroundColor` and `pressedBackgroundColor` as resolved CSS strings. `size`, `iconSize`, `contentWidth` and `trailingInset` are logical dimensions supplied by the consumer (defaults 38, 24, 24 and 20). The circular frame includes the icon and border; layout reservation is contentWidth plus trailingInset, preserving the consumer's negative-margin layout. The SDK does not infer application scale rules.
At the native JSON boundary, finite `size` is clamped to 1..128,
`iconSize` to 1..size, `contentWidth` to 0..size, and `trailingInset` to
0..128. Missing, null, nonnumeric or nonfinite dimensions use the defaults
above (iconSize/contentWidth defaults are additionally capped by size).
Consumers supply finite dimensions on Web; finite bounds and missing/null
defaults apply there, while direct NaN/Infinity values are unsupported CSS
inputs. Colors are normalized at the native wrapper boundary: iconColor uses
OneKeyImage's rgba representation and native background colors use ARGB.
This does not add a second toolbar configuration or a JavaScript feedback loop. Default background is transparent;
selected background remains the base color after hover, press or cancellation.
Omitted hover and pressed colors inherit that resolved base on every platform;
explicit colors, including transparent, override it.
iOS UIKit and Android drawable state own feedback without JavaScript roundtrips
or default Android ripples. No menus or business capability checks live here.

`onNativeToolbarPress` reports the stable `key` of the displayed control and
`anchorRect` (`x`, `y`, `width`, `height`) in window/viewport logical coordinates.
It never changes pager selection. Invalid, stale or removed controls emit
nothing. The controlled toolbar has a private committed presentation snapshot:
owner key, image, dimensions, label/test identifier, colors and selected base.
During a gesture, programmatic/queued transition or detach, the old whole visual
remains, with hit testing and accessibility disabled and active input invalidated.
A config-selected target before the page command cannot transfer this snapshot.

With a valid page mapping, commit requires genuine physical settlement and a
physical page key matching the latest `selectedKey`. A late business echo delays
enablement; it never changes business selection. Cancellation restores the old
owner, rapid commands submit only the final stable owner, and idle same-owner
LP/config updates apply once ready. Non-page/invalid mapping uses semantic fallback
at genuine idle. Automatic/legacy modes retain their existing timing; changing
modes cancels requests/ready owners and restores the destination mode's hit/AX state.

Presence changes alone fade for approximately 100 ms from current presentation
opacity. Two present entries never fade the whole button out: identical rendering
inputs reuse artwork across distinct action owners; different ready artwork
replaces in place once, without crossfade or fade-through. Pending artwork may
retain the old snapshot only as disabled, AX-hidden decoration. Ready callbacks
recheck owner, attachment and physical settlement before atomically changing the
whole entry. Missing/failed artwork hides content without removing the fixed slot.

The existing named-SVG identity includes name, color, scale and raster geometry;
it is separate from the owner key. Replacement/detach cancels pending and ready
owners; stale callbacks cannot paint or enable. One loaded image, at most one
pending/ready target and one failed identity are retained per toolbar view; this
does not replace the image package's existing resource cache. Repeated config or
frame updates do not retry a failed identity. Returning to it still cancels a
different pending target and hides old content; matching loaded artwork wins over
failure memory. Android clears failed identity on detach; iOS retains it across
transient header reparenting, and Web clears it on disposal.

A pointer origin is invalidated on suspension/owner transfer; a late UP cannot
fall back to the new owner. Valid idle keyboard/AX activation remains available.
Web blurs a focused toolbar before AX hiding. Native busy state must preserve the
old raster without UIKit's default disabled-image dimming.

Platform settlement and progress:

- iOS uses actual scroll/presentation bounds during programmatic animation;
  UIView's model offset is not physical completion. Toolbar settlement follows
  completion, pending-command drain and observer/header restoration, with current
  generation, controller, transition, attachment and geometry checks. An owned,
  logically idle toolbar may retry transient tracking/presentation guards on at
  most two actual display ticks. Every tick rechecks full state; tracking still
  prevents commit. Real dragging/deceleration/queued transitions do not poll.
  Success stops immediately; same-context sync does not replenish the budget,
  and exhaustion stays disabled without self-renewal. Command, drag, route,
  recycle, mode and exact width changes cancel stale callbacks. Width identifies
  the geometry owner exactly, independently of visual offset-arrival tolerance.
- Android accepts actual `onPageScrolled` for controlled text, independently of
  shared-header transition bookkeeping. Semantic `onPageSelected` keeps its
  business timing but cannot write the visual target early. IDLE settlement also
  requires valid attached bounds, no fake drag/suppression and no pending/computing
  RecyclerView or ViewPager2 layout. The existing pre-draw drain normally measures
  and lays out a requested parent pager for this opt-in mode, including when its
  RecyclerView is already clean. A retained host may reattach with positive
  bounds but without a completed layout; this opt-in path normally measures and
  lays out the attached, shown, idle host before testing its real `isLaidOut`.
  It never assigns that flag or bypasses it. Hidden/zero/busy/computing hosts wait.
  The existing RecyclerView drain then keeps its original behavior. A deferred turn rechecks all guards and the fresh page before updating
  endpoint color and toolbar together. Only success records a generation/page
  stamp; later idle draws do not repeatedly post or lay out. Config, actual motion,
  transitions and attachment invalidate it; a separately attached busy header can
  recover. Legacy RecyclerView drain behavior is unchanged. Text-bar background belongs to
  the parent Header over the full row and fixed slot; row/content are transparent
  to composite fractional alpha once. Non-text clears that parent and keeps its
  original row/track path. Toolbar presence/LP/hover/pressed fills do not change
  this background ownership.
- Web samples the live computed CSS track transform and existing gesture progress.
  Its existing touch path moves the body after release; the new font owner follows
  that actual CSS movement and does not add continuous body dragging. Timeout or
  semantic state alone does not settle. Finish, resize and route return
  require valid live width/transform and no active gesture/inactive route; old
  RAF/timer/transition owners cannot finish a newer transition.

Web uses the same existing `CollapsiblePagerView.nativeTabBar` entry point,
selection semantics and toolbar dictionary. Pointer CSS owns hover/active states;
viewport geometry comes from the clicked element. For compatibility, legacy configurations containing only underline/segmented items remain ignored by Web as before; the new text variant, controlled=true or an explicitly supplied toolbar opt into Web rendering. The consumer remains the owner
of menus, filtering, export, analytics and translated labels.

Acceptance: focused wrapper tests must cover automatic compatibility, controlled
presses, stable keys with extra tabs, empty toolbar and toolbar events. Rendered
checks must cover long localized labels and p/y/g glyphs, changing tabs while
pressed, drag cancellation, sticky headers, SVG icons, light/dark colors, no-icon
fixed reservation and native/Web parity. Include adjacent same/different SVG,
LP differences, config-before-command, fast reversals/cancel, DOWN-switch-UP,
pending/failed/late image completion, mode changes, no-animation, initial attach,
resize/reorder/route return and interrupted presence fades. Different-artwork
acceptance must render the actual component, not infer it from Home's same icon.
Rebuilt Android frames must remove semantic-endpoint flashes and retained-layout
settle deadlocks. Focused mounted DOM regressions cover the actual track matrix
around 0.49/0.50/0.51 and reversal with interleaved items and unchanged selected
AX, plus inherited normal family and text-only reservation cleanup across mode
changes. DOM style checks do not prove browser geometry or native glyph weight.
Real frame acceptance pairs physical body displacement with normalized glyph
shape using the same label's normal/active endpoint references; color darkness
alone is not font-weight evidence. Separate bidirectional gestures do not prove
same-contact out-and-back behavior, and an out-and-back ending in UP does not prove
CANCEL-event behavior. Source/type/JVM-double checks are not runtime proof.

### React Native public type boundary

The three codegen specs import the public `CodegenTypes` namespace from
`react-native`. NativeScroller's six host methods derive from its existing
native `HostRef`, preserving the 11-method ref API and valid parameter calls.
`keyboardShouldPersistTaps` explicitly retains the deprecated boolean aliases
(`true` to `always`, `false` to `never`) alongside the standard string values;
the Web wrapper also normalizes these aliases before forwarding to ScrollView,
as in the merged main branch. Other values and owner/ref behavior are unchanged.

The merged development workspace follows main's RN 0.88/React 19.3 dependency
baseline. Fresh normal package prepare/typecheck passed there; isolated copies of
the current sources also passed normal declaration builds with RN 0.86.2.
Actual ref/parameter fixtures passed on both RN versions, and RN 0.88 checks
established bidirectional compatibility of the derived six host methods with
public `HostInstance`. Both Codegen parsers produced unchanged three-component
schemas relative to the pre-integration PR. Native source and erased JavaScript
for the native wrapper/codegen files remain unchanged; the Web boolean forwarding
above is a separate main-branch runtime change. These checks do not prove a new
RN 0.88 SDK native example build or extend the scoped consumer UI acceptance.


### Registry consumer integration (2026-11-05)

Preview `6.7.0-alpha.449` was published from production source `76834daf9`.
The consumer normally installed only Pager and NativeList, with exact package
file/tarball parity; Image/logger/skeleton/bottom-tabs remain alpha.422.
New official iOS/Android shell and vendor builds exercised Home tab/body/toolbar,
Market primary tabs and sticky scrolling. Web exercised the actual narrow App
Home and the installed public wrapper keyboard/ref/scroll contract. These are
scoped consumer checks, not exact-frame/glyph/performance or rapid/CANCEL/resize
acceptance. Earlier source-matched evidence and its limits above remain.

The publish workflow's Image registry poll timed out; later all 45 exact versions
were verified without republishing. Official launch notices record shell and
vendor HTTP-404 local-build fallbacks, a shared-preparation wait, and the initial
iOS deployment-lock failure (`[nativeDevShell] Command failed (1): node`). Normal
App Pod installation refreshed the two selected versions before the successful
official launch. Neither platform is described as a clean cache hit. Consumer
commit checks passed 9/9; unrelated postinstall noble patch and Web notification/
external-image warnings remain separately recorded. Alpha.445 failed Pod
integration and was not reused. SDK iOS CI ran on iOS 26.5: iOS-27-only incoming
lifecycle cases remained skipped; no local SDK UIKit execution is claimed.

## Pill tabs and centered content band

`nativeTabBar.style.variant` also accepts `"pill"` on iOS, Android and Web. It
lets wide/desktop consumers replace a JS pill tab bar with the native one, so
every platform draws Home tabs from the same config.

- Items keep intrinsic-width labels (medium face, `fontSize` default 16) with
  `itemPaddingHorizontal` on each side (default 14; text keeps 10, underline and
  segmented keep 8). Each item is `height - 2 * contentPaddingVertical` tall and
  vertically inset by `contentPaddingVertical`.
- One rounded background (`indicatorColor`, radius = half its height) sits
  behind the selected item and follows pager progress. Between two items, the
  leading edge eases out and the trailing edge eases in, so the pill stretches
  toward the target before it contracts. Label colors blend from
  `inactiveTextColor` to `activeTextColor` with the same progress rules as the
  text variant. With `controlled: true`, programmatic page changes drive the same
  progress animation as the text variant does.
- Pill geometry is always taken from the current item frames (iOS and Android
  layout passes; Web reads live button boxes on every sync and observes item and
  list resizes). No size is cached per index, so items that only move when the
  item list changes still get their own offset and width.
- Web only: unselected items use `itemHoverBackgroundColor` and
  `itemPressedBackgroundColor` for hover / pressed feedback. When the pill
  changes target without pager progress (Web pages switch instantly), it moves
  with a 220 ms CSS transition; it does not animate on first placement.
  Native items have no hover or pressed fill.

`style.contentMaxWidth` (all variants, all three platforms) caps the width of the
tab row together with the toolbar slot and centers that band in the bar. The bar
background still covers the full width. Values that are missing, not positive,
or at least the bar width leave the existing full-width layout unchanged.

`style.indicatorAnimationEnabled` (pill only, default true) turns the motion
off. When false, the pill sits on the selected item (controlled `selectedKey`,
otherwise the rounded pager position) on every update, label colors switch
between active and inactive without blending, the Web CSS transition is
skipped, and programmatic page changes no longer drive progress frames for the
tab bar. Swiping the pages still moves the pages; only the tab bar snaps.

`itemPaddingHorizontal`, `itemHoverBackgroundColor`, `itemPressedBackgroundColor`,
`contentMaxWidth` and `indicatorAnimationEnabled` travel to native code inside the existing
`nativeTabBarConfig` JSON (colors through `processColor`), so the codegen props
and native component schema stay the same. Existing variants keep their defaults.


## Web pager with an external scroll owner — Implemented

`externalScrollHost` is an optional Web-only ancestor DOM element. Undefined
retains the self-scrolling pager. Null renders the pager in the document flow
while waiting for its owner's ref. The active page uses the ancestor viewport
and its measured sticky chrome. Inactive pages retain their mounted state
according to the retention policy and contribute no scroll extent. The
external owner keeps its dimensions, styles and scroll position on tab
selection and handles route restoration. Tab changes are immediate in
this mode. The pager reserves only the page extent needed to keep the current
ancestor offset valid and gives back that extent when the caller scrolls back.
If a selected page fits in the viewport or ends above the pinned chrome,
the pager moves its body below that chrome without changing the ancestor
offset. The alignment is included in page viewport measurements, and the
leading space gives way as the caller scrolls back.
An explicit sticky height occupies space in the normal flow, and a controlled
toolbar follows the settled selected page. Explicit page-top and relative
header commands use the pager's actual origin inside the scroll owner.
Ordinary self-scrolling pager behavior remains unchanged.

## Web ordinary PagerView parity

Status: Implemented; unit/DOM verified.

`PagerView` on Web (`src/PagerView.web.tsx`) keeps all child pages mounted while
enforcing native-parity defaults without introducing new public props:

- **Offscreen page isolation (default on)**: Inactive page wrappers are marked
  `aria-hidden="true"`, `pointerEvents="none"`, and DOM `inert` before descendants
  can autofocus on mount and on every page change, with both React DOM 18 and
  19. This prevents offscreen inputs from stealing focus or scrolling the
  clipped `overflow: hidden` container. Leaving a page blurs
  `document.activeElement` when focus resides inside the departing page.
- **Axis-locked touch swiping and cancellation (default on)**: Touch swipes
  switch pages only when the primary-axis displacement meets the threshold
  (`>= 40px`) and strictly dominates the cross-axis displacement
  (`|primary| > |cross|`), preventing diagonal vertical list scrolling from
  triggering horizontal page switches. The pager measures the same contact
  from the browser's `touches` and `changedTouches` lists. Touch cancellation,
  a second contact, or disabling scrolling during the gesture clears it and
  returns `pageScrollState` to `"idle"`. For nested ordinary pagers, the nearest
  enabled pager with pages owns the contact from touch start through its end
  or cancellation. Ancestor pagers do not join the drag or switch pages for
  that contact, including if the owning pager rejects the swipe at its edge.
- **`keyboardDismissMode="on-drag"` on Web**: `onTouchStart` does not eagerly
  call `Keyboard.dismiss()` before an actual swipe commits; `Keyboard.dismiss()`
  fires when a touch swipe switches pages.
- **Full cross-axis page sizing (default on)**: Horizontal page wrappers declare
  explicit `height: "100%"` (and vertical page wrappers `width: "100%"`) so
  nested `flex: 1` scroll containers (such as `NativeList`) establish a definite
  viewport extent in WebKit and Electron.
- **Transition timing and reduced motion (default on)**: Animated page
  transitions use `cubic-bezier(0.2, 0, 0, 1)` over 240 ms and honor
  `prefers-reduced-motion: reduce` by settling immediately without animation.
  When animated, `onPageScrollStateChanged("idle")` fires once when the
  track's `transform` transition finishes (or on a 272 ms fallback timeout).
  If removing pages makes the selected index invalid or leaves the pager empty
  during settlement, it clamps the selection without animation and emits one
  terminal `"idle"`.
  Starting a new drag or selecting another page supersedes the old settlement.
  Unmount clears its timer and removes the track listener.
- **Selection after page removal**: When the selected index becomes invalid,
  the pager clamps it without animation and reports the new valid index once
  via `onPageScroll` (offset zero) followed by `onPageSelected`. An empty pager
  resets the index to zero. If that reset changes the index, the selection
  callbacks fire once when a page is available again. Initial mount and page
  count changes that leave the selected index valid do not emit selection
  callbacks.
