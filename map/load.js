export function decodeRuns(runs,expectedLength){
 const output=new Uint8Array(expectedLength);let offset=0;
 for(const run of runs){if(!Array.isArray(run)||run.length!==2)throw new TypeError('Invalid run-length entry');const[value,count]=run;
  if(!Number.isInteger(value)||value<0||value>255||!Number.isInteger(count)||count<1||offset+count>expectedLength)throw new RangeError('Invalid run-length data');
  output.fill(value,offset,offset+count);offset+=count;
 }if(offset!==expectedLength)throw new RangeError(`Decoded ${offset} cells; expected ${expectedLength}`);return output;
}
export function hydrateDistrict(raw){
 if(!raw||!Number.isInteger(raw.width)||!Number.isInteger(raw.height)||raw.width<1||raw.height<1)throw new TypeError('Invalid district metadata');
 const size=raw.width*raw.height;return{...raw,terrain:decodeRuns(raw.terrainRle,size),surface:decodeRuns(raw.surfaceRle,size)};
}
