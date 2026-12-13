/** One line of an answer streamed body by body, its `end` line naming where it ran as `ran` does (`{ kernel, build, place }`). */
export declare function placedLine(line: string, kernel: "3d" | "fea" | "slicer" | "flow", place: "page" | "local" | "cloud"): string;
