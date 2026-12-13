/**
 * Presence — the OUTPUT dual of the sensor/surface plane (see docs/architecture/platform/PRESENCE.md).
 *
 * Beyond *seeing* a display (frames) and *acting* on it (clicks/keys/overlay), an agent can be
 * PRESENT in the physical world: it can **present** a scene onto a real display (own the whole
 * surface, not just a transparent layer atop it), **say** words out of a embodiment's speaker, and
 * **play** arbitrary audio. A phone becomes a face; a spare monitor becomes signage; the office TV
 * becomes a shared whiteboard.
 *
 * Two rules (mirroring overlay.ts + docs/architecture/platform/SURFACES.md):
 *   1. Scenes are DATA, not pixels. What an agent presents is a small declarative document
 *      ({@link Scene}) rendered identically by a native window on the physical display AND by a
 *      browser tile for remote viewers — no capture round-trip needed to know what's showing.
 *   2. One announcement, everywhere. A host advertises {@link OutputSpec}s exactly like sensor
 *      channels; targeting, viewer tiles, recording, and the agent affordance light up from the
 *      announcement alone.
 *
 * These are carried as host `control` actions (like overlay), NOT input actions — the host routes
 * them to a native renderer / audio sink, never to the InputAdapter. Kept dependency-light so the
 * shapes can be validated everywhere (worker, Electron, RN).
 */
// @raw-canvas-ok: presence chrome (avatars, name tags, cursors) drawn over a live stream. Not an
//   authored document; see the scope rule in docs/architecture/platform/GRAPHICS_2D.md.
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import { OverlayProgram, OVERLAY_PAGE_HTML } from "./overlay";

// ─── control action names (host `control` verbs) ─────────────────────────────

/** Own a display with an opaque {@link Scene} (kiosk/fullscreen). */
export const PRESENT_ACTION = "present";
/** Hand a presented display back (stop owning it). */
export const PRESENT_STOP_ACTION = "present_stop";
/** Speak text out of a embodiment speaker (server-TTS clip or embodiment-local TTS). */
export const SAY_ACTION = "say";
/** Play a ready-made audio clip out of a embodiment speaker. */
export const PLAY_AUDIO_ACTION = "play_audio";

// ─── outputs (the enumeration a host announces alongside sensor channels) ────

/** The kind of a physical OUTPUT a host can drive — the dual of a sensor `kind`. */
export const OutputKind = lazySchema(() => z.enum(["display", "speaker"]));
export type OutputKind = z.infer<typeof OutputKind>;

/** Conventional output ids the first-party UI knows how to reason about (open string in practice). */
export const KNOWN_OUTPUT_KINDS = ["display", "speaker"] as const;

/**
 * One physical output a host advertises (a monitor, an external HDMI/AirPlay screen, the phone's own
 * screen, a speaker). Announced on connect and re-announced on hotplug; inert until the owner enables
 * it (docs/architecture/platform/PRESENCE.md §6). The dual of {@link import("./ontology").SensorChannel}.
 */
export const OutputSpec = lazySchema(() => z.object({
  /** Unique within the embodiment, e.g. "display:0", "display:hdmi-1", "screen" (phone's own), "speaker:default". */
  outputId: z.string(),
  kind: OutputKind,
  label: z.string(),
  /** Display pixel size (displays only). */
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  /** Embodiment pixel ratio / backing scale (displays only). */
  scale: z.number().positive().optional(),
  /** A plugged/cast/second screen vs a built-in one — external outputs default to owner-gated OFF. */
  external: z.boolean().optional(),
  /** The primary / currently-streamed display (its frames are what the agent already sees). */
  primary: z.boolean().optional(),
}));
export type OutputSpec = z.infer<typeof OutputSpec>;

// ─── faces ───────────────────────────────────────────────────────────────────

/** A coarse facial expression the agent can set on a `face` scene. */
export const FaceExpression = lazySchema(() => z.enum([
  "neutral",
  "attentive",
  "thinking",
  "happy",
  "surprised",
  "sad",
]));
export type FaceExpression = z.infer<typeof FaceExpression>;

