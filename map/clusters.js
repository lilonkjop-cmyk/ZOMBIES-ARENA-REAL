export function createPopulationClusters(width,height,surface,parkCells,minArea=4){
 const size=width*height;if(surface.length!==size)throw new RangeError('Surface size mismatch');
 const parks=new Uint8Array(size);for(const i of parkCells)if(Number.isInteger(i)&&i>=0&&i<size&&surface[i]===2)parks[i]=1;
 const seen=new Uint8Array(size),queue=new Int32Array(size),clusters=[];let serial=0;
 for(let start=0;start<size;start++){if(!parks[start]||seen[start])continue;let read=0,write=0,sx=0,sy=0;queue[write++]=start;seen[start]=1;
  while(read<write){const i=queue[read++],x=i%width,y=(i/width)|0;sx+=x;sy+=y;const visit=n=>{if(parks[n]&&!seen[n]){seen[n]=1;queue[write++]=n;}};
   if(y)visit(i-width);if(x+1<width)visit(i+1);if(y+1<height)visit(i+width);if(x)visit(i-1);
  }
  if(write<minArea)continue;const cx=sx/write,cy=sy/write;let best=-1,bestD=Infinity;
  for(let k=0;k<write;k++){const i=queue[k],x=i%width,y=(i/width)|0,d=(x-cx)**2+(y-cy)**2;if(d<bestD){best=i;bestD=d;}}
  if(best>=0){serial++;clusters.push({id:`park-${serial}`,x:best%width,y:(best/width)|0,cells:[{x:best%width,y:(best/width)|0}],areaCells:write});}
 }
 return clusters;
}
