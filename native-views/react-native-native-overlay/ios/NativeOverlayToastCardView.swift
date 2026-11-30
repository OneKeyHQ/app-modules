import ObjectiveC
import UIKit

// Keep in step with `TOAST_GEOMETRY` (src/toast/toastMotion.ts) and Android's `ToastMetrics`.
private enum ToastMetrics {
  static let cardPaddingHorizontal: CGFloat = 16
  /// The content box keeps `contentInset` of the 16 vertical padding, so an
  /// action centred on a text line can reach into it without being clipped.
  static let cardPaddingVertical: CGFloat = 12
  static let contentInset: CGFloat = 4
  static let cardRadius: CGFloat = 16
  static let messageIconGap: CGFloat = 8
  static let messageTextGap: CGFloat = 4
  static let noIconPaddingStart: CGFloat = 0
  /// A single action leaves the title row when wider (Android Snackbar's inline limit).
  static let inlineActionMaxWidth: CGFloat = 128
  static let inlineTextMinWidth: CGFloat = 120
  static let notificationGap: CGFloat = 8
  static let notificationTextGap: CGFloat = 4
  static let actionsGap: CGFloat = 8
  /// With the text gap, the action row sits 12 below the text.
  static let actionsPaddingTop: CGFloat = 8
  /// Touch area around an action: this tall, at least this wide, and only
  /// `touchSlopX` wider than the action so neighbours never overlap.
  static let touchTargetHeight: CGFloat = 44
  static let touchTargetMinWidth: CGFloat = 44
  static let touchSlopX: CGFloat = 2
}

private func pixelCeil(_ value: CGFloat) -> CGFloat {
  let scale = UIScreen.main.scale
  return ceil(value * scale) / scale
}

/// The text engine this replaces measured a text box one pixel taller than
/// its lines; every card height depends on it.
private var textBoxSlack: CGFloat { 1 / UIScreen.main.scale }

/// Named icons come from the image package's process-wide registry. It is
/// reached through the Objective-C runtime so this pod needs no dependency on
/// it; without the registry the icon stays blank.
private enum ToastNamedIcon {
  private typealias Request = @convention(c) (
    AnyClass, Selector, AnyObject, NSString, NSString, Int, Int, Double,
    @escaping @convention(block) (UIImage?) -> Void
  ) -> Void
  private typealias Cancel = @convention(c) (AnyClass, Selector, AnyObject) -> Void

  private static let bridge: AnyClass? =
    NSClassFromString("OneKeyNamedSVGBridge") ?? NSClassFromString("OneKeyImage.OneKeyNamedSVGBridge")
  private static let requestSelector =
    NSSelectorFromString("requestWithOwner:name:color:width:height:scale:complete:")
  private static let cancelSelector = NSSelectorFromString("cancelWithOwner:")

  static func request(
    owner: AnyObject, name: String, color: String, size: CGFloat, scale: CGFloat,
    complete: @escaping (UIImage?) -> Void
  ) {
    guard let bridge, let method = class_getClassMethod(bridge, requestSelector) else {
      complete(nil)
      return
    }
    let pixels = Int(ceil(size * scale))
    let call = unsafeBitCast(method_getImplementation(method), to: Request.self)
    call(bridge, requestSelector, owner, name as NSString, color as NSString,
         pixels, pixels, Double(scale), complete)
  }

  static func cancel(owner: AnyObject) {
    guard let bridge, let method = class_getClassMethod(bridge, cancelSelector) else { return }
    unsafeBitCast(method_getImplementation(method), to: Cancel.self)(bridge, cancelSelector, owner)
  }
}

private final class ToastIconView: UIView {
  private let imageView = UIImageView()
  private var spinner: UIActivityIndicatorView?
  private var task: URLSessionDataTask?
  private var requested = false
  private(set) var icon: NativeOverlayToastIcon
  private(set) var statusTile: ToastStatusTileView?

