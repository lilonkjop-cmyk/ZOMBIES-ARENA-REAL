export function floodLand(width,height,terrain,startCell){
 const size=width*height;if(terrain.length!==size)throw new RangeError('Terrain size mismatch');
 if(!Number.isInteger(startCell)||startCell<0||startCell>=size||terrain[startCell]===1)return new Uint8Array(size);
 const seen=new Uint8Array(size),queue=new Int32Array(size);let read=0,write=0;queue[write++]=startCell;seen[startCell]=1;
 while(read<write){const cell=queue[read++],x=cell%width,y=(cell/width)|0,visit=n=>{if(!seen[n]&&terrain[n]!==1){seen[n]=1;queue[write++]=n;}};
  if(y)visit(cell-width);if(x+1<width)visit(cell+1);if(y+1<height)visit(cell+width);if(x)visit(cell-1);
 }return seen;
}
function validCell(p,width,height){return p&&Number.isInteger(p.x)&&Number.isInteger(p.y)&&p.x>=0&&p.y>=0&&p.x<width&&p.y<height;}
function reachable(width,height,terrain,seeds,bridgeCells=[]){
 const size=width*height,walkable=terrain.slice();for(const p of bridgeCells)if(validCell(p,width,height))walkable[p.y*width+p.x]=0;
 const seen=new Uint8Array(size),queue=new Int32Array(size);let read=0,write=0;
 for(const p of seeds)if(validCell(p,width,height)){const i=p.y*width+p.x;if(walkable[i]!==1&&!seen[i]){seen[i]=1;queue[write++]=i;}}
 while(read<write){const i=queue[read++],x=i%width,y=(i/width)|0,visit=n=>{if(!seen[n]&&walkable[n]!==1){seen[n]=1;queue[write++]=n;}};
  if(y)visit(i-width);if(x+1<width)visit(i+1);if(y+1<height)visit(i+width);if(x)visit(i-1);
 }return seen;
}
export function validateDistrict(district){
 const errors=[],{width,height,terrain,buildings=[],entries=[],bridges=[],clusters=[],surface}=district;
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1)errors.push('Invalid grid dimensions');
 if(!terrain||terrain.length!==width*height)errors.push('Terrain array does not match dimensions');
 if(surface&&surface.length!==width*height)errors.push('Surface array does not match dimensions');
 if(errors.length)return{ok:false,errors,landCells:0,connectedCells:0};
 let landCells=0,start=-1;for(let i=0;i<terrain.length;i++)if(terrain[i]!==1){landCells++;if(start<0)start=i;}
 const connected=floodLand(width,height,terrain,start);let connectedCells=0;for(let i=0;i<connected.length;i++)connectedCells+=connected[i];
 if(!landCells)errors.push('No passable land cells');if(connectedCells!==landCells)errors.push(`Land is disconnected: ${connectedCells}/${landCells} cells connected`);
 for(const entry of entries){const points=Array.isArray(entry.cells)?entry.cells:[entry];if(Array.isArray(entry.cells)&&points.length<3)errors.push(`Entry ${entry.name??'?'} is narrower than 3 cells`);for(const p of points){if(!validCell(p,width,height)||!connected[p.y*width+p.x])errors.push(`Entry ${entry.name??'?'} is not connected to land`);}}
 for(const bridge of bridges){if(!Array.isArray(bridge.cells)||bridge.cells.length<2)errors.push(`Bridge ${bridge.id??'?'} has fewer than 2 grid cells`);else for(const p of bridge.cells)if(!validCell(p,width,height))errors.push(`Bridge ${bridge.id??'?'} leaves the district grid`);}
 const clusterCells=[];for(const cluster of clusters){const p=cluster.cells?.[0]??cluster;if(!validCell(p,width,height)){errors.push(`Cluster ${cluster.id??'?'} is outside the district grid`);continue;}const i=p.y*width+p.x;if(terrain[i]===1||(surface&&(surface[i]===1||surface[i]===4)))errors.push(`Cluster ${cluster.id??'?'} is inside water or a building`);else clusterCells.push(p);}
 if(clusterCells.length){if(!entries.length)errors.push('Population clusters exist but the district has no wave or evacuation entries');const bridgeCells=bridges.flatMap(b=>b.cells??[]),seeds=entries.flatMap(e=>e.cells??[e]),fromEntries=reachable(width,height,terrain,seeds,bridgeCells);
  for(const p of clusterCells)if(!fromEntries[p.y*width+p.x])errors.push('No path from any entry to a population cluster');
  for(const bridge of bridges.filter(b=>b.entry||b.exit)){const fromBridge=reachable(width,height,terrain,bridge.cells,bridgeCells);if(!clusterCells.some(p=>fromBridge[p.y*width+p.x]))errors.push(`Bridge ${bridge.id??'?'} has no path to a population cluster`);}
 }
 return{ok:errors.length===0,errors,landCells,connectedCells,buildingCount:buildings.length,entryCount:entries.length,bridgeCount:bridges.length,clusterCount:clusters.length};
}
