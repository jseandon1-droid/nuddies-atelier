/* Nuddies Atelier, design B: guided when you want it, free when you don't. Manifest driven: one star
   per category in layer order (back to front), Cards or Grid. */
'use strict';
const ROOT='../';   // the site root, from /b/
const $=id=>document.getElementById(id);
const el=(tag,cls,text)=>{ const n=document.createElement(tag); if(cls) n.className=cls; if(text!=null) n.textContent=text; return n; };
const still=matchMedia('(prefers-reduced-motion: reduce)');
const canvas=$('stage'), ctx=canvas.getContext('2d');
ctx.imageSmoothingEnabled=true; ctx.imageSmoothingQuality='high';
let M=null, CATS=[], SZ=1000;
const state={}, done={}, locked=new Set(), imgs=new Map(), thumbs=new Map(), past=[], future=[];
let step=0, mode='cards', view='build', preview=null;

if(window.parent===window) $('siteNav').hidden=false;
else { $('brandHome').removeAttribute('href'); $('brandHome').removeAttribute('aria-label'); }
// The art is 1000 px: never lay it out larger than that many device pixels.
const setArtMax=()=>{ const s=document.documentElement.style, r=devicePixelRatio||1;
  s.setProperty('--artmax',Math.floor(1000/r)+'px');
  s.setProperty('--cell',(innerHeight<600?64:Math.max(64,Math.min(88,Math.floor(192/r))))+'px'); };   // thumbs are 192 px
setArtMax();

// --- images -----------------------------------------------------------------
// Full 1000 px layers are fetched through one queue (four at a time) and can be aborted. What is worn
// comes first: nothing else is fetched until it is all in. A failed layer is retried with backoff, and
// again when the network returns.
const MAX_IMGS=48, PARALLEL=4, THUMB=192, TRIES=3, BACKOFF=[1000,3000], STALL=45000;
let active=0, pumpT=0;
function getThumb(o){ let t=thumbs.get(o.thumb);
  if(t&&!(t._bad&&performance.now()-t._at>3000)) return t;
  t=new Image(); t.decoding='async'; t._wait=[];
  const end=ok=>{ t._ok=ok; t._bad=!ok; t._at=performance.now(); const w=t._wait; t._wait=[]; w.forEach(f=>f()); scheduleRender(); };
  t.onload=()=>end(true); t.onerror=()=>end(false);
  t.src=o.thumb; thumbs.set(o.thumb,t); return t; }
const whenDone=(im,f)=>{ if(im._ok||im._bad) f(); else im._wait.push(f); };
const fresh=e=>{ e._bad=false; e.fails=0; e.retryAt=0; };
function getImg(o,opt){ opt=opt||{}; let e=imgs.get(o.src);
  if(e){ imgs.delete(o.src); imgs.set(o.src,e); }
  else { e={ src:o.src, png:o.png, _ok:false, _bad:false, _wait:[], wants:[], rank:1e9, hi:false, pin:false, ctl:null, im:null, fails:0, retryAt:0 }; imgs.set(o.src,e); }
  if(opt.pin) e.pin=true;
  if(!e._ok&&!e._bad){ if(opt.hi) e.hi=true; if(opt.want) e.wants.push(opt.want); if(opt.rank!=null) e.rank=Math.min(e.rank,opt.rank); }
  if(!opt.quiet){ pump(); trimImgs(); } return e; }
function stop(e){ const c=e.ctl; e.ctl=null; active--; c.abort(); }
async function bitmap(url,signal,hi){
  const res=await fetch(url,{signal,credentials:'omit',priority:hi?'high':'low'});
  if(!res.ok) throw new Error('http '+res.status);
  return createImageBitmap(await res.blob());
}
async function start(e){
  const ctl=e.ctl=new AbortController(); active++;
  const stall=setTimeout(()=>ctl.abort(),STALL);
  let bm=null;
  try{ bm=await bitmap(e.src,ctl.signal,e.hi); }
  catch(x){ if(e.png&&e.ctl===ctl&&!ctl.signal.aborted){ try{ bm=await bitmap(e.png,ctl.signal,e.hi); }catch(y){} } }
  clearTimeout(stall);
  if(e.ctl!==ctl){ if(bm) bm.close(); return; }      // superseded: a newer build won
  e.ctl=null; active--;
  if(bm){ e.im=bm; e._ok=true; e.fails=0; }
  else { e.fails++; if(e.fails>=TRIES) e._bad=true; else e.retryAt=performance.now()+BACKOFF[e.fails-1]; }
  if(e._ok||e._bad){ e.wants=[]; const w=e._wait; e._wait=[]; w.forEach(f=>f()); }
  trimImgs(); scheduleRender(); pump();
}
function pump(){
  clearTimeout(pumpT);
  const now=performance.now(), open=[...imgs.values()].filter(e=>!e._ok&&!e._bad);
  const later=open.filter(e=>!e.ctl&&e.retryAt>now);
  if(later.length) pumpT=setTimeout(pump,Math.min(...later.map(e=>e.retryAt))-now+10);
  const ready=()=>open.filter(e=>!e.ctl&&e.retryAt<=now);
  if(open.some(e=>e.hi&&(e.ctl||e.retryAt<=now))){
    open.filter(e=>e.ctl&&!e.hi).forEach(stop);
    ready().filter(e=>e.hi).forEach(e=>{ if(active<PARALLEL) start(e); });
    return;
  }
  for(const e of ready().sort((a,b)=>a.rank-b.rank)){
    if(!e.wants.some(f=>f())){ imgs.delete(e.src); continue; }
    if(active<PARALLEL) start(e);
  }
}
function trimImgs(){
  if(imgs.size<=MAX_IMGS) return;
  const keep=new Set([...selected(),...selected(shown())].map(o=>o.src));
  for(const [k,e] of imgs){ if(imgs.size<=MAX_IMGS) break; if(!keep.has(k)&&!e.pin&&(e._ok||e._bad)){ if(e.im) e.im.close(); imgs.delete(k); } }
}