  init(icon: NativeOverlayToastIcon) {
    self.icon = icon
    super.init(frame: CGRect(x: 0, y: 0, width: icon.size, height: icon.size))
    isUserInteractionEnabled = false
    imageView.frame = bounds
    imageView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    imageView.contentMode = .scaleAspectFill
    imageView.clipsToBounds = true
    addSubview(imageView)
    switch icon {
    case let .spinner(color, _):
      let indicator = UIActivityIndicatorView(style: .medium)
      indicator.color = color
      indicator.startAnimating()
      indicator.center = CGPoint(x: bounds.midX, y: bounds.midY)
      addSubview(indicator)
      spinner = indicator
    case let .status(status):
      let tile = ToastStatusTileView(status: status)
      tile.frame = bounds
      tile.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      addSubview(tile)
      statusTile = tile
    case let .image(uri, _, radius):
      imageView.layer.cornerRadius = radius
      load(uri)
    case .named:
      break
    }
  }

  func applyStatus(_ status: NativeOverlayToastStatus, settle: Bool) {
    icon = .status(status)
    statusTile?.apply(status, settle: settle)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  deinit {
    task?.cancel()
    ToastNamedIcon.cancel(owner: self)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    guard !requested, let window, case let .named(name, colorString, color, size) = icon else { return }
    requested = true
    ToastNamedIcon.request(
      owner: self, name: name, color: colorString, size: size, scale: window.screen.scale
    ) { [weak self] image in
      DispatchQueue.main.async {
        // The registry hands back final-colour pixels; a template tint keeps
        // single-colour glyphs crisp on any surface.
        self?.imageView.tintColor = color
        self?.imageView.image = image
      }
    }
  }

  private func load(_ uri: String) {
    guard let url = URL(string: uri) else { return }
    if url.scheme == "data" {
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        let image = (try? Data(contentsOf: url)).flatMap(UIImage.init(data:))
        DispatchQueue.main.async { self?.imageView.image = image }
      }
      return
    }
    task = URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
      let image = data.flatMap(UIImage.init(data:))
      DispatchQueue.main.async { self?.imageView.image = image }
    }
    task?.resume()
  }
}

/// A paragraph of styled runs, laid out and drawn with TextKit the way the
/// text engine this replaces did, so line boxes, glyph positions and
/// truncation match it. Link runs report taps through the `onLink` closure.
final class ToastTextLabel: UIView {
  var onLink: ((String) -> Void)?
  var onPress: (() -> Void)?
  private var links: [(range: NSRange, link: String)] = []
  private let storage = NSTextStorage()
  private let layoutManager = NSLayoutManager()
  private let container = NSTextContainer(size: .zero)

