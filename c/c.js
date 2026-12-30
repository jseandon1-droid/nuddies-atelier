/* Nuddies Atelier, design C: one step per category, in the manifest's layer order. */
'use strict';
const ROOT='../';   // the site root, from /c/
const $=id=>document.getElementById(id);
const canvas=$('stage'), ctx=canvas.getContext('2d');
ctx.imageSmoothingEnabled=true; ctx.imageSmoothingQuality='high';
let M=null, CATS=[], SZ=1000;
const state={}, chosen={}, imgs=new Map(), thumbs=new Map();
let view='intro', step=0, gridOn=false, seenReveal=false;
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
function el(tag,cls,text){ const n=document.createElement(tag); if(cls) n.className=cls; if(text!=null) n.textContent=text; return n; }
const say=t=>{ $('status').textContent=t; };

if(window.parent===window) $('siteNav').hidden=false;
else { $('brandHome').removeAttribute('href'); $('brandHome').removeAttribute('aria-label'); }
// The art is 1000 px: never lay it out larger than that many device pixels.
const setArtMax=()=>{ const s=document.documentElement.style, r=devicePixelRatio||1;
  s.setProperty('--artmax',(1000/r+12)+'px');
  s.setProperty('--cell',(innerHeight<600?64:Math.max(64,Math.min(88,Math.floor(192/r))))+'px'); };   // thumbs are 192 px
setArtMax();
// short-screen layouts: by the height left once the safe areas are taken (media queries cannot subtract them)
const fitTiers=()=>{ const s=getComputedStyle(document.querySelector('.app')), portrait=innerHeight>=innerWidth;
  const h=innerHeight-parseFloat(s.paddingTop)-Math.max(0,parseFloat(s.paddingBottom)-8);
  [760,570,500].forEach(t=>document.documentElement.classList.toggle('p'+t,portrait&&h<=t)); };
fitTiers();

// --- images -----------------------------------------------------------------
// Thumbnails load freely. Full 1000 px layers go through one queue: four at a time, the build first,
// tiles after the thumbnails in view, and a small in-memory cache.
const MAX_IMGS=48, PARALLEL=4, THUMB=192;
let active=0, thumbsBusy=0, gateT=0;
function getThumb(o){ let t=thumbs.get(o.thumb); if(t) return t;
  t=new Image(); t.decoding='async'; t._wait=[]; thumbsBusy++;
  const done=ok=>{ t._ok=ok; t._bad=!ok; thumbsBusy--; const w=t._wait; t._wait=[]; w.forEach(f=>f()); scheduleRender(); pump(); };
  t.onload=()=>done(true); t.onerror=()=>{ done(false); thumbs.delete(o.thumb); };
  t.src=o.thumb; thumbs.set(o.thumb,t); return t; }
const whenDone=(im,f)=>{ if(im._ok||im._bad) f(); else im._wait.push(f); };
function getImg(o,opt){ opt=opt||{}; let e=imgs.get(o.src);
  if(e&&e._bad&&opt.hi){ imgs.delete(o.src); e=null; }
  if(e){ imgs.delete(o.src); imgs.set(o.src,e); }
  else { e={ src:o.src, png:o.png, _wait:[], wants:[], rank:1e9, hi:false, im:null }; imgs.set(o.src,e); }
  if(!e._ok&&!e._bad){ if(opt.hi) e.hi=true; if(opt.want) e.wants.push(opt.want); if(opt.rank!=null) e.rank=Math.min(e.rank,opt.rank); }
  pump(); trimImgs(); return e; }
