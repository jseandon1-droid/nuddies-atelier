/* Nuddies Atelier, design A: the dressing room. Manifest-driven: traits/manifest.json decides
   the categories, their layer order (back to front), the canvas size and the random weights. */
'use strict';
const ROOT='';   // this page sits at the site root
const $=id=>document.getElementById(id);
const el=(tag,cls,text)=>{ const n=document.createElement(tag); if(cls) n.className=cls; if(text!=null) n.textContent=text; return n; };
const still=matchMedia('(prefers-reduced-motion: reduce)');
let M=null, CATS=[], SZ=1000;
const canvas=$('stage'), ctx=canvas.getContext('2d');
ctx.imageSmoothingEnabled=true; ctx.imageSmoothingQuality='high';
const state={}, locked=new Set();
let preview=null, wantSettle=false, active=null;
const past=[], future=[];

// Never upscale art: cap the stage at 1000 device pixels and thumbnails at their 192.
function sizeCaps(){ const r=devicePixelRatio||1, s=document.documentElement.style;
  s.setProperty('--cap',Math.floor(1000/r)+'px'); s.setProperty('--cell',Math.min(96,Math.floor(192/r))+'px'); }
sizeCaps(); addEventListener('resize',sizeCaps);

if(window.parent===window) $('siteNav').hidden=false;
else { $('brandHome').removeAttribute('href'); $('brandHome').removeAttribute('aria-label'); }

// ---- layers ---------------------------------------------------------------
// Full 1000 px layers go through one queue (at most 4 in flight). Priority 0 is what is on the stage
// (or being exported), 1 is the next Surprise me, 2 is a sharp close-up for a small thumbnail.
let _raf=false; function scheduleRender(){ if(_raf)return; _raf=true; requestAnimationFrame(()=>{ _raf=false; render(); }); }
const MAX_FULL=40, PARALLEL=4, jobs=new Map(), pinned=new Map(), thumbs=new Map();
const running=e=>e.im&&!e.ok&&!e.bad;
function need(o, prio){ let e=jobs.get(o.src);
  if(e){ e.prio=Math.min(e.prio,prio); jobs.delete(o.src); jobs.set(o.src,e); }
  else { e={key:o.src,src:o.src,png:o.png,prio}; jobs.set(o.src,e); }
  pump(); return e; }
function start(e){
  const im=e.im=new Image(); im.decoding='async';
  const over=()=>{ if(e.done){ jobs.delete(e.key); if(e.ok) e.done(im); } trim(); pump(); if(!e.done) scheduleRender(); };
  im.onload=()=>{ (im.decode?im.decode():Promise.resolve()).catch(()=>{}).then(()=>{ if(e.im!==im) return; e.ok=true; over(); }); };
  im.onerror=()=>{ if(e.png&&im.src.indexOf(e.png)<0){ im.src=e.png; return; } e.bad=true; over(); };
  im.src=e.src;
}
function abort(e){ if(e.im){ e.im.onload=e.im.onerror=null; e.im.src=''; e.im=null; } }
let holding=false, look='', since=0, holdT=0;   // holding: thumbnails first, full layers wait
function pump(){
  if(holding) return;
  for(;;){
    const all=[...jobs.values()], busy=all.filter(running), urgent=all.some(e=>e.prio===0&&!e.ok&&!e.bad);
    const q=all.filter(e=>!e.im&&!(urgent&&e.prio>0)).sort((a,b)=>a.prio-b.prio)[0];
    if(!q) return;
    if(busy.length>=PARALLEL){ const low=busy.filter(e=>e.prio>q.prio).pop(); if(!low) return; abort(low); }
    start(q);
  }
}
// A new pick drops the downloads nobody is waiting for any more.
function retarget(want){
  const soon=new Set(next?selected(next.roll).map(o=>o.src):[]);
  for(const [k,e] of jobs){
    if(e.done){ if(running(e)&&[...want].some(s=>!(jobs.get(s)||{}).ok)) abort(e); continue; }
    if(want.has(e.src)||pinned.has(e.src)){ e.prio=0; continue; }
    if(e.ok||e.bad){ e.prio=1; continue; }
    if(soon.has(e.src)) e.prio=1; else { abort(e); jobs.delete(k); }
  }
}
function trim(){
  let n=[...jobs.values()].filter(e=>e.ok&&!e.done).length;
  if(n<=MAX_FULL) return;
  const keep=new Set(selected(view()).map(o=>o.src));
  for(const [k,e] of jobs){ if(n<=MAX_FULL) break; if(e.ok&&!keep.has(e.src)&&!pinned.has(e.src)){ jobs.delete(k); n--; } }
}
// Thumbnails stand in on the stage until the full layer lands.
function thumb(o){
  let im=thumbs.get(o.src);
  if(!im){
    if(o.el&&o.el.complete&&o.el.naturalWidth&&o.el.src===o.thumb) return o.el;
    im=new Image(); im.fetchPriority='high'; im.onload=scheduleRender; im.onerror=()=>thumbs.delete(o.src); im.src=o.thumb; thumbs.set(o.src,im);
    if(thumbs.size>160) thumbs.delete(thumbs.keys().next().value);
  }
  return im.complete&&im.naturalWidth?im:null;
}
const snapshot=()=>{ const s={}; CATS.forEach(c=>s[c.name]=state[c.name]); return s; };
const view=()=>preview?Object.assign(snapshot(),{[preview.cat]:preview.i}):snapshot();
const selected=st=>CATS.map(c=>c.options[(st||state)[c.name]]).filter(o=>o&&o.src);
function backdrop(){ const g=ctx.createRadialGradient(SZ/2,SZ*0.42,0,SZ/2,SZ*0.42,SZ*0.75);
  g.addColorStop(0,'#1C1824'); g.addColorStop(1,'#0B0A0F'); ctx.fillStyle=g; ctx.fillRect(0,0,SZ,SZ); }