// --- stage ------------------------------------------------------------------
const snapState=()=>{ const s={}; CATS.forEach(c=>s[c.name]=state[c.name]); return s; };
const shown=()=>preview?Object.assign(snapState(),{[preview.cat]:preview.i}):snapState();
const selected=st=>CATS.map(c=>c.options[(st||state)[c.name]]).filter(o=>o&&o.src);
function backdrop(){ const g=ctx.createRadialGradient(SZ/2,SZ*0.42,0,SZ/2,SZ*0.42,SZ*0.75);
  g.addColorStop(0,'#1C1824'); g.addColorStop(1,'#0B0A0F'); ctx.fillStyle=g; ctx.fillRect(0,0,SZ,SZ); }
function composite(ims,st){ const b=CATS.find(c=>c.name==='Background'), o=b&&b.options[(st||state)[b.name]];
  ctx.clearRect(0,0,SZ,SZ); if(!(o&&o.src)) backdrop(); ims.forEach(im=>ctx.drawImage(im,0,0,SZ,SZ)); }
let _raf=false, wantSettle=false, sig='', worn=new Set(), trying='';
function scheduleRender(){ if(_raf)return; _raf=true; requestAnimationFrame(()=>{ _raf=false; render(); }); }
// Draws at once from what is in hand (full layer, else thumbnail) and sharpens as layers arrive.
function render(){
  if(!M) return;
  const st=shown(), sel=selected(st), key=sel.map(o=>o.src).join('|');
  if(key!==sig){
    sig=key; const now=new Set(sel.map(o=>o.src));
    imgs.forEach(e=>{
      if(now.has(e.src)){ if(e._bad&&!worn.has(e.src)) fresh(e); return; }
      if(e.pin) return;
      if(e.hi&&e.ctl) stop(e);                 // no longer worn: its download is dropped
      e.hi=false;
    });
    worn=now;
  }
  let missing=0; const layers=[];
  sel.forEach(o=>{
    const e=getImg(o,{hi:true,rank:0,quiet:true});     // mark everything worn before anything starts
    if(e._ok){ layers.push(e.im); return; }
    const t=getThumb(o);
    if(t._ok) layers.push(t); else if(!t._bad&&!e._bad) missing++;
  });
  pump(); trimImgs(); status(sel);
  if(missing) return;                       // the previous look stays until every piece can be shown
  const sharp=sel.every(isFull);
  ctx.imageSmoothingQuality=sharp?'high':'low';     // the stand-in frame must be quick; the full one is drawn at best quality
  composite(layers,st);
  canvas.dataset.q=sharp?'full':'thumb'; canvas.dataset.look=sel.map(o=>o.file).join('|');
  if(wantSettle){ wantSettle=false; if(!still.matches&&canvas.animate) canvas.animate([{transform:'scale(1.025)'},{transform:'scale(1)'}],{duration:320,easing:'cubic-bezier(.2,.8,.2,1)'}); }
}
const isFull=o=>{ const e=imgs.get(o.src); return !!(e&&e._ok); };
const isBad=o=>{ const e=imgs.get(o.src); return !!(e&&e._bad); };
// Above the art: a piece being tried on, loading, or "ready". Below it: one line when layers fail.
let wasReady=false, readyUntil=0, readyT=0, badKey='';
const failLine=list=>list.length===1?list[0].name:list.length+' traits';
function status(sel){
  const got=sel.filter(isFull).length, bad=sel.filter(isBad), loading=got+bad.length<sel.length;
  const bar=$('progress'); bar.hidden=got===sel.length||!loading; bar.firstChild.style.transform='scaleX('+((got+0.2)/(sel.length+0.2))+')';
  const now=performance.now();
  if(readyUntil===-1&&!trying&&!bad.length&&!loading){ readyUntil=now+6000; clearTimeout(readyT); readyT=setTimeout(scheduleRender,6050); }
  const text=trying||(loading?'Loading art':(readyUntil>now?'Ready when you are. Add more or finish.':''));
  if($('noteText').textContent!==text) $('noteText').textContent=text;
  const failed=bad.length?'Could not load '+failLine(bad)+'.':'';
  if($('failText').textContent!==failed) $('failText').textContent=failed;
  $('fail').hidden=!bad.length; $('spot').classList.toggle('err',!!bad.length);
  // saving waits for every worn layer at full size
  const all=selected(), done_=all.every(isFull), dead=all.filter(isBad);
  $('download').disabled=$('send').disabled=!done_;
  $('why').textContent=done_?'':dead.length?'Download is off: '+failLine(dead)+' did not load.':'Download opens when the art finishes loading.';
  // which ones failed is marked on their summary chips (and on the finish list)
  const key=all.map(o=>isBad(o)?o.src:'').join('|');
  if(key!==badKey){ badKey=key; sync(); }
  markFailed();
}
function markFailed(){
  document.querySelectorAll('#summary [data-cat],#traits [data-cat]').forEach(b=>{
    const c=CATS.find(k=>k.name===b.dataset.cat), o=c.options[state[c.name]], bad=!!(o.src&&isBad(o));
    b.classList.toggle('bad',bad); if(b.classList.contains('chip')) b.setAttribute('aria-label',c.name+': '+o.name+(bad?', did not load':''));
  });
}
function retry(){
  imgs.forEach(e=>{ if(!e._ok) fresh(e); }); thumbs.forEach(t=>{ if(t._bad) t._at=-1e9; });
  pump(); render(); if(view==='build') mend();
}
// Tiles that lost their picture ask for it again, where they stand (the rack keeps its place).
function mend(){
  if(!io) return;
  items.forEach(b=>{
    io.unobserve(b);
    if(b.classList.contains('nothumb')){
      const art=b.querySelector('.art')||b; art.textContent=''; b.classList.remove('nothumb');
      art.appendChild(thumbImg(CATS[step].options[+b.dataset.i],b));
    }
    io.observe(b);
  });
}
function noThumb(b,o){
  const art=b.querySelector('.art')||b; art.textContent=''; art.appendChild(el('span','none lost',o.name)); b.classList.add('nothumb');
}
addEventListener('online',()=>{ if(M) retry(); });