/** Visual styling for a `face` scene (all optional; sensible monochrome defaults in the renderer). */
export const FaceStyle = lazySchema(() => z.object({
  /** Background fill (CSS color). Default near-black. */
  background: z.string().optional(),
  /** Face/feature stroke+fill color (CSS color). Default near-white. */
  color: z.string().optional(),
  /** Accent used for the mouth/iris (CSS color). Default = `color`. */
  accent: z.string().optional(),
  /** Optional name shown as a lower-third label. */
  name: z.string().optional(),
}));
export type FaceStyle = z.infer<typeof FaceStyle>;

// ─── scenes (the content model — a discriminated union, all self-contained) ──

/**
 * A `Scene` is what an agent PRESENTS onto an output. Every kind renders identically from a native
 * webview on the physical display and from the browser PresenceViewer tile — because it's data, not a
 * captured image. See docs/architecture/platform/PRESENCE.md §2c.
 */
export const Scene = lazySchema(() => z.discriminatedUnion("kind", [
  /** A drawing (the overlay's program: a `<drawing>` op graph or its code) on an OPAQUE background (charts, diagrams). */
  z.object({
    kind: z.literal("canvas"),
    program: OverlayProgram,
    /** Opaque background behind the canvas (CSS color). Default near-black. */
    background: z.string().optional(),
  }),
  /** An animated face whose mouth is driven by live `say` playback — robot head / store greeter. */
  z.object({
    kind: z.literal("face"),
    /** Voice hint (one of {@link import("./models").VOICES}); the actual voice is chosen by `say`. */
    voice: z.string().optional(),
    expression: FaceExpression.optional(),
    style: FaceStyle.optional(),
  }),
  /** Bind to a whiteboard stream (§ whiteboards) — strokes from any participant appear live. */
  z.object({
    kind: z.literal("whiteboard"),
    /** The whiteboard channel id on this thread whose op-log to replay. */
    channelId: z.string(),
    /** Board background (CSS color). Default near-white. */
    background: z.string().optional(),
  }),
  /** Full-bleed image/video from R2/Drive/https — signage, demo loops. */
  z.object({
    kind: z.literal("media"),
    url: z.string(),
    /** object-fit for the media. Default "contain". */
    fit: z.enum(["contain", "cover", "fill"]).optional(),
    loop: z.boolean().optional(),
    /** Video only — start muted (default true; autoplay policies block unmuted). */
    muted: z.boolean().optional(),
    background: z.string().optional(),
  }),
  /** Live frames of any existing surface (a camera/doc/terminal) shown on a physical display. */
  z.object({
    kind: z.literal("mirror"),
    embodimentId: z.string(),
    channelId: z.string(),
    /** Source thread (defaults to this thread). */
    threadId: z.string().optional(),
    background: z.string().optional(),
  }),
  /** Escape hatch: a self-contained HTML doc (strict CSP, no external fetch) — dashboards, menus, QR. */
  z.object({
    kind: z.literal("html"),
    html: z.string().max(500_000),
    background: z.string().optional(),
  }),
  /**
   * A React/TSX component the agent authored — for when it would rather communicate through a small app
   * than a static page. `source` is transpiled + mounted in the scene host (default export or a top-level
   * `App`). BEST-EFFORT: the React/Babel runtime is fetched at render time, so it needs a networked
   * on-embodiment browser; offline hosts fall back to a note. Use `html` when you need a guaranteed render.
   */
  z.object({
    kind: z.literal("tsx"),
    source: z.string().max(500_000),
    background: z.string().optional(),
  }),
]));
export type Scene = z.infer<typeof Scene>;

/** A complete `present` program: a scene, an optional target output, and an optional auto-clear. */
export const PresentProgram = lazySchema(() => z.object({
  scene: Scene,
  /** Which output to present on; omitted → the host's primary display. */
  outputId: z.string().optional(),
  /** Auto-clear (hand the display back) this many ms after presenting (omit/0 = until replaced). */
  ttlMs: z.number().nonnegative().optional(),
}));
export type PresentProgram = z.infer<typeof PresentProgram>;

