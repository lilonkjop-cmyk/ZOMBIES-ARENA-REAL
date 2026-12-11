const TYPES=Object.freeze({water:1,park:2,road:3,building:4,bridge:5,open:0});
function rectCells(rect,width,height){
 const{x,y,width:w,height:h}=rect??{};
 if(![x,y,w,h].every(Number.isInteger)||w<1||h<1||x<0||y<0||x+w>width||y+h>height)throw new RangeError('Fix rectangle is outside district grid');
 const cells=[];for(let cy=y;cy<y+h;cy++)for(let cx=x;cx<x+w;cx++)cells.push(cy*width+cx);return cells;
}
export function applyDistrictFixes(district,operations=[]){
 const{width,height,terrain,surface,buildings,entries}=district;
 if(!Array.isArray(operations))throw new TypeError('Fix operations must be an array');
 if(terrain.length!==width*height||surface.length!==width*height)throw new RangeError('Fix grid dimensions mismatch');
 const applied=[];
 for(const op of operations){if(!op||typeof op.type!=='string')throw new TypeError('Fix operation requires a type');
  if(op.type==='setCells'){const value=typeof op.value==='string'?TYPES[op.value]:op.value;if(!Number.isInteger(value)||value<0||value>5)throw new RangeError('Invalid setCells value');for(const i of rectCells(op.rect,width,height)){surface[i]=value;terrain[i]=value===1||value===4?1:0;}}
  else if(op.type==='removeBuilding'){const i=buildings.findIndex(b=>String(b.id)===String(op.id));if(i<0)throw new Error(`Building ${op.id} not found for removal`);const building=buildings[i];for(const cell of building.cells??[]){if(Number.isInteger(cell)&&cell>=0&&cell<terrain.length){terrain[cell]=0;surface[cell]=0;}}buildings.splice(i,1);}
  else if(op.type==='addBuilding'){const floors=Number.isInteger(op.floors)&&op.floors>0?op.floors:4;const cells=rectCells(op.rect,width,height);for(const i of cells){surface[i]=4;terrain[i]=1;}buildings.push({id:op.id??`fix-${applied.length+1}`,floors,cells,rect:{...op.rect},source:'fix'});}
  else if(op.type==='setFloors'){const building=buildings.find(b=>String(b.id)===String(op.id));if(!building)throw new Error(`Building ${op.id} not found for floor correction`);if(!Number.isInteger(op.floors)||op.floors<1)throw new RangeError('Building floors must be a positive integer');building.floors=op.floors;}
  else if(op.type==='setEntry'){if(!Array.isArray(op.cells)||op.cells.length<3)throw new RangeError('Entry must contain at least 3 cells');const cells=op.cells.map(p=>{if(!Number.isInteger(p.x)||!Number.isInteger(p.y)||p.x<0||p.y<0||p.x>=width||p.y>=height)throw new RangeError('Entry cell is outside district grid');const i=p.y*width+p.x;if(terrain[i]===1)throw new Error('Entry cannot be placed in water or a building');return{x:p.x,y:p.y};});const entry={name:String(op.name??'manual-entry'),cells,x:cells[0].x,y:cells[0].y};const existing=entries.findIndex(e=>e.name===entry.name);if(existing>=0)entries[existing]=entry;else entries.push(entry);}
  else throw new Error(`Unknown district fix operation: ${op.type}`);
  applied.push(op.type);
 }
 return{applied:applied.length,operations:applied};
}