function stop(e){ const im=e.im; e.im=null; active--; im.onload=im.onerror=null; im.src=''; }
function start(e){
  const im=e.im=new Image(); im.decoding='async'; active++;
  const done=ok=>{ if(e.im!==im) return; active--; e._ok=ok; e._bad=!ok; e.wants=[]; const w=e._wait; e._wait=[]; w.forEach(f=>f()); scheduleRender(); pump(); };
  im.onload=()=>{ (im.decode?im.decode():Promise.resolve()).catch(()=>{}).then(()=>done(true)); };
  im.onerror=()=>{ if(e.png&&im.src.indexOf(e.png)<0){ im.src=e.png; return; } done(false); };
  im.src=e.src;
}
function pump(){
  const queued=()=>[...imgs.values()].filter(e=>!e._ok&&!e._bad&&!e.im);
  let q=queued();
  if(!q.length) return;
  for(const e of q.filter(e=>e.hi)){
    if(active>=PARALLEL){ const low=[...imgs.values()].find(x=>x.im&&!x.hi&&!x._ok&&!x._bad); if(!low) return; stop(low); }
    start(e);
  }
  if(thumbsBusy>0){ clearTimeout(gateT); gateT=setTimeout(()=>{ thumbsBusy=0; pump(); },6000); return; }
  clearTimeout(gateT);
  for(const e of queued().filter(e=>!e.hi).sort((a,b)=>a.rank-b.rank)){
    if(!e.wants.some(f=>f())){ imgs.delete(e.src); continue; }
    if(active<PARALLEL) start(e);
  }
}
function trimImgs(){
  if(imgs.size<=MAX_IMGS) return;
  const keep=new Set(selected().map(o=>o.src));
  for(const [k,e] of imgs){ if(imgs.size<=MAX_IMGS) break; if(!keep.has(k)&&(e._ok||e._bad)) imgs.delete(k); }
}
function backdrop(){ const g=ctx.createRadialGradient(SZ/2,SZ*0.42,0,SZ/2,SZ*0.42,SZ*0.75);
  g.addColorStop(0,'#1C1824'); g.addColorStop(1,'#0B0A0F'); ctx.fillStyle=g; ctx.fillRect(0,0,SZ,SZ); }
function bgActive(){ const b=CATS.find(c=>c.name==='Background'); return b && b.options[state['Background']] && b.options[state['Background']].src; }
const selected=()=>CATS.map(c=>c.options[state[c.name]]).filter(o=>o&&o.src);
function composite(sel){ ctx.clearRect(0,0,SZ,SZ); if(!bgActive()) backdrop(); sel.forEach(im=>ctx.drawImage(im,0,0,SZ,SZ)); }
let _raf=false, wantSweep=false, sig='', sigAt=0, sigT=0;
function scheduleRender(){ if(_raf)return; _raf=true; requestAnimationFrame(()=>{ _raf=false; render(); }); }
// Only ever a complete Nuddies: a layer whose full art is still on the way is drawn from its thumbnail.
function render(){
  if(!M) return;
  const sel=selected(), key=sel.map(o=>o.src).join('|'), now=performance.now();
  if(key!==sig){ sig=key; sigAt=now; const s=new Set(sel.map(o=>o.src)); imgs.forEach(e=>{ if(!s.has(e.src)) e.hi=false; }); }
  let missing=0, pending=false; const draw=[], need=[];
  sel.forEach(o=>{
    const e=imgs.get(o.src);
    if(e&&e._ok){ draw.push(e.im); return; }
    if(e&&e._bad) return;
    pending=true; need.push(o);
    const t=getThumb(o); if(t._ok) draw.push(t); else missing++;
  });
  // thumbnails first, so the picture answers at once; then the full layers
  if(need.length){ if(!missing||now-sigAt>800) need.forEach(o=>getImg(o,{hi:true})); else { clearTimeout(sigT); sigT=setTimeout(scheduleRender,820); } }
  $('frame').classList.toggle('loading',pending);
  if(missing) return;
  composite(draw);
  $('frame').dataset.shown=pending?'preview':'full';
  if(wantSweep){ wantSweep=false; sweep(); }
}
function sweep(){ if(reduced.matches) return; $('sweep').animate([{opacity:0},{opacity:1,offset:.35},{opacity:0}],{duration:900,easing:'ease-out'}); }

// --- randomness (crypto, weights, no repeat in flat categories) --
function rnd(){ try{ const a=new Uint32Array(1); self.crypto.getRandomValues(a); return a[0]/4294967296; }catch(e){ return Math.random(); } }
const wOf=o=>(o&&o.weight!=null)?o.weight:100;
function draw(c){ const t=c.options.reduce((s,o)=>s+wOf(o),0); let r=rnd()*t;
  for(let i=0;i<c.options.length;i++){ r-=wOf(c.options[i]); if(r<=0) return i; } return c.options.length-1; }