// --- what this device remembers (file names only; checked against the manifest) ---
const KEY='nuddies-atelier-b-build';
function save(){
  const picks={}; CATS.forEach(c=>picks[c.name]=c.options[state[c.name]].file);
  try{ localStorage.setItem(KEY,JSON.stringify({ picks, done, locked:[...locked], cat:CATS[step].name, mode })); }catch(e){}
}
function restore(){
  let d=null; try{ d=JSON.parse(localStorage.getItem(KEY)); }catch(e){}
  if(!d||typeof d!=='object') return;
  CATS.forEach((c,k)=>{
    if(d.picks&&Object.prototype.hasOwnProperty.call(d.picks,c.name)){
      const i=c.options.findIndex(o=>o.file===d.picks[c.name]);
      if(i>=0){ state[c.name]=i; if(d.done&&Object.prototype.hasOwnProperty.call(d.done,c.name)&&d.done[c.name]) done[c.name]=c.options[i].src?'pick':'skip'; }
    }
    if(Array.isArray(d.locked)&&d.locked.includes(c.name)) locked.add(c.name);
    if(d.cat===c.name) step=k;
  });
  if(d.mode==='grid') mode='grid';
}

// --- history ----------------------------------------------------------------
const snapshot=()=>({ s:snapState(), d:Object.assign({},done) });
const same=(a,b)=>CATS.every(c=>a.s[c.name]===b.s[c.name]&&a.d[c.name]===b.d[c.name]);
function apply(to){ CATS.forEach(c=>{ state[c.name]=to.s[c.name]; if(to.d[c.name]) done[c.name]=to.d[c.name]; else delete done[c.name]; }); }
function commit(to){
  const from=snapshot(); preview=null;
  if(same(from,to)) return false;
  past.push(from); if(past.length>200) past.shift(); future.length=0;
  if($('keep')) say('');
  apply(to); wantSettle=true; return true;
}
function setTrait(c,i){ const to=snapshot(); to.s[c.name]=i; to.d[c.name]=c.options[i].src?'pick':'skip'; return commit(to); }
function travel(a,b){ if(!a.length) return; b.push(snapshot()); preview=null; apply(a.pop()); wantSettle=true; sync(); center(false); warmNear(); render(); }
const undo=()=>travel(past,future), redo=()=>travel(future,past);

// --- randomness (crypto, weights, no repeat in flat categories; locks are left alone) ---
function rnd(){ try{ const a=new Uint32Array(1); crypto.getRandomValues(a); return a[0]/4294967296; }catch(e){ return Math.random(); } }
const wOf=o=>(o&&o.weight!=null)?o.weight:100;
function pick(c,cur){
  const w=c.options.map(wOf), flat=w.every(x=>x===w[0]), n=c.options.length;
  if(flat&&n>2){ let j=Math.floor(rnd()*(n-1)); if(j>=cur) j++; return j; }
  let r=rnd()*w.reduce((s,x)=>s+x,0);
  for(let i=0;i<n;i++){ r-=w[i]; if(r<=0) return i; } return n-1;
}
// The next few rolls are drawn ahead so their thumbnails are in hand: quick re-taps answer at once.
let queue=[], queueKey='';
const rollKey=()=>CATS.map(c=>state[c.name]+(locked.has(c.name)?'L':'')).join(',');
function roll(base){ const r=Object.assign({},base); CATS.forEach(c=>{ if(!locked.has(c.name)) r[c.name]=pick(c,base[c.name]); }); return r; }
function planNext(){
  if(queueKey!==rollKey()){ queue=[]; queueKey=rollKey(); }
  while(queue.length<3){ const r=roll(queue[queue.length-1]||snapState()); queue.push(r); selected(r).forEach(getThumb); }
  const first=queue[0];
  selected(first).forEach(o=>getImg(o,{rank:2.5,want:()=>queue[0]===first}));
}
let planT=0;
function surprise(){
  if(!M) return;
  if(CATS.every(c=>locked.has(c.name))){ say('Every layer is locked. Unlock one to shuffle.'); render(); return; }
  const r=(queueKey===rollKey()&&queue.length)?queue.shift():(queue=[],roll(snapState()));
  const to=snapshot();
  CATS.forEach(c=>{ if(locked.has(c.name)) return; to.s[c.name]=r[c.name]; to.d[c.name]=c.options[r[c.name]].src?'pick':'skip'; });
  commit(to); queueKey=rollKey(); sync(); center(false); warmNear(); render(); clearTimeout(planT); planT=setTimeout(planNext,400);
}

