"use client";
/**
 * ONE PARAMETER PROBLEM, rendered under the field it belongs to.
 *
 * Its own component with its own namespace (`editors.cam.problem`) rather than a helper in each panel,
 * because a problem is ONE fact and it should have one spelling. The machine's ceilings are checked in
 * the left rail and an operation's numbers in the right, against the same bounds table, so "must be
 * between 0.1 and 50" appearing twice in the catalogs would be two strings to keep in step and two
 * chances for a translator to make them disagree.
 *
 * The `from-server` case is deliberately NOT translated. `POST /fab/cam` answers a bad parameter with a
 * sentence, that Worker holds no locale, and it is the authority — paraphrasing an authority is how two
 * systems come to disagree in public. Everything this workspace can check for itself is checked locally
 * and rendered from a code, which is the case that matters: it fires at the keystroke, before any upload.
 */
import type { CamProblem } from "@commandagi/fab/cam/cam-params";
import { useTranslations } from "./messages";

export function ProblemText({ problem }: { problem: CamProblem }) {
  const t = useTranslations("editors.cam.problem");
  let text: string;
  switch (problem.code) {
    case "not-a-number":
      text = t("not-a-number");
      break;
    case "out-of-range":
      text = t("out-of-range", { min: problem.min, max: problem.max });
      break;
    case "not-an-integer":
      text = t("not-an-integer");
      break;
    case "plunge-over-feed":
      text = t("plunge-over-feed", { plunge: problem.plunge, feed: problem.feed });
      break;
    case "from-server":
      // Verbatim. See the header.
      text = problem.detail;
      break;
  }
  return (
    <span className="text-bad mt-1 block text-[12px] leading-4" role="alert">
      {text}
    </span>
  );
}
