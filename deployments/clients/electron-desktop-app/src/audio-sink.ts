/**
 * The Electron **audio sink** — plays `say`/`play_audio` out of the machine's speaker via a hidden,
 * offscreen BrowserWindow (Chromium plays https + data: audio natively, cross-platform, no OS player
 * shelling). Implements the host-core `AudioSink` shape structurally: `play()` resolves with the clip's
 * real duration (from the media element) so host-core ducks the mic + drives a presented face's mouth
 * for exactly that long; `say()` uses the Web Speech API as the embodiment-local TTS fallback when the
 * server produced no synth clip.
 */
import { BrowserWindow } from "electron";

const PLAYER_HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>
(function(){
  var cur=null;
  window.__play=function(url){
    return new Promise(function(resolve){
      try{ if(cur){cur.pause();cur=null;} }catch(e){}
      var a=new Audio(url);cur=a;var done=false;
      function fin(ms){if(done)return;done=true;resolve(ms||0);}
      a.addEventListener('loadedmetadata',function(){ if(isFinite(a.duration)) fin(Math.round(a.duration*1000)); });
      a.addEventListener('ended',function(){cur=null;});
      a.addEventListener('error',function(){fin(0);});
      a.play().then(function(){ setTimeout(function(){ fin(isFinite(a.duration)?Math.round(a.duration*1000):0); },400); }).catch(function(){fin(0);});
    });
  };
  window.__stop=function(){try{if(cur){cur.pause();cur=null;}}catch(e){} try{speechSynthesis.cancel();}catch(e){} return true;};
  window.__say=function(text,voice){
    return new Promise(function(resolve){
      try{
        var u=new SpeechSynthesisUtterance(text);
        if(voice){var vs=speechSynthesis.getVoices();for(var i=0;i<vs.length;i++){if(vs[i].name.toLowerCase().indexOf(String(voice).toLowerCase())>=0){u.voice=vs[i];break;}}}
        u.onend=function(){resolve(0);};u.onerror=function(){resolve(0);};
        speechSynthesis.speak(u);
        // rough fallback duration if onend never fires
        setTimeout(function(){resolve(Math.max(800,Math.round(text.length/14*1000)));},Math.max(1200,text.length/14*1000+500));
      }catch(e){resolve(0);}
    });
  };
})();
</script></body></html>`;

export class DesktopAudioSink {
  private win: BrowserWindow | null = null;

  available(): boolean {
    return true;
  }

  private ensure(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    this.win = new BrowserWindow({
      show: false,
      width: 1,
      height: 1,
      webPreferences: {
        contextIsolation: false,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    void this.win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PLAYER_HTML)}`);
    return this.win;
  }

  private async call<T>(js: string, fallback: T): Promise<T> {
    const win = this.ensure();
    try {
      if (win.webContents.isLoading())
        await new Promise<void>((r) => win.webContents.once("did-finish-load", () => r()));
      return (await win.webContents.executeJavaScript(js)) as T;
    } catch {
      return fallback;
    }
  }

  /** Play a clip (`{ url?|base64, mime?, format? }`); returns `{ durationMs }` from the media element. */
  async play(req: Record<string, unknown>): Promise<{ durationMs?: number }> {
    let url = typeof req.url === "string" ? req.url : "";
    if (!url && typeof req.base64 === "string" && req.base64)
      url = `data:${(req.mime as string) || "audio/mpeg"};base64,${req.base64}`;
    if (!url) return {};
    const durationMs = await this.call<number>(`window.__play(${JSON.stringify(url)})`, 0);
    return { durationMs: durationMs || undefined };
  }

  /** Embodiment-local TTS fallback via the Web Speech API. */
  async say(text: string, opts?: { voice?: string }): Promise<{ durationMs?: number }> {
    if (!text) return {};
    const durationMs = await this.call<number>(
      `window.__say(${JSON.stringify(text)}, ${JSON.stringify(opts?.voice ?? "")})`,
      0,
    );
    return { durationMs: durationMs || undefined };
  }

  stop(): void {
    if (this.win && !this.win.isDestroyed())
      this.win.webContents.executeJavaScript("window.__stop && window.__stop()").catch(() => {});
  }

  dispose(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}
