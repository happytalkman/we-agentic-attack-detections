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

// Runs in the page. Follows the macOS icon grid: an 824 px rounded square centred on a 1024 px canvas.
function draw(px){
  const c=document.createElement("canvas");
  c.width=c.height=px;
  const g=c.getContext("2d");
  g.scale(px/1024,px/1024);
  const x=100, size=824, r=185;
  g.save();
  g.shadowColor="rgba(0,0,0,0.35)"; g.shadowBlur=28; g.shadowOffsetY=12;
  g.beginPath(); g.roundRect(x,x,size,size,r);
  const bg=g.createLinearGradient(0,x,0,x+size);
  bg.addColorStop(0,"#2563eb"); bg.addColorStop(1,"#0b1f4d");
  g.fillStyle=bg; g.fill();
  g.restore();
  g.save();
  g.beginPath(); g.roundRect(x,x,size,size,r); g.clip();
  const shine=g.createLinearGradient(0,x,0,x+size*0.55);
  shine.addColorStop(0,"rgba(255,255,255,0.18)"); shine.addColorStop(1,"rgba(255,255,255,0)");
  g.fillStyle=shine; g.fillRect(x,x,size,size*0.55);
  g.restore();
  let font=360;
  g.font="800 "+font+"px system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif";
  const width=g.measureText("OSS").width;
  font=Math.min(font,font*640/width);
  g.font="800 "+font+"px system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif";
  const m=g.measureText("OSS");
  const top=m.actualBoundingBoxAscent, bottom=m.actualBoundingBoxDescent;
  g.textAlign="center"; g.textBaseline="alphabetic";
  g.fillStyle="#ffffff";
  g.shadowColor="rgba(0,0,0,0.25)"; g.shadowBlur=10; g.shadowOffsetY=6;
  g.fillText("OSS",512,512+(top-bottom)/2);
  return c.toDataURL("image/png");
}

app.dock?.hide();
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false});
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