function composite(ims, st){ const b=CATS.find(c=>c.name==='Background'), o=b&&b.options[(st||state)[b.name]];
  ctx.clearRect(0,0,SZ,SZ); if(!(o&&o.src)) backdrop(); ims.forEach(im=>{ if(im) ctx.drawImage(im,0,0,SZ,SZ); }); }
// Draws at once from whatever is in hand (full layer, else thumbnail) and sharpens as layers arrive.
function render(){
  if(!M) return;
  const st=view(), opts=selected(st);
  retarget(new Set(opts.map(o=>o.src)));
  const key=opts.map(o=>o.src).join('|');
  if(key!==look){ look=key; since=performance.now(); }
  const inHand=o=>{ const e=jobs.get(o.src); return e&&e.ok?e.im:e&&e.bad?false:thumb(o); };
  const soon=opts.map(inHand);
  // On a slow line the thumbnails get the bandwidth to themselves, for at most 2 s.
  clearTimeout(holdT); holding=!pinned.size&&soon.includes(null)&&performance.now()-since<2000;
  if(holding) holdT=setTimeout(render,2050);
  const es=opts.map(o=>need(o,0)), full=es.every(e=>e.ok||e.bad);
  pump();
  $('frame').classList.toggle('loading',!full);
  const ims=opts.map(inHand);
  if(ims.includes(null)) return;            // the previous look stays until every piece can be shown
  composite(ims,st); canvas.dataset.q=full?'full':'thumb'; canvas.dataset.look=opts.map(o=>o.file).join('|'); startThumbs();
  if(wantSettle){ wantSettle=false; settle(); }
  planNext();
}
function settle(){ if(still.matches||!canvas.animate) return;
  canvas.animate([{transform:'scale(1.025)',filter:'brightness(1.22)'},{transform:'scale(1)',filter:'brightness(1)'}],{duration:320,easing:'cubic-bezier(.2,.8,.2,1)'}); }

// ---- history --------------------------------------------------------------
const same=(a,b)=>CATS.every(c=>a[c.name]===b[c.name]);
function commit(to){
  const from=snapshot(); if(same(from,to)) return false;
  past.push(from); if(past.length>200) past.shift(); future.length=0;
  show(to); return true;
}
function show(to){ Object.assign(state,to); preview=null; $('badge').hidden=true; wantSettle=true; sync(); render(); }
function travel(a,b){ if(!a.length) return; b.push(snapshot()); show(a.pop()); }
const undo=()=>travel(past,future), redo=()=>travel(future,past);

