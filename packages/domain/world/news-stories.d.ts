/** Types for news-stories.js — news stories: the articles of one story from every outlet, their words, ranks and a person's stories (docs/news-app.md). */
import type { MediaItem } from './world-events.js';
export interface StoryItem { canonical: string; url: string; outlet: string; country: string | null; language: string | null; headline: string; at: string; monitor: string | null; key: string | null; terms: string[]; seen: string }
export interface StoryArticle extends Omit<StoryItem, 'seen' | 'key'> { apart?: boolean }
export interface StoryPlace { id: string; label: string | null; at?: [number, number] | null }
export interface StoryEntity { name: string; type: 'person' | 'organization' }
export interface Story {
  key: string;
  class: 'news.story';
  at: string;
  title: string | null;
  data: {
    day: string; section: string | null; summary: string | null; places: StoryPlace[]; entities: StoryEntity[]; topics: string[];
    articles: StoryArticle[]; event: string | null; written: { at: string; model: string; outlets: number; articles: number } | null;
    firstAt: string | null; lastAt: string | null; outlets: number; reports: number; countries: string[]; languages: string[];
    media?: MediaItem[]; mediaFrom?: { at: string; outlets: number };
  };
  terms: string[];
  visibility: 'public';
  provenance: Record<string, unknown>;
}
export interface StoryFile { day: string; rule: string; visibility: 'public'; records: Story[]; window?: { since: string; until: string } }
export interface Follow { kind: 'topic' | 'place' | 'source' | 'person' | 'organization' | 'section' | 'story'; value: string; label?: string }
export interface StoryTrace { key: string; at: string; section: string | null; places: StoryPlace[]; entities: StoryEntity[]; topics: string[] }
export interface Profile { follows?: Follow[]; reads?: StoryTrace[]; saved?: StoryTrace[]; hidden?: { kind: 'source' | 'section' | 'topic'; value: string }[] }
export interface Why { kind: string; value: string | null; label: string | null }
export interface StoryCard {
  key: string; title: string | null; summary: string | null; section: string | null; places: StoryPlace[]; entities: StoryEntity[]; topics: string[];
  firstAt: string | null; lastAt: string | null; outlets: number; reports: number; countries: string[]; event: string | null;
  image: MediaItem | null;
  articles: Array<{ url: string; outlet: string; country: string | null; language: string | null; headline: string; at: string }>;
}

export const STORY_CLASS: 'news.story';
export const STORY_RULE: string;
export const STORIES_DIR: string;
export const STORIES_PROGRAM: string;
export const SECTIONS: readonly string[];
export const SECTION_TITLES: Readonly<Record<string, string>>;
export const ENTITY_TYPES: readonly string[];
export const SAME_STORY_MIN: number;
export const STORY_OPEN_MS: number;
export const WORDS_MIN_OUTLETS: number;
export const PROMPT_HEADLINES: number;
export const PROMPT_STORIES: number;
export const HEADLINE_MAX: number;
export const TITLE_MAX: number;
export const SUMMARY_MAX: number;
export const MEDIA_A_RUN: number;
export function mediaDue(story: Story): boolean;
export function storyAsEvent(story: Story): { key: string; visibility: 'public'; data: { places: StoryPlace[]; actors: [] }; sources: Array<{ kind: 'article'; url: string; outlet: string; terms: string[] }> };
export function withStoryMedia(story: Story, media: MediaItem[], at: string): Story;
export const STORY_SYSTEM: string;
export function alpha3Of(a2: unknown): string | null;
export function alpha2Of(a3: unknown): string | null;
export function hashOf(s: string): string;
export function storyKeyOf(day: string, canonical: string): string;
export function dayOfStory(key: string): string;
export function storyFileOf(day: string): string;
export function parseStoryFile(path: string): { day: string } | null;
export function storyItems(records: ReadonlyArray<Record<string, any>>): StoryItem[];
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number;
export function assignChunk(input: { items: StoryItem[]; vectors: ArrayLike<number>[]; neighbours: Array<Array<{ story: string; score: number }>>; min?: number }): Array<{ canonical: string; story: string; isNew: boolean }>;
export function articlesOf(story: Story): StoryArticle[];
export function outletsOf(story: Story): string[];
export function withStoryDerived(story: Story): Story;
export function foldStories(held: Record<string, StoryFile>, items: StoryItem[], assigned: Array<{ canonical: string; story: string }>, opts: { updatedAt: string }): { writes: Array<{ path: string; file: StoryFile }>; added: number; made: number; touched: string[] };
export function wordsDue(story: Story): boolean;
export function promptArticles(story: Story): StoryArticle[];
export function storyPrompt(stories: Story[]): string;
export function applyStoryAnswer(story: Story, part: unknown, opts: { model: string; at: string; publicFigures?: Set<string> }): { story: Story; apart: string[]; refused?: string };
export function peopleOfAnswer(part: unknown): string[];
export function storyProblems(story: unknown): string[];
export function storyCard(story: Story, opts?: { articles?: number }): StoryCard;
export function topScore(story: Story, now: number): number;
export function isShown(story: Story): boolean;
export function rankTop(stories: Story[], opts: { now: number; section?: string | null; place?: string | null; k?: number }): Story[];
export function followSets(follows: Follow[] | undefined): { topics: Set<string>; places: Set<string>; sources: Set<string>; entities: Set<string>; sections: Set<string>; stories: Set<string> };
export function followsMatched(story: Story, follows: Follow[] | undefined): Array<{ kind: string; value: string; label: string | null }>;
export function recommend(stories: Story[], profile: Profile, opts: { now: number; k?: number }): Array<{ story: Story; score: number; why: Why }>;
export function storyTrace(story: Story, at: string): StoryTrace;
export function tidyHeadline(raw: unknown): string;
