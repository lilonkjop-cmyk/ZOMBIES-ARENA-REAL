import test from 'node:test';
import assert from 'node:assert/strict';
import{projectMeters,polygonContains,distanceToSegmentSquared}from'../map/projection.js';
import{floodLand,validateDistrict}from'../map/validate.js';
import{decodeRuns,hydrateDistrict}from'../map/load.js';
import{createCamera,panCamera,zoomCameraAt,screenToMap}from'../map/camera.js';
test('local projection preserves meter scale and rotates coordinates',()=>{const p=projectMeters(30.001,59,30,59,0);assert.ok(p.x>50&&p.x<60);assert.ok(Math.abs(p.y)<.01);const r=projectMeters(30.001,59,30,59,Math.PI/2);assert.ok(Math.abs(r.y+p.x)<.01);});
test('polygon containment and segment distance work',()=>{const poly=[{x:0,y:0},{x:10,y:0},{x:10,y:10},{x:0,y:10}];assert.equal(polygonContains({x:5,y:5},poly),true);assert.equal(polygonContains({x:15,y:5},poly),false);assert.equal(distanceToSegmentSquared(5,3,0,0,10,0),9);});
test('land flood fill detects disconnected terrain',()=>{const terrain=new Uint8Array([0,1,0,0,1,0,0,1,0]);const seen=floodLand(3,3,terrain,0);assert.equal([...seen].reduce((a,b)=>a+b,0),3);const report=validateDistrict({width:3,height:3,terrain});assert.equal(report.ok,false);assert.match(report.errors[0],/disconnected/);});
test('district validation accepts connected land and checks entries and bridges',()=>{const terrain=new Uint8Array(16);terrain[5]=1;const r=validateDistrict({width:4,height:4,terrain,entries:[{x:0,y:0,name:'west'}],bridges:[{id:1,cells:[{x:0,y:1},{x:1,y:1}]}]});assert.equal(r.ok,true);assert.equal(r.connectedCells,15);});
test('RLE loader rejects truncated and overflowing maps',()=>{assert.deepEqual([...decodeRuns([[0,2],[3,2]],4)],[0,0,3,3]);assert.throws(()=>decodeRuns([[0,2]],4),/expected/);assert.throws(()=>decodeRuns([[0,5]],4),/Invalid/);const d=hydrateDistrict({width:2,height:2,terrainRle:[[0,4]],surfaceRle:[[2,4]]});assert.equal(d.surface[0],2);});
test('camera clamps to map, pans, and zooms around cursor',()=>{const c=createCamera(1000,800,500,400);panCamera(c,-100,-50);const a=screenToMap(c,250,200);zoomCameraAt(c,2,250,200);const b=screenToMap(c,250,200);assert.ok(Math.abs(a.x-b.x)<1e-9);assert.ok(Math.abs(a.y-b.y)<1e-9);panCamera(c,1e6,1e6);assert.ok(c.x>=0&&c.y>=0);});

import{roadWidthCells}from'../map/roads.js';
test('road widths follow map specification and skip pedestrian paths',()=>{assert.equal(roadWidthCells({highway:'primary'}),4);assert.equal(roadWidthCells({highway:'tertiary'}),3);assert.equal(roadWidthCells({highway:'service'}),2);for(const highway of ['footway','path','cycleway','steps','pedestrian'])assert.equal(roadWidthCells({highway}),0);assert.equal(roadWidthCells({}),0);});

import{applyDistrictFixes}from'../map/fixes.js';
test('district fixes apply ordered terrain, building and entry corrections',()=>{const d={width:5,height:4,terrain:new Uint8Array(20),surface:new Uint8Array(20),buildings:[{id:123,floors:2}],entries:[]};const r=applyDistrictFixes(d,[{type:'setCells',rect:{x:0,y:0,width:2,height:1},value:'water'},{type:'setFloors',id:123,floors:5},{type:'addBuilding',id:456,rect:{x:2,y:1,width:2,height:2},floors:3},{type:'setEntry',name:'west',cells:[{x:0,y:2},{x:0,y:3},{x:1,y:3}]}]);assert.equal(r.applied,4);assert.equal(d.surface[0],1);assert.equal(d.buildings[0].floors,5);assert.equal(d.buildings[1].id,456);assert.equal(d.buildings[1].cells.length,4);assert.equal(d.terrain[7],1);assert.equal(d.entries[0].cells.length,3);});
test('district fixes reject out-of-bounds and unknown operations',()=>{const d={width:2,height:2,terrain:new Uint8Array(4),surface:new Uint8Array(4),buildings:[],entries:[]};assert.throws(()=>applyDistrictFixes(d,[{type:'setCells',rect:{x:1,y:1,width:2,height:2},value:2}]),/outside/);assert.throws(()=>applyDistrictFixes(d,[{type:'mystery'}]),/Unknown/);});