// ---- what this device remembers (file names only; checked against the manifest) ---
const KEY='nuddies-atelier-a-build';
function save(){
  const picks={}; CATS.forEach(c=>picks[c.name]=c.options[state[c.name]].file);
  try{ localStorage.setItem(KEY,JSON.stringify({ picks, locked:[...locked], cat:active&&active.name })); }catch(e){}
}
// Returns the category that was open, if it still exists.
function restore(){
  let d=null; try{ d=JSON.parse(localStorage.getItem(KEY)); }catch(e){}
  if(!d||typeof d!=='object') return null;
  CATS.forEach(c=>{
    if(d.picks&&Object.prototype.hasOwnProperty.call(d.picks,c.name)){
      const i=c.options.findIndex(o=>o.file===d.picks[c.name]); if(i>=0) state[c.name]=i;
    }
    if(Array.isArray(d.locked)&&d.locked.includes(c.name)) locked.add(c.name);
  });
  return CATS.find(c=>c.name===d.cat)||null;
}

// ---- random (locked layers are left alone) --
function rnd(){ try{ const a=new Uint32Array(1); crypto.getRandomValues(a); return a[0]/4294967296; }catch(e){ return Math.random(); } }
const wOf=o=>(o&&o.weight!=null)?o.weight:100;
function pick(c){
  const w=c.options.map(wOf), flat=w.every(x=>x===w[0]), cur=state[c.name], n=c.options.length;
  if(flat && n>2){ let j=Math.floor(rnd()*(n-1)); if(j>=cur) j++; return j; }
  let r=rnd()*w.reduce((s,x)=>s+x,0);
  for(let i=0;i<n;i++){ r-=w[i]; if(r<=0) return i; } return n-1;
}
// The next roll is drawn ahead and its art fetched, so Surprise me swaps at once.
let next=null;
const rollKey=()=>CATS.map(c=>state[c.name]+(locked.has(c.name)?'L':'')).join(',');
function roll(){ const r=snapshot(); CATS.forEach(c=>{ if(!locked.has(c.name)) r[c.name]=pick(c); }); return r; }
function planNext(thumbsOnly){
  if(preview) return;
  const key=rollKey(); if(!next||next.key!==key) next={key,roll:roll()};
  selected(next.roll).forEach(o=>{ thumb(o); if(!thumbsOnly) need(o,1); });
}
function surprise(){
  if(!M) return;
  if(CATS.every(c=>locked.has(c.name))){ say('Every layer is locked. Unlock one to shuffle.'); return; }
  const r=(next&&next.key===rollKey())?next.roll:roll(); next=null; commit(r);
}

// ---- wardrobe --------------------------------------------------------------
const NS='http://www.w3.org/2000/svg';
function lockIcon(){ const s=document.createElementNS(NS,'svg'); s.setAttribute('viewBox','0 0 24 24'); s.setAttribute('aria-hidden','true');
  const p=document.createElementNS(NS,'path'); s.appendChild(p); return s; }
const SHUT='M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11', OPEN='M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 6.8-1.2';
// The figure comes first: thumbnails start once the stage is drawn (or after 2.5 s on a bad line).
let thumbsOn=false; const waiting=[];
function startThumbs(){ if(thumbsOn) return; thumbsOn=true; waiting.splice(0).forEach(im=>io.observe(im)); }
const io=new IntersectionObserver(es=>es.forEach(e=>{ if(!e.isIntersecting) return; const im=e.target; io.unobserve(im); im.src=im.dataset.src; }),{rootMargin:'160px'});

