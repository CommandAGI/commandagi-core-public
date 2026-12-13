/**
 * CommandAGI hosted browser runtime — one Chromium tab as a session surface (docs/SURFACES.md §2c).
 *
 * A DUMB EXECUTOR: connects to the session DO as a runtime, streams `tab` frames + `dom-v1` text
 * artifacts up, and executes the `{type:"control", action, payload}` messages the DO pushes down. It
 * does NOT think — the DO owns the agent loop; navigation = a `control` `exec` with a URL (there is no OS).
 */
import { chromium } from "playwright";
import WebSocket from "ws";
import { CONTROL_ACTIONS, CONTROL_SCHEMAS, validateBrowserControl } from "./control-contract.mjs";
import { SourceTriggerGate } from "./source-trigger-gate.mjs";
// The ONE producer of the runtime control-URL query string (`runtime=1&role=agent&token=…`) —
// vendored byte-for-byte from packages/runtime/host-core/src/control-url.mjs in the parent monorepo, since
// this service is not a pnpm workspace member. See src/vendor/README.md and
// scripts/checks/check-runtime-control-url.mjs (parent repo) for how that copy is kept honest.
import { runtimeControlUrl } from "./vendor/control-url.mjs";

const CONTROL_URL = process.env.COMMANDAGI_CONTROL_URL;
const TOKEN = process.env.COMMANDAGI_TOKEN;
const EMBODIMENT_ID = process.env.COMMANDAGI_EMBODIMENT_ID ?? "";
const START_URL = process.env.COMMANDAGI_START_URL ?? "https://www.google.com";
if (!CONTROL_URL || !TOKEN) throw new Error("COMMANDAGI_CONTROL_URL / COMMANDAGI_TOKEN required");

const VIEW = { width: 1280, height: 720 };
const FRAME_MS = 1200;
const DOM_MS = 3000;

console.log(`[browser-runtime] starting — control=${CONTROL_URL.split("?")[0]} start=${START_URL}`);
let page = null;
let launchError = "";
try {
  const browser = await chromium.launch({ headless: true, args: ["--disable-dev-shm-usage"] });
  page = await (await browser.newContext({ viewport: VIEW })).newPage();
  await page.goto(START_URL).catch(() => {});
  console.log("[browser-runtime] chromium up");
} catch (e) {
  // Connect anyway and say WHY on the session — a silent crashloop is undebuggable from the DO side.
  launchError = String(e).slice(0, 300);
  console.error("[browser-runtime] chromium launch failed:", launchError);
}

const notes = [];
const sourceTriggerGate = new SourceTriggerGate();
const note = (t) => {
  notes.push(t);
  if (notes.length > 8) notes.splice(0, notes.length - 8);
};

function wsUrl() {
  const base = CONTROL_URL.replace("https://", "wss://").replace("http://", "ws://");
  return runtimeControlUrl(base, TOKEN);
}

const send = (ws, obj) => {
  try {
    const routed = sourceTriggerGate.gateMessage(obj);
    if (routed === null) return false;
    ws.send(JSON.stringify(routed));
    return true;
  } catch {
    /* socket flux */
    return false;
  }
};

/** dom-v1 — the whole page as text (title/url + readable text + interactables). */
async function domV1(cap = 12_000) {
  if (!page) return null;
  try {
    return await page.evaluate((textCap) => {
      const els = [...document.querySelectorAll("a,button,input,select,textarea")]
        .slice(0, 120)
        .map((el) => ({
          t: el.tagName.toLowerCase(),
          text: (el.innerText || el.value || el.placeholder || "").trim().slice(0, 80),
          href: (el.href || "").slice(0, 2048) || undefined,
        }))
        .filter((e) => e.text);
      const text = document.body?.innerText ?? "";
      return {
        title: document.title.slice(0, 512),
        url: location.href.slice(0, 2048),
        text: text.length > textCap ? text.slice(0, textCap) + "…(truncated)" : text,
        interactables: els,
      };
    }, cap);
  } catch {
    return null;
  }
}

