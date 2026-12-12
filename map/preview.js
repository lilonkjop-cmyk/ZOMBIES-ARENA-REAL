import{hydrateDistrict}from'./load.js';
import{createCamera,resizeCamera,panCamera,zoomCameraAt}from'./camera.js';
import{drawDistrict}from'../render/map.js';
import{createTileCache}from'./tile-cache.js';

const canvas=document.querySelector('#map');
const ctx=canvas.getContext('2d',{alpha:false});
const status=document.querySelector('#status');
const TILE_SIZE=256;
const TILE_RESOLUTION=2;
const TILE_CACHE_LIMIT=36;
let district,camera,tileCache,overviewImage;
let pointers=new Map(),lastPinch=0,lastCenter=null,raf=0;
let bakingQueue=[],queuedTiles=new Set(),bakeScheduled=false,interacting=false;

function resize(){
  const dpr=Math.min(devicePixelRatio||1,2),w=innerWidth,h=innerHeight;
  canvas.width=Math.round(w*dpr);
  canvas.height=Math.round(h*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0);
  if(camera)resizeCamera(camera,w,h);
  draw();
}

function tileKey(x,y){return x+','+y;}

function queueVisibleTiles(){
  if(!tileCache||!camera)return;
  const left=Math.max(0,Math.floor(camera.x/TILE_SIZE));
  const top=Math.max(0,Math.floor(camera.y/TILE_SIZE));
  const right=Math.min(Math.ceil(camera.mapWidth/TILE_SIZE)-1,
    Math.floor((camera.x+camera.viewportWidth/camera.zoom)/TILE_SIZE));
  const bottom=Math.min(Math.ceil(camera.mapHeight/TILE_SIZE)-1,
    Math.floor((camera.y+camera.viewportHeight/camera.zoom)/TILE_SIZE));
  const centerX=(left+right)/2,centerY=(top+bottom)/2;
  const candidates=[];
  // Bake the visible area first, then a one-tile safety margin for smooth panning.
  for(let y=Math.max(0,top-1);y<=Math.min(bottom+1,Math.ceil(camera.mapHeight/TILE_SIZE)-1);y++){
    for(let x=Math.max(0,left-1);x<=Math.min(right+1,Math.ceil(camera.mapWidth/TILE_SIZE)-1);x++){
      if(tileCache.has(x,y)||queuedTiles.has(tileKey(x,y)))continue;
      const visible=x>=left&&x<=right&&y>=top&&y<=bottom;
      candidates.push({x,y,priority:(visible?0:100)+Math.hypot(x-centerX,y-centerY)});
    }
  }
  candidates.sort((a,b)=>a.priority-b.priority);
  for(const tile of candidates){
    const key=tileKey(tile.x,tile.y);
    queuedTiles.add(key);
    bakingQueue.push(tile);
  }
  scheduleBake();
}

function scheduleBake(){
  if(bakeScheduled||interacting||!bakingQueue.length)return;
  bakeScheduled=true;
  const run=()=>{
    bakeScheduled=false;
    if(interacting||!bakingQueue.length)return;
    const tile=bakingQueue.shift();
    queuedTiles.delete(tileKey(tile.x,tile.y));
    tileCache.get(tile.x,tile.y);
    draw();
    if(bakingQueue.length)scheduleBake();
  };
  if('requestIdleCallback'in window)requestIdleCallback(run,{timeout:180});
  else setTimeout(run,40);
}

function draw(){
  if(!district||!camera)return;
  const dpr=Math.min(devicePixelRatio||1,2);
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,camera.viewportWidth,camera.viewportHeight);
  ctx.fillStyle='#1B1F24';
  ctx.fillRect(0,0,camera.viewportWidth,camera.viewportHeight);

  // The generated overview is a static, low-zoom fallback. Detailed tiles
  // gradually replace it as they are baked once and retained in the LRU cache.
  if(overviewImage?.complete&&overviewImage.naturalWidth){
    ctx.drawImage(overviewImage,-camera.x*camera.zoom,-camera.y*camera.zoom,
      camera.mapWidth*camera.zoom,camera.mapHeight*camera.zoom);
  }

  if(camera.zoom>=0.65&&tileCache){
    const left=Math.max(0,Math.floor(camera.x/TILE_SIZE));
    const top=Math.max(0,Math.floor(camera.y/TILE_SIZE));
    const right=Math.min(Math.ceil(camera.mapWidth/TILE_SIZE)-1,
      Math.floor((camera.x+camera.viewportWidth/camera.zoom)/TILE_SIZE));
    const bottom=Math.min(Math.ceil(camera.mapHeight/TILE_SIZE)-1,
      Math.floor((camera.y+camera.viewportHeight/camera.zoom)/TILE_SIZE));
    for(let y=top;y<=bottom;y++){
      for(let x=left;x<=right;x++){
        if(!tileCache.has(x,y))continue;
        const tile=tileCache.get(x,y);
        const worldX=x*TILE_SIZE,worldY=y*TILE_SIZE;
        const drawX=(worldX-camera.x)*camera.zoom;
        const drawY=(worldY-camera.y)*camera.zoom;
        const visibleWidth=Math.min(TILE_SIZE,camera.mapWidth-worldX);
        const visibleHeight=Math.min(TILE_SIZE,camera.mapHeight-worldY);
        ctx.drawImage(tile,0,0,visibleWidth*TILE_RESOLUTION,visibleHeight*TILE_RESOLUTION,
          drawX,drawY,visibleWidth*camera.zoom,visibleHeight*camera.zoom);
      }
    }
    queueVisibleTiles();
  }

  // Temporary radial guides help inspect real OSM density around the campaign anchor.
  // They are analysis aids only; final playable borders must be snapped to streets.
  if (district.campaignGuideRadii?.length) {
    const pad = district.visualPaddingCells ?? 0;
    const cellMeters = district.cellMeters ?? 8;
    const centerX = (-district.offsetMeters.x / cellMeters + pad) * district.cellPixels;
    const centerY = (-district.offsetMeters.y / cellMeters + pad) * district.cellPixels;
    const screenX = (centerX - camera.x) * camera.zoom;
    const screenY = (centerY - camera.y) * camera.zoom;
    ctx.save();
    ctx.lineWidth = Math.max(1, 1.4 * camera.zoom);
    ctx.setLineDash([7, 5]);
    ctx.font = '12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < district.campaignGuideRadii.length; i++) {
      const radius = district.campaignGuideRadii[i];
      const screenRadius = radius / cellMeters * district.cellPixels * camera.zoom;
      ctx.beginPath();
      ctx.arc(screenX, screenY, screenRadius, 0, Math.PI * 2);
      ctx.strokeStyle = ['#F3D36A','#7ED6C1','#83B7F5','#D2A0F5','#F29A79'][i];
      ctx.stroke();
      const labelX = screenX + screenRadius * 0.707;
      const labelY = screenY - screenRadius * 0.707;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fillText(`${i + 1} · ${radius} м`, labelX + 5, labelY);
    }
    ctx.restore();
  }

  if(!raf)raf=requestAnimationFrame(()=>{raf=0;});
}

