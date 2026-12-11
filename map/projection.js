const EARTH_RADIUS=6371008.8;
export function projectMeters(lon,lat,originLon,originLat,rotationRadians=0){
 const x=(lon-originLon)*Math.PI/180*EARTH_RADIUS*Math.cos(originLat*Math.PI/180),y=(lat-originLat)*Math.PI/180*EARTH_RADIUS,c=Math.cos(rotationRadians),s=Math.sin(rotationRadians);
 return {x:x*c+y*s,y:-x*s+y*c};
}
export function polygonContains(point,polygon){
 let inside=false;
 for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
  const a=polygon[i],b=polygon[j];
  if((a.y>point.y)!==(b.y>point.y)&&point.x<(b.x-a.x)*(point.y-a.y)/(b.y-a.y)+a.x)inside=!inside;
 }
 return inside;
}
export function distanceToSegmentSquared(px,py,ax,ay,bx,by){
 const dx=bx-ax,dy=by-ay,length=dx*dx+dy*dy,t=length?Math.max(0,Math.min(1,((px-ax)*dx+(py-ay)*dy)/length)):0,x=ax+t*dx,y=ay+t*dy,ox=px-x,oy=py-y;
 return ox*ox+oy*oy;
}