test('removeBuilding reopens its recorded footprint',()=>{const d={width:2,height:2,terrain:new Uint8Array([1,1,0,0]),surface:new Uint8Array([4,4,0,0]),buildings:[{id:77,cells:[0,1]}],entries:[]};applyDistrictFixes(d,[{type:'removeBuilding',id:77}]);assert.equal(d.terrain[0],0);assert.equal(d.surface[1],0);assert.equal(d.buildings.length,0);});

test('district validation checks cluster placement, entry width and routes',()=>{const terrain=new Uint8Array(25),surface=new Uint8Array(25);terrain[12]=1;surface[12]=4;const good=validateDistrict({width:5,height:5,terrain,surface,entries:[{name:'west',cells:[{x:0,y:1},{x:0,y:2},{x:0,y:3}]}],clusters:[{id:'park-a',x:4,y:2}]});assert.equal(good.ok,true);const narrow=validateDistrict({width:5,height:5,terrain,surface,entries:[{name:'west',cells:[{x:0,y:1},{x:0,y:2}]}],clusters:[{id:'park-a',x:4,y:2}]});assert.ok(narrow.errors.some(e=>e.includes('narrower')));const blocked=validateDistrict({width:5,height:5,terrain,surface,entries:[{name:'west',cells:[{x:0,y:1},{x:0,y:2},{x:0,y:3}]}],clusters:[{id:'inside',x:2,y:2}]});assert.ok(blocked.errors.some(e=>e.includes('water or a building')));});

import{createPopulationClusters}from'../map/clusters.js';
test('population clusters select deterministic passable park centers',()=>{const surface=new Uint8Array(36);for(const i of [7,8,13,14,15,20])surface[i]=2;surface[14]=2;const a=createPopulationClusters(6,6,surface,[7,8,13,14,15,20]),b=createPopulationClusters(6,6,surface,[7,8,13,14,15,20]);assert.deepEqual(a,b);assert.equal(a.length,1);assert.equal(surface[a[0].y*6+a[0].x],2);assert.ok(a[0].areaCells>=4);});
test('small park fragments do not create population clusters',()=>{const surface=new Uint8Array(9);surface[0]=2;surface[1]=2;assert.deepEqual(createPopulationClusters(3,3,surface,[0,1]),[]);});

import{keepLargestLandComponent,normalizeEntries}from'../map/connectivity.js';
test('disconnected land islands are closed while the largest connected region remains',()=>{const terrain=new Uint8Array(25),surface=new Uint8Array(25);terrain[2]=1;terrain[7]=1;terrain[12]=1;terrain[17]=1;terrain[22]=1;const report=keepLargestLandComponent(5,5,terrain,surface);assert.equal(report.closedCells,10);assert.equal(report.connectedCells,10);});
test('isolated land fragments are closed as water',()=>{const terrain=new Uint8Array(9).fill(1),surface=new Uint8Array(9).fill(1);for(const i of [0,1,3,4,8]){terrain[i]=0;surface[i]=0;}const report=keepLargestLandComponent(3,3,terrain,surface);assert.equal(report.closedCells,1);assert.equal(terrain[8],1);assert.equal(surface[8],1);});
test('entries are deduplicated and widened to three connected passable cells',()=>{const terrain=new Uint8Array(25);const entries=normalizeEntries([{name:'north',x:2,y:0},{name:'north',x:3,y:0}],5,5,terrain);assert.equal(entries.length,1);assert.equal(entries[0].cells.length,3);assert.equal(new Set(entries[0].cells.map(p=>p.y*5+p.x)).size,3);});