/** Execute one think/control action on the tab. Desktop vocabulary, browser semantics. */
async function execute(a) {
  if (!page) return { ok: false, error: "browser is unavailable" };
  const t = a.type ?? a.action;
  try {
    if (t === "click") await page.mouse.click(Number(a.x ?? 0), Number(a.y ?? 0));
    else if (t === "double_click") await page.mouse.dblclick(Number(a.x ?? 0), Number(a.y ?? 0));
    else if (t === "right_click")
      await page.mouse.click(Number(a.x ?? 0), Number(a.y ?? 0), { button: "right" });
    else if (t === "move") await page.mouse.move(Number(a.x ?? 0), Number(a.y ?? 0));
    else if (t === "type") await page.keyboard.type(String(a.text ?? ""), { delay: 12 });
    else if (t === "key") {
      // xdotool-style combos → playwright: "ctrl+l" → "Control+l", "Return" → "Enter".
      const combo = String(a.key ?? "")
        .split("+")
        .map(
          (k) =>
            ({
              ctrl: "Control",
              alt: "Alt",
              shift: "Shift",
              super: "Meta",
              Return: "Enter",
              Escape: "Escape",
            })[k] ?? k,
        )
        .join("+");
      if (combo) await page.keyboard.press(combo);
    } else if (t === "scroll") await page.mouse.wheel(0, Number(a.dy ?? 3) * 60);
    else if (t === "wait") await page.waitForTimeout(600);
    else if (t === "exec") {
      // No OS here — exec is the navigation verb. URLs go to goto; back/forward/reload work too.
      const cmd = String(a.command ?? "").trim();
      if (/^https?:\/\//.test(cmd)) await page.goto(cmd, { timeout: 20_000 });
      else if (cmd === "back") await page.goBack();
      else if (cmd === "forward") await page.goForward();
      else if (cmd === "reload") await page.reload();
      else
        return { ok: false, error: "exec accepts only an http(s) URL, back, forward, or reload" };
    } else return { ok: false, error: `unsupported browser action: ${String(t)}` };
    return { ok: true };
  } catch (e) {
    note(`[${t} error] ${String(e).slice(0, 120)}`);
    return { ok: false, error: String(e).slice(0, 300) };
  }
}

async function run() {
  for (;;) {
    const ws = new WebSocket(wsUrl(), { headers: { "User-Agent": "commandagi-runtime/1.0" } });
    await new Promise((resolve) => {
      let lastDom = "";
      ws.on("open", () => {
        send(ws, { type: "status", status: "live" });
        send(ws, {
          type: "channels",
          channels: [
            {
              channelId: "tab",
              label: "Browser tab",
              kind: "tab",
              modality: "visual",
              capabilities: ["visual"],
            },
          ],
        });
        send(ws, {
          type: "controls",
          controls: [
            {
              channelId: "tab",
              kind: "tab",
              label: "Browser tab",
              actions: CONTROL_ACTIONS,
              payloadSchema: CONTROL_SCHEMAS,
            },
          ],
        });
        send(ws, {
          type: "agent_message",
          text: launchError
            ? `Browser runtime up but chromium failed: ${launchError}`
            : `Browser surface online — ${START_URL}`,
        });
      });
      const frameTimer = setInterval(async () => {
        if (!page) return;
        try {
          const jpeg = await page.screenshot({ type: "jpeg", quality: 70 });
          send(ws, {
            type: "frame",
            channelId: "tab",
            kind: "tab",
            url: `data:image/jpeg;base64,${jpeg.toString("base64")}`,
            w: VIEW.width,
            h: VIEW.height,
          });
        } catch {
          /* navigation in flight */
        }
      }, FRAME_MS);
      const domTimer = setInterval(async () => {
        const dom = await domV1();
        const encoded = dom ? JSON.stringify(dom) : "";
        if (dom && encoded !== lastDom) {
          lastDom = encoded;
          send(ws, {
            type: "data",
            channelId: "tab",
            kind: "tab",
            format: "dom-v1",
            url: `data:application/json;base64,${Buffer.from(encoded, "utf8").toString("base64")}`,
          });
        }
      }, DOM_MS);
      ws.on("message", (raw) => {
        let m;
        try {
          m = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (m.type === "config") {
          if (Object.hasOwn(m, "triggers"))
            sourceTriggerGate.setTriggers(m.triggers, EMBODIMENT_ID);
          return;
        }
        // The DO owns the loop; this runtime executes only its exact declared tab controls and
        // acknowledges after Playwright has applied (or refused) the operation.
        if (m.type === "control") {
          void (async () => {
            const payload =
              m.payload && typeof m.payload === "object" && !Array.isArray(m.payload)
                ? { ...m.payload }
                : m.payload;
            const payloadAddress =
              payload && typeof payload === "object" ? payload.channelId : undefined;
            const address = m.channelId ?? payloadAddress;
            if (payload && typeof payload === "object" && !Array.isArray(payload))
              delete payload.channelId;
            const conflictingAddress =
              m.channelId !== undefined &&
              payloadAddress !== undefined &&
              m.channelId !== payloadAddress;
            const admitted =
              address === "tab" && !conflictingAddress
                ? validateBrowserControl(m.action, payload)
                : { ok: false, error: "browser control is not declared at that address" };
            // A member's call starts here (docs/agent-clis.md § what a thread shows): the thread's line of it runs until its action_result.
            if (admitted.ok && m.call && typeof m.requestId === "string" && m.requestId)
              send(ws, { type: "actuator", action: m.action, call: m.call, running: true });
            const result = admitted.ok
              ? await execute({ ...admitted.payload, type: m.action })
              : admitted;
            if (typeof m.requestId === "string" && m.requestId)
              send(ws, { type: "action_result", requestId: m.requestId, action: m.action, result });
          })();
        }
      });
      // A rejected handshake (bad/expired token, wrong role, world/thread mismatch, …) used to vanish
      // completely here: `ws` emits `unexpected-response` for a non-101 HTTP reply, which had NO
      // listener at all, and `error` for a transport failure, which had a listener that swallowed it —
      // neither ever called `resolve()`, so the `for (;;)` reconnect loop above never advanced past its
      // very first `await`, and this runtime hung forever with no log line, no retry, and no crash. This
      // is the identical silent-failure shape the cloud's simulation host once shipped — see
      // docs/records/findings/2026-09-09-cloud-sim-runtime-never-connects-in-dev-zero-state-frames.md and
      // docs/records/findings/2026-09-09-runtime-control-url-eight-hand-spellings-one-owner.md. `settle()` is
      // shared by all three exit events (`close`/`unexpected-response`/`error`) and idempotent, since a
      // transport `error` is typically followed by a `close` for the same failure and both must not
      // each schedule their own reconnect.
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        clearInterval(frameTimer);
        clearInterval(domTimer);
        setTimeout(resolve, 2000);
      };
      ws.on("close", settle);
      ws.on("unexpected-response", (_req, res) => {
        let body = "";
        res.on("data", (chunk) => {
          if (body.length < 2000) body += chunk.toString("utf8");
        });
        res.on("end", () => {
          console.error(
            `[browser] control connection REFUSED by ${CONTROL_URL.split("?")[0]}: HTTP ${res.statusCode} ${body.slice(0, 500)}`,
          );
          settle();
        });
      });
      ws.on("error", (err) => {
        console.error(`[browser] control connection ERROR: ${String(err)}`);
        settle();
      });
    });
  }
}

await run();