// ---- close-up thumbnails ----------------------------------------------------
// Each small piece is framed on its own visible pixels. The bounds are measured once, when idle,
// and remembered. A thumbnail is never scaled past its own pixels: tighter framing uses the layer.
const WHOLE=['Background','Skin'], tileOfImg=new WeakMap(), todo=[];
let bounds={}, boundsKey='', saveT=0, idling=false;
const idle=window.requestIdleCallback?f=>requestIdleCallback(f,{timeout:600}):f=>setTimeout(f,30);
function loadBounds(n){ boundsKey='nuddies-atelier-a-bounds-'+n; try{ bounds=JSON.parse(localStorage.getItem(boundsKey))||{}; }catch(e){ bounds={}; } }
function saveBounds(){ clearTimeout(saveT); saveT=setTimeout(()=>{ try{ localStorage.setItem(boundsKey,JSON.stringify(bounds)); }catch(e){} },900); }
const scratch=document.createElement('canvas'), sx=scratch.getContext('2d',{willReadFrequently:true});
// Returns [x0,y0,x1,y1] as fractions, plus [a,b] when a wide empty column splits the piece in two.
function measure(im){
  const n=im.naturalWidth; scratch.width=scratch.height=n; sx.drawImage(im,0,0);
  const d=sx.getImageData(0,0,n,n).data, cols=new Array(n).fill(0); let y0=n, y1=0;
  for(let y=0;y<n;y++) for(let x=0;x<n;x++) if(d[(y*n+x)*4+3]>40){ cols[x]++; if(y<y0) y0=y; if(y>=y1) y1=y+1; }
  const x0=cols.findIndex(v=>v>0); if(x0<0) return [0,0,1,1];
  let x1=n; while(!cols[x1-1]) x1--;
  const out=[x0/n,y0/n,x1/n,y1/n];
  let best=0, at=0, run=0; for(let x=x0;x<x1;x++){ run=cols[x]?0:run+1; if(run>best){ best=run; at=x-run+1; } }
  if(best>n*0.3) out.push(at/n,(at+best)/n);
  return out;
}
function frameTile(t){
  const im=t.im, o=t.o; if(!im.naturalWidth||im.src!==o.thumb) return;
  const bb=bounds[o.file]; if(!bb){ todo.push(t); pumpTodo(); return; }
  const dev=Math.ceil((t.tile.clientWidth||64)*(devicePixelRatio||1));
  const split=bb.length>4, gap=0.04;
  const w=split?(bb[4]-bb[0])+gap+(bb[2]-bb[5]):bb[2]-bb[0], side=Math.max(w,bb[3]-bb[1])*1.24;
  if(side>=0.95) return;
  const fromThumb=Math.max(side,dev/im.naturalWidth), fromLayer=Math.max(side,dev/SZ);
  if(fromThumb<0.99) draw(t,im,fromThumb);
  if(fromThumb/fromLayer>1.15){ t.side=fromLayer; upio.observe(t.tile); tileOfImg.set(t.tile,t); }
}
function draw(t,src,s){
  const bb=bounds[t.o.file], clamp=v=>Math.max(0,Math.min(1-s,v));
  if(bb.length>4){            // two far-apart halves: bring them together so both can be read
    const n=src.naturalWidth, dev=Math.ceil((t.tile.clientWidth||64)*(devicePixelRatio||1)), k=dev/(s*n);
    const cv=el('canvas'); cv.width=cv.height=dev; const g=cv.getContext('2d'); g.imageSmoothingQuality='high';
    const lw=(bb[4]-bb[0])*n, rw=(bb[2]-bb[5])*n, h=(bb[3]-bb[1])*n, gap=0.04*n;
    const x=(dev-(lw+gap+rw)*k)/2, y=(dev-h*k)/2;
    g.drawImage(src,bb[0]*n,bb[1]*n,lw,h,x,y,lw*k,h*k);
    g.drawImage(src,bb[5]*n,bb[1]*n,rw,h,x+(lw+gap)*k,y,rw*k,h*k);
    t.tile.replaceChildren(cv); return;
  }
  const x=clamp((bb[0]+bb[2])/2-s/2), y=clamp((bb[1]+bb[3])/2-s/2), css=src.style;
  src.className='z'; src.alt=''; src.draggable=false;
  css.width=css.height=(100/s)+'%'; css.left=(-x/s*100)+'%'; css.top=(-y/s*100)+'%';
  if(t.tile.firstChild!==src) t.tile.replaceChildren(src);
}
// Sharp close-ups are fetched only while their tile is near the screen.
const upio=new IntersectionObserver(es=>es.forEach(e=>{
  const t=tileOfImg.get(e.target); if(!t) return; const key='tile:'+t.o.src;
  if(e.isIntersecting){ if(!jobs.has(key)){ jobs.set(key,{key,src:t.o.src,png:t.o.png,prio:2,done:im=>{ upio.unobserve(t.tile); draw(t,im,t.side); }}); pump(); } }
  else { const j=jobs.get(key); if(j){ abort(j); jobs.delete(key); pump(); } }
}),{rootMargin:'80px'});
function pumpTodo(){
  if(idling||!todo.length) return; idling=true;
  idle(dl=>{
    let n=0;
    do{ const t=todo.shift();
      try{ if(!bounds[t.o.file]){ bounds[t.o.file]=measure(t.im); saveBounds(); } frameTile(t); }catch(e){}
    } while(todo.length&&++n<6&&(!dl||!dl.timeRemaining||dl.timeRemaining()>4));
    idling=false; pumpTodo();
  });
}