function pick(c){
  const w=c.options.map(wOf), flat=w.every(x=>x===w[0]), cur=state[c.name], n=c.options.length;
  if(flat && n>2 && Number.isInteger(cur) && cur>=0 && cur<n){ let j=Math.floor(rnd()*(n-1)); if(j>=cur) j++; return j; }
  return draw(c);
}
let nextRoll=null;   // the next surprise is drawn and fetched ahead of time, so it appears at once
function roll(){ const r={}; CATS.forEach(c=>{ r[c.name]=pick(c); }); return r; }
function warmRoll(){ const r=nextRoll=roll(); CATS.forEach(c=>{ const o=c.options[r[c.name]]; if(!o.src) return;
  getThumb(o); getImg(o,{rank:1e6,want:()=>nextRoll===r&&view!=='step'}); }); }
function surprise(){
  if(!M) return; clearUndo();
  const r=nextRoll||roll(); nextRoll=null;
  CATS.forEach(c=>{ state[c.name]=r[c.name]; chosen[c.name]=true; });
  wantSweep=true; show('reveal'); render();
  setTimeout(warmRoll,500);
}

// --- what this device remembers (file names only; checked against the manifest) ---
const KEY='nuddies-atelier-c-build', VIEWS=['intro','step','reveal'];
function save(){
  const picks={}; CATS.forEach(c=>{ picks[c.name]=c.options[state[c.name]].file; });
  try{ localStorage.setItem(KEY,JSON.stringify({ picks, chosen:CATS.filter(c=>chosen[c.name]).map(c=>c.name), cat:CATS[step].name, view, seen:seenReveal, grid:gridOn })); }catch(e){}
}
function restore(){
  let d=null; try{ d=JSON.parse(localStorage.getItem(KEY)); }catch(e){}
  if(!d||typeof d!=='object') return;
  const p=d.picks&&typeof d.picks==='object'?d.picks:{};
  CATS.forEach((c,k)=>{
    if(Object.prototype.hasOwnProperty.call(p,c.name)){
      const i=c.options.findIndex(o=>o.file===p[c.name]);
      if(i>=0){ state[c.name]=i; if(c.options[i].src&&Array.isArray(d.chosen)&&d.chosen.includes(c.name)) chosen[c.name]=true; }
    }
    if(d.cat===c.name) step=k;
  });
  seenReveal=d.seen===true; gridOn=d.grid===true;
  if(VIEWS.includes(d.view)) view=d.view;
}

// --- views ------------------------------------------------------------------
function paintSky(){
  [...$('sky').children].forEach((b,i)=>{
    const c=CATS[i], o=c.options[state[c.name]], lit=!!(chosen[c.name]&&o.src);
    b.classList.toggle('lit',lit);
    if(view==='step'&&i===step) b.setAttribute('aria-current','step'); else b.removeAttribute('aria-current');
    b.setAttribute('aria-label','Step '+(i+1)+', '+c.name+(lit?', chosen: '+o.name:', not chosen'));
  });
  save();
  const cur=$('sky').children[step];
  if(cur&&$('sky').scrollWidth>$('sky').clientWidth) $('sky').scrollLeft=cur.offsetLeft-($('sky').clientWidth-cur.offsetWidth)/2;
}
function show(v,i){
  view=v; if(i!=null) step=i;
  document.body.dataset.view=v;
  document.body.classList.toggle('gridopen',v==='step'&&gridOn);
  $('introPane').hidden=v!=='intro'; $('stepPane').hidden=v!=='step'; $('revealPane').hidden=v!=='reveal';
  $('actions').hidden=v!=='reveal'; if(v==='reveal') $('actions').prepend($('status')); else document.querySelector('main').insertBefore($('status'),$('undo'));
  say('');
  if(v==='intro'){ $('introReveal').hidden=!hasBuild(); $('kicker').textContent='Atelier of the Nu World Order'; $('title').textContent='Build your Nuddies'; }
  if(v==='step'){ const c=CATS[step]; $('kicker').textContent='Step '+(step+1)+' of '+CATS.length; $('title').textContent=c.name; buildStep(); }
  if(v==='reveal'){ seenReveal=true; $('kicker').textContent='Complete'; $('title').textContent='Your Nuddies'; buildReveal(); }
  paintSky();
  document.body.classList.remove('enter'); void document.body.offsetWidth; document.body.classList.add('enter');
  scrollTo(0,0);
  if(document.activeElement===document.body || !document.activeElement.offsetParent) $('title').focus({preventScroll:true});
  render();
}

