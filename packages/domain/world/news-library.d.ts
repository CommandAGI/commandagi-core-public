/** Types for news-library.js — a person's news library: follows, saved, reads, hidden, settings (docs/news-app.md § a person's library). */
import type { Follow, Story, StoryTrace } from './news-stories.js';
export interface LibrarySettings { push: boolean; digest: 'off' | 'daily'; digestHour: number; country: string | null; history: boolean }
export interface Library {
  follows: Array<Follow & { at?: string }>;
  saved: Array<StoryTrace & { title?: string }>;
  reads: Array<StoryTrace & { title?: string }>;
  hidden: Array<{ kind: 'source' | 'section' | 'topic'; value: string; at?: string }>;
  settings: LibrarySettings;
  seenAt: string | null;
}
export type Act = { type: string; kind?: string; value?: string; label?: string; key?: string; at?: string; push?: boolean; digest?: string; digestHour?: number; country?: string | null; history?: boolean };
export const LIBRARY_PATH: string;
export const FOLLOW_KINDS: readonly string[];
export const HIDE_KINDS: readonly string[];
export const DIGESTS: readonly string[];
export const FOLLOWS_MAX: number;
export const SAVED_MAX: number;
export const READS_MAX: number;
export const HIDDEN_MAX: number;
export const ACTS_MAX: number;
export function emptyLibrary(): Library;
export function cleanLibrary(raw: unknown): Library;
export function applyActs(library: unknown, acts: unknown, opts: { at: string; storyOf: (key: string) => Story | null | undefined }): { library: Library; applied: number };
export function keysOfActs(acts: unknown): string[];
