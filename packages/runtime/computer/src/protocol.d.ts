/** Types of @commandagi/computer's protocol: the wire protocol (computer-use.d.ts), screen frames and the tree. */
export * from "./computer-use.js";

/** An RGBA image: 4 bytes a pixel, rows top first. */
export interface Image { width: number; height: number; data: Uint8Array }
export interface Rect { x: number; y: number; width: number; height: number }
/** A frame as the coordinate rule reads it: its size and the screen region it shows (input units). */
export interface FrameGeometry { width: number; height: number; region: Rect }
export interface Glance { width: number; height: number; gray: Uint8Array }
type Deflate = (bytes: Uint8Array) => Uint8Array;

export declare function image(width: number, height: number, data?: Uint8Array): Image;
export declare function parseXwd(bytes: Uint8Array): Image;
export declare function parsePpm(bytes: Uint8Array): Image;
export declare function parseBmp(bytes: Uint8Array): Image;
export declare function decodePng(bytes: Uint8Array, inflate: Deflate): Image;
export declare function encodePng(img: Image, deflate: Deflate): Uint8Array;
export declare function encodeDepthPng(depth: ArrayLike<number>, width: number, height: number, deflate: (b: Uint8Array) => Uint8Array | Promise<Uint8Array>): Promise<Uint8Array>;
export declare function encodeJpeg(rgba: Uint8Array, width: number, height: number, quality?: number): Uint8Array;
export declare const MAX_EDGE: number;
export declare const MAX_PIXELS: number;
export declare function frameSize(w: number, h: number, options?: { maxEdge?: number; maxPixels?: number }): { width: number; height: number };
export declare function toInput(x: number, y: number, frame: FrameGeometry): [number, number];
export declare function toFrame(ix: number, iy: number, frame: FrameGeometry): [number, number];
export declare function resize(img: Image, w: number, h: number): Image;
export declare function crop(img: Image, rect: Rect): Image;
export declare function thumbnail(img: Image, w?: number, h?: number): Glance;
export declare function thumbsDiffer(a: Glance, b: Glance, options?: { level?: number; fraction?: number }): boolean;
export declare function changedCells(a: Glance, b: Glance, options?: { block?: number; level?: number; ignore?: Rect[] }): number;
export declare function changedRegion(a: Image, b: Image, options?: { block?: number; level?: number }): Rect | null;
export declare function frameId(img: Image): string;
export declare function toBase64(bytes: Uint8Array): string;
/** Paint `rects` a flat grey in place. */
export declare function maskImage(img: Image, rects: Rect[]): Image;

export interface Element { id: string; path: string; role: string; name: string; value?: string; app?: string; rect?: Rect | null; actions?: string[]; focused?: boolean; [k: string]: unknown }
export interface Tree { elements: Element[]; truncated?: boolean; focus?: string | null; [k: string]: unknown }
export declare const MAX_ELEMENTS: number;
export declare const ELEMENT_ACTIONS: readonly string[];
export declare function elementsFromTree(raw: unknown, options?: { frame?: FrameGeometry | null; stack?: unknown }): Tree;
export declare function elementFor(elements: Element[], id: string, action: string, what?: string): Element;
export declare function elementLine(element: Element): string;
/** The tree as the lines an agent reads. */
export declare function elementsText(tree: Tree): string;
