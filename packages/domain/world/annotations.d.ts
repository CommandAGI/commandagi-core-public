/** Types for annotations.js (annotations and questions of a run's conversation; docs/questions.md). */
import type { StreamRecord } from './streams.js';
import type { Membership } from './runs.js';
export interface Place { x: number; y: number }
export interface Region { x: number; y: number; w: number; h: number }
export interface Stroke { points: Place[]; color?: string; width?: number }
export type Vec3 = [number, number, number];
export interface FrameAnchor { kind: 'frame'; time: number; frameIndex?: number; fps?: number; region?: Region; point?: Place; strokes?: Stroke[] }
export interface Spatial3DAnchor { kind: '3d'; position: Vec3; normal?: Vec3; bodyId?: string; partName?: string; camera?: { eye: Vec3; at: Vec3 } }
export interface TextAnchor { kind: 'text'; startOffset?: number; endOffset?: number; line?: number; endLine?: number; quote?: string }
export interface CellAnchor { kind: 'cell'; sheet?: string; row: number; col: number; range?: string; cellRef?: string }
export interface CanvasAnchor { kind: 'canvas'; x: number; y: number; w?: number; h?: number; page?: number; elementId?: string; strokes?: Stroke[] }
export interface SurfaceAnchor { kind: 'surface'; x: number; y: number; region?: Region; strokes?: Stroke[]; selector?: string; label?: string }
export type AnnotationAnchor = FrameAnchor | Spatial3DAnchor | TextAnchor | CellAnchor | CanvasAnchor | SurfaceAnchor;
export type AnchorKind = AnnotationAnchor['kind'];
export type Option = string | { label: string; meaning?: string };
export interface AnnotationRecord extends StreamRecord {
  kind: 'note';
  from: string;
  text: string;
  annotation?: { id: string; moment: string; options?: Option[]; answer?: true; at?: Place; region?: Region; strokes?: Stroke[]; anchor?: AnnotationAnchor; pin?: true; to?: string[]; task?: string; project?: string; file?: string; element?: string };
  re?: string;
  option?: string;
  withdrawn?: true;
  answer?: true;
  comment?: true;
  edit?: true;
  reassign?: string[];
}
export interface Said { t: string; from: string; text: string; option?: string }
export interface Annotation {
  id: string; moment: string; t: string; text: string; editedAt: string | null; from: string; options: string[]; meanings: Record<string, string>;
  expectsAnswer: boolean; at: Place | null; region: Region | null; strokes: Stroke[] | null; anchor: AnnotationAnchor | null; pin: boolean;
  assignees: string[]; waitsFor: string[]; task: string | null; project: string | null; file: string | null; element: string | null;
  replies: Said[]; answer: Said | null; withdrawn: { t: string; from: string; text: string } | null;
  reassigned: { t: string; from: string; to: string[]; text: string } | null; forOwner: boolean;
  state: 'open' | 'answered' | 'withdrawn' | 'remark' | 'pin';
}
export type SupervisorOf = (asker: string) => string | null;
export declare const TEXT_MAX: number;
export declare const REPLY_MAX: number;
export declare const OPTIONS_MAX: number;
export declare const OPTION_MAX: number;
export declare const MEANING_MAX: number;
export declare const ASSIGNEES_MAX: number;
export declare const REF_MAX: number;
export declare const ANNOTATION_ID: RegExp;
export declare const ROLES: readonly string[];
export declare const STROKES_MAX: number;
export declare const STROKE_POINTS_MAX: number;
export declare const ANCHOR_KINDS: readonly AnchorKind[];
export declare function regionOf(r: unknown): Region | null;
export declare function strokesOf(s: unknown): Stroke[] | null;
export declare function place(at: unknown): Place | null;
export declare function anchorOf(a: unknown): AnnotationAnchor | null;
export declare function anchorSummary(a: unknown): string;
export declare function optionLabel(o: Option): string;
export declare function assignee(ref: string): string;
export declare function annotationId(scope: string, text: string): Promise<string>;
export declare function annotationRecord(a: { id: string; from: string; text: string; moment: string; t?: string; options?: Option[]; answer?: boolean; at?: Place; region?: Region; strokes?: Stroke[]; anchor?: AnnotationAnchor; pin?: boolean; to?: string[]; task?: string; project?: string; file?: string; element?: string }): Omit<AnnotationRecord, 'seq'>;
export declare function replyRecord(r: { re: string; from: string; text?: string; option?: string; t: string; answer?: boolean; comment?: boolean }): Omit<AnnotationRecord, 'seq'>;
export declare function editRecord(r: { re: string; from: string; text: string; t: string }): Omit<AnnotationRecord, 'seq'>;
export declare function reassignRecord(r: { re: string; from: string; to: string[]; text: string; t: string }): Omit<AnnotationRecord, 'seq'>;
export declare function withdrawRecord(r: { re: string; from: string; text?: string; t: string }): Omit<AnnotationRecord, 'seq'>;
/** Why an agent may not answer or give on a question (docs/questions.md § the record, only a person decides), or null. */
export declare function agentRefusal(q: { from: string; assignees?: string[]; waitsFor?: string[] }, by: string, opts?: { to?: string[] | null }): string | null;
export declare function resolvedAssignees(q: Pick<Annotation, 'assignees' | 'from'>, opts?: { supervisorOf?: SupervisorOf }): string[];
export declare function annotationsOf(records: Array<Partial<AnnotationRecord>>, opts?: { supervisorOf?: SupervisorOf }): Annotation[];
export declare function openCount(records: Array<Partial<AnnotationRecord>>): number;
/** A question as a turn's context lists it: an Annotation, or a cloud index row with the same fields. */
export interface QuestionAsked {
  id: string; from: string; text: string; options?: readonly string[]; meanings?: Record<string, string>;
  task?: string | null; project?: string | null; waitsFor?: readonly string[];
}
export declare function questionsContext(q?: { waiting?: ReadonlyArray<QuestionAsked>; asked?: ReadonlyArray<QuestionAsked> }): string;
export declare function waitsFor(q: Annotation, who: string): boolean;
export declare function supervisorsOf(memberships: Membership[] | null | undefined): SupervisorOf;
export declare function likeness(a: string, b: string): number;
export declare const ALIKE: number;
export interface QuestionCopy { run: string; id: string; t: string; moment: string; state: string; batch?: string; case?: string }
export declare function questionGroups<T extends { run: string; id: string; t: string; moment: string; text: string; state: string; case?: string | null; task?: string | null; project?: string | null; answer?: Said | null }>(rows: T[], opts?: { alike?: number }): Array<T & { key: string; copies: QuestionCopy[] }>;