// ─── voice out ────────────────────────────────────────────────────────────────

/** Ask a embodiment to speak text aloud. Server synthesizes a clip when a TTS model is configured; else
 *  the host falls back to embodiment-local TTS with the same request. */
export const SayRequest = lazySchema(() => z.object({
  text: z.string().min(1).max(4_000),
  /** One of {@link import("./models").VOICES}; omitted → the thread/agent default. */
  voice: z.string().optional(),
  /** Which speaker output to use; omitted → the host's default speaker. */
  outputId: z.string().optional(),
  /** Cut off any currently-playing speech before speaking (barge-in). Default true. */
  interrupt: z.boolean().optional(),
}));
export type SayRequest = z.infer<typeof SayRequest>;

/** What actually reaches the host for local TTS (server-synth path sends {@link PlayAudioRequest}). */
export const SayControl = SayRequest;
export type SayControl = SayRequest;

/** Play a ready-made audio clip out of a embodiment speaker. Either an https/data url OR inline base64. */
export const PlayAudioRequest = lazySchema(() => z.object({
  url: z.string().optional(),
  base64: z.string().optional(),
  mime: z.string().optional(),
  /** Codec/container hint (e.g. "mp3", "wav", "opus"). */
  format: z.string().optional(),
  outputId: z.string().optional(),
  loop: z.boolean().optional(),
  interrupt: z.boolean().optional(),
}));
export type PlayAudioRequest = z.infer<typeof PlayAudioRequest>;

// ─── whiteboards (both a Scene and a Surface — stream kind "whiteboard", text form wb-v1) ──

/** The stream kind a whiteboard channel advertises. */
export const WHITEBOARD_KIND = "whiteboard";

/**
 * One whiteboard op — an append-only vector operation. Humans (browser tile) and agents (the
 * `whiteboard` tool / `act`) share this vocabulary; coordinates are in the board's logical space
 * ({@link WhiteboardState.width}/`height`).
 */
export const WhiteboardOp = lazySchema(() => z.discriminatedUnion("op", [
  z.object({ op: z.literal("clear") }),
  z.object({
    op: z.literal("stroke"),
    points: z.array(z.tuple([z.number(), z.number()])).max(20_000),
    color: z.string().optional(),
    width: z.number().optional(),
    /** Author id (participant/agent) for diarization + text form; set server-side when absent. */
    by: z.string().optional(),
  }),
  z.object({
    op: z.literal("text"),
    x: z.number(),
    y: z.number(),
    text: z.string().max(2_000),
    color: z.string().optional(),
    font: z.string().optional(),
    by: z.string().optional(),
  }),
  z.object({
    op: z.literal("image"),
    x: z.number(),
    y: z.number(),
    w: z.number().optional(),
    h: z.number().optional(),
    url: z.string(),
    by: z.string().optional(),
  }),
  z.object({
    op: z.literal("rect"),
    x: z.number(),
    y: z.number(),
    w: z.number(),
    h: z.number(),
    color: z.string().optional(),
    width: z.number().optional(),
    fill: z.boolean().optional(),
    by: z.string().optional(),
  }),
]));
export type WhiteboardOp = z.infer<typeof WhiteboardOp>;

/** The full state of a whiteboard channel: its logical size + the op-log (bounded). */
export const WhiteboardState = lazySchema(() => z.object({
  width: z.number().positive().default(1280),
  height: z.number().positive().default(720),
  ops: z.array(WhiteboardOp).default([]),
}));
export type WhiteboardState = z.infer<typeof WhiteboardState>;

/** Max ops a single board retains in the DO (older strokes fold into the background on overflow). */
export const WHITEBOARD_MAX_OPS = 4_000;

/** The wb-v1 agent text form — a compact, legible summary of a board's vector ops (far better for an
 *  agent than pixels; docs/architecture/platform/SURFACES.md rule: render for humans, text for agents). */
