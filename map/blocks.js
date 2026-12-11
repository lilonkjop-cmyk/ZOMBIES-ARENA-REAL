function cellIndex(p,width){return Number.isInteger(p)&&p>=0?p:(p&&Number.isInteger(p.x)&&Number.isInteger(p.y)?p.y*width+p.x:-1);}
export function groupBuildingBlocks(buildings,width,surface,maxSpan=12){
 if(!Array.isArray(buildings)||!Number.isInteger(width)||width<1||!Number.isInteger(maxSpan)||maxSpan<1)throw new TypeError('Invalid building block input');
 const owner=new Map();buildings.forEach((b,i)=>{for(const raw of b.cells??[]){const n=cellIndex(raw,width);if(n>=0)owner.set(n,i);}});
 const parent=buildings.map((_,i)=>i),find=i=>parent[i]===i?i:(parent[i]=find(parent[i])),join=(a,b)=>{a=find(a);b=find(b);if(a!==b)parent[b]=a;};
 for(const [index,i] of owner){const x=index%width,y=Math.floor(index/width);for(const [dx,dy] of [[1,0],[0,1],[1,1],[-1,1]]){const nx=x+dx,ny=y+dy;if(nx<0||ny<0)continue;const j=owner.get(ny*width+nx);if(j===undefined||j===i)continue;
  if(dx&&dy){const gapA=y*width+nx,gapB=ny*width+x;if(surface?.[gapA]===3||surface?.[gapB]===3)continue;}
  join(i,j);
 }}
 const groups=new Map();for(let i=0;i<buildings.length;i++){const root=find(i);if(!groups.has(root))groups.set(root,[]);groups.get(root).push(buildings[i]);}
 const blocks=[];let serial=0;
 for(const group of groups.values()){
  const cells=[...new Set(group.flatMap(b=>(b.cells??[]).map(p=>cellIndex(p,width)).filter(n=>n>=0)))],xs=cells.map(n=>n%width),ys=cells.map(n=>Math.floor(n/width));
  const bounds={minX:Math.min(...xs),maxX:Math.max(...xs),minY:Math.min(...ys),maxY:Math.max(...ys)},span=Math.max(bounds.maxX-bounds.minX+1,bounds.maxY-bounds.minY+1);
  const parts=span>maxSpan?group.map(b=>[b]):[group];
  for(const part of parts){const partCells=[...new Set(part.flatMap(b=>(b.cells??[]).map(p=>cellIndex(p,width)).filter(n=>n>=0)))];if(!partCells.length)continue;const px=partCells.map(n=>n%width),py=partCells.map(n=>Math.floor(n/width));blocks.push({id:`block-${++serial}`,buildingIds:part.map(b=>b.id),cells:partCells,bounds:{minX:Math.min(...px),maxX:Math.max(...px),minY:Math.min(...py),maxY:Math.max(...py)},splitFrom:parts.length>1?group.map(b=>b.id):undefined});}
 }
 return blocks;
}
