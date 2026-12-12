import fs from 'node:fs/promises';
import path from 'node:path';
import{fileURLToPath}from'node:url';
import{DISTRICT_1}from'../map/areas.js';
import{projectMeters,polygonContains,distanceToSegmentSquared}from'../map/projection.js';
import{validateDistrict}from'../map/validate.js';
import{roadWidthCells}from'../map/roads.js';
import{applyDistrictFixes}from'../map/fixes.js';
import{createPopulationClusters}from'../map/clusters.js';
import{groupBuildingBlocks}from'../map/blocks.js';
import{keepLargestLandComponent,normalizeEntries}from'../map/connectivity.js';
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),OUT=path.join(ROOT,'map/data/district-1.json'),PNG=path.join(ROOT,'map/previews/district-1.png'),B=DISTRICT_1.overpassBounds;
const query=`[out:json][timeout:120];(way["building"](${B.south},${B.west},${B.north},${B.east});way["highway"](${B.south},${B.west},${B.north},${B.east});way["natural"="water"](${B.south},${B.west},${B.north},${B.east});way["waterway"](${B.south},${B.west},${B.north},${B.east});way["leisure"="park"](${B.south},${B.west},${B.north},${B.east});way["landuse"="cemetery"](${B.south},${B.west},${B.north},${B.east});way["bridge"](${B.south},${B.west},${B.north},${B.east}););out body geom;`;
const originLon=DISTRICT_1.boundary.reduce((s,p)=>s+p[0],0)/DISTRICT_1.boundary.length,originLat=DISTRICT_1.boundary.reduce((s,p)=>s+p[1],0)/DISTRICT_1.boundary.length;let rotation=DISTRICT_1.rotationDegrees*Math.PI/180;
const project=geometry=>(geometry??[]).map(p=>projectMeters(p.lon,p.lat,originLon,originLat,rotation));let boundary=project(DISTRICT_1.boundary.map(([lon,lat])=>({lon,lat})));
let minX=Math.min(...boundary.map(p=>p.x)),maxX=Math.max(...boundary.map(p=>p.x)),minY=Math.min(...boundary.map(p=>p.y)),maxY=Math.max(...boundary.map(p=>p.y));const cell=DISTRICT_1.cellMeters;let width=Math.ceil((maxX-minX)/cell),height=Math.ceil((maxY-minY)/cell),surface=new Uint8Array(width*height),parkCells=[];
const contains=(x,y,p)=>polygonContains({x,y},p),area=p=>{let a=0;for(let i=0,j=p.length-1;i<p.length;j=i++)a+=p[j].x*p[i].y-p[i].x*p[j].y;return Math.abs(a/2);};
function polygon(poly,value){if(poly.length<3)return[];const touched=[],xs=poly.map(p=>p.x),ys=poly.map(p=>p.y),x0=Math.max(0,Math.floor((Math.min(...xs)-minX)/cell)),x1=Math.min(width-1,Math.floor((Math.max(...xs)-minX)/cell)),y0=Math.max(0,Math.floor((Math.min(...ys)-minY)/cell)),y1=Math.min(height-1,Math.floor((Math.max(...ys)-minY)/cell));for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)if(contains(minX+(x+.5)*cell,minY+(y+.5)*cell,poly)){const i=y*width+x;surface[i]=value;touched.push(i);}return touched;}
function line(points,half,value,waterOnly=false){for(let s=1;s<points.length;s++){const a=points[s-1],b=points[s],x0=Math.max(0,Math.floor((Math.min(a.x,b.x)-half-minX)/cell)),x1=Math.min(width-1,Math.floor((Math.max(a.x,b.x)+half-minX)/cell)),y0=Math.max(0,Math.floor((Math.min(a.y,b.y)-half-minY)/cell)),y1=Math.min(height-1,Math.floor((Math.max(a.y,b.y)+half-minY)/cell));for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){const i=y*width+x;if((!waterOnly||surface[i]===1)&&distanceToSegmentSquared(minX+(x+.5)*cell,minY+(y+.5)*cell,a.x,a.y,b.x,b.y)<=half*half)surface[i]=value;}}}
function runs(a){const out=[];if(!a.length)return out;let v=a[0],n=1;for(let i=1;i<a.length;i++){if(a[i]===v&&n<65535)n++;else{out.push([v,n]);v=a[i];n=1;}}out.push([v,n]);return out;}
function crc(buf){let c=0xffffffff;for(const b of buf){c^=b;for(let k=0;k<8;k++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
function chunk(type,data){const t=Buffer.from(type),len=Buffer.alloc(4),sum=Buffer.alloc(4);len.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([t,data])));return Buffer.concat([len,t,data,sum]);}
async function writePng(file,w,h,rgba){const z=await import('node:zlib'),rows=Buffer.alloc((w*4+1)*h);for(let y=0;y<h;y++){const o=y*(w*4+1);rows[o]=0;rgba.copy(rows,o+1,y*w*4,(y+1)*w*4);}const ih=Buffer.alloc(13);ih.writeUInt32BE(w,0);ih.writeUInt32BE(h,4);ih[8]=8;ih[9]=6;await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ih),chunk('IDAT',z.deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]));}
function rgbaFor(a){const colors=[[27,31,36,255],[29,58,82,255],[36,61,44,255],[46,52,60,255],[74,81,92,255],[70,81,91,255]],p=Buffer.alloc(a.length*4);for(let i=0;i<a.length;i++)p.set(colors[a[i]]??colors[0],i*4);return p;}
console.log(`Fetching OSM data for ${width}x${height} grid…`);
async function fetchOverpass(){const failures=[];for(const endpoint of ['https://overpass-api.de/api/interpreter','https://overpass.kumi.systems/api/interpreter','https://overpass.nchc.org.tw/api/interpreter']){try{const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded;charset=UTF-8','user-agent':'LastRampartMapBuilder/1.0 (one-time offline map generation)'},body:new URLSearchParams({data:query}),signal:AbortSignal.timeout(45000)});if(!r.ok)throw new Error(`${r.status} ${r.statusText}`);const json=await r.json();if(json.elements?.length)return json;throw new Error(json.remark??'empty OSM response');}catch(e){failures.push(`${endpoint}: ${e.message}`);}}
console.warn('Overpass unavailable; trying the official OSM map download API.');return{failures};}
function xmlAttr(text,name){const m=text.match(new RegExp(name+'="([^"]*)"'));return m?m[1].replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>'):'';}
function parseOsmMapXml(xml){const nodes=new Map();for(const m of xml.matchAll(/<node\b([^>]*)\/>/g)){const id=xmlAttr(m[1],'id');nodes.set(id,{lon:Number(xmlAttr(m[1],'lon')),lat:Number(xmlAttr(m[1],'lat'))});}
 const elements=[];for(const m of xml.matchAll(/<way\b([^>]*)>([\s\S]*?)<\/way>/g)){const id=Number(xmlAttr(m[1],'id')),body=m[2],tags={};for(const t of body.matchAll(/<tag\b([^>]*)\/>/g))tags[xmlAttr(t[1],'k')]=xmlAttr(t[1],'v');const geometry=[];for(const n of body.matchAll(/<nd\b([^>]*)\/>/g)){const p=nodes.get(xmlAttr(n[1],'ref'));if(p)geometry.push(p);}if(geometry.length>=2)elements.push({type:'way',id,tags,geometry});}
 const timestamp=xml.match(/<osm\b[^>]*timestamp="([^"]+)"/)?.[1]??null;return{elements,osm3s:{timestamp_osm_base:timestamp},source:'osm-map-api'};}
let data=await fetchOverpass();
if(!data.elements?.length){
 const failures=data.failures??[],b=DISTRICT_1.overpassBounds,step=.01,tiles=[];
 for(let south=b.south;south<b.north-1e-9;south+=step){
  for(let west=b.west;west<b.east-1e-9;west+=step){
   tiles.push({west,south,east:Math.min(b.east,west+step),north:Math.min(b.north,south+step)});
  }
 }
 const elements=new Map(),tileErrors=[];
 for(let i=0;i<tiles.length;i+=4){
  const batch=await Promise.all(tiles.slice(i,i+4).map(async tile=>{
   const url=`https://api.openstreetmap.org/api/0.6/map?bbox=${tile.west},${tile.south},${tile.east},${tile.north}`;
   const response=await fetch(url,{headers:{'user-agent':'LastRampartMapBuilder/1.0 (one-time offline map generation)'},signal:AbortSignal.timeout(90000)});
   if(!response.ok)throw new Error(`${response.status} ${response.statusText} for ${url}`);
   return parseOsmMapXml(await response.text());
  }));
  for(const tileData of batch){
   for(const element of tileData.elements)elements.set(`${element.type}/${element.id}`,element);
  }
 }
 data={elements:[...elements.values()],source:'osm-map-api-tiled'};
 if(!data.elements.length)throw new Error(`OSM data unavailable. Overpass: ${failures.join(' | ')}. Tiled OSM map API returned no mapped ways. No synthetic map was substituted.`);
 console.log(`Loaded ${data.elements.length} unique OSM ways from ${tiles.length} small map tiles.`);
}

if(!data?.elements?.length)throw new Error('OSM returned no mapped ways for this district. No synthetic map was substituted.');
// Align the local grid to the dominant street axis using an undirected circular mean.
let axisX=0,axisY=0,axisWeight=0;
for(const e of data.elements){if(e.type!=='way'||!e.tags?.highway||!Array.isArray(e.geometry))continue;for(let i=1;i<e.geometry.length;i++){const a=projectMeters(e.geometry[i-1].lon,e.geometry[i-1].lat,originLon,originLat,0),b=projectMeters(e.geometry[i].lon,e.geometry[i].lat,originLon,originLat,0),dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);if(len<1)continue;const angle=Math.atan2(dy,dx);axisX+=Math.cos(2*angle)*len;axisY+=Math.sin(2*angle)*len;axisWeight+=len;}}
if(axisWeight>0&&Math.hypot(axisX,axisY)>axisWeight*.05)rotation=.5*Math.atan2(axisY,axisX);
boundary=project(DISTRICT_1.boundary.map(([lon,lat])=>({lon,lat})));
minX=Math.min(...boundary.map(p=>p.x));maxX=Math.max(...boundary.map(p=>p.x));minY=Math.min(...boundary.map(p=>p.y));maxY=Math.max(...boundary.map(p=>p.y));
width=Math.ceil((maxX-minX)/cell);height=Math.ceil((maxY-minY)/cell);surface=new Uint8Array(width*height);parkCells.length=0;

for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(!contains(minX+(x+.5)*cell,minY+(y+.5)*cell,boundary))surface[y*width+x]=1;
const features=data.elements.filter(e=>e.type==='way'&&e.geometry?.length>=2).map(e=>({...e,points:project(e.geometry)})),buildings=[],backgroundBuildings=[];
for(const e of features){const t=e.tags??{};if(t.natural==='water'||t.waterway==='riverbank'||t.landuse==='reservoir')polygon(e.points,1);}
for(const e of features){const t=e.tags??{};if(t.leisure==='park'||t.landuse==='cemetery')parkCells.push(...polygon(e.points,2));}
for(const e of features){const t=e.tags??{};if(t.building&&area(e.points)>=cell*cell*.35){const cells=polygon(e.points,4);const points=e.points.map(p=>[+((p.x-minX)/cell).toFixed(2),+((p.y-minY)/cell).toFixed(2)]);const center=e.points.reduce((a,p)=>({x:a.x+p.x/e.points.length,y:a.y+p.y/e.points.length}),{x:0,y:0});const centerInside=contains(center.x,center.y,boundary);const building={id:e.id,cells,floors:Math.max(1,Math.min(9,Number(t['building:levels'])||Number(t.height)/3||3)),points};if(cells.length||centerInside)buildings.push(building);if(!centerInside||points.some(([x,y])=>x<0||y<0||x>width||y>height))backgroundBuildings.push({id:e.id,floors:building.floors,points});}}
for(const e of features){const t=e.tags??{};if(t.waterway==='river'||t.waterway==='stream')line(e.points,12,1);const roadWidth=roadWidthCells(t);if(roadWidth)line(e.points,roadWidth*cell/2,3);if(t.bridge&&t.bridge!=='no')line(e.points,cell*1.5,5,true);}
const terrain=new Uint8Array(surface.length);for(let i=0;i<surface.length;i++)terrain[i]=surface[i]===1||surface[i]===4?1:0;
const bridges=features.filter(e=>e.tags?.bridge&&e.tags.bridge!=='no').map(e=>{const cells=e.points.map(p=>({x:Math.floor((p.x-minX)/cell),y:Math.floor((p.y-minY)/cell)})).filter(p=>p.x>=0&&p.y>=0&&p.x<width&&p.y<height);const unique=[...new Map(cells.map(p=>[`${p.x},${p.y}`,p])).values()];return{id:e.id,name:e.tags.name??'',cells:unique};}).filter(b=>b.cells.length>=2);
// Clip every rasterized feature back to the district polygon.
for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(!contains(minX+(x+.5)*cell,minY+(y+.5)*cell,boundary)){surface[y*width+x]=1;terrain[y*width+x]=1;}
// Bridges are passable over water, but only inside the playable district polygon.
for(const bridge of bridges)for(const p of bridge.cells){const i=p.y*width+p.x;if(i>=0&&i<terrain.length&&contains(minX+(p.x+.5)*cell,minY+(p.y+.5)*cell,boundary)){terrain[i]=0;surface[i]=5;}}
const landReport=keepLargestLandComponent(width,height,terrain,surface);
// Four road approaches bring waves into the dense city from the district perimeter.
function boundaryDistance(p){let best=Infinity;for(let i=0,j=boundary.length-1;i<boundary.length;j=i++){const a=boundary[j],b=boundary[i];best=Math.min(best,distanceToSegmentSquared(p.x,p.y,a.x,a.y,b.x,b.y));}return Math.sqrt(best);}
const entries=[];
const entrySides=[
 {name:'Западный въезд',edge:'west'},
 {name:'Северный въезд',edge:'north'},
 {name:'Восточный въезд',edge:'east'},
 {name:'Южный въезд',edge:'south'}
];
for(const spec of entrySides){
 const candidates=[];
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=y*width+x;if(surface[i]!==3||terrain[i]===1)continue;
  const cross=spec.edge==='west'||spec.edge==='east'?y/height:x/width;
  if(cross<.18||cross>.82)continue;
  const edgeDistance=spec.edge==='west'?x:spec.edge==='east'?width-1-x:spec.edge==='south'?y:height-1-y;
  if(edgeDistance>(spec.edge==='west'||spec.edge==='east'?width:height)*.22)continue;
  const p={x:minX+(x+.5)*cell,y:minY+(y+.5)*cell},distance=boundaryDistance(p);
  if(distance>320)continue;
  candidates.push({x,y,score:distance+edgeDistance*cell*.45});
 }
 candidates.sort((a,b)=>a.score-b.score);
 let selected=null;
 for(const candidate of candidates){
  if(entries.some(e=>Math.hypot(e.x-candidate.x,e.y-candidate.y)<20))continue;
  const normalized=normalizeEntries([{name:spec.name,x:candidate.x,y:candidate.y}],width,height,terrain);
  if(normalized.length){selected=normalized[0];break;}
 }
 if(!selected)throw new Error(`Could not find a 3-cell road entry on the ${spec.edge} side of the city district`);
 entries.push(selected);
}
const districtDraft={width,height,terrain,surface,buildings,bridges,entries,clusters:createPopulationClusters(width,height,surface,parkCells)};
const fixesPath=path.join(ROOT,'maps/fixes/district-1.json');
let fixOperations=[];try{const fixFile=JSON.parse(await fs.readFile(fixesPath,'utf8'));fixOperations=Array.isArray(fixFile.operations)?fixFile.operations:[];}catch(error){if(error.code!=='ENOENT')throw new Error(`Invalid district fixes file: ${error.message}`);}
const fixReport=applyDistrictFixes(districtDraft,fixOperations);
const roadVectors=features.filter(e=>e.tags?.highway&&e.points.length>=2).map(e=>({id:e.id,kind:e.tags.highway,...(e.tags.name?{name:e.tags.name}:{}),...(e.tags.bridge&&e.tags.bridge!=='no'?{bridge:true}:{}),points:e.points.map(p=>[+((p.x-minX)/cell).toFixed(2),+((p.y-minY)/cell).toFixed(2)])}));
const district={id:DISTRICT_1.id,name:DISTRICT_1.name,cellMeters:cell,width,height,origin:{lon:originLon,lat:originLat},offsetMeters:{x:minX,y:minY},rotationDegrees:+(rotation*180/Math.PI).toFixed(3),visualPaddingCells:16,terrainRle:runs(terrain),surfaceRle:runs(surface),buildings,buildingBlocks:groupBuildingBlocks(buildings,width,surface),backgroundBuildings,bridges,roadVectors,entries:districtDraft.entries,clusters:districtDraft.clusters,fixesApplied:fixReport.applied,osm:{timestamp:data.osm3s?.timestamp_osm_base??null,elementCount:data.elements.length,license:'© OpenStreetMap contributors, ODbL 1.0'}};
const report=validateDistrict({width,height,terrain,surface,buildings,entries:district.entries,bridges,clusters:district.clusters});if(!report.ok)throw new Error(`District validation failed: ${report.errors.join('; ')}`);
await fs.mkdir(path.dirname(OUT),{recursive:true});await fs.writeFile(OUT,JSON.stringify({...district,validation:report},null,2)+'\n');const previewScale=4,previewPad=16,previewWidth=(width+previewPad*2)*previewScale,previewHeight=(height+previewPad*2)*previewScale,preview=Buffer.alloc(previewWidth*previewHeight*4);
for(let i=0;i<previewWidth*previewHeight;i++)preview.set([27,31,36,255],i*4);
const px=(x,y)=>({x:(x+previewPad)*previewScale,y:(y+previewPad)*previewScale});
function fillPoly(points,color){if(points.length<3)return;const pts=points.map(([x,y])=>px(x,y)),minY=Math.max(0,Math.floor(Math.min(...pts.map(p=>p.y)))),maxY=Math.min(previewHeight-1,Math.ceil(Math.max(...pts.map(p=>p.y))));for(let y=minY;y<=maxY;y++){const scan=y+.5,ints=[];for(let i=0,j=pts.length-1;i<pts.length;j=i++){const a=pts[j],b=pts[i];if((a.y>scan)!==(b.y>scan))ints.push(a.x+(scan-a.y)*(b.x-a.x)/(b.y-a.y));}ints.sort((a,b)=>a-b);for(let k=0;k+1<ints.length;k+=2){const x0=Math.max(0,Math.ceil(ints[k])),x1=Math.min(previewWidth-1,Math.floor(ints[k+1]));for(let x=x0;x<=x1;x++)preview.set(color,(y*previewWidth+x)*4);}}}
function strokePoly(points,color){if(points.length<2)return;const pts=points.map(([x,y])=>px(x,y));for(let i=0;i<pts.length;i++){let x0=Math.round(pts[i].x),y0=Math.round(pts[i].y),x1=Math.round(pts[(i+1)%pts.length].x),y1=Math.round(pts[(i+1)%pts.length].y),dx=Math.abs(x1-x0),sx=x0<x1?1:-1,dy=-Math.abs(y1-y0),sy=y0<y1?1:-1,err=dx+dy;for(;;){if(x0>=0&&y0>=0&&x0<previewWidth&&y0<previewHeight)preview.set(color,(y0*previewWidth+x0)*4);if(x0===x1&&y0===y1)break;const e2=2*err;if(e2>=dy){err+=dy;x0+=sx;}if(e2<=dx){err+=dx;y0+=sy;}}}}
const dark=[51,57,66,255],outline=[37,43,50,255],roofs=[[74,81,92,255],[77,84,94,255],[71,78,88,255],[80,87,97,255],[69,76,86,255]];
for(const b of backgroundBuildings)fillPoly(b.points.map(([x,y])=>[x,y-Math.min(18,Math.max(2,(Number(b.floors)||2)*2))/previewScale]),[74,81,92,150]);
const mapPixels=rgbaFor(surface);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const c=mapPixels.subarray((y*width+x)*4,(y*width+x+1)*4);for(let py=0;py<previewScale;py++)for(let px0=0;px0<previewScale;px0++)preview.set(c,(((y+previewPad)*previewScale+py)*previewWidth+(x+previewPad)*previewScale+px0)*4);}
const sortedBuildings=[...buildings].sort((a,b)=>{const ay=a.points.reduce((s,p)=>s+p[1],0)/a.points.length,by=b.points.reduce((s,p)=>s+p[1],0)/b.points.length;return ay-by;});
for(const b of sortedBuildings){const points=b.points;if(points.length<3)continue;const lift=Math.min(18,Math.max(2,(Number(b.floors)||2)*2))/previewScale;for(let i=0;i<points.length;i++){const a=points[i],q=points[(i+1)%points.length];fillPoly([[a[0],a[1]],[q[0],q[1]],[q[0],q[1]-lift],[a[0],a[1]-lift]],dark);}fillPoly(points.map(([x,y])=>[x,y-lift]),roofs[Math.abs(Number(b.id)||0)%roofs.length]);strokePoly(points.map(([x,y])=>[x,y-lift]),outline);}
await writePng(PNG,previewWidth,previewHeight,preview);
console.log(JSON.stringify({output:path.relative(ROOT,OUT),preview:path.relative(ROOT,PNG),district:DISTRICT_1.name,osmTimestamp:district.osm.timestamp,elements:data.elements.length,width,height,cellMeters:cell,buildings:buildings.length,backgroundBuildings:backgroundBuildings.length,bridges:bridges.length,entries:district.entries.map(e=>e.name),land:landReport,validation:report},null,2));
