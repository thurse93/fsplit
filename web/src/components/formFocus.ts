export function focusAndScroll(element: HTMLElement | null): void {
  if (!element) {
    return;
  }
  element.scrollIntoView({ behavior: 'smooth', block: 'center' });
  element.focus();
}