  init(text: NativeOverlayToastText, runs: [NativeOverlayToastTextRun], pressable: Bool = false) {
    super.init(frame: .zero)
    backgroundColor = .clear
    isOpaque = false
    contentMode = .redraw
    let attributed = NSMutableAttributedString()
    let baseFont = NativeOverlayToastFont.make(
      family: text.fontFamily, faces: text.fontFaces, weight: text.fontWeight,
      size: text.fontSize, tabular: text.tabularNumbers
    )
    let paragraph = NSMutableParagraphStyle()
    paragraph.minimumLineHeight = text.lineHeight
    paragraph.maximumLineHeight = text.lineHeight
    for run in runs {
      let font = (run.fontWeight == nil && run.fontSize == nil)
        ? baseFont
        : NativeOverlayToastFont.make(
          family: text.fontFamily, faces: text.fontFaces,
          weight: run.fontWeight ?? text.fontWeight,
          size: run.fontSize ?? text.fontSize, tabular: text.tabularNumbers
        )
      var attributes: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: run.color ?? text.color,
        .paragraphStyle: paragraph,
        // Centre the glyphs in the fixed line box.
        .baselineOffset: (text.lineHeight - font.lineHeight) / 2,
        // An explicit letter spacing, zero included, replaces the font's own
        // pair kerning.
        .kern: text.letterSpacing,
      ]
      if run.underline {
        attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
      }
      let start = attributed.length
      attributed.append(NSAttributedString(string: run.text, attributes: attributes))
      if let link = run.link {
        links.append((NSRange(location: start, length: attributed.length - start), link))
      }
    }
    container.lineFragmentPadding = 0
    container.maximumNumberOfLines = text.numberOfLines
    container.lineBreakMode = text.numberOfLines > 0 ? .byTruncatingTail : .byClipping
    layoutManager.usesFontLeading = false
    layoutManager.addTextContainer(container)
    storage.addLayoutManager(layoutManager)
    storage.setAttributedString(attributed)
    isAccessibilityElement = attributed.length > 0
    accessibilityLabel = attributed.string
    if !links.isEmpty {
      accessibilityTraits = .link
    } else if pressable {
      accessibilityTraits = [.staticText, .button]
    } else {
      accessibilityTraits = .staticText
    }
    if !links.isEmpty {
      addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(handleTap(_:))))
    } else {
      isUserInteractionEnabled = false
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  var string: String { storage.string }

  private func layout(width: CGFloat) -> CGRect {
    container.size = CGSize(width: width, height: .greatestFiniteMagnitude)
    layoutManager.ensureLayout(for: container)
    return layoutManager.usedRect(for: container)
  }

  func fittedHeight(width: CGFloat) -> CGFloat {
    guard storage.length > 0 else { return 0 }
    return pixelCeil(layout(width: width).height) + textBoxSlack
  }

  /// The height the whole text needs, ignoring `numberOfLines`, so a layout
  /// decision can tell a narrower column would truncate more of it.
  func unclampedHeight(width: CGFloat) -> CGFloat {
    guard storage.length > 0 else { return 0 }
    let lines = container.maximumNumberOfLines
    container.maximumNumberOfLines = 0
    defer {
      container.maximumNumberOfLines = lines
      layoutManager.invalidateLayout(
        forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil
      )
    }
    layoutManager.invalidateLayout(
      forCharacterRange: NSRange(location: 0, length: storage.length), actualCharacterRange: nil
    )
    return pixelCeil(layout(width: width).height) + textBoxSlack
  }

  override func draw(_ rect: CGRect) {
    guard storage.length > 0 else { return }
    _ = layout(width: bounds.width)
    let glyphs = layoutManager.glyphRange(for: container)
    layoutManager.drawBackground(forGlyphRange: glyphs, at: .zero)
    layoutManager.drawGlyphs(forGlyphRange: glyphs, at: .zero)
  }

  private func link(at point: CGPoint) -> String? {
    guard storage.length > 0 else { return nil }
    _ = layout(width: bounds.width)
    let glyph = layoutManager.glyphIndex(for: point, in: container)
    guard layoutManager.boundingRect(forGlyphRange: NSRange(location: glyph, length: 1), in: container)
      .insetBy(dx: -4, dy: -4).contains(point) else { return nil }
    let index = layoutManager.characterIndexForGlyph(at: glyph)
    return links.first { NSLocationInRange(index, $0.range) }?.link
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    link(at: point) != nil
  }

  @objc private func handleTap(_ gesture: UITapGestureRecognizer) {
    if let hit = link(at: gesture.location(in: self)) {
      onLink?(hit)
    }
  }

  override func accessibilityActivate() -> Bool {
    if let firstLink = links.first?.link, let onLink {
      onLink(firstLink)
      return true
    }
    if let onPress {
      onPress()
      return true
    }
    return super.accessibilityActivate()
  }
}

private final class ToastActionButton: UIControl {
  let action: NativeOverlayToastAction
  private let label = UILabel()
  private var iconView: ToastIconView?
  var reduceMotion = false {
    didSet {
      if reduceMotion && !oldValue {
        layer.removeAllAnimations()
        transform = .identity
      }
    }
  }

