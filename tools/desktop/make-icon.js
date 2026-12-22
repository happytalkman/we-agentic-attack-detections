"use strict";
// Draws the "OSS" app icon with Chromium's canvas and writes build/icon.png and the macOS iconset.
// Run with Electron: `npx electron make-icon.js build`.
const {app,BrowserWindow}=require("electron");
const fs=require("node:fs");
const path=require("node:path");

const out=path.resolve(__dirname,process.argv.at(-1)==="make-icon.js"?"build":process.argv.at(-1));
const ICONSET={
  "icon_16x16.png":16,"icon_16x16@2x.png":32,
  "icon_32x32.png":32,"icon_32x32@2x.png":64,
  "icon_128x128.png":128,"icon_128x128@2x.png":256,
  "icon_256x256.png":256,"icon_256x256@2x.png":512,
  "icon_512x512.png":512,"icon_512x512@2x.png":1024,
};

// Runs in the page. Large sizes follow the macOS icon grid (an 824 px rounded square on a 1024 px canvas).
// Small sizes fill more of the canvas and drop the shadow, so the letters keep enough pixels to read at 16-32 px.
// White on the dashboard's violet is about 6:1 contrast and stays distinct from navy icons beside it on the Desktop.
function draw(px){
  const small=px<=64;
  const c=document.createElement("canvas");
  c.width=c.height=px;
  const g=c.getContext("2d");
  g.scale(px/1024,px/1024);
  const x=small?40:100, size=1024-2*x, r=size*0.225;
  g.save();
  if(!small){g.shadowColor="rgba(0,0,0,0.30)"; g.shadowBlur=24; g.shadowOffsetY=10;}
  g.beginPath(); g.roundRect(x,x,size,size,r);
  const bg=g.createLinearGradient(0,x,0,x+size);
  bg.addColorStop(0,"#6d5ef5"); bg.addColorStop(1,"#4331c9");
  g.fillStyle=bg; g.fill();
  g.restore();
  const family="system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif";
  g.letterSpacing=small?"0px":"-12px";
  let font=400;
  g.font="900 "+font+"px "+family;
  font=font*(size*0.80)/g.measureText("OSS").width;
  g.font="900 "+font+"px "+family;
  const m=g.measureText("OSS");
  g.textAlign="center"; g.textBaseline="alphabetic";
  g.fillStyle="#ffffff";
  g.fillText("OSS",512,512+(m.actualBoundingBoxAscent-m.actualBoundingBoxDescent)/2);
  return c.toDataURL("image/png");
}

app.dock?.hide();
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false});
  fs.rmSync(path.join(out,"OSS.iconset"),{recursive:true,force:true});
  await win.loadURL("data:text/html,<!DOCTYPE html><html><body></body></html>");
  const set=path.join(out,"OSS.iconset");
  fs.mkdirSync(set,{recursive:true});
  const cache={};
  const render=async px=>cache[px]??=Buffer.from((await win.webContents.executeJavaScript("("+draw+")("+px+")")).split(",")[1],"base64");
  for(const [name,px] of Object.entries(ICONSET))fs.writeFileSync(path.join(set,name),await render(px));
  fs.writeFileSync(path.join(out,"icon.png"),await render(1024));
  console.log("아이콘 생성  "+out);
  app.quit();
}).catch(e=>{console.error(e);app.exit(1);});