// --- tiles ------------------------------------------------------------------
// Small traits are framed on their own visible pixels. The bounds are read once per trait from the thumbnail,
// and a tile is drawn from the full layer whenever the thumbnail has too few pixels for it.
const WHOLE=new Set(['Background','Skin']);
let boxes={}, boxKey='', boxT=0, boxQ=[], boxBusy=false;
const probe=document.createElement('canvas'); probe.width=probe.height=THUMB;
const pctx=probe.getContext('2d',{willReadFrequently:true});
function openBoxes(n){ boxKey='nuddies-atelier-c-bounds-'+n; try{ boxes=JSON.parse(localStorage.getItem(boxKey))||{}; }catch(e){ boxes={}; } }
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
  if(boxes[o.file+o.thumb.slice(-24)]) return cb(boxes[o.file+o.thumb.slice(-24)]);
  boxQ.push([o,t,cb]); if(!boxBusy){ boxBusy=true; idle(runBoxes); }
}
function runBoxes(){
  const t0=performance.now();
  while(boxQ.length && performance.now()-t0<8){ const [o,t,cb]=boxQ.shift(), k=o.file+o.thumb.slice(-24); cb(boxes[k]||(boxes[k]=readBox(t))); saveBoxes(); }
  if(boxQ.length) idle(runBoxes); else boxBusy=false;
}
function paintTile(b,src,box){
  const art=b.querySelector('.art')||b, need=Math.round(art.clientWidth*(devicePixelRatio||1)); if(!need) return;
  const W=src.naturalWidth; let sx=0, sy=0, side=W;
  if(box){ const [a,t,r,u]=box;
    side=Math.min(W,Math.max(need,Math.max(r-a,u-t)*W*1.24));
    sx=Math.max(0,Math.min(W-side,(a+r)/2*W-side/2)); sy=Math.max(0,Math.min(W-side,(t+u)/2*W-side/2)); }
  let cv=art.querySelector('canvas'); if(!cv){ cv=el('canvas'); art.appendChild(cv); }
  cv.width=cv.height=Math.round(Math.min(need,side)); const g=cv.getContext('2d'); g.imageSmoothingQuality='high';
  g.drawImage(src,sx,sy,side,side,0,0,cv.width,cv.height);
  const th=art.querySelector('img'); if(th) th.hidden=true;
}
function fillTile(b){
  const c=CATS[step], o=c.options[+b.dataset.i]; if(!o.src||!b._near||!b.isConnected) return;
  const t=getThumb(o), rank=Math.abs(+b.dataset.i-state[c.name]);
  const im=b.querySelector('img');
  if(im&&im.dataset.src){ if(rank<3) im.fetchPriority='high'; im.src=im.dataset.src; delete im.dataset.src; }
  whenDone(t,()=>{
    if(!b.isConnected||!b._near||b.querySelector('canvas')) return;
    const art=b.querySelector('.art')||b, need=Math.round(art.clientWidth*(devicePixelRatio||1));
    const fromFull=box=>{ if(!b.isConnected||!b._near) return;
      const e=getImg(o,{rank,want:()=>b.isConnected&&b._near});
      whenDone(e,()=>{ if(e._ok&&b.isConnected&&b._near&&!b.querySelector('canvas')) paintTile(b,e.im,box); }); };
    if(WHOLE.has(c.name)){ if(need>THUMB) fromFull(null); return; }
    if(!t._ok) return fromFull(null);
    boundsFor(o,t,box=>{
      if(!b.isConnected||!b._near) return;
      const side=Math.max(box[2]-box[0],box[3]-box[1])*1.24;
      if(Math.min(1,side)*THUMB>=need) paintTile(b,t,box); else fromFull(box);
    });
  });
}

// --- one step ---------------------------------------------------------------
let io=null, target=null, scrollRaf=false, items=[], builtW=0;
const emptyIndex=c=>c.options.findIndex(o=>!o.src);
function thumbImg(o){ const im=el('img'); im.alt=''; im.width=192; im.height=192; im.decoding='async'; im.draggable=false;
  im.dataset.src=o.thumb; im.onerror=()=>{ im.onerror=null; im.src=o.src; }; return im; }
