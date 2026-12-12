const canvas=document.querySelector("#map");
const ctx=canvas.getContext("2d",{alpha:false});
const loading=document.querySelector("#loading");
const image=new Image();
const view={scale:1,min:.45,max:5,x:0,y:0,baseScale:1,baseX:0,baseY:0};
let width=0,height=0,drag=null,pointers=new Map(),pinch=null;

function fit(){
  const dpr=Math.min(window.devicePixelRatio||1,2);
  width=canvas.clientWidth;height=canvas.clientHeight;
  canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0);
  if(image.complete&&image.naturalWidth){
    view.baseScale=Math.min(width/image.naturalWidth,height/image.naturalHeight)*.98;
    view.scale=Math.max(view.min,Math.min(view.max,view.baseScale));
    view.x=(width-image.naturalWidth*view.scale)/2;
    view.y=(height-image.naturalHeight*view.scale)/2;
    view.baseX=view.x;view.baseY=view.y;
    draw();
  }
}
function clamp(){
  const w=image.naturalWidth*view.scale,h=image.naturalHeight*view.scale;
  view.x=w<=width?(width-w)/2:Math.min(0,Math.max(width-w,view.x));
  view.y=h<=height?(height-h)/2:Math.min(0,Math.max(height-h,view.y));
}
function draw(){
  if(!image.complete||!image.naturalWidth)return;
  const dpr=Math.min(window.devicePixelRatio||1,2);
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.fillStyle="#18242b";ctx.fillRect(0,0,width,height);
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality="high";
  ctx.drawImage(image,view.x,view.y,image.naturalWidth*view.scale,image.naturalHeight*view.scale);
}
function zoomAt(factor,x=width/2,y=height/2){
  const next=Math.max(view.min,Math.min(view.max,view.scale*factor));
  const ratio=next/view.scale;
  view.x=x-(x-view.x)*ratio;view.y=y-(y-view.y)*ratio;view.scale=next;clamp();draw();
}
function reset(){view.scale=view.baseScale;view.x=view.baseX;view.y=view.baseY;clamp();draw();}
function point(e){const r=canvas.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};}
canvas.addEventListener("pointerdown",e=>{
  canvas.setPointerCapture(e.pointerId);const p=point(e);pointers.set(e.pointerId,p);
  if(pointers.size===1){drag={id:e.pointerId,x:p.x,y:p.y,ox:view.x,oy:view.y};canvas.classList.add("dragging");}
  if(pointers.size===2){const [a,b]=[...pointers.values()];pinch={distance:Math.hypot(a.x-b.x,a.y-b.y),scale:view.scale,center:{x:(a.x+b.x)/2,y:(a.y+b.y)/2}};drag=null;}
});
canvas.addEventListener("pointermove",e=>{
  if(!pointers.has(e.pointerId))return;
  const p=point(e);pointers.set(e.pointerId,p);
  if(pointers.size===2&&pinch){
    const [a,b]=[...pointers.values()];const distance=Math.hypot(a.x-b.x,a.y-b.y);
    const center={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
    const next=Math.max(view.min,Math.min(view.max,pinch.scale*distance/Math.max(1,pinch.distance)));
    const ratio=next/view.scale;view.x=center.x-(center.x-view.x)*ratio;view.y=center.y-(center.y-view.y)*ratio;view.scale=next;clamp();draw();
  }else if(drag&&drag.id===e.pointerId){view.x=drag.ox+(p.x-drag.x);view.y=drag.oy+(p.y-drag.y);clamp();draw();}
});
function endPointer(e){pointers.delete(e.pointerId);if(!pointers.size){drag=null;pinch=null;canvas.classList.remove("dragging");}else if(pointers.size===1){const [id,p]=[...pointers.entries()][0];drag={id,x:p.x,y:p.y,ox:view.x,oy:view.y};pinch=null;}}
canvas.addEventListener("pointerup",endPointer);canvas.addEventListener("pointercancel",endPointer);
canvas.addEventListener("wheel",e=>{e.preventDefault();const p=point(e);zoomAt(e.deltaY<0?1.12:.89,p.x,p.y);},{passive:false});
document.querySelector("#zoom-in").addEventListener("click",()=>zoomAt(1.2));
document.querySelector("#zoom-out").addEventListener("click",()=>zoomAt(.83));
document.querySelector("#reset-view").addEventListener("click",reset);
window.addEventListener("resize",fit);

image.onload=()=>{loading.classList.add("hidden");fit();};
image.onerror=()=>{loading.textContent="НЕ УДАЛОСЬ ЗАГРУЗИТЬ КАРТУ";};
image.src="../map/previews/district-1.png";