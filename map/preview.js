import{hydrateDistrict}from'./load.js';
import{createCamera,resizeCamera,panCamera,zoomCameraAt}from'./camera.js';
import{drawDistrict}from'../render/map.js';
const canvas=document.querySelector('#map'),ctx=canvas.getContext('2d'),status=document.querySelector('#status');
let district,camera,pointers=new Map(),lastPinch=0,lastCenter=null,raf=0;
function resize(){const dpr=Math.min(devicePixelRatio||1,2),w=innerWidth,h=innerHeight;canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);if(camera)resizeCamera(camera,w,h);draw();}
function draw(){if(!district||!camera)return;drawDistrict(ctx,district,camera);if(!raf)raf=requestAnimationFrame(()=>{raf=0;});}
function point(e){const r=canvas.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};}
function pinch(){const p=[...pointers.values()];if(p.length<2){lastPinch=0;lastCenter=null;return;}const dx=p[0].x-p[1].x,dy=p[0].y-p[1].y,d=Math.hypot(dx,dy),c={x:(p[0].x+p[1].x)/2,y:(p[0].y+p[1].y)/2};if(lastPinch){if(lastCenter)panCamera(camera,c.x-lastCenter.x,c.y-lastCenter.y);zoomCameraAt(camera,d/lastPinch,c.x,c.y);}lastPinch=d;lastCenter=c;draw();}
canvas.addEventListener('pointerdown',e=>{canvas.setPointerCapture(e.pointerId);pointers.set(e.pointerId,point(e));if(pointers.size===1)lastCenter=point(e);else pinch();});
canvas.addEventListener('pointermove',e=>{if(!pointers.has(e.pointerId))return;const p=point(e);pointers.set(e.pointerId,p);if(pointers.size>=2)pinch();else if(lastCenter){panCamera(camera,p.x-lastCenter.x,p.y-lastCenter.y);lastCenter=p;}draw();});
for(const name of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(name,e=>{pointers.delete(e.pointerId);if(pointers.size<2){lastPinch=0;lastCenter=pointers.size?[...pointers.values()][0]:null;}});
canvas.addEventListener('wheel',e=>{e.preventDefault();const p=point(e);zoomCameraAt(camera,e.deltaY<0?1.12:1/1.12,p.x,p.y);draw();},{passive:false});
addEventListener('resize',resize);
try{const response=await fetch('./map/data/district-1.json');if(!response.ok)throw new Error('Файл района ещё не создан. Сначала выполните npm run map:build.');district={...hydrateDistrict(await response.json()),cellPixels:8};const mapWidth=(district.width+2*(district.visualPaddingCells??0))*8,mapHeight=(district.height+2*(district.visualPaddingCells??0))*8,fitZoom=Math.min(innerWidth/mapWidth,innerHeight/mapHeight)*.94;camera=createCamera(mapWidth,mapHeight,innerWidth,innerHeight,{zoom:fitZoom,minZoom:.18,maxZoom:3});resize();status.textContent=`Район 1 — ${district.name}\nСетка: ${district.width}×${district.height} клеток · 8 м\nЗдания: ${district.buildings.length} · мосты: ${district.bridges.length} · въезды: ${district.entries.length}\nOSM: ${district.osm.timestamp??'время не указано'}\nПеретаскивание — камера · колесо/щипок — масштаб`;}catch(error){status.textContent=error.message;}