function buildTabs(){
  CATS.forEach(c=>{
    const wrap=el('div','tab'), b=el('button','pick'), lbl=el('span','lbl'), dot=el('span','dot'), lock=el('button','lock');
    b.type=lock.type='button'; dot.setAttribute('aria-hidden','true');
    lbl.append(el('span',null,c.name),dot);
    b.append(lbl,el('span','num',String(c.options.filter(o=>o.src).length)));
    b.onclick=()=>open(c);
    lock.appendChild(lockIcon());
    lock.onclick=()=>{ locked.has(c.name)?locked.delete(c.name):locked.add(c.name); sync(); planNext();
      say(c.name+(locked.has(c.name)?' locked. Surprise me will leave it alone.':' unlocked.')); };
    wrap.append(b,lock); c.tab=wrap; $('tabs').appendChild(wrap);
  });
}
function buildRack(c){
  const rack=el('div','rack'); rack.setAttribute('role','group'); rack.setAttribute('aria-label',c.name);
  c.tiles=c.options.map((o,i)=>{
    const b=el('button','tile'+(c.name==='Background'?' bg':'')+(o.src?'':' none')); b.type='button'; b.tabIndex=-1;
    b.setAttribute('aria-label',o.src?o.name:'No '+c.name); b.title=o.name; b.dataset.i=i;
    if(o.src){ b.dataset.file=o.file;
      const im=el('img'); im.width=im.height=192; im.fetchPriority='low'; im.alt=''; im.decoding='async'; im.draggable=false;
      im.onerror=()=>{ im.onerror=null; im.src=o.src; }; im.dataset.src=o.thumb; b.appendChild(im); o.el=im; thumbsOn?io.observe(im):waiting.push(im);
      if(!WHOLE.includes(c.name)) im.onload=()=>frameTile({o,im,tile:b});
    } else b.textContent='NONE';
    rack.appendChild(b); return b;
  });
  hold(rack,c); c.rack=rack; $('racks').appendChild(rack);
}
function open(c, reveal, instant){
  active=c; if(!c.rack) buildRack(c);
  CATS.forEach(x=>{ if(x.rack) x.rack.hidden=x!==c; });
  sync();
  centre($('tabs'),c.tab,instant);
  if(reveal){ const t=c.tiles[state[c.name]]; c.rack.scrollTop=Math.max(0,t.offsetTop-c.rack.clientHeight/2+t.offsetHeight/2); }
}
function centre(box,child,instant){ box.scrollTo({left:child.offsetLeft-(box.clientWidth-child.offsetWidth)/2,behavior:instant||still.matches?'auto':'smooth'}); }
function sync(){
  CATS.forEach(c=>{
    const [b,lock]=c.tab.children, on=c===active, i=state[c.name], isLocked=locked.has(c.name);
    c.tab.classList.toggle('on',on); c.tab.classList.toggle('chosen',i!==0);
    b.setAttribute('aria-pressed',on);
    b.setAttribute('aria-label',c.name+', '+c.options.filter(o=>o.src).length+' traits, '+c.options[i].name+' chosen');
    lock.setAttribute('aria-pressed',isLocked); lock.setAttribute('aria-label',(isLocked?'Unlock ':'Lock ')+c.name);
    lock.querySelector('path').setAttribute('d',isLocked?SHUT:OPEN);
    if(c.tiles) c.tiles.forEach((t,j)=>{ t.setAttribute('aria-pressed',j===i); t.tabIndex=j===i?0:-1; });
  });
  const sum=$('summary'); const picks=CATS.filter(c=>c.options[state[c.name]].src);
  sum.textContent='';
  picks.forEach(c=>{ const b=el('button','chip'); b.type='button'; b.append(el('small',null,c.name),el('span',null,c.options[state[c.name]].name));
    b.onclick=()=>open(c,true); sum.appendChild(b); });
  if(!picks.length) sum.appendChild(el('p','note','Choose a piece below to begin.'));
  $('undo').disabled=!past.length; $('redo').disabled=!future.length;
  $('reset').disabled=CATS.every(c=>state[c.name]===0);
  save();
}
// Tap dresses; press and hold shows the piece on the stage until you let go.
function hold(rack,c){
  let timer=0, start=null, held=false;
  const tileOf=e=>e.target.closest('.tile');
  const end=()=>{ clearTimeout(timer); start=null; if(preview){ preview=null; $('badge').hidden=true; render(); } };
  rack.addEventListener('pointerdown',e=>{
    const t=tileOf(e); if(!t||e.button) return; const i=+t.dataset.i, o=c.options[i];
    end(); held=false; start=[e.clientX,e.clientY]; if(o.src){ thumb(o); need(o,1); }
    timer=setTimeout(()=>{ held=true; preview={cat:c.name,i}; $('badge').textContent='Trying on: '+(o.src?o.name:'no '+c.name)+'. Let go to take it off.'; $('badge').hidden=false; render(); },380);
  });
  rack.addEventListener('pointermove',e=>{ if(start&&!held&&Math.hypot(e.clientX-start[0],e.clientY-start[1])>10) end(); });
  ['pointerup','pointercancel','pointerleave'].forEach(n=>rack.addEventListener(n,end));
  rack.addEventListener('scroll',()=>{ if(!held) clearTimeout(timer); },{passive:true});
  rack.addEventListener('contextmenu',e=>e.preventDefault());
  rack.addEventListener('click',e=>{ const t=tileOf(e); if(!t) return;
    if(held){ held=false; if(e.detail) return; }
    commit(Object.assign(snapshot(),{[c.name]:+t.dataset.i})); });
  rack.addEventListener('keydown',e=>{
    const t=tileOf(e); if(!t) return; const i=+t.dataset.i;
    const cols=c.tiles.filter(x=>x.offsetTop===c.tiles[0].offsetTop).length;
    const d={ArrowLeft:-1,ArrowRight:1,ArrowUp:-cols,ArrowDown:cols,Home:-i,End:c.tiles.length-1-i}[e.key];
    if(d===undefined) return; e.preventDefault();
    const to=c.tiles[Math.max(0,Math.min(c.tiles.length-1,i+d))]; t.tabIndex=-1; to.tabIndex=0; to.focus();
  });
}
let sayT=0;
function say(text,keep){ $('status').textContent=text; clearTimeout(sayT); if(!keep) sayT=setTimeout(()=>{ $('status').textContent=''; },3200); }

