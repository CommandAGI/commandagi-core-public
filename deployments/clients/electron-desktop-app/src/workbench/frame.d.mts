// Types for frame.mjs (plain JS so tests/workbench/desktop-frame.test.mjs drives it with plain Node).
export interface FramedWindow {
  isMaximized(): boolean;
  isFullScreen(): boolean;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  close(): void;
}
export interface FrameState {
  maximized: boolean;
  fullscreen: boolean;
}
export type WindowChrome =
  | { titleBarStyle: "hidden"; trafficLightPosition: { x: number; y: number } }
  | { frame: false };
export declare function windowChrome(platform: string): WindowChrome;
export declare function frameState(win: FramedWindow): FrameState;
export declare const FRAME_EVENTS: readonly ("maximize" | "unmaximize" | "enter-full-screen" | "leave-full-screen")[];
export declare const FRAME_ACTS: Record<"frame:minimize" | "frame:toggle-maximize" | "frame:close" | "frame:state", (win: FramedWindow) => unknown>;