  init(action: NativeOverlayToastAction) {
    self.action = action
    super.init(frame: .zero)
    backgroundColor = action.backgroundColor
    layer.cornerCurve = .continuous
    isEnabled = !action.disabled
    alpha = action.disabled ? action.disabledOpacity : 1
    accessibilityIdentifier = action.testID
    accessibilityLabel = action.label
    accessibilityTraits = .button
    isAccessibilityElement = true
    label.font = NativeOverlayToastFont.make(
      family: action.fontFamily, faces: action.fontFaces, weight: action.fontWeight,
      size: action.fontSize, tabular: false
    )
    label.attributedText = NSAttributedString(
      string: action.label,
      attributes: [.font: label.font as Any, .foregroundColor: action.color, .kern: 0]
    )
    label.isUserInteractionEnabled = false
    addSubview(label)
    if let icon = action.icon {
      let view = ToastIconView(icon: icon)
      addSubview(view)
      iconView = view
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override var isHighlighted: Bool {
    didSet {
      backgroundColor = isHighlighted
        ? (action.pressedBackgroundColor ?? action.backgroundColor)
        : action.backgroundColor
      guard !reduceMotion else { return }
      let scale: CGFloat = isHighlighted ? 0.95 : 1
      UIView.animate(withDuration: 0.12) {
        self.transform = CGAffineTransform(scaleX: scale, y: scale)
      }
    }
  }

  private var labelWidth: CGFloat { pixelCeil(label.intrinsicContentSize.width) }
  private var iconExtent: CGFloat { action.icon.map { $0.size + action.iconGap } ?? 0 }

  /// The button's border box.
  var fittedSize: CGSize {
    let padX = action.paddingHorizontal
    return CGSize(
      width: labelWidth + iconExtent + 2 * (padX + action.borderWidth),
      height: max(action.lineHeight + textBoxSlack, action.icon?.size ?? 0)
        + 2 * (action.paddingVertical + action.borderWidth)
    )
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    layer.cornerRadius = min(action.borderRadius, bounds.height / 2)
    let padX = action.paddingHorizontal
    var x = padX + action.borderWidth
    if let iconView, let icon = action.icon {
      iconView.frame = CGRect(
        x: x, y: (bounds.height - icon.size) / 2, width: icon.size, height: icon.size
      )
      x += icon.size + action.iconGap
    }
    label.frame = CGRect(
      x: x, y: (bounds.height - action.lineHeight - textBoxSlack) / 2, width: labelWidth,
      height: action.lineHeight
    )
  }

  // A 44 tall touch area centred on the drawn 28, at least 44 wide.
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    let dy = max(0, (ToastMetrics.touchTargetHeight - bounds.height) / 2)
    let dx = max(ToastMetrics.touchSlopX, (ToastMetrics.touchTargetMinWidth - bounds.width) / 2)
    return bounds.insetBy(dx: -dx, dy: -dy).contains(point)
  }
}

/// The clipped content box. Actions' touch areas may reach past its edges
/// into the card padding; touches that hit nothing inside fall through to
/// the card as before.
private final class ToastContentView: UIView {
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    bounds.insetBy(
      dx: -ToastMetrics.cardPaddingHorizontal, dy: -ToastMetrics.cardPaddingVertical
    ).contains(point)
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    let hit = super.hitTest(point, with: event)
    return hit === self ? nil : hit
  }
}

private final class ToastStackExpansionElement: UIAccessibilityElement {
  var onExpand: (() -> Bool)?

  override func accessibilityActivate() -> Bool {
    onExpand?() ?? false
  }
}

/// One toast card, drawn with UIKit from a spec.
final class NativeOverlayToastCardView: UIView {
  static let horizontalPadding = ToastMetrics.cardPaddingHorizontal
  private(set) var spec: NativeOverlayToastSpec
  var onAction: ((String) -> Void)?
  var onLink: ((String) -> Void)?
  var onPress: (() -> Void)?

  private let surface = UIView()
  private let contactShadow = UIView()
  private let outline = UIView()
  private let content = ToastContentView()
  private var messageStatusIcon: ToastIconView?
  private var layoutBlocks: [(CGFloat, CGFloat?) -> CGFloat] = []
  private weak var stackExpansionAnchor: UIView?
  private lazy var stackExpansionElement: ToastStackExpansionElement = {
    let element = ToastStackExpansionElement(accessibilityContainer: self)
    element.accessibilityLabel = "Expand notifications"
    element.accessibilityTraits = .button
    element.onExpand = { [weak self] in
      guard let self, self.canExpandStack, let onPress = self.onPress else { return false }
      onPress()
      return true
    }
    return element
  }()
  private var bodyHidden = false
  var canExpandStack = false {
    didSet {
      guard canExpandStack != oldValue else { return }
      updateAccessibilityActions()
    }
  }
  private(set) var naturalSize: CGSize = .zero

