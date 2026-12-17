const scrollKeys = [
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
];
const buttonInputTypes = ["button", "submit", "reset", "image"];

export function isVerticalScrollKey(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || !scrollKeys.includes(event.key)) return false;

  const target = (event.composedPath()[0] ?? event.target) as Element | null;
  if (typeof target?.closest !== "function") return true;
  const input = target.closest<HTMLInputElement>("input");
  const isButtonInput = input !== null && buttonInputTypes.includes(input.type);
  if ((input && !isButtonInput) || target.closest("textarea, select"))
    return false;

  const editingBoundary = target.closest(
    '[contenteditable=""], [contenteditable="true" i], [contenteditable="plaintext-only" i], [contenteditable="false" i]'
  );
  if (
    editingBoundary &&
    editingBoundary.getAttribute("contenteditable")?.toLowerCase() !== "false"
  ) {
    return false;
  }

  return (
    event.key !== " " ||
    (!isButtonInput &&
      !target.closest('button, summary, [role="button"], [role="tab"]'))
  );
}

export function isVerticalWheel(event: WheelEvent): boolean {
  return !event.defaultPrevented && !event.ctrlKey && event.deltaY !== 0;
}
