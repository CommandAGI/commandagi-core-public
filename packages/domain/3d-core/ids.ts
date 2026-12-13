import { customAlphabet } from "nanoid";

// Short, URL-safe, collision-resistant ids for document entities.
const gen = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 10);

export type Id = string;

export const newId = (prefix: string): Id => `${prefix}_${gen()}`;