export function whiteboardTextForm(state: WhiteboardState): string {
  const lines: string[] = [`whiteboard ${state.width}x${state.height} — ${state.ops.length} ops`];
  const strokes = state.ops.filter((o) => o.op === "stroke").length;
  if (strokes) lines.push(`${strokes} stroke${strokes === 1 ? "" : "s"}`);
  for (const o of state.ops) {
    if (o.op === "text")
      lines.push(
        `text @(${Math.round(o.x)},${Math.round(o.y)}): ${JSON.stringify(o.text)}${o.by ? ` [${o.by}]` : ""}`,
      );
    else if (o.op === "image") lines.push(`image @(${Math.round(o.x)},${Math.round(o.y)})`);
    else if (o.op === "rect")
      lines.push(
        `rect @(${Math.round(o.x)},${Math.round(o.y)}) ${Math.round(o.w)}x${Math.round(o.h)}`,
      );
    else if (o.op === "clear") lines.push(`— cleared —`);
  }
  return lines.join("\n");
}

// ─── renderers (self-contained HTML docs) ─────────────────────────────────────

/**
 * The **face** renderer — a single self-contained, opaque HTML document that draws an animated face
 * on a canvas. Driven by:
 *   - `window.__applyFace(spec)` — set `{ expression, style: { background, color, accent, name } }`.
 *   - `window.__faceLevel(level)` — 0..1 current mouth-open amplitude (fed from `say` playback so the
 *     mouth moves while it talks). Also accepts `postMessage({__cagiFace:true, spec})` /
 *     `postMessage({__cagiFaceLevel:true, level})`.
 * Idle animation (blink, breathe) runs on its own; the mouth smooths toward the last level and relaxes
 * to closed when audio stops. Keep it ES5-ish + dependency-free so it runs anywhere with zero build.
 */