import{groupBuildingBlocks}from'../map/blocks.js';
test('touching buildings merge into a block but roads keep blocks separate',()=>{const buildings=[{id:1,cells:[11]},{id:2,cells:[12]},{id:3,cells:[23]}],surface=new Uint8Array(40);const blocks=groupBuildingBlocks(buildings,10,surface);assert.equal(blocks.length,1);assert.deepEqual(blocks[0].buildingIds,[1,2,3]);surface[13]=3;const separated=groupBuildingBlocks(buildings,10,surface);assert.equal(separated.length,2);});
test('oversized building blocks split into individual house footprints',()=>{const buildings=[{id:1,cells:[0]},{id:2,cells:[1]},{id:3,cells:[2]},{id:4,cells:[3]}],blocks=groupBuildingBlocks(buildings,20,new Uint8Array(100),2);assert.equal(blocks.length,4);assert.ok(blocks.every(b=>b.buildingIds.length===1));});

import{drawDistrict}from'../render/map.js';
test('map renderer draws neighbouring OSM buildings as separate roof polygons',()=>{
 const calls={fills:0,strokes:0,rects:0};
 const ctx={save(){},restore(){},clearRect(){},fillRect(){calls.rects++;},beginPath(){},moveTo(){},lineTo(){},closePath(){},fill(){calls.fills++;},stroke(){calls.strokes++;}};
 const district={width:4,height:4,surface:new Uint8Array(16),cellPixels:8,visualPaddingCells:0,backgroundBuildings:[],buildings:[
  {id:11,floors:3,points:[[0,0],[1,0],[1,1],[0,1]]},
  {id:12,floors:5,points:[[1.05,0],[2.05,0],[2.05,1],[1.05,1]]}
 ]};
 drawDistrict(ctx,district,{x:0,y:0,zoom:.5,viewportWidth:32,viewportHeight:32});
 assert.equal(calls.strokes,2);
 assert.equal(calls.fills,10);
 assert.ok(calls.rects>0);
});

test('map renderer skips off-screen buildings using its cached spatial index',()=>{
 const calls={strokes:0};
 const ctx={save(){},restore(){},clearRect(){},fillRect(){},beginPath(){},moveTo(){},lineTo(){},closePath(){},fill(){},stroke(){calls.strokes++;}};
 const buildings=[
  {id:1,floors:3,points:[[2,2],[3,2],[3,3],[2,3]]},
  {id:2,floors:3,points:[[400,400],[401,400],[401,401],[400,401]]},
  {id:3,floors:3,points:[[800,800],[801,800],[801,801],[800,801]]}
 ];
 const district={width:1000,height:1000,surface:new Uint8Array(1000*1000),cellPixels:8,visualPaddingCells:0,backgroundBuildings:[],buildings};
 drawDistrict(ctx,district,{x:0,y:0,zoom:1,viewportWidth:80,viewportHeight:80});
 assert.equal(calls.strokes,2);
});

import{createTileCache}from'../map/tile-cache.js';
test('baked map tiles are rendered once and reused from cache',()=>{
 let renders=0;
 const cache=createTileCache({
  tileSize:256,resolution:2,maxTiles:3,
  createCanvas:(width,height)=>({width,height,id:++renders}),
  renderTile:()=>{renders++;}
 });
 const first=cache.get(1,2);
 assert.equal(first,cache.get(1,2));
 assert.equal(renders,2);
 assert.equal(cache.size,1);
});
test('baked tile cache evicts least recently used tiles only when full',()=>{
 const cache=createTileCache({
  tileSize:64,resolution:1,maxTiles:2,
  createCanvas:(width,height)=>({width,height}),
  renderTile:()=>{}
 });
 const a=cache.get(0,0);
 cache.get(1,0);
 cache.get(0,0);
 cache.get(2,0);
 assert.equal(cache.has(0,0),true);
 assert.equal(cache.has(1,0),false);
 assert.equal(cache.has(2,0),true);
 assert.equal(cache.get(0,0),a);
});