// ---- save (full-size lossless PNG) --------------------------------
const inApp=/Twitter|FBAN|FBAV|Instagram|Line\/|Telegram|; wv\)/i.test(navigator.userAgent);
const touch=matchMedia('(pointer: coarse)').matches;
let saveURL=null, lastFocus=null;
const behind=on=>document.querySelectorAll('.top,.room').forEach(n=>n.inert=on);
function stamp(){ const d=new Date(), p=n=>String(n).padStart(2,'0');
  return 'nuddies-'+d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+'-'+p(d.getHours())+p(d.getMinutes())+p(d.getSeconds())+'.png'; }
function exportPNG(){
  const url=canvas.toDataURL('image/png');
  const bin=atob(url.split(',')[1]), u8=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++) u8[i]=bin.charCodeAt(i);
  const name=stamp();
  return { name, blob:new Blob([u8],{type:'image/png'}), file:(typeof File==='function')?new File([u8],name,{type:'image/png'}):null };
}
function canShareFile(f){ try{ return !!(f&&navigator.canShare&&navigator.canShare({files:[f]})); }catch(e){ return false; } }
function closeSheet(){ if($('saveSheet').hidden) return; $('saveSheet').hidden=true; behind(false); if(lastFocus) lastFocus.focus(); }
function trapTab(e){
  const f=[...$('saveSheet').querySelectorAll('button,a[href]')].filter(n=>!n.hidden), i=f.indexOf(document.activeElement);
  e.preventDefault(); f[(i<0?0:i+(e.shiftKey?-1:1)+f.length)%f.length].focus();
}
function openSheet(out){
  if(saveURL) URL.revokeObjectURL(saveURL);
  saveURL=URL.createObjectURL(out.blob);
  $('saveImg').src=saveURL;
  const link=$('saveLink'); link.href=saveURL; link.download=out.name;
  const sh=$('saveShare'); sh.hidden=!canShareFile(out.file);
  sh.onclick=async()=>{ try{ await navigator.share({files:[out.file],title:'Nuddies'}); }catch(e){} };
  $('saveHint').textContent=touch?'Press and hold the image to save it, or use a button below':'Your Nuddies is ready';
  lastFocus=$('download'); $('saveSheet').hidden=false; behind(true); $('saveClose').focus();
}
const ORDER_ORIGINS=['https://nuddiesnwo.xyz','https://www.nuddiesnwo.xyz'];
const EMBED_ORDER=(()=>{ try{ return window.parent!==window && new URLSearchParams(location.search).get('embed')==='order'; }catch(e){ return false; } })();
function sendToOrder(){
  let img=canvas.toDataURL('image/webp',0.92);
  if(!/^data:image\/webp/.test(img)) img=canvas.toDataURL('image/jpeg',0.92);
  ORDER_ORIGINS.forEach(o=>{ try{ parent.postMessage({nu:'atelier-goddess',img},o); }catch(e){} });
  say('Your Nuddies was sent to The Order.',true);
}
// Freezes the picks, waits for every full layer, then draws them. Null (after saying why) if one failed.
async function loadSelected(verb){
  holding=false;
  const st=snapshot(), opts=selected(st), hold=n=>opts.forEach(o=>{ const v=(pinned.get(o.src)||0)+n; v?pinned.set(o.src,v):pinned.delete(o.src); });
  hold(1);
  try{
    opts.forEach(o=>{ const e=jobs.get(o.src); if(e&&e.bad) jobs.delete(o.src); });
    const es=opts.map(o=>need(o,0)), busy=()=>es.some(e=>!e.ok&&!e.bad);
    const waited=busy();
    if(waited){
      say('Preparing your full-quality PNG…',true);
      const t0=Date.now(); while(busy()&&Date.now()-t0<30000) await new Promise(r=>setTimeout(r,60));
      say('');
    }
    const missing=es.filter(e=>!e.ok||!e.im.naturalWidth).length;
    if(missing){ alert('Not '+verb+': '+missing+' trait layer(s) failed to load. Check your connection and try again.'); return null; }
    composite(es.map(e=>e.im),st);
    return { st, waited };
  } finally { hold(-1); }
}
async function doSave(){
  if(!M) return;
  const got=await loadSelected('saved'); if(!got) return;
  const out=exportPNG();
  if(EMBED_ORDER){ sendToOrder(); render(); return; }
  render();
  if((touch||inApp)&&!got.waited&&canShareFile(out.file)){
    try{ await navigator.share({files:[out.file],title:'Nuddies'}); return; }
    catch(e){ if(e&&e.name==='AbortError') return; }
  }
  if(touch||inApp){ openSheet(out); return; }
  if(saveURL) URL.revokeObjectURL(saveURL);
  saveURL=URL.createObjectURL(out.blob);
  const a=el('a'); a.download=out.name; a.href=saveURL; a.hidden=true;
  document.body.appendChild(a); a.click(); a.remove();
}
// ---- Send to The Order (verified handshake) ------------
let orderPeer=null, sending=false;
const orderOrigin=o=>ORDER_ORIGINS.includes(o) || (location.hostname==='localhost' && /^http:\/\/localhost(:\d+)?$/.test(o));
function showSend(){ $('send').hidden=!(M&&orderPeer); }
addEventListener('message',e=>{
  if(window.parent===window || e.source!==window.parent || !orderOrigin(e.origin)) return;
  const d=e.data;
  if(!d || d.type!=='nuddies-order-hello' || d.v!==1 || typeof d.nonce!=='string' || !/^[\w-]{8,128}$/.test(d.nonce)) return;
  orderPeer={origin:e.origin, nonce:d.nonce}; showSend();
});
const MAX_SEND=8000000;
async function doSend(){
  if(!M||!orderPeer||sending) return;
  sending=true;
  try{
    const peer=orderPeer;
    const traits=CATS.map(c=>({ category:c.name, o:c.options[state[c.name]] })).filter(t=>t.o&&t.o.src)
      .map(t=>({ category:t.category, name:t.o.name }));
    const got=await loadSelected('sent'); if(!got) return;
    let image=canvas.toDataURL('image/png');
    if(image.length>MAX_SEND) image=canvas.toDataURL('image/webp',0.92);
    render();
    if(image.length>MAX_SEND){ say('Not sent: the picture is too large.'); return; }
    window.parent.postMessage({type:'nuddies-order-build', v:1, nonce:peer.nonce, image, traits}, peer.origin);
    orderPeer=null;                        // the nonce is single-use
    const hadFocus=document.activeElement===$('send'); showSend(); if(hadFocus) $('download').focus();
    say('Sent to The Order.');
  } finally { sending=false; }
}