export const FACE_RENDERER_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#0b0b0c}
#c{display:block;width:100vw;height:100vh}
</style></head><body><canvas id="c"></canvas><script>
(function(){
  var canvas=document.getElementById('c'),ctx=canvas.getContext('2d');
  var spec={expression:'neutral',style:{}},targetLevel=0,level=0,lastLevelAt=0,blink=1,nextBlink=0,t0=0;
  function fit(){var dpr=window.devicePixelRatio||1;canvas.width=Math.max(1,Math.round((canvas.clientWidth||1)*dpr));canvas.height=Math.max(1,Math.round((canvas.clientHeight||1)*dpr));}
  function col(){var s=spec.style||{};return {bg:s.background||'#0b0b0c',fg:s.color||'#f5f5f7',ac:s.accent||s.color||'#f5f5f7',name:s.name||''};}
  function draw(ts){
    if(!t0)t0=ts;var t=(ts-t0)/1000;
    // amplitude decay when no fresh level arrives (audio ended)
    if(ts-lastLevelAt>180)targetLevel=0;
    level+=(targetLevel-level)*0.35;
    // blink scheduler
    if(ts>nextBlink){nextBlink=ts+1800+Math.random()*3200;blink=0;}
    if(blink<1)blink=Math.min(1,blink+0.12); else if(ts>nextBlink-140)blink=Math.max(0.05,blink-0.2);
    var c=col(),W=canvas.width,H=canvas.height,cx=W/2,cy=H*0.46,u=Math.min(W,H)/10;
    ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle=c.bg;ctx.fillRect(0,0,W,H);
    var breathe=Math.sin(t*1.6)*u*0.04;
    var ex=u*2.1,ey=cy-u*0.6+breathe,er=u*0.62;
    var exp=spec.expression||'neutral';
    var browRaise=exp==='surprised'?u*0.5:exp==='sad'?-u*0.15:exp==='attentive'?u*0.2:0;
    // eyes
    ctx.fillStyle=c.fg;
    for(var s=-1;s<=1;s+=2){
      var x=cx+s*ex, y=ey;
      var open=(exp==='surprised')?1:blink;
      ctx.save();ctx.translate(x,y);ctx.scale(1,Math.max(0.06,open));
      ctx.beginPath();ctx.arc(0,0,er,0,Math.PI*2);ctx.fill();ctx.restore();
      // iris
      ctx.fillStyle=c.bg;ctx.beginPath();ctx.arc(x,y,er*0.42*Math.max(0.1,open),0,Math.PI*2);ctx.fill();
      ctx.fillStyle=c.ac;ctx.beginPath();ctx.arc(x,y,er*0.2*Math.max(0.1,open),0,Math.PI*2);ctx.fill();
      ctx.fillStyle=c.fg;
      // brow
      ctx.strokeStyle=c.fg;ctx.lineWidth=u*0.16;ctx.lineCap='round';
      ctx.beginPath();ctx.moveTo(x-er,y-er*1.4-browRaise);ctx.lineTo(x+er,y-er*1.5-browRaise*(exp==='sad'?-1:1));ctx.stroke();
    }
    // mouth: width + open height react to expression + amplitude
    var mw=u*2.4,my=cy+u*2.2+breathe,open=u*(0.15+level*1.7);
    var smile=exp==='happy'?u*0.9:exp==='sad'?-u*0.7:exp==='surprised'?0:u*0.15;
    ctx.strokeStyle=c.ac;ctx.fillStyle=c.ac;ctx.lineWidth=u*0.22;ctx.lineCap='round';ctx.lineJoin='round';
    if(exp==='surprised'||level>0.06){
      ctx.beginPath();ctx.ellipse(cx,my,mw*0.5,Math.max(u*0.2,open),0,0,Math.PI*2);ctx.fill();
    }else{
      ctx.beginPath();ctx.moveTo(cx-mw*0.5,my);ctx.quadraticCurveTo(cx,my+smile,cx+mw*0.5,my);ctx.stroke();
    }
    // name lower-third
    if(c.name){ctx.fillStyle=c.fg;ctx.font=(u*0.9)+'px sans-serif';ctx.textAlign='center';ctx.textBaseline='alphabetic';ctx.globalAlpha=0.85;ctx.fillText(c.name,cx,H-u*0.9);ctx.globalAlpha=1;}
    requestAnimationFrame(draw);
  }
  window.__applyFace=function(s){if(s&&typeof s==='object'){if(s.expression)spec.expression=s.expression;if(s.style)spec.style=s.style;if(s.voice)spec.voice=s.voice;}};
  window.__faceLevel=function(l){targetLevel=Math.max(0,Math.min(1,+l||0));lastLevelAt=performance.now?performance.now():Date.now();};
  window.addEventListener('message',function(ev){var d=ev.data;if(!d)return;if(d.__cagiFace)window.__applyFace(d.spec);else if(d.__cagiFaceLevel)window.__faceLevel(d.level);});
  window.addEventListener('resize',fit);fit();requestAnimationFrame(draw);
  try{parent.postMessage({__cagiFaceReady:true},'*');}catch(e){}
})();
</script></body></html>`;

/**
 * The **whiteboard** renderer — a self-contained opaque HTML document that replays a
 * {@link WhiteboardState} op-log on a canvas. Driven by:
 *   - `window.__applyWhiteboard(state)` — replace + redraw the whole board.
 *   - `window.__whiteboardOp(op)` — append + draw one op.
 * When loaded with `?interactive=1`, pointer strokes are captured and posted to the parent as
 * `postMessage({__cagiWbOp:true, op})` (the browser tile turns those into `whiteboard.op` over the
 * thread socket). On a physical display it runs non-interactive (output only). Also accepts the ops
 * over `postMessage({__cagiWb:true, state})` / `postMessage({__cagiWbOp:true, op})`.
 */
export const WHITEBOARD_RENDERER_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#fafafa;touch-action:none}
#c{display:block;width:100vw;height:100vh;cursor:crosshair}
</style></head><body><canvas id="c"></canvas><script>
(function(){
  var canvas=document.getElementById('c'),ctx=canvas.getContext('2d');
  var st={width:1280,height:720,ops:[]};
  var interactive=/[?&]interactive=1/.test(location.search);
  function fit(){var dpr=window.devicePixelRatio||1;canvas.width=Math.max(1,Math.round((canvas.clientWidth||1)*dpr));canvas.height=Math.max(1,Math.round((canvas.clientHeight||1)*dpr));redraw();}
  function xf(){var lw=st.width||1,lh=st.height||1;ctx.setTransform(canvas.width/lw,0,0,canvas.height/lh,0,0);}
  function clearAll(){ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle='#fafafa';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.restore();xf();}
  function drawOp(o){
    if(!o)return;
    if(o.op==='clear'){clearAll();return;}
    ctx.save();var color=o.color||'#111';var w=o.width||3;
    ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=w;ctx.lineCap='round';ctx.lineJoin='round';
    if(o.op==='stroke'){var p=o.points||[];if(p.length){ctx.beginPath();ctx.moveTo(p[0][0],p[0][1]);for(var i=1;i<p.length;i++)ctx.lineTo(p[i][0],p[i][1]);ctx.stroke();}}
    else if(o.op==='text'){ctx.font=o.font||'28px sans-serif';ctx.textBaseline='top';ctx.fillText(o.text,o.x,o.y);}
    else if(o.op==='rect'){if(o.fill)ctx.fillRect(o.x,o.y,o.w,o.h);else ctx.strokeRect(o.x,o.y,o.w,o.h);}
    else if(o.op==='image'){var im=new Image();im.crossOrigin='anonymous';im.onload=function(){ctx.drawImage(im,o.x,o.y,o.w||im.width,o.h||im.height);};im.src=o.url;}
    ctx.restore();
  }
  function redraw(){clearAll();for(var i=0;i<st.ops.length;i++)drawOp(st.ops[i]);}
  window.__applyWhiteboard=function(s){if(s&&typeof s==='object'){st.width=+s.width||st.width;st.height=+s.height||st.height;st.ops=s.ops||[];}redraw();};
  window.__whiteboardOp=function(o){if(o&&o.op==='clear'){st.ops=[];clearAll();}else if(o){st.ops.push(o);drawOp(o);}};
  window.addEventListener('message',function(ev){var d=ev.data;if(!d)return;if(d.__cagiWb)window.__applyWhiteboard(d.state);else if(d.__cagiWbOp)window.__whiteboardOp(d.op);});
  window.addEventListener('resize',fit);
  if(interactive){
    var drawing=false,pts=[];
    function toLogical(e){var r=canvas.getBoundingClientRect();return [(e.clientX-r.left)/r.width*st.width,(e.clientY-r.top)/r.height*st.height];}
    canvas.addEventListener('pointerdown',function(e){drawing=true;pts=[toLogical(e)];canvas.setPointerCapture(e.pointerId);});
    canvas.addEventListener('pointermove',function(e){if(!drawing)return;var p=toLogical(e);pts.push(p);if(pts.length>=2){ctx.save();ctx.strokeStyle='#111';ctx.lineWidth=3;ctx.lineCap='round';ctx.lineJoin='round';ctx.beginPath();ctx.moveTo(pts[pts.length-2][0],pts[pts.length-2][1]);ctx.lineTo(p[0],p[1]);ctx.stroke();ctx.restore();}});
    function end(){if(!drawing)return;drawing=false;if(pts.length){var op={op:'stroke',points:pts,color:'#111',width:3};st.ops.push(op);try{parent.postMessage({__cagiWbOp:true,op:op},'*');}catch(e){}}pts=[];}
    canvas.addEventListener('pointerup',end);canvas.addEventListener('pointercancel',end);canvas.addEventListener('pointerleave',end);
  }
  fit();
  try{parent.postMessage({__cagiWbReady:true},'*');}catch(e){}
})();
</script></body></html>`;

