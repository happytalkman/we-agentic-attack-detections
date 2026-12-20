const {test}=require("node:test");
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {spawnSync}=require("node:child_process");
const journal=require("../../tools/dashboard/journal.js");
const {openStore}=require("../../tools/review-store.cjs");
const m=require("../../tools/review-maintenance.cjs");

const day=86400000,now=Date.UTC(2021,0,31,15);
function fixture(ctx){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"aad-maintenance-"));
  ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,"data.sqlite");
  const store=openStore(file,"test");
  const events=Array.from({length:7},(_,i)=>({
    ts:now-60*day,entity:"host",rule:"Review",source:"Splunk",severity:"high",fw:["example"],uuid:"event"+i
  }));
  const {log}=store.track(events,now-61*day);
  const record=(i,state,at=now-40*day)=>log.record([events[i]],{state,note:"private memo",owner:"Kim"},at);
  record(0,"done");record(1,"falsePositive");record(2,"active");
  record(3,"done",now-30*day);
  record(4,"done");record(4,"done",now-day);
  record(5,"done");record(5,"open",now-31*day);
  store.save("api",journal.parse(log.backup(),"api"));
  store.close();
  const run=(limits,time=now)=>{
    const db=new DatabaseSync(file);
    try{return m.maintain(db,file,limits,time);}finally{db.close();}
  };
  return {file,run,dir,events};
}

test("Korean date boundary, explicit retention opt-in and strict day limits",()=>{
  assert.equal(m.stamp(now-1),"2021-01-31");
  assert.equal(m.stamp(now),"2021-02-01");
  assert.deepEqual(m.policy({}),{reviews:0,backups:0});
  for(const bad of ["","-1","5","3.5","7e3","36501","7 days"]){
    assert.throws(()=>m.policy({AAD_REVIEW_RETENTION_DAYS:bad}));
  }
  assert.throws(()=>m.policy({AAD_BACKUP_RETENTION_DAYS:"-7"}));
  assert.deepEqual(m.policy({AAD_REVIEW_RETENTION_DAYS:"7",AAD_BACKUP_RETENTION_DAYS:"1"}),{reviews:7,backups:1});
});

test("daily snapshot precedes atomic retention and supports a full restore to a new file",ctx=>{
  const {file,dir,run}=fixture(ctx);
  const limits={reviews:30,backups:0};
  const initial={reviews:6,observed:7};
  assert.deepEqual(m.plan(file,limits,now),{reviews:2,backups:0});
  assert.deepEqual(m.check(file),initial);
  const {removed,destination}=run(limits);
  assert.equal(removed,2);
  assert.deepEqual(m.check(destination),initial);
  assert.deepEqual(m.check(file),{reviews:4,observed:5});
  const after=openStore(file,"test");
  assert.deepEqual(after.track([],now).past.map(e=>e.uuid).sort(),["event2","event5","event6"]);
  after.close();
  if(process.platform!=="win32")assert.equal(fs.statSync(destination).mode&0o077,0);
  assert.equal(run(limits,now+1).created,false);
  assert.deepEqual(m.check(destination),initial);
  const target=path.join(dir,"restored.sqlite");
  m.snapshot(destination,target);
  const restored=openStore(target,"test");
  assert.match(restored.load("api"),/private memo/);
  restored.close();
  assert.deepEqual(m.check(target),initial);
  assert.throws(()=>m.snapshot(destination,file),/occupied/);
  fs.writeFileSync(target+".other-wal","existing");
  assert.throws(()=>m.snapshot(destination,target+".other"),/occupied/);
  assert.deepEqual(m.check(file),{reviews:4,observed:5});
});

test("default keeps all records, rotation preserves manual, unrelated and invalid files",ctx=>{
  const {file,run}=fixture(ctx);
  const manual=m.manualBackup(file);
  const dir=path.dirname(manual);
  const unrelated=path.join(dir,"auto-2018-01-01.sqlite");
  fs.writeFileSync(unrelated,"not a database",{mode:0o600});
  const old=run(m.policy({}));
  assert.equal(old.removed,0);
  const recent=run({reviews:0,backups:1},now+day);
  assert.equal(recent.expired,0);
  assert.deepEqual(m.plan(file,{reviews:0,backups:1},now+2*day),{reviews:0,backups:1});
  assert.equal(run({reviews:0,backups:1},now+2*day).expired,1);
  assert.equal(fs.existsSync(old.destination),false);
  for(const keep of [manual,unrelated,recent.destination])assert.equal(fs.existsSync(keep),true);
});

test("broken backup, invalid SQLite and inconsistent review data block cleanup and recovery",ctx=>{
  const {file,dir,run}=fixture(ctx);
  const limits={reviews:7,backups:0};
  fs.mkdirSync(file+".backups",{mode:0o700});
  const broken=path.join(file+".backups","auto-2021-02-01.sqlite");
  fs.writeFileSync(broken,"bad",{mode:0o600});
  assert.throws(()=>run(limits));
  assert.equal(m.check(file).reviews,6);
  const target=path.join(dir,"recovery.sqlite");
  assert.throws(()=>m.snapshot(broken,target));
  assert.equal(fs.existsSync(target),false);
  const db=new DatabaseSync(file);
  db.exec("UPDATE reviews SET state='done' WHERE state='active'");
  db.close();
  assert.throws(()=>m.check(file));
  assert.throws(()=>openStore(file,"test"));
  assert.throws(()=>run(limits,now+day));
  assert.throws(()=>m.snapshot(file,target));
  assert.equal(fs.existsSync(target),false);
  assert.ok(!fs.readdirSync(dir).some(name=>name.endsWith(".partial")));
});

test("new store waits for first write, reports backup status and does not overwrite today's backup",ctx=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"aad-auto-"));
  ctx.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,"local.sqlite");
  const store=openStore(file,"local",m.policy({}));
  assert.equal(store.status.day,"");
  const row={at:now,owner:"Kim",note:"memo",state:"active"};
  store.save("file",new Map([["a",[row]]]));
  assert.equal(store.status.day,m.stamp(Date.now()));
  const dest=path.join(file+".backups","auto-"+store.status.day+".sqlite");
  store.save("file",new Map([["b",[row]]]));
  store.close();
  assert.equal(m.check(dest).reviews,1);
  assert.equal(m.check(file).reviews,2);
});

test("management CLI works without live sources, refuses overwrites and never prints record contents",ctx=>{
  const {file,dir}=fixture(ctx);
  const cli=(...args)=>{
    const result=spawnSync(process.execPath,[path.resolve(__dirname,"../../tools/monitor.cjs"),...args],
      {env:{AAD_REVIEW_DB:file,AAD_REVIEW_RETENTION_DAYS:"30"},encoding:"utf8"});
    assert.doesNotMatch(result.stdout+result.stderr,/private memo|Kim/);
    return result;
  };
  assert.match(cli("db-check").stdout,/무결성 정상/);
  assert.match(cli("db-plan").stdout,/변경 없음/);
  assert.equal(cli("db-backup").status,0);
  const folder=file+".backups";
  const source=path.join(folder,fs.readdirSync(folder)[0]);
  const target=path.join(dir,"recovered.sqlite");
  assert.equal(cli("db-restore",source,target).status,0);
  assert.equal(cli("db-restore",source,target).status,1);
  assert.equal(cli("db-check",target).status,0);
  assert.equal(cli("db-check",path.join(dir,"missing")).status,1);
  assert.deepEqual(m.check(target),m.check(file));
});
