export function keepLargestLandComponent(width,height,terrain,surface){
 const size=width*height;if(terrain.length!==size||surface.length!==size)throw new RangeError('Map dimensions mismatch');
 const seen=new Uint8Array(size),queue=new Int32Array(size);let largest=null,largestSize=0,components=0;
 for(let start=0;start<size;start++){if(terrain[start]===1||seen[start])continue;components++;let read=0,write=0;queue[write++]=start;seen[start]=1;
  while(read<write){const i=queue[read++],x=i%width,y=(i/width)|0,visit=n=>{if(terrain[n]!==1&&!seen[n]){seen[n]=1;queue[write++]=n;}};
   if(y)visit(i-width);if(x+1<width)visit(i+1);if(y+1<height)visit(i+width);if(x)visit(i-1);
  }
  if(write>largestSize){largestSize=write;largest=queue.slice(0,write);}
 }
 const keep=new Uint8Array(size);if(largest)for(const i of largest)keep[i]=1;let closed=0;
 for(let i=0;i<size;i++)if(terrain[i]!==1&&!keep[i]){terrain[i]=1;surface[i]=1;closed++;}
 return{components,connectedCells:largestSize,closedCells:closed};
}
export function normalizeEntries(entries,width,height,terrain){
 const unique=[],seenNames=new Set();
 for(const raw of entries){const name=String(raw.name??'entry');if(seenNames.has(name))continue;const x=raw.x,y=raw.y;if(!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=width||y>=height)continue;const start=y*width+x;if(terrain[start]===1)continue;
  const cells=[],visited=new Set([start]),queue=[start];while(queue.length&&cells.length<3){const i=queue.shift();cells.push({x:i%width,y:(i/width)|0});const px=i%width,py=(i/width)|0,neighbors=[];if(py)neighbors.push(i-width);if(px+1<width)neighbors.push(i+1);if(py+1<height)neighbors.push(i+width);if(px)neighbors.push(i-1);for(const n of neighbors)if(terrain[n]!==1&&!visited.has(n)){visited.add(n);queue.push(n);}}
  if(cells.length===3){unique.push({name,cells,x:cells[0].x,y:cells[0].y});seenNames.add(name);}
 }
 return unique.slice(0,32);
}