  init(spec: NativeOverlayToastSpec, cardColor: UIColor, cardBorderColor: UIColor? = nil) {
    self.spec = spec
    super.init(frame: .zero)
    surface.layer.cornerRadius = ToastMetrics.cardRadius
    surface.layer.cornerCurve = .continuous
    surface.layer.shadowColor = UIColor.black.cgColor
    // A layer casts one shadow, so the tight contact shadow has its own view.
    contactShadow.isUserInteractionEnabled = false
    contactShadow.layer.shadowColor = UIColor.black.cgColor
    contactShadow.layer.shadowOffset = CGSize(width: 0, height: 1)
    contactShadow.layer.shadowRadius = 1.5
    addSubview(contactShadow)
    addSubview(surface)
    // The 1 px ring sits outside the card, as Web's `0 0 0 1px` box-shadow.
    outline.isUserInteractionEnabled = false
    outline.layer.cornerRadius = ToastMetrics.cardRadius + 1
    outline.layer.cornerCurve = .continuous
    outline.layer.borderWidth = 1
    addSubview(outline)
    content.clipsToBounds = true
    surface.addSubview(content)
    apply(spec: spec, cardColor: cardColor, cardBorderColor: cardBorderColor)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  func apply(
    spec: NativeOverlayToastSpec,
    cardColor: UIColor,
    cardBorderColor: UIColor? = nil,
    settleStatus: Bool = false
  ) {
    let retained: ToastIconView?
    if spec.layout == .message, case let .status(status)? = spec.icon, let messageStatusIcon {
      messageStatusIcon.applyStatus(status, settle: settleStatus)
      retained = messageStatusIcon
    } else {
      cancelStatusMotion()
      retained = nil
    }
    messageStatusIcon = nil
    stackExpansionAnchor = nil
    self.spec = spec
    surface.backgroundColor = cardColor
    outline.layer.borderColor = (cardBorderColor ?? UIColor(white: 0, alpha: 0.06)).cgColor
    // As Web: a soft shadow plus a tight contact shadow that keeps the edge
    // crisp, which a collapsed stack's back cards rely on. Light: 0 4 12 at
    // 8% + 0 1 3 at 4%. Dark: 0 6 20 at 45% + 0 1 3 at 30%.
    var white: CGFloat = 1
    cardColor.getWhite(&white, alpha: nil)
    let dark = white < 0.5
    surface.layer.shadowOffset = CGSize(width: 0, height: dark ? 6 : 4)
    surface.layer.shadowRadius = dark ? 10 : 6
    surface.layer.shadowOpacity = dark ? 0.45 : 0.08
    contactShadow.layer.shadowOpacity = dark ? 0.3 : 0.04
    accessibilityIdentifier = spec.testID
    content.subviews.forEach { view in
      if view !== retained { view.removeFromSuperview() }
    }
    layoutBlocks = []
    switch spec.layout {
    case .message: buildMessage(statusIcon: retained)
    case .notification: buildNotification()
    }
    // A loading card reaching its result with a plain icon: the new icon pops
    // in on the glyph spring while the rest crossfades.
    let settledIcon = settleStatus && retained == nil && spec.layout == .message
      ? content.subviews.first { $0 is ToastIconView } : nil
    if let settledIcon {
      let pop = CASpringAnimation(keyPath: "transform.scale")
      pop.mass = 1
      pop.stiffness = 920
      pop.damping = 40
      pop.fromValue = 0.6
      pop.toValue = 1
      pop.duration = pop.settlingDuration
      settledIcon.layer.add(pop, forKey: "settle-pop")
      let fade = CABasicAnimation(keyPath: "opacity")
      fade.fromValue = 0
      fade.toValue = 1
      fade.duration = 0.16
      fade.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0, 0, 1)
      settledIcon.layer.add(fade, forKey: "settle-fade")
    }
    if settleStatus, let anchor = retained ?? settledIcon {
      let swapped = content.subviews.filter { $0 !== anchor }.map { ($0, $0.alpha) }
      swapped.forEach { view, _ in
        view.alpha = 0
        view.transform = CGAffineTransform(translationX: 0, y: 3)
      }
      let animator = UIViewPropertyAnimator(
        duration: 0.16,
        timingParameters: UICubicTimingParameters(
          controlPoint1: CGPoint(x: 0.2, y: 0), controlPoint2: CGPoint(x: 0, y: 1)
        )
      )
      animator.addAnimations {
        swapped.forEach { view, restingAlpha in
          view.alpha = restingAlpha
          view.transform = .identity
        }
      }
      animator.startAnimation()
    }
    updateAccessibilityActions()
  }

  private func updateAccessibilityActions() {
    if canExpandStack {
      let visibleElements: [Any] = content.subviews.filter(\.isAccessibilityElement)
      accessibilityElements = visibleElements + [stackExpansionElement]
      updateStackExpansionFrame()
    } else {
      accessibilityElements = nil
    }
    if spec.pressable {
      accessibilityCustomActions = [
        UIAccessibilityCustomAction(
          name: announcement.isEmpty ? "Activate" : announcement,
          target: self,
          selector: #selector(handleAccessibilityPressAction)
        ),
      ]
    } else {
      accessibilityCustomActions = nil
    }
  }

