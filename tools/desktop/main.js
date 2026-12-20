"use strict";
// Desktop wrapper: starts `node tools/monitor.cjs local` and shows its dashboard in a window.
const {app,BrowserWindow,dialog,shell}=require("electron");
const {spawn}=require("node:child_process");
const fs=require("node:fs");
const path=require("node:path");

const ICON=path.join(__dirname,"build","icon.png");
const START_TIMEOUT_MS=30000;

// build.sh writes app-config.json, because an app opened from Finder has neither the repository path nor Homebrew's PATH.
function config(){
  const file=path.join(__dirname,"app-config.json");
  const saved=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,"utf8")):{};
  return {
    repoRoot:process.env.AAD_REPO_ROOT||saved.repoRoot||path.resolve(__dirname,"..",".."),
    node:process.env.AAD_NODE||saved.node||"node",
  };
}

let server=null, win=null, quitting=false;

function fail(title,detail){
  if(!quitting)dialog.showErrorBox(title,detail.trim()||"자세한 내용이 없습니다.");
  app.quit();
}

function startServer(){
  const {repoRoot,node}=config();
  const script=path.join(repoRoot,"tools","monitor.cjs");
  if(!fs.existsSync(script))return Promise.reject(new Error("monitor.cjs를 찾을 수 없습니다: "+script));
  return new Promise((resolve,reject)=>{
    let out="", err="", done=false;
    server=spawn(node,[script,"local"],{cwd:repoRoot,env:process.env,stdio:["ignore","pipe","pipe"]});
    const timer=setTimeout(()=>finish(new Error("대시보드 서버가 "+START_TIMEOUT_MS/1000+"초 안에 시작되지 않았습니다.\n"+err)),START_TIMEOUT_MS);
    function finish(error,url){
      if(done)return;
      done=true; clearTimeout(timer);
      error?reject(error):resolve(url);
    }
    server.stdout.on("data",chunk=>{
      out+=chunk;
      const match=out.match(/http:\/\/127\.0\.0\.1:\d+\/\S*/);
      if(match)finish(null,match[0]);
    });
    server.stderr.on("data",chunk=>{err+=chunk;});
    server.on("error",e=>finish(new Error("Node.js 실행 실패 ("+node+"): "+e.message)));
    server.on("exit",code=>{
      server=null;
      if(!done)finish(new Error("대시보드 서버가 종료되었습니다 (코드 "+code+").\n"+err));
      else fail("대시보드 서버 종료","서버가 예기치 않게 종료되었습니다 (코드 "+code+").\n"+err);
    });
  });
}

function createWindow(url){
  const origin=new URL(url).origin;
  win=new BrowserWindow({
    width:1440,height:920,minWidth:960,minHeight:600,
    title:"OSS",icon:ICON,backgroundColor:"#0f172a",show:false,
    webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true},
  });
  // The dashboard opens report previews in new windows; keep those in the app and send any other link to the browser.
  win.webContents.setWindowOpenHandler(({url:target})=>{
    if(target.startsWith(origin)||target.startsWith("blob:")||target==="about:blank")
      return {action:"allow",overrideBrowserWindowOptions:{icon:ICON,autoHideMenuBar:true}};
    if(/^https?:/.test(target))shell.openExternal(target);
    return {action:"deny"};
  });
  win.webContents.on("will-navigate",(event,target)=>{
    if(target.startsWith(origin))return;
    event.preventDefault();
    if(/^https?:/.test(target))shell.openExternal(target);
  });
  win.once("ready-to-show",()=>win.show());
  win.on("closed",()=>{win=null;});
  win.loadURL(url);
}

if(!app.requestSingleInstanceLock()){
  app.quit();
}else{
  app.setName("OSS");
  app.on("second-instance",()=>{
    if(!win)return;
    if(win.isMinimized())win.restore();
    win.focus();
  });
  app.whenReady().then(async()=>{
    // A packaged app takes its Dock icon from OSS.icns; `npm start` runs inside Electron's own bundle, so set it here.
    if(process.platform==="darwin"&&!app.isPackaged&&fs.existsSync(ICON))app.dock.setIcon(ICON);
    try{createWindow(await startServer());}
    catch(e){fail("OSS 대시보드를 시작할 수 없습니다",e.message);}
  });
  // Quitting with the last window also stops the server, so SQLite is never left open by a hidden process.
  app.on("window-all-closed",()=>app.quit());
  app.on("before-quit",()=>{
    quitting=true;
    if(server)server.kill("SIGTERM");
  });
}
