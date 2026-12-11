const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
export function createCamera(mapWidth,mapHeight,viewportWidth,viewportHeight,options={}){
 const camera={x:0,y:0,zoom:options.zoom??1,minZoom:options.minZoom??.5,maxZoom:options.maxZoom??3,mapWidth,mapHeight,viewportWidth,viewportHeight};
 camera.zoom=clamp(camera.zoom,camera.minZoom,camera.maxZoom);return camera;
}
export function resizeCamera(camera,width,height){camera.viewportWidth=width;camera.viewportHeight=height;return clampCamera(camera);}
export function clampCamera(camera){
 const w=camera.viewportWidth/camera.zoom,h=camera.viewportHeight/camera.zoom;
 camera.x=w>=camera.mapWidth?(camera.mapWidth-w)/2:clamp(camera.x,0,camera.mapWidth-w);
 camera.y=h>=camera.mapHeight?(camera.mapHeight-h)/2:clamp(camera.y,0,camera.mapHeight-h);return camera;
}
export function panCamera(camera,dx,dy){camera.x-=dx/camera.zoom;camera.y-=dy/camera.zoom;return clampCamera(camera);}
export function zoomCameraAt(camera,factor,screenX,screenY){
 const old=camera.zoom,next=clamp(old*factor,camera.minZoom,camera.maxZoom),mapX=camera.x+screenX/old,mapY=camera.y+screenY/old;
 camera.zoom=next;camera.x=mapX-screenX/next;camera.y=mapY-screenY/next;return clampCamera(camera);
}
export function screenToMap(camera,x,y){return{x:camera.x+x/camera.zoom,y:camera.y+y/camera.zoom};}
