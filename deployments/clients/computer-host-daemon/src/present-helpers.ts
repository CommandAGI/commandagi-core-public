/**
 * Host-node-local **scene host** HTML — a self-contained, opaque page that renders any presence
 * {@link Scene} (face/canvas/whiteboard/media/html/mirror), driven by `window.__applyScene(scene)` +
 * `__faceLevel` / `__whiteboardOp` / `__mirrorFrame`.
 *
 * Why a local copy (not `@commandagi/core`'s SCENE_HOST_HTML): background-service deliberately takes NO
 * dependency on `@commandagi/core`. To stay dependency-free AND avoid duplicating the
 * three separate renderer blobs, this is one compact document that inlines minimal face/whiteboard/
 * canvas drawing directly. It renders the same scenes the core scene host does; keep them behaviorally
 * in sync. Loaded by the Linux present helper (present.ts) in a WebKit2 WebView.
 */
export const SCENE_HOST_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#0b0b0c;font-family:sans-serif}
#c{position:fixed;inset:0;width:100vw;height:100vh}
#m{position:fixed;inset:0;width:100vw;height:100vh;object-fit:contain;display:none;background:#000}
#h{position:fixed;inset:0;border:0;width:100vw;height:100vh;display:none;background:#fff}
</style></head><body>
<canvas id="c"></canvas><img id="m"/><iframe id="h" sandbox="allow-scripts allow-same-origin"></iframe>
<script>
(function(){
  var canvas=document.getElementById('c'),ctx=canvas.getContext('2d');
  var mimg=document.getElementById('m'),hframe=document.getElementById('h');
  var scene={kind:'none'},level=0,target=0,lastLevelAt=0,t0=0,raf=0,wb={width:1280,height:720,ops:[]};
  function fit(){var dpr=window.devicePixelRatio||1;canvas.width=Math.round(innerWidth*dpr);canvas.height=Math.round(innerHeight*dpr);}
  function hide(){mimg.style.display='none';hframe.style.display='none';canvas.style.display='none';}
  function stopRaf(){if(raf){cancelAnimationFrame(raf);raf=0;}}
  function setScene(s){
    s=s||{};scene=s;stopRaf();hide();
    var bg=(s.style&&s.style.background)||s.background||(s.kind==='whiteboard'?'#fafafa':s.kind==='media'||s.kind==='mirror'?'#000':s.kind==='html'?'#fff':'#0b0b0c');
    document.body.style.background=bg;
    if(s.kind==='media'){mimg.style.display='block';mimg.src=s.url||'';mimg.style.objectFit=s.fit||'contain';}
    else if(s.kind==='mirror'){mimg.style.display='block';mimg.src='';}
    else if(s.kind==='html'){hframe.style.display='block';hframe.srcdoc=String(s.html||'');}
    else if(s.kind==='canvas'){var p=s.program||{};if(typeof p.svg==='string'&&p.svg){mimg.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(p.svg);mimg.style.display='block';}}
    else if(s.kind==='whiteboard'){canvas.style.display='block';fit();redrawWb();}
    else if(s.kind==='face'){canvas.style.display='block';fit();t0=0;raf=requestAnimationFrame(drawFace);}
  }
  // ── face ──
  function drawFace(ts){
    if(scene.kind!=='face'){return;}
    if(!t0)t0=ts;var t=(ts-t0)/1000;
    if(ts-lastLevelAt>180)target=0;level+=(target-level)*0.35;
    var st=scene.style||{},fg=st.color||'#f5f5f7',ac=st.accent||fg,bg=st.background||'#0b0b0c',exp=scene.expression||'neutral';
    var W=canvas.width,H=canvas.height,cx=W/2,cy=H*0.46,u=Math.min(W,H)/10;
    ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle=bg;ctx.fillRect(0,0,W,H);
    var breathe=Math.sin(t*1.6)*u*0.04,ex=u*2.1,ey=cy-u*0.6+breathe,er=u*0.62;
    ctx.fillStyle=fg;
    for(var s=-1;s<=1;s+=2){var x=cx+s*ex,y=ey;ctx.beginPath();ctx.arc(x,y,er,0,Math.PI*2);ctx.fill();ctx.fillStyle=bg;ctx.beginPath();ctx.arc(x,y,er*0.42,0,Math.PI*2);ctx.fill();ctx.fillStyle=ac;ctx.beginPath();ctx.arc(x,y,er*0.2,0,Math.PI*2);ctx.fill();ctx.fillStyle=fg;}
    var mw=u*2.4,my=cy+u*2.2+breathe,open=u*(0.15+level*1.7),smile=exp==='happy'?u*0.9:exp==='sad'?-u*0.7:u*0.15;
    ctx.strokeStyle=ac;ctx.fillStyle=ac;ctx.lineWidth=u*0.22;ctx.lineCap='round';
    if(exp==='surprised'||level>0.06){ctx.beginPath();ctx.ellipse(cx,my,mw*0.5,Math.max(u*0.2,open),0,0,Math.PI*2);ctx.fill();}
    else{ctx.beginPath();ctx.moveTo(cx-mw*0.5,my);ctx.quadraticCurveTo(cx,my+smile,cx+mw*0.5,my);ctx.stroke();}
    if(st.name){ctx.fillStyle=fg;ctx.font=(u*0.9)+'px sans-serif';ctx.textAlign='center';ctx.globalAlpha=0.85;ctx.fillText(st.name,cx,H-u*0.9);ctx.globalAlpha=1;}
    raf=requestAnimationFrame(drawFace);
  }
  // ── canvas: a drawing, as the SVG the api worker rendered from it (shown as an image: it runs nothing) ──
  // ── whiteboard ──
  function drawWbOp(o){if(!o)return;ctx.save();var color=o.color||'#111',w=o.width||3;ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=w;ctx.lineCap='round';ctx.lineJoin='round';
    if(o.op==='stroke'){var p=o.points||[];if(p.length){ctx.beginPath();ctx.moveTo(p[0][0],p[0][1]);for(var i=1;i<p.length;i++)ctx.lineTo(p[i][0],p[i][1]);ctx.stroke();}}
    else if(o.op==='text'){ctx.font=o.font||'28px sans-serif';ctx.textBaseline='top';ctx.fillText(o.text,o.x,o.y);}
    else if(o.op==='rect'){if(o.fill)ctx.fillRect(o.x,o.y,o.w,o.h);else ctx.strokeRect(o.x,o.y,o.w,o.h);}
    else if(o.op==='line'){ctx.beginPath();ctx.moveTo(o.x1,o.y1);ctx.lineTo(o.x2,o.y2);ctx.stroke();}
    else if(o.op==='circle'){ctx.beginPath();ctx.arc(o.x,o.y,o.r,0,Math.PI*2);o.fill?ctx.fill():ctx.stroke();}
    else if(o.op==='image'){var im=new Image();im.onload=function(){ctx.drawImage(im,o.x,o.y,o.w||im.width,o.h||im.height);};im.src=o.url;}
    ctx.restore();}
  function redrawWb(){var W=canvas.width,H=canvas.height;ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle='#fafafa';ctx.fillRect(0,0,W,H);ctx.setTransform(W/(wb.width||1),0,0,H/(wb.height||1),0,0);for(var i=0;i<wb.ops.length;i++)drawWbOp(wb.ops[i]);}
  window.__applyScene=setScene;
  window.__faceLevel=function(l){target=Math.max(0,Math.min(1,+l||0));lastLevelAt=performance.now?performance.now():Date.now();};
  window.__whiteboardOp=function(o){if(scene.kind!=='whiteboard')return;if(o&&o.op==='clear'){wb.ops=[];redrawWb();}else if(o){wb.ops.push(o);drawWbOp(o);}};
  window.__whiteboardState=function(st){if(st){wb.width=+st.width||wb.width;wb.height=+st.height||wb.height;wb.ops=st.ops||[];}if(scene.kind==='whiteboard')redrawWb();};
  window.__mirrorFrame=function(url){if(scene.kind==='mirror')mimg.src=url||'';};
  window.addEventListener('resize',function(){if(scene.kind==='face'){fit();}else if(scene.kind==='whiteboard'){fit();redrawWb();}});
})();
</script></body></html>`;