function buildStep(){
  const c=CATS[step], track=$('track'), grid=$('grid');
  if(io) io.disconnect(); target=null;
  items.forEach(b=>{ b._near=false; });
  track.textContent=''; grid.textContent=''; items=[];
  const box=gridOn?grid:track;
  $('rail').hidden=gridOn; grid.hidden=!gridOn;
  $('gridBtn').textContent=gridOn?'Swipe view':'Show all'; $('gridBtn').setAttribute('aria-pressed',gridOn);
  box.setAttribute('aria-label',c.name+' traits');
  c.options.forEach((o,i)=>{
    const b=el('button',gridOn?'cell':'card'); b.type='button'; b.setAttribute('role','option'); b.dataset.i=i;
    b.setAttribute('aria-label',o.name); b.title=o.name; b.tabIndex=-1;
    if(gridOn){ b.appendChild(o.src?thumbImg(o):el('span','none',o.name)); }
    else { const art=el('span','art'); art.appendChild(o.src?thumbImg(o):el('span','none',o.name)); b.append(art,el('span','name',o.name)); }
    box.appendChild(b); items.push(b);
  });
  $('skip').hidden=emptyIndex(c)<0;
  $('choose').textContent=step===CATS.length-1?'Choose and reveal':'Choose';
  mark(); center(false);
  io=new IntersectionObserver(es=>es.forEach(e=>{ const b=e.target;
    b._near=e.isIntersecting;
    if(b._near) fillTile(b);
    else if(!gridOn){ const cv=b.querySelector('canvas'); if(cv){ cv.remove(); const t=b.querySelector('img'); if(t) t.hidden=false; } }
  }),{root:box, rootMargin:gridOn?'160px 0px':'0px 200px'});
  items.forEach(b=>io.observe(b));
  builtW=items[0]?items[0].clientWidth:0;
  warmNear();
}
function mark(){
  const c=CATS[step], i=state[c.name];
  items.forEach((b,k)=>{ const on=k===i; b.setAttribute('aria-selected',on); b.tabIndex=on?0:-1; });
  $('count').textContent=(i+1)+' / '+c.options.length+(gridOn?' · '+c.options[i].name:'');
  $('prev').disabled=i===0; $('next').disabled=i===c.options.length-1;
  $('toReveal').hidden=!hasBuild();
}
// fractional positions: whole-pixel offsets drift further off the further along the strip
const stride=()=>{ const n=items.length-1; return n>0?(items[n].getBoundingClientRect().left-items[0].getBoundingClientRect().left)/n:1; };
function center(smooth){
  const i=state[CATS[step].name], b=items[i]; if(!b) return;
  if(gridOn){ const g=$('grid'); g.scrollTop=b.offsetTop-g.offsetTop-(g.clientHeight-b.offsetHeight)/2; return; }
  const t=$('track'), r=b.getBoundingClientRect(), left=t.scrollLeft+(r.left+r.width/2)-(t.getBoundingClientRect().left+t.clientWidth/2);
  if(Math.abs(t.scrollLeft-left)<1){ target=null; return; }
  target=i; clearTimeout(center._t); center._t=setTimeout(()=>{ target=null; },700); t.scrollTo({left,behavior:(smooth&&!reduced.matches)?'smooth':'auto'});
}
function warmNear(){
  const c=CATS[step], i=state[c.name], at=step;
  [i+1,i-1].forEach(k=>{ const o=c.options[k]; if(o&&o.src){ getThumb(o); getImg(o,{rank:2,want:()=>view==='step'&&step===at&&Math.abs(state[c.name]-k)<3}); } });
}
function select(i){
  const c=CATS[step];
  i=Math.max(0,Math.min(c.options.length-1,i));
  if(i===state[c.name]) return false;
  clearUndo();
  state[c.name]=i; chosen[c.name]=!!c.options[i].src;
  mark(); paintSky(); warmNear(); render();
  return true;
}
$('track').addEventListener('scroll',()=>{
  if(scrollRaf) return; scrollRaf=true;
  requestAnimationFrame(()=>{ scrollRaf=false; if(view!=='step'||gridOn) return;
    const i=Math.round($('track').scrollLeft/stride());
    if(target!=null){ if(Math.abs($('track').scrollLeft-target*stride())<2) target=null; return; }
    select(i); });
},{passive:true});
['pointerdown','touchstart'].forEach(t=>$('track').addEventListener(t,()=>{ target=null; },{passive:true}));
let wheelAt=0;
$('track').addEventListener('wheel',e=>{
  if(Math.abs(e.deltaY)<=Math.abs(e.deltaX)) { target=null; return; }
  e.preventDefault(); const now=performance.now(); if(now-wheelAt<110) return; wheelAt=now; go(Math.sign(e.deltaY));
},{passive:false});
function go(d){ if(select(state[CATS[step].name]+d)) center(true); }
$('prev').onclick=()=>go(-1); $('next').onclick=()=>go(1);
['track','grid'].forEach(id=>{
  const box=$(id);
  box.addEventListener('click',e=>{ const b=e.target.closest('[data-i]'); if(!b) return; select(+b.dataset.i); if(!gridOn) center(true); });
  box.addEventListener('keydown',e=>{
    const n=CATS[step].options.length, i=state[CATS[step].name];
    let cols=1; if(gridOn) cols=getComputedStyle(box).gridTemplateColumns.split(' ').length;
    const to={ArrowLeft:i-1,ArrowRight:i+1,ArrowUp:i-cols,ArrowDown:i+cols,Home:0,End:n-1}[e.key];
    if(to==null) return;
    e.preventDefault(); select(to); center(false); items[state[CATS[step].name]].focus({preventScroll:true});
  });
});
$('gridBtn').onclick=()=>{ gridOn=!gridOn; document.body.classList.toggle('gridopen',gridOn); buildStep(); save(); };