// --- tiles ------------------------------------------------------------------
// Small traits are framed on their own visible pixels (the overall bounds, so a two-part piece keeps
// its true placement). Bounds are read once from the thumbnail; a tile is drawn from the full layer
// whenever the thumbnail has too few pixels for it.
const WHOLE=new Set(['Background','Skin']);
let boxes={}, boxKey='', boxT=0, boxQ=[], boxBusy=false;
const probe=document.createElement('canvas'); probe.width=probe.height=THUMB;
const pctx=probe.getContext('2d',{willReadFrequently:true});
const okBox=v=>Array.isArray(v)&&v.length===4&&v.every(n=>typeof n==='number'&&isFinite(n)&&n>=0&&n<=1)&&v[2]>v[0]&&v[3]>v[1];
function openBoxes(n){ boxKey='nuddies-atelier-b-bounds-'+n; boxes={}; try{ const raw=JSON.parse(localStorage.getItem(boxKey)); if(raw&&typeof raw==='object'&&!Array.isArray(raw)) for(const k of Object.keys(raw)) if(okBox(raw[k])) boxes[k]=raw[k]; }catch(e){ boxes={}; } }
function saveBoxes(){ clearTimeout(boxT); boxT=setTimeout(()=>{ try{ localStorage.setItem(boxKey,JSON.stringify(boxes)); }catch(e){} },800); }
function readBox(t){
  pctx.clearRect(0,0,THUMB,THUMB); pctx.drawImage(t,0,0,THUMB,THUMB);
  let d; try{ d=pctx.getImageData(0,0,THUMB,THUMB).data; }catch(e){ return [0,0,1,1]; }
  let x0=THUMB,y0=THUMB,x1=0,y1=0;
  for(let y=0;y<THUMB;y++) for(let x=0;x<THUMB;x++) if(d[(y*THUMB+x)*4+3]>24){ if(x<x0)x0=x; if(y<y0)y0=y; if(x+1>x1)x1=x+1; if(y+1>y1)y1=y+1; }
  return x1>x0?[x0/THUMB,y0/THUMB,x1/THUMB,y1/THUMB]:[0,0,1,1];
}
const idle=f=>self.requestIdleCallback?requestIdleCallback(f,{timeout:200}):setTimeout(f,16);
function boundsFor(o,t,cb){
  if(okBox(boxes[o.file])) return cb(boxes[o.file]);
  boxQ.push([o,t,cb]); if(!boxBusy){ boxBusy=true; idle(runBoxes); }
}
function runBoxes(){
  const t0=performance.now();
  while(boxQ.length&&performance.now()-t0<8){ const [o,t,cb]=boxQ.shift(); cb(okBox(boxes[o.file])?boxes[o.file]:(boxes[o.file]=readBox(t))); saveBoxes(); }
  if(boxQ.length) idle(runBoxes); else boxBusy=false;
}
function paintTile(b,src,box){
  const art=b.querySelector('.art')||b, need=Math.round(art.clientWidth*(devicePixelRatio||1)); if(!need) return;
  const W=src.naturalWidth||src.width; let sx=0, sy=0, side=W;
  if(box){ const [a,t,r,u]=box;
    side=Math.min(W,Math.max(need,Math.max(r-a,u-t)*W*1.24));
    sx=Math.max(0,Math.min(W-side,(a+r)/2*W-side/2)); sy=Math.max(0,Math.min(W-side,(t+u)/2*W-side/2)); }
  let cv=art.querySelector('canvas'); if(!cv){ cv=el('canvas'); art.appendChild(cv); }
  cv.width=cv.height=Math.round(Math.min(need,side)); const g=cv.getContext('2d'); g.imageSmoothingQuality='high';
  g.drawImage(src,sx,sy,side,side,0,0,cv.width,cv.height);
  const th=art.querySelector('img'); if(th) th.hidden=true;
}
function fillTile(b){
  const c=CATS[step], o=c.options[+b.dataset.i]; if(!o.src||!b._near||!b.isConnected||b.classList.contains('nothumb')) return;
  const t=getThumb(o), rank=Math.abs(+b.dataset.i-current());
  const im=b.querySelector('img');
  if(im&&im.dataset.src){ if(rank<3) im.fetchPriority='high'; im.src=im.dataset.src; delete im.dataset.src; }
  whenDone(t,()=>{
    if(!b.isConnected||!b._near||b.querySelector('canvas')) return;
    if(!t._ok) return noThumb(b,o);
    const art=b.querySelector('.art')||b, need=Math.round(art.clientWidth*(devicePixelRatio||1));
    const fromFull=box=>{ if(!b.isConnected||!b._near) return;
      const e=getImg(o,{rank,want:()=>b.isConnected&&b._near});
      whenDone(e,()=>{ if(e._ok&&e.im.width&&b.isConnected&&b._near&&!b.querySelector('canvas')) paintTile(b,e.im,box); }); };
    if(WHOLE.has(c.name)){ if(need>THUMB) fromFull(null); return; }
    boundsFor(o,t,box=>{
      if(!b.isConnected||!b._near) return;
      const side=Math.max(box[2]-box[0],box[3]-box[1])*1.24;
      if(Math.min(1,side)*THUMB>=need) paintTile(b,t,box); else fromFull(box);
    });
  });
}

// --- the current category ---------------------------------------------------
let io=null, target=null, scrollRaf=false, items=[], builtW=0, centerT=0;
const emptyIndex=c=>c.options.findIndex(o=>!o.src);
const required=c=>emptyIndex(c)<0;
const ready=()=>CATS.filter(required).every(c=>done[c.name]==='pick');
const nextOpen=()=>{ for(let k=1;k<CATS.length;k++){ const j=(step+k)%CATS.length; if(!done[CATS[j].name]) return j; } return -1; };
const current=()=>{ const c=CATS[step]; return preview&&preview.cat===c.name?preview.i:state[c.name]; };
function thumbImg(o,b){ const im=el('img'); im.alt=''; im.width=192; im.height=192; im.decoding='async'; im.draggable=false;
  im.dataset.src=o.thumb; im.onerror=()=>noThumb(b,o); return im; }
