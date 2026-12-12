// An Outputs frame may show its own page and nothing else: any other navigation of a child frame is refused.
// The main window is never refused here; it loads the service once.
export const allowFrameNavigation = ({ url, isMainFrame }) => isMainFrame || /^about:(srcdoc|blank)$/.test(url);

/** Wires the refusal onto a window's contents; main.mjs calls this and nothing else, so what a test calls is what the window runs. */
export function guardFrames(contents) {
  contents.on("will-frame-navigate", (e) => {
    if (!allowFrameNavigation(e)) e.preventDefault();
  });
}