function advance(){ wantSweep=true; if(step<CATS.length-1) show('step',step+1); else show('reveal'); }
$('choose').onclick=()=>{ const c=CATS[step]; chosen[c.name]=!!c.options[state[c.name]].src; advance(); };
$('skip').onclick=()=>{ const c=CATS[step]; clearUndo(); state[c.name]=emptyIndex(c); chosen[c.name]=false; advance(); };
$('back').onclick=()=>{ if(step>0) show('step',step-1); else show('intro'); };
$('toReveal').onclick=()=>show('reveal'); $('introReveal').onclick=()=>show('reveal');
$('begin').onclick=()=>show('step',0);
$('surprise').onclick=surprise; $('surprise2').onclick=surprise;
$('revealBack').onclick=()=>show('step',CATS.length-1);

function buildReveal(){
  const ul=$('traits'); ul.textContent='';
  CATS.forEach((c,i)=>{ const o=c.options[state[c.name]]; if(!o.src) return;
    const li=el('li'), b=el('button'); b.type='button'; b.append(el('small',null,c.name),el('span',null,o.name));
    b.setAttribute('aria-label',c.name+': '+o.name+'. Change'); b.onclick=()=>show('step',i); li.appendChild(b); ul.appendChild(li); });
  showSend();
}

// --- reset, with a short Undo window ---------------------------
let undoSnap=null, undoT=0;
const isClean=()=>CATS.every(c=>state[c.name]===0);
const hasBuild=()=>seenReveal||!isClean();
function clearUndo(){ undoSnap=null; clearTimeout(undoT); $('undo').hidden=true; }
function reset(){
  if(isClean()) return false;
  undoSnap={state:{...state},chosen:{...chosen},view,step,seenReveal};
  CATS.forEach(c=>{ state[c.name]=0; delete chosen[c.name]; });
  seenReveal=false; $('undo').hidden=false; clearTimeout(undoT); undoT=setTimeout(clearUndo,6000);
  return true;
}
$('reset').onclick=()=>{ if(reset()){ wantSweep=true; show('step',step); say('Cleared. Build your next Nuddies.'); } else say('Already a blank Nuddies.'); };
$('again').onclick=()=>{ reset(); show('step',0); };
$('undo').onclick=()=>{ const s=undoSnap; if(!s) return; clearUndo(); CATS.forEach(c=>{ delete chosen[c.name]; }); Object.assign(state,s.state); Object.assign(chosen,s.chosen); seenReveal=s.seenReveal; wantSweep=true; show(s.view,s.step); say('Your Nuddies is back.'); };

// --- save (full-size lossless PNG) ----------------------------------
const inApp=/Twitter|FBAN|FBAV|Instagram|Line\/|Telegram|; wv\)/i.test(navigator.userAgent);
const touch=matchMedia('(pointer: coarse)').matches;
let saveURL=null, opener=null;
function stamp(){ const d=new Date(), p=n=>String(n).padStart(2,'0');
  return 'nuddies-'+d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+'-'+p(d.getHours())+p(d.getMinutes())+p(d.getSeconds())+'.png'; }