function build(){
  const c=CATS[step], grid=mode==='grid', box=grid?$('grid'):$('track');
  if(io) io.disconnect(); target=null; clearTimeout(centerT);
  items.forEach(b=>{ b._near=false; });
  $('track').textContent=''; $('grid').textContent=''; items=[];
  $('rail').hidden=grid; $('grid').hidden=!grid;
  $('mCards').setAttribute('aria-pressed',!grid); $('mGrid').setAttribute('aria-pressed',grid);
  box.setAttribute('aria-label',c.name+' traits');
  c.options.forEach((o,i)=>{
    const b=el('button',grid?'cell':'card'); b.type='button'; b.setAttribute('role','option'); b.dataset.i=i;
    if(o.file) b.dataset.file=o.file;
    b.setAttribute('aria-label',o.name); b.title=o.name; b.tabIndex=-1;
    if(grid) b.appendChild(o.src?thumbImg(o,b):el('span','none',o.name));
    else { const art=el('span','art'); art.appendChild(o.src?thumbImg(o,b):el('span','none',o.name)); b.append(art,el('span',o.name.length>24?'name long':'name',o.name)); }
    box.appendChild(b); items.push(b);
  });
  sync(); center(false);
  io=new IntersectionObserver(es=>es.forEach(e=>{ const b=e.target;
    b._near=e.isIntersecting;
    if(b._near) fillTile(b);
    else if(!grid){ const cv=b.querySelector('canvas'); if(cv){ cv.remove(); const t=b.querySelector('img'); if(t) t.hidden=false; } }
  }),{root:box, rootMargin:grid?'160px 0px':'0px 200px'});
  items.forEach(b=>io.observe(b));
  builtW=items[0]?items[0].clientWidth:0;
  warmNear();
}
const SHUT='M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11', OPEN='M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 6.8-1.2';
function lockIcon(){ const NS='http://www.w3.org/2000/svg', s=document.createElementNS(NS,'svg'), p=document.createElementNS(NS,'path');
  s.setAttribute('viewBox','0 0 24 24'); s.setAttribute('aria-hidden','true'); p.setAttribute('d',SHUT); s.appendChild(p); return s; }
// Everything that reflects the picks: stars, category bar, tiles, summary, actions.
function sync(){
  const c=CATS[step], cur=current(), o=c.options[cur], isLocked=locked.has(c.name), grid=mode==='grid';
  [...$('sky').children].forEach((b,i)=>{
    const k=CATS[i], p=k.options[state[k.name]], lit=!!(done[k.name]&&p.src), shut=locked.has(k.name);
    b.classList.toggle('lit',lit); b.classList.toggle('shut',shut); b.classList.toggle('skipped',!!done[k.name]&&!p.src);
    if(i===step) b.setAttribute('aria-current','step'); else b.removeAttribute('aria-current');
    b.setAttribute('aria-label',k.name+', '+(lit?p.name+' chosen':done[k.name]?'skipped':'not chosen')+(shut?', locked':''));
  });
  $('catName').textContent=c.name;
  $('count').textContent=(cur+1)+' of '+c.options.length+(grid?' · '+o.name:'');
  $('lock').setAttribute('aria-pressed',isLocked); $('lock').setAttribute('aria-label',(isLocked?'Unlock ':'Lock ')+c.name);
  $('lockPath').setAttribute('d',isLocked?SHUT:OPEN);
  items.forEach((b,k)=>{ const on=k===cur, worn_=k===state[c.name]&&!!done[c.name];
    b.setAttribute('aria-selected',on); b.classList.toggle('worn',worn_); b.classList.toggle('try',on&&!!preview&&!grid); b.tabIndex=on?0:-1; });
  $('prev').disabled=cur===0; $('next').disabled=cur===c.options.length-1;
  const sum=$('summary'), keep=sum.scrollLeft; sum.textContent='';
  CATS.forEach((k,i)=>{ const p=k.options[state[k.name]]; if(!p.src||(done[k.name]!=='pick'&&!isBad(p))) return;
    const b=el('button','chip'); b.type='button'; b.dataset.cat=k.name; b.append(el('small',null,k.name),el('span',null,p.name));
    b.onclick=()=>jump(i); sum.appendChild(b); });
  if(!sum.children.length) sum.appendChild(el('p','note',grid?'Tap to wear at once. Hold to try on.':'Swipe to try on. Choose to keep it.'));
  sum.scrollLeft=keep; markFailed();
  // one primary action: the bar while there is something to choose, the header Finish otherwise
  const ok=ready(), last=nextOpen()<0, previewing=!!preview;
  const ending=!grid&&last&&!done[c.name];                    // "Choose and finish" is the finish here
  const idle_=!grid&&last&&!!done[c.name]&&!previewing&&ok;   // every layer settled
  $('actions').hidden=grid; $('actions').classList.toggle('rest',idle_);
  $('skip').hidden=required(c);
  $('choose').textContent=last?'Choose and finish':'Choose';
  $('finish').hidden=!ok||previewing||ending; $('finish').classList.toggle('gold',grid||idle_);
  if(ok&&!wasReady) readyUntil=-1; else if(!ok) readyUntil=0;
  wasReady=ok;
  $('undo').disabled=!past.length; $('redo').disabled=!future.length;
  save();
}
// measured in fractions: a rounded stride drifts by whole cards near the end of a long rack
const stride=()=>items.length>1?items[1].getBoundingClientRect().left-items[0].getBoundingClientRect().left:1;
function center(smooth){
  const i=current(), b=items[i]; if(!b) return;
  if(mode==='grid'){ const g=$('grid'), top=b.offsetTop-g.offsetTop;
    if(top<g.scrollTop||top+b.offsetHeight>g.scrollTop+g.clientHeight) g.scrollTop=top-(g.clientHeight-b.offsetHeight)/2;
    return; }
  const t=$('track'), left=i*stride();
  if(Math.abs(t.scrollLeft-left)<2){ target=null; return; }
  target=i; clearTimeout(centerT); centerT=setTimeout(()=>{ target=null; },700); t.scrollTo({left,behavior:(smooth&&!still.matches)?'smooth':'auto'});
}
function centreStar(){ const s=$('sky'), b=s.children[step]; if(b&&s.scrollWidth>s.clientWidth) s.scrollLeft=b.offsetLeft-(s.clientWidth-b.offsetWidth)/2; }
function warmNear(){
  const c=CATS[step], i=current(), at=step;
  [i+1,i-1].forEach(k=>{ const o=c.options[k]; if(o&&o.src){ getThumb(o); getImg(o,{rank:2,want:()=>view==='build'&&step===at&&Math.abs(current()-k)<3}); } });
}
function jump(i){
  if(!M) return;
  const moved=i!==step, left=preview; preview=null; step=i; say('');
  if(view!=='build') show('build');
  else if(moved) build(); else { sync(); center(true); }
  centreStar(); render(); offerKeep(left);
}
function offerKeep(left){
  if(!left) return; const c=CATS.find(k=>k.name===left.cat);
  say('Not kept: '+c.options[left.i].name,4000,()=>{ setTrait(c,left.i); say(''); sync(); center(false); render(); });
}
// Cards: the card in the middle is tried on. Choose is what keeps it.
function tryOn(i){
  const c=CATS[step];
  i=Math.max(0,Math.min(c.options.length-1,i));
  if(i===current()) return;
  preview=i===state[c.name]?null:{cat:c.name,i};
  sync(); warmNear(); render();
}
function advance(){
  const j=nextOpen();
  if(j>=0){ step=j; build(); centreStar(); render(); }
  else if(ready()) show('reveal');
  else { const k=CATS.findIndex(c=>required(c)&&done[c.name]!=='pick'); jump(k); say('Choose a '+CATS[k].name+' to finish.'); }
}
function choose(){ const c=CATS[step]; setTrait(c,current()); advance(); }
function skip(){ const c=CATS[step]; setTrait(c,emptyIndex(c)); advance(); }
function toggleLock(){
  if(!M) return; const c=CATS[step];
  if(preview&&preview.cat===c.name) setTrait(c,preview.i);       // lock what is on the stage
  locked.has(c.name)?locked.delete(c.name):locked.add(c.name);
  sync(); render(); planNext();
  say(c.name+(locked.has(c.name)?' locked. Surprise me will leave it alone.':' unlocked.'));
}
function setMode(m){ if(!M||m===mode) return; const left=preview; preview=null; say(''); mode=m; build(); render(); offerKeep(left); }