  private func updateStackExpansionFrame() {
    guard canExpandStack else { return }
    let visibleContent = content.convert(content.bounds, to: self).intersection(bounds)
    if let anchor = stackExpansionAnchor {
      let frame = anchor.convert(anchor.bounds, to: self).intersection(visibleContent)
      if !frame.isEmpty {
        stackExpansionElement.accessibilityFrameInContainerSpace = frame
        return
      }
    }
    stackExpansionElement.accessibilityFrameInContainerSpace = CGRect(
      x: bounds.minX, y: bounds.minY,
      width: min(ToastMetrics.cardPaddingHorizontal, bounds.width), height: bounds.height
    )
  }

  func setBodyHidden(_ hidden: Bool, animated: Bool) {
    guard hidden != bodyHidden else { return }
    bodyHidden = hidden
    accessibilityElementsHidden = hidden
    content.isUserInteractionEnabled = !hidden
    let targetAlpha: CGFloat = hidden ? 0 : 1
    if animated {
      UIView.animate(withDuration: 0.24, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
        self.content.alpha = targetAlpha
      }
    } else {
      content.alpha = targetAlpha
    }
  }

  func applyDisplayHeight(_ height: CGFloat) {
    let clamped = max(height, 0)
    let size = CGSize(width: naturalSize.width, height: clamped)
    bounds.size = size
    surface.frame = CGRect(origin: .zero, size: size)
    let shape = UIBezierPath(roundedRect: surface.bounds, cornerRadius: ToastMetrics.cardRadius).cgPath
    surface.layer.shadowPath = shape
    contactShadow.frame = surface.frame
    contactShadow.layer.shadowPath = shape
    outline.frame = surface.frame.insetBy(dx: -1, dy: -1)
    content.frame = CGRect(
      x: ToastMetrics.cardPaddingHorizontal,
      y: ToastMetrics.cardPaddingVertical,
      width: max(size.width - 2 * ToastMetrics.cardPaddingHorizontal, 0),
      height: max(clamped - 2 * ToastMetrics.cardPaddingVertical, 0)
    )
    updateStackExpansionFrame()
  }

  func animateMessageStatusEntrance() { messageStatusIcon?.statusTile?.enter() }

  func animateMessageStatusRing() { messageStatusIcon?.statusTile?.startRing() }

  func cancelStatusMotion() { messageStatusIcon?.statusTile?.cancelMotion() }

  func setReducedMotion(_ reduced: Bool) {
    for case let button as ToastActionButton in content.subviews {
      button.reduceMotion = reduced
    }
    if reduced { cancelStatusMotion() }
  }

  @objc private func handleAccessibilityPressAction() -> Bool {
    guard spec.pressable, let onPress else { return false }
    onPress()
    return true
  }

  override func accessibilityActivate() -> Bool {
    guard spec.pressable, let onPress else { return super.accessibilityActivate() }
    onPress()
    return true
  }

  /// What VoiceOver reads when the card appears.
  var announcement: String {
    [spec.title, spec.message].compactMap { text in
      text?.paragraphs.map { $0.map(\.text).joined() }.joined(separator: "\n")
    }.filter { !$0.isEmpty }.joined(separator: ". ")
  }

  private func makeLabels(_ text: NativeOverlayToastText?) -> [ToastTextLabel] {
    guard let text else { return [] }
    return text.paragraphs.map { runs in
      let label = ToastTextLabel(text: text, runs: runs, pressable: spec.pressable)
      label.onLink = { [weak self] link in self?.onLink?(link) }
      if spec.pressable {
        label.onPress = { [weak self] in self?.onPress?() }
      }
      content.addSubview(label)
      return label
    }
  }