function exportPNG(sel){
  composite(sel);
  const url=canvas.toDataURL('image/png');
  const bin=atob(url.split(',')[1]), u8=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++) u8[i]=bin.charCodeAt(i);
  const name=stamp();
  return { name, blob:new Blob([u8],{type:'image/png'}), file:(typeof File==='function')?new File([u8],name,{type:'image/png'}):null };
}
function canShareFile(f){ try{ return !!(f && navigator.canShare && navigator.canShare({files:[f]})); }catch(e){ return false; } }
function openSheet(out){
  if(saveURL) URL.revokeObjectURL(saveURL);
  saveURL=URL.createObjectURL(out.blob);
  $('saveImg').src=saveURL;
  const link=$('saveLink'); link.href=saveURL; link.download=out.name;
  const sh=$('saveShare'); sh.hidden=!canShareFile(out.file);
  sh.onclick=async()=>{ try{ await navigator.share({files:[out.file],title:'Nuddies'}); }catch(e){} };
  $('saveHint').textContent=touch?'Press and hold the image to save it, or use a button below':'Your Nuddies is ready';
  opener=document.activeElement; $('saveSheet').hidden=false; document.querySelector('.app').inert=true; $('saveClose').focus({preventScroll:true});
}
function closeSheet(){ if($('saveSheet').hidden) return; $('saveSheet').hidden=true; document.querySelector('.app').inert=false; (opener&&opener!==document.body&&opener.offsetParent?opener:$('download')).focus({preventScroll:true}); }
$('saveClose').onclick=closeSheet;
$('saveSheet').addEventListener('click',e=>{ if(e.target.id==='saveSheet') closeSheet(); });
addEventListener('keydown',e=>{
  if($('saveSheet').hidden) return;
  if(e.key==='Escape'){ e.preventDefault(); closeSheet(); return; }
  if(e.key!=='Tab') return;
  const f=[...$('saveSheet').querySelectorAll('button,a[href]')].filter(n=>!n.hidden), i=f.indexOf(document.activeElement);
  e.preventDefault(); f[(i+(e.shiftKey?-1:1)+f.length)%f.length].focus();
});

const ORDER_ORIGINS=['https://nuddiesnwo.xyz','https://www.nuddiesnwo.xyz'];
const EMBED_ORDER=(()=>{ try{ return window.parent!==window && new URLSearchParams(location.search).get('embed')==='order'; }catch(e){ return false; } })();
function sendToOrder(){
  let img=canvas.toDataURL('image/webp',0.92);
  if(!/^data:image\/webp/.test(img)) img=canvas.toDataURL('image/jpeg',0.92);
  ORDER_ORIGINS.forEach(o=>{ try{ parent.postMessage({nu:'atelier-goddess',img},o); }catch(e){} });
  say('Sent to The Order.');
}
async function loadSelected(verb){
  const sel=selected().map(o=>getImg(o,{hi:true}));
  const waited=sel.some(e=>!e._ok&&!e._bad);
  if(waited){
    say('Preparing your full-quality PNG…');
    const t0=Date.now(); while(sel.some(e=>!e._ok&&!e._bad) && Date.now()-t0<30000) await new Promise(r=>setTimeout(r,60));
    say('');
  }
  const missing=sel.filter(e=>!e._ok||!e.im.naturalWidth).length;
  if(missing){ alert('Not '+verb+': '+missing+' trait layer(s) failed to load. Check your connection and try again.'); return null; }
  return { sel:sel.map(e=>e.im), waited };
}
$('download').onclick=async()=>{
  if(!M) return;
  const got=await loadSelected('saved'); if(!got) return;
  const {sel,waited}=got, out=exportPNG(sel);
  if(EMBED_ORDER){ sendToOrder(); return; }
  if((touch||inApp) && !waited && canShareFile(out.file)){
    try{ await navigator.share({files:[out.file],title:'Nuddies'}); return; }
    catch(e){ if(e&&e.name==='AbortError') return; }
  }
  if(touch||inApp){ openSheet(out); return; }
  if(saveURL) URL.revokeObjectURL(saveURL);
  saveURL=URL.createObjectURL(out.blob);
  const a=el('a'); a.download=out.name; a.href=saveURL; a.hidden=true;
  document.body.appendChild(a); a.click(); a.remove();
};