$('track').addEventListener('scroll',()=>{
  if(scrollRaf) return; scrollRaf=true;
  requestAnimationFrame(()=>{ scrollRaf=false; if(view!=='build'||mode!=='cards'||!items.length) return;
    if(target!=null){ if(Math.abs($('track').scrollLeft-target*stride())<2) target=null; return; }
    tryOn(Math.round($('track').scrollLeft/stride())); });
},{passive:true});
['pointerdown','touchstart'].forEach(t=>$('track').addEventListener(t,()=>{ target=null; },{passive:true}));
let wheelAt=0;
$('track').addEventListener('wheel',e=>{
  if(Math.abs(e.deltaY)<=Math.abs(e.deltaX)){ target=null; return; }
  e.preventDefault(); const now=performance.now(); if(now-wheelAt<110) return; wheelAt=now; go(Math.sign(e.deltaY));
},{passive:false});
function go(d){ tryOn(current()+d); center(true); }
$('track').addEventListener('click',e=>{ const b=e.target.closest('[data-i]'); if(!b) return; tryOn(+b.dataset.i); center(true); });

// Grid: a tap wears at once; press and hold shows the piece on the stage until you let go.
(()=>{
  const box=$('grid'); let timer=0, from=null, held=false;
  const end=()=>{ clearTimeout(timer); from=null; if(preview&&mode==='grid'){ preview=null; trying=''; sync(); render(); } };
  box.addEventListener('pointerdown',e=>{
    const t=e.target.closest('[data-i]'); if(!t||e.button) return; const c=CATS[step], i=+t.dataset.i, o=c.options[i];
    end(); held=false; from=[e.clientX,e.clientY]; if(o.src) getThumb(o);
    timer=setTimeout(()=>{ held=true; preview={cat:c.name,i}; trying='Trying: '+(o.src?o.name:'no '+c.name); render(); },380);
  });
  box.addEventListener('pointermove',e=>{ if(from&&!held&&Math.hypot(e.clientX-from[0],e.clientY-from[1])>10) end(); });
  ['pointerup','pointercancel','pointerleave'].forEach(n=>box.addEventListener(n,end));
  box.addEventListener('scroll',()=>{ if(!held) clearTimeout(timer); },{passive:true});
  box.addEventListener('contextmenu',e=>e.preventDefault());
  box.addEventListener('click',e=>{ const t=e.target.closest('[data-i]'); if(!t) return;
    if(held){ held=false; if(e.detail) return; }
    setTrait(CATS[step],+t.dataset.i); sync(); render(); });
})();
['track','grid'].forEach(id=>$(id).addEventListener('keydown',e=>{
  const n=CATS[step].options.length, focused=e.target.closest('[data-i]'); if(!focused) return;
  const i=+focused.dataset.i, cols=id==='grid'?getComputedStyle($(id)).gridTemplateColumns.split(' ').length:1;
  const to={ArrowLeft:i-1,ArrowRight:i+1,ArrowUp:i-cols,ArrowDown:i+cols,Home:0,End:n-1}[e.key];
  if(to==null) return;
  e.preventDefault(); const j=Math.max(0,Math.min(n-1,to));
  if(id==='track'){ tryOn(j); center(false); } else items.forEach((b,k)=>{ b.tabIndex=k===j?0:-1; });
  items[j].focus({preventScroll:id==='track'});
}));

