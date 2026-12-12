export function allowFrameNavigation(e: { url: string; isMainFrame: boolean }): boolean;
export function guardFrames(contents: { on(event: string, handler: (e: { url: string; isMainFrame: boolean; preventDefault(): void }) => void): unknown }): void;