  private func makeButtons() -> [ToastActionButton] {
    spec.actions.map { action in
      let button = ToastActionButton(action: action)
      button.addTarget(self, action: #selector(handleAction(_:)), for: .touchUpInside)
      content.addSubview(button)
      return button
    }
  }

  @objc private func handleAction(_ sender: ToastActionButton) {
    onAction?(sender.action.id)
  }

  /// Lays the action row out at `y` and returns the height it occupies.
  private func layoutActions(
    _ buttons: [ToastActionButton], x: CGFloat, y: CGFloat, width: CGFloat,
    paddingEnd: CGFloat, paddingBottom: CGFloat
  ) -> CGFloat {
    guard !buttons.isEmpty else { return 0 }
    let sizes = buttons.map(\.fittedSize)
    // Each button takes its border box plus its margins in the row.
    let extents = zip(buttons, sizes).map { $1.width + 2 * $0.action.marginHorizontal }
    let rowWidth = extents.reduce(0, +) + ToastMetrics.actionsGap * CGFloat(buttons.count - 1)
    let rowHeight = zip(buttons, sizes).map { $1.height + 2 * $0.action.marginVertical }.max() ?? 0
    var cursor = spec.actionsAlignLeft ? x : x + width - paddingEnd - rowWidth
    let top = y + ToastMetrics.actionsPaddingTop
    for (index, button) in buttons.enumerated() {
      let size = sizes[index]
      button.frame = CGRect(
        x: cursor + button.action.marginHorizontal,
        y: top + button.action.marginVertical,
        width: size.width, height: size.height
      )
      cursor += extents[index] + ToastMetrics.actionsGap
    }
    return ToastMetrics.actionsPaddingTop + rowHeight + paddingBottom
  }

  /// Whether the single action may try the title row; layout decides whether it fits.
  private func shouldUseInlineAction() -> Bool {
    guard spec.actions.count == 1, !spec.actionsAlignLeft, let action = spec.actions.first else {
      return false
    }
    return action.marginHorizontal == 0 && action.marginVertical == 0
  }

  private func buildMessage(statusIcon: ToastIconView?) {
    let iconView = statusIcon ?? spec.icon.map(ToastIconView.init(icon:))
    if statusIcon == nil { iconView.map(content.addSubview) }
    if iconView?.statusTile != nil { messageStatusIcon = iconView }
    stackExpansionAnchor = iconView
    let titleLabels = makeLabels(spec.title)
    let messageLabels = makeLabels(spec.message)
    let buttons = makeButtons()
    let inlineCandidate = shouldUseInlineAction()
    let iconSize = spec.icon?.size ?? 0
    // The icon and an action in the title row centre on the first text line.
    let firstLine = (titleLabels.isEmpty ? spec.message : spec.title)?.lineHeight ?? iconSize
    let inset = ToastMetrics.contentInset
    layoutBlocks.append { [weak self] width, _ in
      guard let self else { return 0 }
      // Measured without line clamps: a clamped text never looks taller.
      func height(_ labels: [ToastTextLabel], _ width: CGFloat) -> CGFloat {
        labels.reduce(0) { $0 + $1.unclampedHeight(width: width) }
      }
      let startX = iconView == nil ? ToastMetrics.noIconPaddingStart : iconSize + ToastMetrics.messageIconGap
      let fullWidth = max(width - startX, 0)
      var columnWidth = fullWidth
      var inlineButton: ToastActionButton?
      // The title row takes the action only in room the text leaves empty: at
      // most 128 wide, the first text still one line, the message wrapping as
      // it does without the action.
      if inlineCandidate, let button = buttons.first {
        let fitted = button.fittedSize
        let inlineWidth = fullWidth - fitted.width - ToastMetrics.messageIconGap
        let firstLabels = titleLabels.isEmpty ? messageLabels : titleLabels
        let restLabels = titleLabels.isEmpty ? [] : messageLabels
        if fitted.width <= ToastMetrics.inlineActionMaxWidth,
           inlineWidth >= ToastMetrics.inlineTextMinWidth,
           !firstLabels.isEmpty,
           height(firstLabels, inlineWidth) < firstLine * 1.5,
           height(restLabels, inlineWidth) <= height(restLabels, fullWidth) + 0.5 {
          inlineButton = button
          columnWidth = inlineWidth
        }
      }
      var y = inset
      for label in titleLabels {
        let labelHeight = label.fittedHeight(width: columnWidth)
        label.frame = CGRect(x: startX, y: y, width: columnWidth, height: labelHeight)
        y += labelHeight
      }
      if !titleLabels.isEmpty && !messageLabels.isEmpty { y += ToastMetrics.messageTextGap }
      for label in messageLabels {
        let labelHeight = label.fittedHeight(width: columnWidth)
        label.frame = CGRect(x: startX, y: y, width: columnWidth, height: labelHeight)
        y += labelHeight
      }
      if !buttons.isEmpty && inlineButton == nil {
        if !titleLabels.isEmpty || !messageLabels.isEmpty { y += ToastMetrics.messageTextGap }
        y += self.layoutActions(
          buttons, x: startX, y: y, width: columnWidth, paddingEnd: 0, paddingBottom: 0
        )
      }
      if let iconView {
        let iconY = inset + (firstLine - iconSize) / 2
        iconView.frame = CGRect(x: 0, y: iconY, width: iconSize, height: iconSize)
        y = max(y, iconY + iconSize)
      }
      if let button = inlineButton {
        // Centred on the first line, reaching into the content inset.
        let fitted = button.fittedSize
        button.frame = CGRect(
          x: width - fitted.width, y: inset + (firstLine - fitted.height) / 2,
          width: fitted.width, height: fitted.height
        )
        button.setNeedsLayout()
      }
      return y + inset
    }
  }

  private func buildNotification() {
    let badge = UIView()
    badge.backgroundColor = spec.badgeColor
    badge.layer.cornerRadius = spec.badgeSize / 2
    badge.isUserInteractionEnabled = false
    content.addSubview(badge)
    stackExpansionAnchor = badge
    let iconView = spec.icon.map(ToastIconView.init(icon:))
    iconView.map(badge.addSubview)
    let titleLabels = makeLabels(spec.title)
    let messageLabels = makeLabels(spec.message)
    let buttons = makeButtons()
    let imageView = spec.image.map(ToastIconView.init(icon:))
    imageView.map(content.addSubview)
    let badgeSize = spec.badgeSize
    let iconSize = spec.icon?.size ?? 0
    let imageSize = spec.image?.size ?? 0
    let titleLine = spec.title?.lineHeight ?? badgeSize
    let inset = ToastMetrics.contentInset
    layoutBlocks.append { [weak self] width, _ in
      guard let self else { return 0 }
      // A badge taller than the title line reaches into the inset, so the
      // title keeps its distance from the top edge.
      let badgeY = inset + min(0, (titleLine - badgeSize) / 2)
      badge.frame = CGRect(x: 0, y: badgeY, width: badgeSize, height: badgeSize)
      iconView?.frame = CGRect(
        x: (badgeSize - iconSize) / 2, y: (badgeSize - iconSize) / 2,
        width: iconSize, height: iconSize
      )
      let x = badgeSize + ToastMetrics.notificationGap
      let trailing = imageView == nil ? 0 : imageSize + ToastMetrics.notificationGap
      let columnWidth = max(width - x - trailing, 0)
      imageView?.frame = CGRect(x: width - imageSize, y: inset, width: imageSize, height: imageSize)
      var y = inset
      var count = 0
      for label in titleLabels + messageLabels {
        if count > 0 { y += ToastMetrics.notificationTextGap }
        count += 1
        let height = label.fittedHeight(width: columnWidth)
        label.frame = CGRect(x: x, y: y, width: columnWidth, height: height)
        y += height
      }
      if !buttons.isEmpty {
        y += ToastMetrics.notificationTextGap
        y += self.layoutActions(
          buttons, x: x, y: y, width: columnWidth, paddingEnd: 0, paddingBottom: 0
        )
      }
      return max(y, badgeY + badgeSize, inset + imageSize) + inset
    }
  }

  /// Sizes the card for a content box of `contentWidth` and lays its content
  /// out. Returns the card's natural size. Pass `applyBounds: false` when the
  /// caller will animate height via `applyDisplayHeight(_:)`.
  @discardableResult
  func layoutCard(contentWidth: CGFloat, contentMaxHeight: CGFloat?, applyBounds: Bool = true) -> CGSize {
    let heightCap = contentMaxHeight.flatMap { $0 > 0 ? $0 : nil }
    let naturalHeight = layoutBlocks.reduce(CGFloat(0)) { $0 + $1(contentWidth, heightCap) }
    let height = min(naturalHeight, heightCap ?? naturalHeight)
    let size = CGSize(
      width: contentWidth + 2 * ToastMetrics.cardPaddingHorizontal,
      height: height + 2 * ToastMetrics.cardPaddingVertical
    )
    naturalSize = size
    if applyBounds || bounds.size == .zero || bounds.width != size.width {
      applyDisplayHeight(size.height)
    } else {
      updateStackExpansionFrame()
    }
    return size
  }
}