// --- views ------------------------------------------------------------------
function show(v){
  view=v; preview=null; document.body.dataset.view=v; say('');
  $('wardrobe').hidden=v!=='build'; $('reveal').hidden=v!=='reveal';
  if(v==='build'){ build(); centreStar(); $('catName').tabIndex=-1; $('catName').focus({preventScroll:true}); }
  else { buildReveal(); $('revealTitle').focus({preventScroll:true}); wantSettle=true; }
  scrollTo(0,0); render();
}
function buildReveal(){
  const ul=$('traits'); ul.textContent='';
  CATS.forEach((c,i)=>{ const o=c.options[state[c.name]]; if(!o.src) return;
    const li=el('li'), b=el('button'); b.type='button'; b.dataset.cat=c.name; b.append(el('small',null,c.name),el('span',null,o.name));
    b.setAttribute('aria-label',c.name+': '+o.name+'. Change'); b.onclick=()=>jump(i); li.appendChild(b); ul.appendChild(li); });
  showSend();
}
function finish(){ if(!M||!ready()) return; if(preview) setTrait(CATS[step],preview.i); if(!ready()){ sync(); return; } save(); show('reveal'); }
function again(){
  const to={s:{},d:{}}; CATS.forEach(c=>to.s[c.name]=0);
  locked.clear(); commit(to); step=0; show('build'); say('Fresh start. Undo brings the last one back.');
}
let sayT=0;
function say(text,keep,act){ const n=$(view==='reveal'?'status2':'status'); $('status').textContent=''; $('status2').textContent='';
  clearTimeout(sayT); if(!text) return;
  n.appendChild(el('span',null,text));
  if(act){ const b=el('button','keep','Keep'); b.id='keep'; b.type='button'; b.onclick=act; n.appendChild(b); }
  if(keep!==true) sayT=setTimeout(()=>{ n.textContent=''; },keep||3200); }

// --- save (full-size lossless PNG) ----------------------------------
const inApp=/Twitter|FBAN|FBAV|Instagram|Line\/|Telegram|; wv\)/i.test(navigator.userAgent);
const touch=matchMedia('(pointer: coarse)').matches;
let saveURL=null, opener=null, saving=false;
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
const behind=on=>document.querySelectorAll('.top,.sky,.room').forEach(n=>n.inert=on);
function openSheet(out){
  if(saveURL) URL.revokeObjectURL(saveURL);
  saveURL=URL.createObjectURL(out.blob);
  $('saveImg').src=saveURL;
  const link=$('saveLink'); link.href=saveURL; link.download=out.name;
  const sh=$('saveShare'); sh.hidden=!canShareFile(out.file);
  sh.onclick=async()=>{ try{ await navigator.share({files:[out.file],title:'Nuddies'}); }catch(e){} };
  $('saveHint').textContent=touch?'Press and hold the image to save it, or use a button below':'Your Nuddies is ready';
  opener=$('download'); $('saveSheet').hidden=false; behind(true); $('saveClose').focus({preventScroll:true});
}
function closeSheet(){ if($('saveSheet').hidden) return; $('saveSheet').hidden=true; behind(false); if(opener&&opener.offsetParent) opener.focus({preventScroll:true}); }
// Draws the build from full layers only. False (and the reason stays on screen) if one is not in.
// The caller reads the canvas at once, before any other draw.
function drawFull(){
  const es=selected().map(o=>imgs.get(o.src));
  if(!es.every(e=>e&&e._ok&&e.im.width)){ render(); return false; }
  ctx.imageSmoothingQuality='high'; composite(es.map(e=>e.im)); return true;
}
const ORDER_ORIGINS=['https://nuddiesnwo.xyz','https://www.nuddiesnwo.xyz'];
const EMBED_ORDER=(()=>{ try{ return window.parent!==window&&new URLSearchParams(location.search).get('embed')==='order'; }catch(e){ return false; } })();
function sendToOrder(){
  let img=canvas.toDataURL('image/webp',0.92);
  if(!/^data:image\/webp/.test(img)) img=canvas.toDataURL('image/jpeg',0.92);
  ORDER_ORIGINS.forEach(o=>{ try{ parent.postMessage({nu:'atelier-goddess',img},o); }catch(e){} });
  say('Your Nuddies was sent to The Order.',true);
}
async function doSave(){
  if(!M||saving) return;
  saving=true;
  try{
    if(!drawFull()) return;
    if(EMBED_ORDER){ sendToOrder(); return; }
    const out=exportPNG();
    if((touch||inApp)&&canShareFile(out.file)){
      try{ await navigator.share({files:[out.file],title:'Nuddies'}); return; }
      catch(e){ if(e&&e.name==='AbortError') return; }
    }
    if(touch||inApp){ openSheet(out); return; }
    if(saveURL) URL.revokeObjectURL(saveURL);
    saveURL=URL.createObjectURL(out.blob);
    const a=el('a'); a.download=out.name; a.href=saveURL; a.hidden=true;
    document.body.appendChild(a); a.click(); a.remove();
  } finally { saving=false; }
}
// ---- Send to The Order (verified handshake) ------------
let orderPeer=null, sending=false;
const orderOrigin=o=>ORDER_ORIGINS.includes(o)||(location.hostname==='localhost'&&/^http:\/\/localhost(:\d+)?$/.test(o));
function showSend(){ const on=!!(M&&orderPeer); $('send').hidden=!on; $('download').classList.toggle('gold',!on); }
addEventListener('message',e=>{
  if(window.parent===window||e.source!==window.parent||!orderOrigin(e.origin)) return;
  const d=e.data;
  if(!d||d.type!=='nuddies-order-hello'||d.v!==1||typeof d.nonce!=='string'||!/^[\w-]{8,128}$/.test(d.nonce)) return;
  orderPeer={origin:e.origin,nonce:d.nonce}; showSend();
});
const MAX_SEND=8000000;
async function doSend(){
  if(!M||!orderPeer||sending) return;
  sending=true;
  try{
    const peer=orderPeer;
    const traits=CATS.map(c=>({ category:c.name, o:c.options[state[c.name]] })).filter(t=>t.o&&t.o.src)
      .map(t=>({ category:t.category, name:t.o.name }));
    if(!drawFull()) return;
    let image=canvas.toDataURL('image/png');
    if(image.length>MAX_SEND) image=canvas.toDataURL('image/webp',0.92);
    if(image.length>MAX_SEND){ say('Not sent: the picture is too large.'); return; }
    window.parent.postMessage({type:'nuddies-order-build',v:1,nonce:peer.nonce,image,traits},peer.origin);
    orderPeer=null;                        // the nonce is single-use
    showSend(); $('download').focus({preventScroll:true});
    say('Sent to The Order.');
  } finally { sending=false; }
}

