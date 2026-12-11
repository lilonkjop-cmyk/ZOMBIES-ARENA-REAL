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
