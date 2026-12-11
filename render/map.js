const COLORS=['#2e343c','#1b3a52','#243d2c','#3b4650','#4a515c','#5bc0ff'];
export function drawDistrict(ctx,district,camera,options={}){
 const{width,height,surface,cellPixels=8}=district,pad=district.visualPaddingCells??0;
 if(!surface||surface.length!==width*height)throw new TypeError('District surface is missing or invalid');
 const zoom=camera.zoom,left=Math.max(0,Math.floor(camera.x/cellPixels)-pad),top=Math.max(0,Math.floor(camera.y/cellPixels)-pad),right=Math.min(width,Math.ceil((camera.x+camera.viewportWidth/zoom)/cellPixels)-pad),bottom=Math.min(height,Math.ceil((camera.y+camera.viewportHeight/zoom)/cellPixels)-pad);
 ctx.save();ctx.clearRect(0,0,camera.viewportWidth,camera.viewportHeight);ctx.fillStyle=options.background??'#1b1f24';ctx.fillRect(0,0,camera.viewportWidth,camera.viewportHeight);
 if(district.backgroundBuildings?.length){ctx.lineWidth=Math.max(1,zoom*.7);ctx.strokeStyle='rgba(130,145,160,.42)';ctx.fillStyle='rgba(38,45,54,.88)';for(const b of district.backgroundBuildings){const pts=b.points??[];if(pts.length<3)continue;ctx.beginPath();ctx.moveTo(((pts[0][0]+pad)*cellPixels-camera.x)*zoom,((pts[0][1]+pad)*cellPixels-camera.y)*zoom);for(let i=1;i<pts.length;i++)ctx.lineTo(((pts[i][0]+pad)*cellPixels-camera.x)*zoom,((pts[i][1]+pad)*cellPixels-camera.y)*zoom);ctx.closePath();ctx.fill();ctx.stroke();}}
 if(right>left&&bottom>top)for(let y=top;y<bottom;y++){let x=left;while(x<right){const value=surface[y*width+x];let end=x+1;while(end<right&&surface[y*width+end]===value)end++;ctx.fillStyle=COLORS[value]??COLORS[0];ctx.fillRect(((x+pad)*cellPixels-camera.x)*zoom,((y+pad)*cellPixels-camera.y)*zoom,(end-x)*cellPixels*zoom,cellPixels*zoom);x=end;}}

 if(options.grid){ctx.strokeStyle='rgba(255,255,255,.08)';ctx.lineWidth=1;const sx0=Math.floor(camera.x/cellPixels/32)*32,sy0=Math.floor(camera.y/cellPixels/32)*32;ctx.beginPath();for(let x=sx0;x<=Math.ceil((camera.x+camera.viewportWidth/zoom)/cellPixels);x+=32){const sx=(x*cellPixels-camera.x)*zoom;ctx.moveTo(sx,0);ctx.lineTo(sx,camera.viewportHeight);}for(let y=sy0;y<=Math.ceil((camera.y+camera.viewportHeight/zoom)/cellPixels);y+=32){const sy=(y*cellPixels-camera.y)*zoom;ctx.moveTo(0,sy);ctx.lineTo(camera.viewportWidth,sy);}ctx.stroke();}
 ctx.restore();
}