/**
 * The **scene host** — one opaque, self-contained HTML document that renders ANY {@link Scene} and is
 * loaded identically by every physical-display presenter (Electron present window, background-service native
 * helper, the mobile WebView) and could back the browser tile too. It reuses the exact committed
 * renderers ({@link FACE_RENDERER_HTML} / {@link WHITEBOARD_RENDERER_HTML}, and {@link OVERLAY_PAGE_HTML} for a drawing)
 * by mounting them in child iframes via `srcdoc` + `postMessage`, so there's one renderer per modality,
 * not three copies. API:
 *   - `window.__applyScene(scene)` — mount/replace the scene (face|canvas|whiteboard|media|mirror|html).
 *   - `window.__faceLevel(level)` — 0..1 mouth amplitude for a `face` scene (fed from say playback).
 *   - `window.__whiteboardOp(op)` / `window.__whiteboardState(state)` — live board updates.
 *   - `window.__mirrorFrame(url)` — push a frame for a `mirror` scene.
 * Also accepts each of the above as a `postMessage({__cagiScene|__cagiFaceLevel|__cagiWbOp|__cagiMirror,…})`.
 */
/**
 * The shared **tsx bootstrap** — the loader script both the scene host's `tsx` branch and
 * {@link buildTsxDoc} inject after the source `<textarea id=src>` (with `#root` + `#err` divs). It reads
 * the source, loads a PINNED React + Babel-standalone (so a bad upstream release can't break rendering)
 * with a two-CDN fallback (unpkg → jsdelivr, so a single CDN outage doesn't either), transpiles, and
 * mounts a top-level `App` / `export default App`. BEST-EFFORT: it still fetches the runtime at render
 * time, so it needs a networked on-embodiment browser — `html` is the guaranteed offline page channel.
 * (Truly-offline tsx would mean inlining ~600 KB of Babel into every scene-host doc + the worker bundle;
 * deliberately not done — see docs/architecture/platform/PERIPHERALS.md §9.)
 */