// --- wiring -----------------------------------------------------------------
// The tap is answered on the very next frame; drawing the new build follows it.
function tapSurprise(){
  if(!M) return;
  $('progress').firstChild.style.transform='scaleX(.04)'; $('progress').hidden=false;
  requestAnimationFrame(()=>setTimeout(surprise,0));
}
$('undo').onclick=undo; $('redo').onclick=redo; $('surprise').onclick=tapSurprise;
$('lock').onclick=toggleLock; $('mCards').onclick=()=>setMode('cards'); $('mGrid').onclick=()=>setMode('grid');
$('prev').onclick=()=>go(-1); $('next').onclick=()=>go(1);
$('choose').onclick=choose; $('skip').onclick=skip; $('finish').onclick=finish;
$('download').onclick=doSave; $('send').onclick=doSend; $('again').onclick=again;
$('revealBack').onclick=()=>show('build');
$('retry').onclick=retry;
$('saveClose').onclick=closeSheet;
$('saveSheet').addEventListener('click',e=>{ if(e.target.id==='saveSheet') closeSheet(); });
addEventListener('keydown',e=>{
  if(!$('saveSheet').hidden){
    if(e.key==='Escape'){ e.preventDefault(); closeSheet(); return; }
    if(e.key!=='Tab') return;
    const f=[...$('saveSheet').querySelectorAll('button,a[href]')].filter(n=>!n.hidden), i=f.indexOf(document.activeElement);
    e.preventDefault(); f[(i<0?0:i+(e.shiftKey?-1:1)+f.length)%f.length].focus(); return;
  }
  if(!M||view!=='build'||!(e.ctrlKey||e.metaKey)) return;
  const k=e.key.toLowerCase();
  if(k==='z'){ e.preventDefault(); e.shiftKey?redo():undo(); } else if(k==='y'){ e.preventDefault(); redo(); }
});
if(EMBED_ORDER) $('download').textContent='Use as my picture';
let rs=0;
addEventListener('resize',()=>{ clearTimeout(rs); rs=setTimeout(()=>{ setArtMax(); if(M&&view==='build'){ if(items[0]&&items[0].clientWidth!==builtW) build(); else center(false); } },150); });

async function boot(){
  try{ M=await (await fetch(ROOT+'traits/manifest.json',{cache:'no-cache'})).json(); }
  catch(e){ $('loading').textContent='The wardrobe did not open. Check your connection and reload.'; return; }
  SZ=M.canvas||1000; canvas.width=canvas.height=SZ;
  const url=p=>new URL(ROOT+p,document.baseURI).href;
  CATS=M.categories.map(cat=>({ name:cat.name, options:cat.options.map(o=>{ const w=o.file?o.file.replace(/\.png$/i,'.webp'):null;
    return { name:o.name, weight:o.weight, file:o.file||null,
      src: o.file?url('layers/'+cat.name+'/'+w):null,
      png: o.file?url('traits/'+cat.name+'/'+o.file):null,
      thumb: o.file?url('thumbs/'+cat.name+'/'+w):null }; }) }));
  CATS.forEach(c=>{ state[c.name]=0; });
  const offered=CATS.reduce((n,c)=>n+c.options.length,0), listed=M.categories.reduce((n,c)=>n+c.options.length,0);
  console.assert(offered===listed,'Atelier self-test: selectable traits differ from the manifest',offered,listed);
  document.documentElement.dataset.traits=CATS.reduce((n,c)=>n+c.options.filter(o=>o.src).length,0);
  openBoxes(listed);
  CATS.forEach((c,i)=>{ const b=el('button','star'); b.type='button'; b.append(el('i'),lockIcon()); b.onclick=()=>jump(i); $('sky').appendChild(b); });
  restore(); wasReady=ready();
  $('loading').remove(); $('surprise').disabled=$('lock').disabled=false;
  build(); centreStar(); render(); showSend();
  setTimeout(planNext,900);
}
boot();

// ---- offline copy -----------------------------------------------------------
if('serviceWorker' in navigator && location.protocol!=='file:'){
  addEventListener('load',()=>navigator.serviceWorker.register(ROOT+'sw.js').catch(()=>{}));
}
