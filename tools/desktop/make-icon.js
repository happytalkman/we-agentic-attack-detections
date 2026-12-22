"use strict";
// Builds the app icon from dashboard-icon.png: build/icon.png and the macOS iconset.
// Run with Electron: `npx electron make-icon.js build`.
const {app,BrowserWindow}=require("electron");
const fs=require("node:fs");
const path=require("node:path");

const SOURCE=path.join(__dirname,"dashboard-icon.png");
const out=path.resolve(__dirname,process.argv.at(-1)==="make-icon.js"?"build":process.argv.at(-1));
const ICONSET={
  "icon_16x16.png":16,"icon_16x16@2x.png":32,
  "icon_32x32.png":32,"icon_32x32@2x.png":64,
  "icon_128x128.png":128,"icon_128x128@2x.png":256,
  "icon_256x256.png":256,"icon_256x256@2x.png":512,
  "icon_512x512.png":512,"icon_512x512@2x.png":1024,
};

// Runs in the page. Crops the source to its opaque rounded square, then places that square on the
// macOS icon grid: 824 px of a 1024 px canvas, so it lines up with other icons in the Dock and Finder.
// Small sizes use more of the canvas so the shield keeps enough pixels at 16-32 px.
async function draw(src,sizes){
  const img=new Image(); img.src=src; await img.decode();
  const W=img.width, H=img.height;
  const probe=document.createElement("canvas"); probe.width=W; probe.height=H;
  const pg=probe.getContext("2d"); pg.drawImage(img,0,0);
  const alpha=pg.getImageData(0,0,W,H).data;
  // A row or column counts as part of the square when it has a run of opaque pixels; this skips faint specks.
  const opaque=(count,at)=>{const hits=[];for(let i=0;i<count;i++)hits.push(at(i));return [hits.findIndex(n=>n>50),count-1-[...hits].reverse().findIndex(n=>n>50)];};
  const [top,bottom]=opaque(H,y=>{let n=0;for(let x=0;x<W;x++)if(alpha[(y*W+x)*4+3]>128)n++;return n;});
  const [left,right]=opaque(W,x=>{let n=0;for(let y=0;y<H;y++)if(alpha[(y*W+x)*4+3]>128)n++;return n;});
  const side=Math.max(right-left,bottom-top)+1, cx=(left+right+1)/2, cy=(top+bottom+1)/2;
  const result={};
  for(const px of sizes){
    const c=document.createElement("canvas"); c.width=c.height=px;
    const g=c.getContext("2d");
    g.imageSmoothingEnabled=true; g.imageSmoothingQuality="high";
    const plate=px*(px<=64?944:824)/1024, offset=(px-plate)/2;
    g.drawImage(img,cx-side/2,cy-side/2,side,side,offset,offset,plate,plate);
    result[px]=c.toDataURL("image/png");
  }
  return result;
}

app.dock?.hide();
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false});
  await win.loadURL("data:text/html,<!DOCTYPE html><html><body></body></html>");
  const src="data:image/png;base64,"+fs.readFileSync(SOURCE).toString("base64");
  const sizes=[...new Set(Object.values(ICONSET))];
  const images=await win.webContents.executeJavaScript("("+draw+")("+JSON.stringify(src)+","+JSON.stringify(sizes)+")");
  const png=px=>Buffer.from(images[px].split(",")[1],"base64");
  const set=path.join(out,"OSS.iconset");
  fs.rmSync(set,{recursive:true,force:true});
  fs.mkdirSync(set,{recursive:true});
  for(const [name,px] of Object.entries(ICONSET))fs.writeFileSync(path.join(set,name),png(px));
  fs.writeFileSync(path.join(out,"icon.png"),png(1024));
  console.log("아이콘 생성  "+out);
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