export const TSX_BOOTSTRAP_JS =
  '(function(){var SRC=document.getElementById("src").value.split("export default ").join("");' +
  'function fail(m){var e=document.getElementById("err");if(e)e.textContent="TSX unavailable: "+m;}' +
  'var CDNS=["https://unpkg.com/","https://cdn.jsdelivr.net/npm/"];' +
  'function load(suffix,cb){var i=0;(function attempt(){if(i>=CDNS.length){fail("offline (cannot load "+suffix+")");return;}var s=document.createElement("script");s.src=CDNS[i]+suffix;s.onload=cb;s.onerror=function(){i++;attempt();};document.head.appendChild(s);})();}' +
  'load("react@18.3.1/umd/react.production.min.js",function(){load("react-dom@18.3.1/umd/react-dom.production.min.js",function(){load("@babel/standalone@7.26.4/babel.min.js",function(){' +
  'try{var code=Babel.transform(SRC,{presets:["react","typescript"],filename:"app.tsx"}).code;window.React=React;window.ReactDOM=ReactDOM;(0,eval)(code);var App=window.App;' +
  'if(!App){fail("define a top-level App component (or export default App)");return;}' +
  'ReactDOM.createRoot(document.getElementById("root")).render(React.createElement(App));' +
  "}catch(e){fail(String((e&&e.message)||e));}});});});})();";