// ---- wiring ---------------------------------------------------------------
$('undo').onclick=undo; $('redo').onclick=redo; $('surprise').onclick=surprise;
$('download').onclick=doSave; $('send').onclick=doSend;
$('reset').onclick=()=>{ if(M&&commit(Object.fromEntries(CATS.map(c=>[c.name,0])))) say('Cleared. Undo brings it back.'); };
$('saveClose').onclick=closeSheet;
$('saveSheet').addEventListener('click',e=>{ if(e.target.id==='saveSheet') closeSheet(); });
addEventListener('keydown',e=>{
  if(e.key==='Escape') closeSheet();
  if(e.key==='Tab'&&!$('saveSheet').hidden) trapTab(e);
  if(!M||!$('saveSheet').hidden||!(e.ctrlKey||e.metaKey)) return;
  const k=e.key.toLowerCase();
  if(k==='z'){ e.preventDefault(); e.shiftKey?redo():undo(); } else if(k==='y'){ e.preventDefault(); redo(); }
});
if(EMBED_ORDER) $('download').textContent='Use as my picture';

async function boot(){
  try{ const res=await fetch(ROOT+'traits/manifest.json',{cache:'no-cache'}); M=await res.json(); }
  catch(e){ $('loading').textContent='The wardrobe did not open. Check your connection and reload.'; return; }
  SZ=M.canvas||1000; canvas.width=canvas.height=SZ;
  const path=(dir,cat,file)=>ROOT+dir+'/'+cat+'/'+file;
  const webp=f=>f.replace(/\.png$/i,'.webp');
  CATS=M.categories.map(cat=>({ name:cat.name, options:cat.options.map(o=>({ name:o.name, weight:o.weight, file:o.file||null,
    src:o.file?path('layers',cat.name,webp(o.file)):null, png:o.file?path('traits',cat.name,o.file):null,
    thumb:o.file?path('thumbs',cat.name,webp(o.file)):null })) }));
  CATS.forEach(c=>state[c.name]=0);
  const count=list=>list.reduce((n,c)=>n+c.options.filter(o=>o.file).length,0);
  loadBounds(count(CATS));
  console.assert(count(CATS)===count(M.categories),'trait count differs from the manifest');
  $('loading').remove();
  const last=restore();
  buildTabs(); open(last||CATS.find(c=>c.name==='Head')||CATS[0],false,true); planNext(true); render(); showSend(); setTimeout(startThumbs,2500);
}
boot();

// ---- offline copy -----------------------------------------------------------
if('serviceWorker' in navigator && location.protocol!=='file:'){
  addEventListener('load',()=>navigator.serviceWorker.register(ROOT+'sw.js').catch(()=>{}));
}
