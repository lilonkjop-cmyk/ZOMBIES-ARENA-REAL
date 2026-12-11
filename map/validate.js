export function floodLand(width,height,terrain,startCell){
 const size=width*height;if(terrain.length!==size)throw new RangeError('Terrain size mismatch');
 if(!Number.isInteger(startCell)||startCell<0||startCell>=size||terrain[startCell]===1)return new Uint8Array(size);
 const seen=new Uint8Array(size),queue=new Int32Array(size);let read=0,write=0;queue[write++]=startCell;seen[startCell]=1;
 while(read<write){const cell=queue[read++],x=cell%width,y=(cell/width)|0,visit=n=>{if(!seen[n]&&terrain[n]!==1){seen[n]=1;queue[write++]=n;}};
  if(y)visit(cell-width);if(x+1<width)visit(cell+1);if(y+1<height)visit(cell+width);if(x)visit(cell-1);
 }return seen;
}
export function validateDistrict(district){
 const errors=[],{width,height,terrain,buildings=[],entries=[],bridges=[]}=district;
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1)errors.push('Invalid grid dimensions');
 if(!terrain||terrain.length!==width*height)errors.push('Terrain array does not match dimensions');
 if(errors.length)return{ok:false,errors,landCells:0,connectedCells:0};
 let landCells=0,start=-1;for(let i=0;i<terrain.length;i++)if(terrain[i]!==1){landCells++;if(start<0)start=i;}
 const connected=floodLand(width,height,terrain,start);let connectedCells=0;for(let i=0;i<connected.length;i++)connectedCells+=connected[i];
 if(!landCells)errors.push('No passable land cells');if(connectedCells!==landCells)errors.push(`Land is disconnected: ${connectedCells}/${landCells} cells connected`);
 for(const entry of entries){const cell=entry.y*width+entry.x;if(entry.x<0||entry.y<0||entry.x>=width||entry.y>=height||!connected[cell])errors.push(`Entry ${entry.name??'?'} is not connected to land`);}
 for(const bridge of bridges){if(!Array.isArray(bridge.cells)||bridge.cells.length<2)errors.push(`Bridge ${bridge.id??'?'} has fewer than 2 grid cells`);else for(const p of bridge.cells)if(p.x<0||p.y<0||p.x>=width||p.y>=height)errors.push(`Bridge ${bridge.id??'?'} leaves the district grid`);}
 return{ok:errors.length===0,errors,landCells,connectedCells,buildingCount:buildings.length,entryCount:entries.length,bridgeCount:bridges.length};
}