export const SCENE_HOST_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#0b0b0c}
#stage{position:fixed;inset:0;display:flex;align-items:center;justify-content:center}
#stage iframe{border:0;width:100%;height:100%;background:transparent}
#stage img,#stage video{max-width:100%;max-height:100%;width:100%;height:100%}
</style></head><body><div id="stage"></div><script>
(function(){
  var FACE=${JSON.stringify(FACE_RENDERER_HTML)};
  var WB=${JSON.stringify(WHITEBOARD_RENDERER_HTML)};
  var OVP=${JSON.stringify(OVERLAY_PAGE_HTML)};
  var stage=document.getElementById('stage');
  var childKind=null, childWin=null;
  function reset(bg){stage.innerHTML='';childWin=null;document.body.style.background=bg||'#0b0b0c';}
  function frame(srcdoc,onload){var f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts allow-same-origin');f.srcdoc=srcdoc;f.onload=function(){childWin=f.contentWindow;if(onload)onload();};stage.appendChild(f);return f;}
  function post(msg){try{if(childWin)childWin.postMessage(msg,'*');}catch(e){}}
  function tsxDoc(src,bg){
    var esc=src.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    return '<!doctype html><html><head><meta charset=utf-8><style>html,body{margin:0;height:100%;background:'+bg+'}#root{width:100%;height:100%}#err{position:fixed;left:8px;bottom:8px;font:14px sans-serif;color:#c00}</style></head><body>'
     +'<div id=root></div><div id=err></div><textarea id=src style="display:none">'+esc+'</textarea><script>'
     +${JSON.stringify(TSX_BOOTSTRAP_JS)}
     +'<\/script></body></html>';
  }
  function applyScene(scene){
    scene=scene||{};var k=scene.kind;childKind=k;
    if(k==='face'){reset((scene.style&&scene.style.background)||'#0b0b0c');frame(FACE,function(){post({__cagiFace:true,spec:{expression:scene.expression,style:scene.style,voice:scene.voice}});});}
    else if(k==='canvas'){reset(scene.background||'#0b0b0c');var svg=String((scene.program&&scene.program.svg)||'');frame(OVP.split('%BG%').join('transparent').split('%SVG%').join(svg.indexOf('<svg')===0?svg:''),function(){});}
    else if(k==='whiteboard'){reset(scene.background||'#fafafa');frame(WB,function(){});}
    else if(k==='media'){reset(scene.background||'#000');var url=scene.url||'';var isVid=/\\.(mp4|webm|ogg|mov|m4v)(\\?|$)/i.test(url);var el;if(isVid){el=document.createElement('video');el.src=url;el.autoplay=true;el.loop=!!scene.loop;el.muted=scene.muted!==false;el.playsInline=true;}else{el=document.createElement('img');el.src=url;}el.style.objectFit=scene.fit||'contain';stage.appendChild(el);}
    else if(k==='html'){reset(scene.background||'#fff');frame(String(scene.html||''),function(){});}
    else if(k==='tsx'){reset(scene.background||'#fff');frame(tsxDoc(String(scene.source||''),scene.background||'#fff'),function(){});}
    else if(k==='mirror'){reset(scene.background||'#000');var im=document.createElement('img');im.id='__mirror';im.style.objectFit='contain';stage.appendChild(im);}
    else{reset('#0b0b0c');}
  }
  window.__applyScene=applyScene;
  window.__faceLevel=function(l){if(childKind==='face')post({__cagiFaceLevel:true,level:l});};
  window.__whiteboardOp=function(op){if(childKind==='whiteboard')post({__cagiWbOp:true,op:op});};
  window.__whiteboardState=function(st){if(childKind==='whiteboard')post({__cagiWb:true,state:st});};
  window.__mirrorFrame=function(url){var im=document.getElementById('__mirror');if(im)im.src=url;};
  window.addEventListener('message',function(ev){var d=ev.data;if(!d)return;if(d.__cagiScene)applyScene(d.scene);else if(d.__cagiFaceLevel)window.__faceLevel(d.level);else if(d.__cagiWbOp)window.__whiteboardOp(d.op);else if(d.__cagiWb)window.__whiteboardState(d.state);else if(d.__cagiMirror)window.__mirrorFrame(d.url);});
  try{parent.postMessage({__cagiSceneHostReady:true},'*');}catch(e){}
})();
</script></body></html>`;

/**
 * Build a self-contained HTML doc that renders an agent-authored TSX/React component (a `tsx` {@link
 * Scene}). BEST-EFFORT: React + Babel are fetched at render time, so it needs a networked on-embodiment
 * browser; offline hosts show a note. Mirrors the scene host's inline `tsxDoc` — used by renderers that
 * build a WebView source directly (e.g. the mobile presenter). Define a top-level `App` component (or
 * `export default App`). `html` is the guaranteed offline page channel.
 */
export function buildTsxDoc(source: string, background = "#fff"): string {
  const esc = source.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return (
    `<!doctype html><html><head><meta charset=utf-8><style>html,body{margin:0;height:100%;background:${background}}#root{width:100%;height:100%}#err{position:fixed;left:8px;bottom:8px;font:14px sans-serif;color:#c00}</style></head><body>` +
    `<div id=root></div><div id=err></div><textarea id=src style="display:none">${esc}</textarea><script>` +
    TSX_BOOTSTRAP_JS +
    `<\/script></body></html>`
  );
}