function point(e){
  const r=canvas.getBoundingClientRect();
  return{x:e.clientX-r.left,y:e.clientY-r.top};
}
function pinch(){
  const p=[...pointers.values()];
  if(p.length<2){lastPinch=0;lastCenter=null;return;}
  const dx=p[0].x-p[1].x,dy=p[0].y-p[1].y,d=Math.hypot(dx,dy);
  const c={x:(p[0].x+p[1].x)/2,y:(p[0].y+p[1].y)/2};
  if(lastPinch){
    if(lastCenter)panCamera(camera,c.x-lastCenter.x,c.y-lastCenter.y);
    zoomCameraAt(camera,d/lastPinch,c.x,c.y);
  }
  lastPinch=d;lastCenter=c;draw();
}
canvas.addEventListener('pointerdown',e=>{
  interacting=true;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId,point(e));
  if(pointers.size===1)lastCenter=point(e);else pinch();
});
canvas.addEventListener('pointermove',e=>{
  if(!pointers.has(e.pointerId))return;
  const p=point(e);pointers.set(e.pointerId,p);
  if(pointers.size>=2)pinch();
  else if(lastCenter){panCamera(camera,p.x-lastCenter.x,p.y-lastCenter.y);lastCenter=p;}
  draw();
});
for(const name of ['pointerup','pointercancel','lostpointercapture']){
  canvas.addEventListener(name,e=>{
    pointers.delete(e.pointerId);
    if(pointers.size<2){
      lastPinch=0;
      lastCenter=pointers.size?[...pointers.values()][0]:null;
    }
    if(!pointers.size){interacting=false;scheduleBake();}
  });
}
canvas.addEventListener('wheel',e=>{
  e.preventDefault();
  const p=point(e);
  zoomCameraAt(camera,e.deltaY<0?1.12:1/1.12,p.x,p.y);
  draw();
},{passive:false});
addEventListener('resize',resize);

try{
  const response=await fetch('./map/data/district-1.json');
  if(!response.ok)throw new Error('Файл района ещё не создан. Сначала выполните npm run map:build.');
  district={...hydrateDistrict(await response.json()),cellPixels:8,campaignGuideRadii:[400,800,1200,1600,2000]};
  const mapWidth=(district.width+2*(district.visualPaddingCells??0))*8;
  const mapHeight=(district.height+2*(district.visualPaddingCells??0))*8;
  tileCache=createTileCache({
    tileSize:TILE_SIZE,
    resolution:TILE_RESOLUTION,
    maxTiles:TILE_CACHE_LIMIT,
    createCanvas:(width,height)=>{
      const tile=document.createElement('canvas');
      tile.width=width;tile.height=height;
      return tile;
    },
    renderTile:(tile,x,y,size,resolution)=>{
      const tileContext=tile.getContext('2d');
      tileContext.setTransform(resolution,0,0,resolution,0,0);
      drawDistrict(tileContext,district,{
        x,y,zoom:1,viewportWidth:size,viewportHeight:size
      });
    }
  });
  overviewImage=new Image();
  overviewImage.src='./map/previews/district-1.png';
  overviewImage.onload=draw;
  const fitZoom=Math.min(innerWidth/mapWidth,innerHeight/mapHeight)*.94;
  camera=createCamera(mapWidth,mapHeight,innerWidth,innerHeight,
    {zoom:fitZoom,minZoom:.18,maxZoom:3});
  resize();
  status.textContent=`Район 1 — ${district.name}
Сетка: ${district.width}×${district.height} клеток · 8 м
Здания: ${district.buildings.length} · мосты: ${district.bridges.length} · въезды: ${district.entries.length}
Карта запекается в тайлы по мере просмотра — кадры не перерисовывают здания.\nПунктирные окружности — только ориентиры анализа, не границы уровней.
OSM: ${district.osm.timestamp??'время не указано'}
Перетаскивание — камера · колесо/щипок — масштаб`;
}catch(error){
  status.textContent=error.message;
}