// Handshake hand-back to The Order.
let orderPeer=null, sending=false;
const orderOrigin=o=>ORDER_ORIGINS.includes(o) || (location.hostname==='localhost' && /^http:\/\/localhost(:\d+)?$/.test(o));
function showSend(){ const on=!!(M&&orderPeer); $('send').hidden=!on; $('download').classList.toggle('gold',!on); }
addEventListener('message',e=>{
  if(window.parent===window || e.source!==window.parent || !orderOrigin(e.origin)) return;
  const d=e.data;
  if(!d || d.type!=='nuddies-order-hello' || d.v!==1 || typeof d.nonce!=='string' || !/^[\w-]{8,128}$/.test(d.nonce)) return;
  orderPeer={origin:e.origin, nonce:d.nonce}; showSend();
});
const MAX_SEND=8000000;
$('send').onclick=async()=>{
  if(!M||!orderPeer||sending) return;
  sending=true;
  try{
    const peer=orderPeer;
    const traits=CATS.map(c=>({ category:c.name, o:c.options[state[c.name]] })).filter(t=>t.o&&t.o.src)
      .map(t=>({ category:t.category, name:t.o.name }));
    const got=await loadSelected('sent'); if(!got) return;
    composite(got.sel);
    let image=canvas.toDataURL('image/png');
    if(image.length>MAX_SEND) image=canvas.toDataURL('image/webp',0.92);
    render();
    if(image.length>MAX_SEND){ say('Not sent: the picture is too large.'); return; }
    window.parent.postMessage({type:'nuddies-order-build', v:1, nonce:peer.nonce, image, traits}, peer.origin);
    orderPeer=null; showSend(); $('download').focus({preventScroll:true});   // single use
    say('Sent to The Order.');
  } finally { sending=false; }
};
if(EMBED_ORDER) $('download').textContent='Use as my picture';

let rs=0;
addEventListener('resize',()=>{ if(view==='step'&&!gridOn&&M) target=state[CATS[step].name];   // a resize never changes the pick
  clearTimeout(rs); rs=setTimeout(()=>{ setArtMax(); fitTiers(); if(view==='step'){ if(items[0]&&items[0].clientWidth!==builtW) buildStep(); else center(false); } },150); });

async function boot(){
  try{ M=await (await fetch(ROOT+'traits/manifest.json',{cache:'no-cache'})).json(); }
  catch(e){ $('lede').textContent='The traits could not be loaded. Check your connection and reload.'; return; }
  SZ=M.canvas||1000; canvas.width=SZ; canvas.height=SZ;
  const url=p=>new URL(ROOT+p,document.baseURI).href;
  CATS=M.categories.map(cat=>({ name:cat.name, options:cat.options.map(o=>{ const w=o.file?o.file.replace(/\.png$/i,'.webp'):null;
    return { name:o.name, weight:o.weight, file:o.file||null,
      src: o.file ? url('layers/'+cat.name+'/'+w) : null,
      png: o.file ? url('traits/'+cat.name+'/'+o.file) : null,
      thumb: o.file ? url('thumbs/'+cat.name+'/'+w) : null }; }) }));
  openBoxes(M.categories.reduce((n,c)=>n+c.options.length,0));
  CATS.forEach(c=>{ state[c.name]=0; });
  CATS.forEach((c,i)=>{ const b=el('button','star'); b.type='button'; b.appendChild(el('i')); b.onclick=()=>{ if(view!=='step'||step!==i) show('step',i); }; $('sky').appendChild(b); });
  const traits=CATS.reduce((n,c)=>n+c.options.filter(o=>o.src).length,0);
  const offered=CATS.reduce((n,c)=>n+c.options.length,0), listed=M.categories.reduce((n,c)=>n+c.options.length,0);
  console.assert(offered===listed && $('sky').children.length===M.categories.length,'Atelier self-test: selectable traits differ from the manifest',offered,listed);
  document.documentElement.dataset.traits=traits;
  $('lede').textContent=CATS.length+' steps, one choice at a time. '+traits.toLocaleString('en-US')+' traits.';
  $('begin').disabled=$('surprise').disabled=false;
  restore();   // a reload lands where it left off, without pulling focus to the title
  if(view==='intro'){ $('introReveal').hidden=!hasBuild(); paintSky(); render(); } else { show(view); $('title').blur(); }
  warmRoll();   // its thumbnails are a few small files, so the first surprise is already in hand
}
boot();

// ---- offline copy -----------------------------------------------------------
if('serviceWorker' in navigator && location.protocol!=='file:'){
  addEventListener('load',()=>navigator.serviceWorker.register(ROOT+'sw.js').catch(()=>{}));
}
