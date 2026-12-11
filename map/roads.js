const WIDTHS=Object.freeze({motorway:4,trunk:4,primary:4,secondary:4,tertiary:3,residential:3,living_street:3,unclassified:3,service:2,track:2,road:2});
const PEDESTRIAN=new Set(['footway','path','cycleway','steps','pedestrian','bridleway']);
export function roadWidthCells(tags={}){
 const kind=tags.highway;
 if(!kind||PEDESTRIAN.has(kind))return 0;
 return WIDTHS[kind]??2;
}
