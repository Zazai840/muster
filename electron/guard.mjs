// An Outputs frame may show its own page and nothing else: any other navigation of a child frame is refused.
// The main window is never refused here; it loads the service once.
export const allowFrameNavigation = ({ url, isMainFrame }) => isMainFrame || /^about:(srcdoc|blank)$/.test(url);
