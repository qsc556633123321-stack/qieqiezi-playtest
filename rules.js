// QQZ011A: shared, deterministic growth rules. Call only inside the local game
// rule tick or authoritative room process, never directly from network messages.
'use strict';
const QQZGrowth = (() => {
  const thresholds = [0,100,200,350,550], V1 = 'qqz.progress', V2 = 'qqz.progress.v2';
  const int = (x,a,b) => Number.isSafeInteger(x) && x>=a && x<=b;
  const level = xp => thresholds.reduce((n,t)=>xp>=t?n+1:n,0);
  const xpFor = kind => kind==='boss'?50:['normal','amp','singer'].includes(kind)?25:0;
  const key = (r,id,g) => JSON.stringify([r.instance,r.round,r.map,id,g]);
  const config = () => ({K:0,L:0});
  const validConfig = (c,xp) => !!c && Object.keys(c).sort().join(',')==='K,L' &&
    int(c.K,0,3)&&int(c.L,0,3)&&c.K+c.L<=level(xp)-1&&(c.K===0||level(xp)>=2)&&(c.L===0||level(xp)>=3);
  const clone = x => JSON.parse(JSON.stringify(x));
  const validChapters = (c,max) => Array.isArray(c)&&c.length<=max&&c.every((n,i)=>n===i+1);
  function fresh(xp=0,cleared=[],choice=0){return {version:2,xp,cleared:cleared.slice(),choice,points:[config(),config()],revision:0};}
  function validProgress(p){return !!p&&Object.keys(p).sort().join(',')==='choice,cleared,points,revision,version,xp'&&p.version===2&&int(p.xp,0,550)&&validChapters(p.cleared,3)&&int(p.choice,0,1)&&int(p.revision,0,Number.MAX_SAFE_INTEGER)&&Array.isArray(p.points)&&p.points.length===2&&p.points.every(c=>validConfig(c,p.xp));}
  const bytes = str => new TextEncoder().encode(str).length;
  function parse(raw){if(typeof raw!=='string'||bytes(raw)>1024)throw Error('invalid save');return JSON.parse(raw);}
  const same = (a,b)=>JSON.stringify(a)===JSON.stringify(b);
  // Caller must hold an exclusive browser writer lease (e.g. Web Lock); room has no store.
  function openProgress(store,{writer=false,room=false}={}){
    if(room)return {mode:'room',progress:fresh(),base:null};
    let safe=fresh();
    try{
      const v2=store.getItem(V2);
      if(v2!==null){const data=parse(v2);if(!validProgress(data))throw Error();safe=data;return {mode:writer?'persistent':'temporary',progress:clone(safe),base:v2};}
      const old=store.getItem(V1);
      if(old!==null){const p=parse(old);if(!p||Object.keys(p).sort().join(',')!=='choice,cleared,version'||p.version!==1||!int(p.choice,0,1)||!validChapters(p.cleared,2))throw Error();safe=fresh(p.cleared.length*100,p.cleared,p.choice);}
      if(!writer)return {mode:'temporary',progress:safe,base:null};
      if(store.getItem(V2)!==null)throw Error();
      const raw=JSON.stringify(safe);store.setItem(V2,raw);if(store.getItem(V2)!==raw)throw Error();
      return {mode:'persistent',progress:clone(safe),base:raw};
    }catch{return {mode:'temporary',progress:clone(safe),base:null};}
  }
  function saveProgress(store,session,next,{writer=false}={}){
    // Never overwrite invalid/unknown/currently different data or a stale revision.
    if(session.mode!=='persistent'||!writer||!validProgress(next)||!validProgress(session.progress)||next.revision!==session.progress.revision+1||next.xp<session.progress.xp||!session.progress.cleared.every((c,i)=>next.cleared[i]===c))return {...session,mode:session.mode==='room'?'room':'temporary'};
    try{const raw=JSON.stringify(next);if(bytes(raw)>1024||store.getItem(V2)!==session.base)throw Error();store.setItem(V2,raw);if(store.getItem(V2)!==raw)throw Error();return {mode:'persistent',progress:clone(next),base:raw};}
    catch{return {mode:'temporary',progress:clone(next),base:session.base};}
  }
  // Spawn descriptors come from the authoritative map, not an input packet.
  // route is 0/1 (chapter 3), null (chapters 1/2); validSite covers walkable floor and safe-zone exclusions.
  function createRun({instance,round,map,chapter,progress=fresh(),slots,seats=[{slot:1,choice:progress.choice}],room=false}){
    if(typeof instance!=='string'||!instance||typeof map!=='string'||!map||!int(round,1,Number.MAX_SAFE_INTEGER)||!int(chapter,1,3)||!validProgress(progress)||!Array.isArray(slots)||!Array.isArray(seats)||seats.length<1||seats.length>2)throw Error('invalid run');
    const records=Object.create(null), configs=Object.create(null);
    for(const seat of seats){if(!int(seat.slot,1,2)||!int(seat.choice,0,1)||configs[seat.slot])throw Error('invalid seat');const initial=room?config():progress.points[seat.choice];configs[seat.slot]={choice:seat.choice,active:clone(initial),pending:clone(initial),revision:0};}
    for(const d of slots){if(!int(d.id,0,4)||records[d.id]||!['normal','amp','singer','boss'].includes(d.kind)||!int(d.hp,1,100000)||!Number.isFinite(d.x)||!Number.isFinite(d.layer)||((d.kind==='normal'||d.kind==='amp')&&d.validSite!==true)||(!(d.kind==='boss')&&(chapter===3?!int(d.route,0,1):d.route!==null)))throw Error('invalid spawn');records[d.id]={...d,generation:0,currentHp:d.hp,first:false,settled:false,contributors:[],deadAt:null,blocked:false,checkAt:0,safeFrom:null,protectUntil:0};}
    const enemies=Object.values(records).filter(d=>d.kind!=='boss');if(enemies.length!==4||chapter===3&&[0,1].some(route=>enemies.filter(d=>d.route===route).length!==2))throw Error('invalid objectives');
    return {instance,round,map,chapter,room,progress:clone(progress),tick:0,watermark:-1,phase:'play',soloRevision:0,records,configs};
  }
  const enabled = r=>r.phase==='play'||r.phase==='boss';
  function setPhase(r,phase){if(!['play','boss','paused','disconnected','settled','menu'].includes(phase))throw Error('invalid phase');r.phase=phase;}
  function count(r,route=null){return Object.values(r.records).filter(d=>d.kind!=='boss'&&d.first&&(r.chapter!==3||route===d.route)).length;}
  function stopRefresh(r,d){return r.chapter===3?count(r,d.route)>=2:count(r)>=4;}
  function settleHit(r,e){
    // e is emitted at HP mutation in rules code: unique server order (tick/index flattened), exact generation and HP delta.
    const d=r.records[e?.id];if(!enabled(r)||!d||e.round!==r.round||e.map!==r.map||e.generation!==d.generation||!int(e.seq,0,Number.MAX_SAFE_INTEGER)||e.seq<=r.watermark||!r.configs[e.seat]||d.settled||d.currentHp<=0||!int(e.amount,1,d.currentHp)||e.remaining!==d.currentHp-e.amount||(r.phase==='boss')!==(d.kind==='boss'))return null;
    r.watermark=e.seq;d.currentHp=e.remaining;if(!d.contributors.includes(e.seat))d.contributors.push(e.seat);
    if(d.currentHp)return null;
    d.settled=true;d.deadAt=r.tick;d.first=true;d.safeFrom=null;d.blocked=false;
    const before=r.progress.xp, after=Math.min(550,before+xpFor(d.kind));r.progress.xp=after;
    return {key:key(r,d.id,d.generation),seat:e.seat,contributors:d.contributors.slice(),xp:after-before,total:after,level:level(after),newPoints:level(after)-level(before)};
  }
  function support(r,{id,generation,seat}){const d=r.records[id];if(enabled(r)&&d&&!d.settled&&d.generation===generation&&r.configs[seat]&&!d.contributors.includes(seat))d.contributors.push(seat);}
  // The caller invokes only from authoritative stage victory (lights/exit/control flow remain in rules.js).
  function clearChapter(r,victory){if(victory?.type!=='stage'||victory.mode!=='win'||victory.round!==r.round||victory.map!==r.map)return 0;const ready=r.chapter===3?(count(r,0)===2||count(r,1)===2)&&Object.values(r.records).some(d=>d.kind==='boss'&&d.settled):count(r)===4;if(ready&&r.progress.cleared.length===r.chapter-1)r.progress.cleared.push(r.chapter);return 0;}
  const isRespawn = d=>d.kind==='normal'||d.kind==='amp';
  function safe(d,players){return players.every(p=>p.hp<=0||p.layer!==d.layer||Math.abs(p.x-d.x)>120);}
  function advance(r,players){
    if(r.phase!=='play')return [];
    if(!Array.isArray(players)||players.some(p=>!Number.isFinite(p.hp)||!Number.isFinite(p.layer)||!Number.isFinite(p.x)))throw Error('authoritative players required');
    r.tick++;const events=[];
    for(const d of Object.values(r.records)){
      if(!isRespawn(d)||!d.settled||stopRefresh(r,d))continue;
      const age=r.tick-d.deadAt;
      if(age<1320)continue;
      if(!safe(d,players)){if(!d.blocked||d.safeFrom!==null||r.tick>=d.checkAt){d.blocked=true;d.safeFrom=null;d.checkAt=r.tick+60;}continue;}
      if(d.blocked){if(r.tick<d.checkAt)continue;d.blocked=false;d.safeFrom=r.tick;continue;}
      if(d.safeFrom===null)d.safeFrom=r.tick;
      if(age<1440||r.tick-d.safeFrom<120)continue;
      d.generation++;d.settled=false;d.currentHp=d.hp;d.deadAt=null;d.safeFrom=null;d.contributors=[];d.protectUntil=r.tick+120;
      events.push({id:d.id,generation:d.generation,hp:d.hp,x:d.x,layer:d.layer,key:key(r,d.id,d.generation),protectUntil:d.protectUntil});
    }return events;
  }
  function forecast(r,id){const d=r.records[id];if(!d||!isRespawn(d)||!d.settled||stopRefresh(r,d)||r.phase==='boss'||r.phase==='settled')return null;const age=r.tick-d.deadAt;if(d.blocked)return {state:'blocked'};if(age<1080)return null;return {state:'warning',steps:d.safeFrom===null?1440-age:Math.max(0,1440-age,120-(r.tick-d.safeFrom))};}
  function canHarm(r,id){const d=r.records[id];return !!d&&enabled(r)&&(r.phase==='boss')===(d.kind==='boss')&&!d.settled&&r.tick>=d.protectUntil;}
  // Caller authenticates actingSeat from connection; expected revision rejects retry/stale config.
  function allocate(r,actingSeat,targetSeat,next,{round,revision}){const c=r.configs[targetSeat];if(!c||actingSeat!==targetSeat||!['settled','menu'].includes(r.phase)||round!==r.round||revision!==c.revision||!validConfig(next,r.progress.xp))return false;c.pending=clone(next);c.revision++;if(!r.room)r.progress.points[c.choice]=clone(next);return true;}
  // Solo menu may edit either character, independently of current gameplay seat.
  function allocateSolo(r,choice,next,expectedRevision){if(r.room||!['settled','menu'].includes(r.phase)||!int(choice,0,1)||r.soloRevision!==expectedRevision||!validConfig(next,r.progress.xp))return false;r.progress.points[choice]=clone(next);r.soloRevision++;for(const c of Object.values(r.configs))if(c.choice===choice)c.pending=clone(next);return true;}
  function skillStats(choice,xp,points){if(!int(choice,0,1)||!validConfig(points,xp))throw Error('invalid points');return {level:level(xp),remaining:level(xp)-1-points.K-points.L,KUnlocked:level(xp)>=2,LUnlocked:level(xp)>=3,...(choice===0?{KRange:210+10*points.K,LCost:30-2*points.L}:{KCooldown:720-36*points.K,LShield:240+24*points.L})};}
  // Called on legitimate new round. Carry XP and pending per-seat settings; spawn state is freshly authoritative.
  function nextRound(old,args){if(args.instance!==old.instance||args.round<=old.round)throw Error('stale round');const r=createRun({...args,progress:old.progress,room:old.room});r.soloRevision=old.soloRevision;for(const [seat,c] of Object.entries(r.configs)){const prior=old.configs[seat];if(prior&&prior.choice===c.choice){c.active=clone(prior.pending);c.pending=clone(prior.pending);c.revision=prior.revision;}}return r;}
  // Use only after the authority invokes rules.retry(old) on a failed C03 Boss checkpoint.
  // The restored boss comes from rules checkpoint HP; retain all field records, first kills, generations, earned XP and settings. No respawn/XP event is emitted.
  function retryCheckpoint(old,{round,mode,checkpoint,bossHp}){const boss=Object.values(old.records).find(d=>d.kind==='boss');if(old.chapter!==3||!boss||boss.settled||!['boss','settled'].includes(old.phase)||!(mode==='lose'||mode==='play'&&old.phase==='boss')||checkpoint!==true||!int(round,old.round+1,Number.MAX_SAFE_INTEGER)||!int(bossHp,1,100000)||(count(old,0)!==2&&count(old,1)!==2))throw Error('invalid checkpoint retry');const r=clone(old);r.round=round;r.phase='boss';r.watermark=-1;const b=r.records[boss.id];Object.assign(b,{hp:bossHp,currentHp:bossHp,settled:false,deadAt:null,safeFrom:null,blocked:false,checkAt:0,protectUntil:r.tick,contributors:[]});for(const c of Object.values(r.configs))c.active=clone(c.pending);return r;}
  return {V1,V2,level,fresh,validProgress,openProgress,saveProgress,createRun,setPhase,count,settleHit,support,clearChapter,advance,forecast,canHarm,allocate,allocateSolo,skillStats,nextRound,retryCheckpoint};
})();


;
// QQZ011B candidate only. Invoke from trusted local rules / room authority,
// not from a client death, position, recipient, attribute, or inventory claim.
'use strict';
const QQZEquipment=(()=>{
  const G=QQZGrowth;
  const V3='qqz.progress.v3', CAPACITY=4;
  const templates=Object.freeze({
    '0n':Object.freeze({choice:0,name:'星灯扩音器',rarity:'普通',source:'普通怪',bonus:3}),
    '0r':Object.freeze({choice:0,name:'星灯扩音器',rarity:'稀有',source:'C02 领唱',bonus:6}),
    '1n':Object.freeze({choice:1,name:'节拍铃锤',rarity:'普通',source:'普通怪',bonus:3}),
    '1r':Object.freeze({choice:1,name:'节拍铃锤',rarity:'稀有',source:'C02 领唱',bonus:6})
  });
  const int=(n,a,b)=>Number.isSafeInteger(n)&&n>=a&&n<=b;
  const clone=x=>JSON.parse(JSON.stringify(x));
  const own=(x,k)=>Object.prototype.hasOwnProperty.call(x,k);
  const keys=(x,n)=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===n;
  const scope=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,32}$/.test(s);
  const mapCode=s=>typeof s==='string'&&/^c[123]$/.test(s);
  const phaseSet=new Set(['play','boss','menu','settled','paused','disconnected']);
  const empty=()=>({items:[],equipped:[null,null]});
  const byteLength=s=>new TextEncoder().encode(s).length;
  const idFor=(instance,round,map,slot,gen,seat,code)=>[instance,round,map,slot,gen,seat,code].join('~');
  function parseId(id){
    if(typeof id!=='string'||id.length>100)return null;
    const [instance,round,map,slot,gen,seat,code,...rest]=id.split('~');
    if(rest.length||!scope(instance)||!mapCode(map)||!own(templates,code)||![round,slot,gen,seat].every(x=>/^(0|[1-9]\d*)$/.test(x||''))||!int(+round,1,Number.MAX_SAFE_INTEGER)||!int(+slot,0,3)||!int(+gen,0,Number.MAX_SAFE_INTEGER)||!int(+seat,0,2))return null;
    if(code.endsWith('r')&&(map!=='c2'||+slot!==3||+gen!==0))return null;
    // Current ordinary slots: C02 slot 3 is singer; C03 slots 0/1 are amp.
    if(code.endsWith('n')&&(map==='c2'&&+slot===3||map==='c3'&&+slot<2))return null;
    return {instance,round:+round,map,slot:+slot,gen:+gen,seat:+seat,code};
  }
  function validInventory(i,{instance='solo',seat=0}={}){
    if(!keys(i,'equipped,items')||!Array.isArray(i.items)||i.items.length>4||!Array.isArray(i.equipped)||i.equipped.length!==2)return false;
    const ids=new Set(),kinds=new Set();let held=0;
    for(const item of i.items){
      if(!keys(item,'id,state,template')||!own(templates,item.template)||!['pending','held'].includes(item.state))return false;
      const evidence=parseId(item.id);
      if(!evidence||evidence.instance!==instance||evidence.seat!==seat||evidence.code!==item.template||ids.has(item.id)||kinds.has(item.template))return false;
      ids.add(item.id);kinds.add(item.template);if(item.state==='held')held++;
    }
    return held<=CAPACITY&&i.equipped.every((id,choice)=>id===null||i.items.some(item=>item.id===id&&item.state==='held'&&templates[item.template].choice===choice));
  }
  function newLedger({instance='solo',round,map,seats,room=false,inventory=empty()}){
    if(!scope(instance)||(!room&&instance!=='solo')||!int(round,1,Number.MAX_SAFE_INTEGER)||!mapCode(map)||!Array.isArray(seats)||seats.length<1||seats.length>(room?2:1)||!room&&!validInventory(inventory))throw Error('invalid ledger');
    const owners=Object.create(null);
    for(const s of seats){if(!int(s.slot,1,2)||!int(s.choice,0,1)||owners[s.slot]||(!room&&s.slot!==1))throw Error('invalid seat');const bag=room?empty():clone(inventory);owners[s.slot]={choice:s.choice,inventory:bag,active:bag.equipped.slice(),revision:0,lastSeq:0,lastRequest:null,lastResult:null};}
    return {instance,round,map,room,phase:'play',owners,markers:Object.create(null)};
  }
  function phase(ledger,p){if(!phaseSet.has(p))throw Error('invalid phase');ledger.phase=p;}
  function nextRound(old,{round,map,seats,checkpoint=false}){
    if(!int(round,old.round+1,Number.MAX_SAFE_INTEGER)||!mapCode(map)||!Array.isArray(seats)||seats.length!==Object.keys(old.owners).length)throw Error('invalid next round');
    const next=clone(old);next.round=round;next.map=map;next.phase=checkpoint?'boss':'play';next.markers=Object.create(null);
    const seen=new Set();for(const s of seats){const o=next.owners[s.slot];if(!o||seen.has(s.slot)||!int(s.choice,0,1))throw Error('invalid next seat');seen.add(s.slot);o.choice=s.choice;o.active=o.inventory.equipped.slice();o.lastSeq=0;o.lastRequest=null;o.lastResult=null;}
    return next;
  }
  function onDeath(ledger,growth,death,anchor){
    // A growth.settleHit result is necessary even if xp=0 at cap. The trusted caller
    // supplies the dead mob's actual safe footpoint (site checked by world rules).
    if(!death||typeof death.key!=='string'||!anchor||!Number.isFinite(anchor.x)||anchor.safeSite!==true||!Number.isFinite(anchor.layer)||ledger.phase!=='play'||growth.phase!=='play'||growth.room!==ledger.room||growth.instance!==ledger.instance||growth.round!==ledger.round||growth.map!==ledger.map)return [];
    let k;try{k=JSON.parse(death.key);}catch{return [];}if(!Array.isArray(k)||k.length!==5)return [];
    const [instance,round,map,id,gen]=k,d=growth.records?.[id];
    if(instance!==ledger.instance||round!==ledger.round||map!==ledger.map||!d||d.id!==id||d.generation!==gen||d.currentHp!==0||d.settled!==true||anchor.layer!==d.layer||!ledger.owners[death.seat]||!int(id,0,3)||!int(gen,0,Number.MAX_SAFE_INTEGER))return [];
    const rarity=d.kind==='normal'?'n':d.kind==='singer'&&growth.chapter===2&&id===3&&gen===0?'r':null;
    if(!rarity)return []; // amp is a separate C03 enemy; no new eligible source invented.
    const result=[];
    for(const [slot,o] of Object.entries(ledger.owners)){
      const seat=+slot;if(growth.configs?.[seat]?.choice!==o.choice)return []; // validate complete authority before mutation below
      const code=o.choice+rarity,evidence=idFor(instance,round,map,id,gen,ledger.room?seat:0,code);
      if(!parseId(evidence))return [];
      if(o.inventory.items.some(item=>item.template===code))continue;
      result.push({seat,id:evidence,template:code});
    }
    for(const drop of result){const o=ledger.owners[drop.seat];o.inventory.items.push({id:drop.id,template:drop.template,state:'pending'});o.revision++;ledger.markers[drop.id]={seat:drop.seat,x:anchor.x,layer:anchor.layer,round,map};}
    return clone(result);
  }
  const heldCount=i=>i.items.filter(item=>item.state==='held').length;
  function claim(ledger,seat,id){const o=ledger.owners[seat],item=o?.inventory.items.find(x=>x.id===id);if(!item||item.state!=='pending'||heldCount(o.inventory)>=CAPACITY)return false;item.state='held';delete ledger.markers[id];o.revision++;return true;}
  function autoPickup(ledger,{seat,round,map,player}){
    if(ledger.phase!=='play'||round!==ledger.round||map!==ledger.map||!ledger.owners[seat]||player?.slot!==seat||!Number.isFinite(player.hp)||player.hp<=0||!Number.isFinite(player.x)||!Number.isFinite(player.layer))return [];
    const found=[];for(const [id,m] of Object.entries(ledger.markers))if(m.seat===seat&&m.round===round&&m.map===map&&m.layer===player.layer&&Math.abs(m.x-player.x)<=48&&claim(ledger,seat,id))found.push(id);return found;
  }
  function action(ledger,authSeat,request){
    // authSeat is bound by the authoritative transport. No network API is added.
    const o=ledger.owners[authSeat];if(!o||!keys(request,'choice,id,op,revision,round,seat,seq')||request.seat!==authSeat||request.round!==ledger.round||!int(request.seq,1,Number.MAX_SAFE_INTEGER)||!int(request.revision,0,Number.MAX_SAFE_INTEGER)||!int(request.choice,0,1)||!['claim','equip','unequip'].includes(request.op)||typeof request.id!=='string'&&request.id!==null)return {ok:false,reason:'invalid'};
    const fingerprint=JSON.stringify([request.op,request.choice,request.id,request.revision,request.round,request.seat,request.seq]);
    if(request.seq===o.lastSeq&&fingerprint===o.lastRequest)return clone(o.lastResult);
    if(request.seq<=o.lastSeq||request.revision!==o.revision)return {ok:false,reason:'stale'};
    if(!['menu','settled'].includes(ledger.phase)||ledger.room&&request.choice!==o.choice)return {ok:false,reason:'phase_or_choice'};
    const item=o.inventory.items.find(i=>i.id===request.id),valid=item&&templates[item.template].choice===request.choice;
    let ok=false;
    if(request.op==='claim'&&valid)ok=claim(ledger,authSeat,item.id);
    if(request.op==='equip'&&valid&&item.state==='held'&&o.inventory.equipped[request.choice]!==item.id){o.inventory.equipped[request.choice]=item.id;o.revision++;ok=true;}
    if(request.op==='unequip'&&request.id===o.inventory.equipped[request.choice]&&request.id!==null){o.inventory.equipped[request.choice]=null;o.revision++;ok=true;}
    const answer={ok,revision:o.revision,reason:ok?'applied':'not_allowed'};o.lastSeq=request.seq;o.lastRequest=fingerprint;o.lastResult=answer;return clone(answer);
  }
  function damage(ledger,seat,base,remaining,{direct=false}={}){
    // Call after original hit eligibility (J/K/L) and before original HP subtraction.
    // This function never creates a hit, changes a shield, or turns a visual event into damage.
    if(!int(base,0,100000)||!int(remaining,0,100000))throw Error('invalid damage');
    const o=ledger.owners[seat],id=o?.active[o.choice],item=o?.inventory.items.find(x=>x.id===id&&x.state==='held');
    const bonus=direct&&item?Math.min(templates[item.template].bonus,Math.floor(base*.2)):0;
    return Math.min(remaining,base+bonus);
  }
  function validProgress(p){
    if(!keys(p,'choice,cleared,equipped,items,points,revision,version,xp')||p.version!==3)return false;
    try{const prior=toV2(p);return G.validProgress(prior)&&validInventory({items:p.items,equipped:p.equipped})&&byteLength(JSON.stringify(p))<=1024;}catch{return false;}
  }
  function toV2(p){return {version:2,xp:p.xp,cleared:clone(p.cleared),choice:p.choice,points:clone(p.points),revision:p.revision};}
  function candidate(p,inventory=empty()){
    if(!G.validProgress(p)||!validInventory(inventory))throw Error('invalid source');
    const result={...clone(p),version:3,...clone(inventory)};if(!validProgress(result))throw Error('capacity');return result;
  }
  function parse(raw){if(typeof raw!=='string'||byteLength(raw)>1024)throw Error('invalid bytes');return JSON.parse(raw);}
  function legacy(store){const v2=store.getItem(G.V2);if(v2!==null){const p=parse(v2);if(!G.validProgress(p))throw Error('invalid v2');return candidate(p);}const v1=store.getItem(G.V1);if(v1===null)return candidate(G.fresh());const p=parse(v1);if(!keys(p,'choice,cleared,version')||p.version!==1||!int(p.choice,0,1)||!Array.isArray(p.cleared)||p.cleared.length>2||!p.cleared.every((x,i)=>x===i+1))throw Error('invalid v1');return candidate(G.fresh(p.cleared.length*100,p.cleared,p.choice));}
  // Candidate API only; injected storage and exclusive lease required. Caller may pass no writer.
  function openCandidate(store,{writer=false,room=false}={}){
    if(room)return {mode:'room',progress:candidate(G.fresh()),base:null};
    let safe=candidate(G.fresh());try{
      const raw=store.getItem(V3);if(raw!==null){try{const p=parse(raw);if(!validProgress(p))throw Error();return {mode:writer?'persistent':'temporary',progress:clone(p),base:raw};}catch{safe=legacy(store);return {mode:'temporary',progress:safe,base:null};}}
      safe=legacy(store);if(!writer)return {mode:'temporary',progress:safe,base:null};
      if(store.getItem(V3)!==null)throw Error('conflict');const out=JSON.stringify(safe);store.setItem(V3,out);if(store.getItem(V3)!==out)throw Error('readback');return {mode:'persistent',progress:clone(safe),base:out};
    }catch{return {mode:'temporary',progress:safe,base:null};}
  }
  function saveCandidate(store,session,next,{writer=false}={}){
    if(session.mode!=='persistent'||!writer||!validProgress(session.progress)||!validProgress(next)||next.revision!==session.progress.revision+1||next.xp<session.progress.xp||!session.progress.cleared.every((c,i)=>next.cleared[i]===c)||!session.progress.items.every(old=>next.items.some(item=>item.id===old.id&&item.template===old.template&&(old.state==='pending'||item.state==='held'))))return {...session,mode:session.mode==='room'?'room':'temporary'};
    try{const raw=JSON.stringify(next);if(store.getItem(V3)!==session.base)throw Error('conflict');store.setItem(V3,raw);if(store.getItem(V3)!==raw)throw Error('readback');return {mode:'persistent',progress:clone(next),base:raw};}catch{return {mode:'temporary',progress:clone(next),base:session.base};}
  }
  return {V3,CAPACITY,templates,empty,validInventory,newLedger,phase,nextRound,onDeath,autoPickup,action,damage,validProgress,candidate,toV2,openCandidate,saveCandidate};
})();


;
// QQZ011C candidate (not wired). Authority-only reducer; no storage/network/XP writes.
'use strict';
const QQZTown=(()=>{
 const layout=Object.freeze({width:960,height:540,floor:432,spawn:Object.freeze([96,152]),radius:48,admin:280,doors:Object.freeze({c1:480,c2:660,c3:840})});
 const clone=x=>JSON.parse(JSON.stringify(x)),int=(v,min=0)=>Number.isSafeInteger(v)&&v>=min;
 const validCleared=c=>Array.isArray(c)&&c.length<=3&&c.every((v,i)=>v===i+1);
 const chapter=d=>({c1:1,c2:2,c3:3})[d]||0;
 const unlocked=(cleared,d)=>validCleared(cleared)&&chapter(d)>0&&cleared.length>=chapter(d)-1;
 const doors=cleared=>Object.entries(layout.doors).map(([id,x])=>({id,x,level:chapter(id),open:unlocked(cleared,id),replay:validCleared(cleared)&&cleared.includes(chapter(id))}));
 function create({seats=1,cleared=[],scene=seats===1?'menu':'c1',round=scene==='menu'?0:1}={}){
  if(![1,2].includes(seats)||!validCleared(cleared)||(seats===2&&cleared.length!==0)||!int(round)||!(scene==='menu'&&seats===1||chapter(scene)))throw Error('town init');
  // Room caller starts with its own fresh growth; never pass browser progress.
  return {scene,round,sceneSeq:0,epoch:0,quest:cleared.includes(1)?'delivered':'idle',loading:false,serial:0,
   seats:Array.from({length:seats},()=>({online:true,ready:true,seq:0,arm:null,released:false,vote:null}))};
 }
 const freshControls=s=>{for(const p of s.seats){p.seq=0;p.arm=null;p.released=false;p.vote=null;p.ready=false;}};
 const connected=s=>s.seats.every(p=>p.online);
 const ready=s=>connected(s)&&!s.loading&&s.seats.every(p=>p.ready);
 function emit(s,type,data={}){return {type,id:++s.serial,round:s.round,sceneSeq:s.sceneSeq,...data};}
 function validWorld(s,world){
  const g=world?.growth;
  return chapter(s.scene)>0&&g?.map===s.scene&&g.round===s.round&&g.chapter===chapter(s.scene)&&validCleared(g.progress?.cleared)&&
   g.room===(s.seats.length===2)&&Array.isArray(world.players)&&world.players.length===s.seats.length;
 }
 // Only actual R.step output may reach this function. Client commands never include
 // world, progress, positions, stage results, readiness tokens from another seat.
 function observe(s,world,events=[]){
  if(!validWorld(s,world)||s.scene!=='c1'||world.mode!=='win'||!world.growth.progress.cleared.includes(1)||
   ![0,1,2,3].every(id=>world.growth.records[id]?.first===true)||world.score!==4||
   !events.some(e=>e.type==='stage')||s.quest==='delivered'||s.quest==='pending')return s;
  return {...s,quest:'pending'};
 }
 function hint(s,world){
  if(s.quest==='delivered')return '试灯成功！回声后台已开放';
  if(s.quest==='pending')return '回星灯镇找舞台管理员';
  if(s.quest!=='accepted')return '';
  const count=s.scene==='c1'&&validWorld(s,world)?[0,1,2,3].filter(id=>world.growth.records[id]?.first===true).length:0;
  return count===4?'登台试灯':'开场试灯 '+count+'/4';
 }
 const lights=(s,cleared)=>s.quest==='delivered'&&validCleared(cleared)&&cleared.includes(1);
 function destination(s,ctx,seat,target){
  if(!validCleared(ctx?.cleared))return false;
  if(target==='town')return s.scene==='menu'&&s.seats.length===1||
   validWorld(s,ctx.world)&&String(ctx.cleared)===String(ctx.world.growth.progress.cleared)&&['win','lose'].includes(ctx.world.mode);
  if(s.scene!=='town'||!Number.isFinite(ctx.positions?.[seat-1]))return false;
  const x=target==='admin'?layout.admin:layout.doors[target];
  return Number.isFinite(x)&&Math.abs(ctx.positions[seat-1]-x)<=layout.radius&&
   (target==='admin'||unlocked(ctx.cleared,target));
 }
 function commit(s,d){
  s.scene=d;s.sceneSeq++;s.epoch++;
  if(chapter(d))s.round++;
  s.loading=true;freshControls(s);
  return emit(s,'switch',{destination:d,resetCheckpoint:true,spawn:d==='town'?layout.spawn.slice(0,s.seats.length):null});
 }
 // The integration adapter must apply the returned switch atomically with actual
 // R.create, preserving existing growth/equipment via prior run. Do NOT use R.retry
 // for doors. No R.step/respawn/XP/timer in town or while loading. On failure do not
 // publish this new state. Round only increments when beginning a battle.
 function envelope(s,seat,p){
  return int(seat,1)&&seat<=s.seats.length&&p&&p.round===s.round&&p.sceneSeq===s.sceneSeq&&p.epoch===s.epoch&&
   int(p.seq,1)&&p.seq>s.seats[seat-1].seq&&s.seats[seat-1].online;
 }
 function command(old,seat,p,ctx){
  const reject={state:old,event:null,accepted:false};
  if(!envelope(old,seat,p)||!connected(old))return reject;
  if(p.type==='ready'){
   if(!old.loading)return reject;
   const s=clone(old);s.seats[seat-1].seq=p.seq;s.seats[seat-1].ready=true;
   if(s.seats.every(x=>x.ready))s.loading=false;
   return {state:s,event:null,accepted:true};
  }
  if(!ready(old))return reject;
  const s=clone(old),a=s.seats[seat-1];a.seq=p.seq;let event=null;
  if(p.type==='input'&&!ctx?.modal)return {state:s,event:null,accepted:true}; // same envelope guards actual controls
  if(p.type==='release'){if(!a.arm)return reject;a.released=true;}
  else if(p.type==='arm'){
   if(ctx?.modal||!destination(s,ctx,seat,p.target))return reject;
   a.arm=p.target;a.released=false;
  }else if(p.type==='confirm'){
   if(ctx?.modal||a.arm!==p.target||!a.released||!destination(s,ctx,seat,p.target))return reject;
   a.arm=null;a.released=false;
   if(p.target==='admin'){
    if(s.quest==='idle'){
     if(ctx.cleared.includes(1)){s.quest='delivered';event=emit(s,'deliver');}
     else {s.quest='accepted';event=emit(s,'accept');}
    }else if(s.quest==='pending'&&ctx.cleared.includes(1)){s.quest='delivered';event=emit(s,'deliver');}
   }else{
    a.vote=p.target;
    if(s.seats.every(x=>x.vote===p.target))event=commit(s,p.target);
   }
  }else if(p.type==='cancel'){a.vote=null;a.arm=null;a.released=false;}
  else return reject;
  return {state:s,event,accepted:true};
 }
 // Authenticated connection lifecycle, never dispatched from a client-supplied seat.
 // Preserve scene, quest, serial and round on either side of commit; reset votes,
 // stale inputs and readiness, require fresh envelopes on reconnect.
 function connection(old,seat,online){
  if(!int(seat,1)||seat>old.seats.length||typeof online!=='boolean'||old.seats.length!==2||old.seats[seat-1].online===online)return old;
  const s=clone(old);s.seats[seat-1].online=online;s.epoch++;s.loading=true;freshControls(s);return s;
 }
 // Bridge existing direct Enter/R routes after the original authority accepted
 // them and constructed the actual next world. Existing checkpoint retry stays
 // original; no extra switch or reward from this reducer.
 function adopt(old,world){
  const g=world?.growth;
  if(!g||!chapter(g.map)||g.round!==old.round+1||g.chapter!==chapter(g.map)||
   !validCleared(g.progress?.cleared)||g.room!==(old.seats.length===2)||world.mode!=='play'||
   !['menu','c1','c2','c3'].includes(old.scene)||!ready(old))return old;
  const s=clone(old);s.scene=g.map;s.round=g.round;s.sceneSeq++;s.epoch++;s.loading=true;freshControls(s);return s;
 }
 return Object.freeze({layout,doors,create,observe,hint,lights,ready,command,connection,adopt});
})();


;
// QQZ004. One call advances one 120 Hz tick. State and events are JSON-safe.
'use strict'
const QQZRules=(()=>{
const G=QQZGrowth
const E=QQZEquipment
const HZ=120,boxes=[[380,90,56],[1450,110,72]],floor=432
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v))
function create(choices=[0],chapter=1,level=1,growthOptions=null){
 if(!Array.isArray(choices)||choices.length<1||choices.length>2||choices.some(x=>x!==0&&x!==1))throw new RangeError('Invalid character slots')
 const players=choices.map((choice,i)=>({
  slot:i+1,choice,x:100,y:floor,v:0,dir:1,hp:90,maxHp:90,mp:60,maxMp:60,mpDelay:0,mpTicks:0,cdK:0,cdL:0,shield:0,castId:0,safe:0,act:null,chain:0,charge:0,stop:0,push:0,land:0,ground:true,walk:0,
  holding:false,buffer:false,comboFace:1,aim:1
 }))
 if(chapter===3)level=3
 if(level===2||level===3){
  for(const p of players)Object.assign(p,{level,skill:false,chargeLimit:48})
 }
 const mobs=[[620,840],[1040,1280],[1680,1870],[2110,2450]].map(([a,b],id)=>({
  id,a,b,x:(a+b)/2,dir:-1,hp:30*(players.length+1),maxHp:30*(players.length+1),flash:0,stun:0,stop:0,fade:0
 }))
 const state={tick:0,mode:'play',score:0,players,mobs}
 if(chapter===2){
  state.lights=[0,0]
  const singer=mobs[3]
  singer.hp=singer.maxHp=players.length===2?210:150
  singer.lead={age:-1,origin:0,face:-1,spent:false}
  if(players.length===2){
   singer.lead.spent=[false,false];singer.lead.target=0
   singer.duet={hits:[null,null],done:false}
  }
 }
 if(chapter===3)studio(state)
 if(growthOptions)attachGrowth(state,chapter,growthOptions)
 return state
}
function attachGrowth(s,chapter,opts){
 const slots=s.mobs.map(m=>({id:m.id,kind:m.lead?"singer":chapter===3&&m.id<2?"amp":"normal",hp:m.maxHp,x:m.x,layer:m.y||floor,route:chapter===3?(m.id<2?0:1):null,validSite:true}))
 if(chapter===3)slots.push({id:4,kind:"boss",hp:s.players.length*360+180,x:3500,layer:432,route:null})
 const args={instance:opts.instance||"solo",round:opts.round||1,map:"c"+chapter,chapter,slots,seats:s.players.map(p=>({slot:p.slot,choice:p.choice})),progress:opts.progress||G.fresh(),room:!!opts.room}
 s.growth=opts.previous?G.nextRound(opts.previous,args):G.createRun(args);if(opts.equipment){const eargs={instance:args.instance,round:args.round,map:args.map,seats:args.seats,room:args.room,inventory:opts.inventory||E.empty()};s.equipment=opts.previousEquipment?E.nextRound(opts.previousEquipment,eargs):E.newLedger(eargs)}s.spawnTemplates=JSON.parse(JSON.stringify(s.mobs));s.growthScore=0;syncGrowth(s)
}
function syncGrowth(s){if(!s.growth)return;for(const p of s.players){const c=s.growth.configs[p.slot];p.level=G.level(s.growth.progress.xp);p.perks=G.skillStats(p.choice,s.growth.progress.xp,c.active)}}
function growStep(s,emit){if(!s.growth||s.boss)return;const active=s.players.map(p=>({x:p.x,hp:p.hp,layer:p.layer??floor}));for(const spawn of G.advance(s.growth,active)){const m=s.mobs[spawn.id],template=s.spawnTemplates[spawn.id];Object.assign(m,JSON.parse(JSON.stringify(template)),{hp:spawn.hp,x:spawn.x,fade:0});if(m.spent)m.spent.fill(false);emit(s.players[0],"respawn",{mob:m.id,x:m.x,y:m.y||floor})}}
function canHarm(s,m){return !s.growth||G.canHarm(s.growth,m.id)}
const limit=p=>p.chargeLimit??48
function release(p){
 if(p.level)p.chargeLimit=48
 p.holding=p.buffer=false;p.chain=p.charge=0
}
const moves={
 sweep:[6,10,18,110], rise:[8,12,22,128], tap:[12,14,22,118], heavy:[8,14,34,136]
}
const skills=[
 {K:{cost:20,cd:600,pre:12,span:24,end:18},L:{cost:30,cd:960,pre:8,span:20,end:22}},
 {K:{cost:20,cd:720,pre:18,span:12,end:30},L:{cost:35,cd:1440,pre:12,span:6,end:18}}
]
function cast(p,key,emit,air){
 let {cost,cd,pre,span,end}=skills[p.choice][key]
 if(p.perks){if(!p.choice&&key==="L")cost=p.perks.LCost;if(p.choice&&key==="K")cd=p.perks.KCooldown}
 if((p.level||1)<(key==='K'?2:3)||(!p.ground&&!air)||p.holding||p.act||p['cd'+key]||p.mp<cost)return
 p.mp-=cost;p.mpDelay=240;p.mpTicks=0;p['cd'+key]=cd
 p.chain=0;p.buffer=false
 const castId=++p.castId,face=p.dir
 p.act={kind:key,castId,age:0,pre,span,end,face,origin:p.x,originY:p.y,targets:[],speed:key==="K"&&!p.choice&&p.perks?p.perks.KRange/span:8.75}
 if(air)p.act.air=true
 emit(p,'cast',{key,castId,x:p.x,y:p.y,face})
}
function begin(p,kind,pre=moves[kind][0],face=p.dir){
 const [,span,end,range]=moves[kind]
 p.act={kind,pre,span,end,range,age:0,face,targets:[]}
 if(kind==='sweep'&&p.skill){
  p.act.range=p.level===2?126:136
  p.skill=false
 }
 p.chain=0;p.buffer=false
}
function cancel(p){
 if(p.level)p.chargeLimit=48
 p.act=null;p.chain=p.stop=p.charge=0;p.buffer=p.holding=false
}
function action(p,edges,emit,dx,air){
 let frozen=p.stop>0
 if(frozen)p.stop--
 else if(p.act){
  let a=p.act
  if(++a.age>=a.pre+a.span+a.end)p.act=null
 }
 if(dx&&!p.act?.castId)p.dir=dx
 for(let press of edges){
  if(press==='K'||press==='L'){
   if(!frozen)cast(p,press,emit,air)
   continue
  }
  if(press!==1&&press!==0)continue
  if(!p.choice){
   if(press&&p.chain)p.buffer=true
   else if(press&&!p.act)begin(p,'sweep')
  }else if(press&&!p.act&&!p.holding){
   if(p.level>1){
    p.chargeLimit=p.skill?(p.level===2?36:30):48
    p.skill=false
   }
   p.holding=true;p.charge=0;p.aim=p.dir
  }else if(!press&&p.holding){
   if(p.charge>=limit(p))begin(p,'heavy',8,p.aim)
   else begin(p,'tap',Math.max(1,12-p.charge),p.aim)
   if(p.level)p.chargeLimit=48
   p.holding=false;p.charge=0
  }
 }
 if(p.holding){
  let before=p.charge
  p.charge=Math.min(limit(p),p.charge+1)
  if(before<limit(p)&&p.charge===limit(p))emit(p,'ready')
 }
 if(frozen){if(p.chain)p.chain--;return 0}
 if(p.buffer&&(!p.act||p.act.age>=p.act.pre+p.act.span))begin(p,'rise',8,p.comboFace)
 if(p.chain)p.chain--
 let a=p.act
 if(a?.castId)return a.kind==='L'&&!p.choice&&a.age>=a.pre&&a.age<a.pre+a.span?5*a.face:0
 if(a&&a.age===a.pre)emit(p,'swish')
 return a&&a.kind==='rise'&&a.age>=8&&a.age<20?a.face:0
}
function damage(source,target,power){
 const amount=Math.min(target.hp,power)
 target.hp-=amount
 return {
  sourceKind:source.slot?'player':'mob',sourceId:source.slot??source.id,
  targetKind:target.slot?'player':'mob',targetId:target.slot??target.id,
  amount,remaining:target.hp
 }
}
function connect(s,p,m,a,emit){
 a.targets.push(m.id)
 const special=!!a.castId,end=a.kind==='rise'||a.kind==='heavy'
 const face=special&&p.choice?(Math.sign(m.x-a.origin)||a.face):a.face
 if(a.kind==='sweep'){p.chain=30;p.comboFace=a.face}
 if(end&&p.level>1&&a.targets.length===1)p.skill=true
 if(!special){
  p.stop=end?7:4
  if(!m.y||m.id===2||m.id===3){
  m.stop=Math.max(m.stop,p.stop)
  m.stun=18;m.knock=face*(p.choice?18:8)/18
  }
 }
 m.flash=10
 const heavy=special||a.kind==='heavy',base=heavy?60:30,hit=damage(p,m,s.equipment?E.damage(s.equipment,p.slot,base,m.hp,{direct:true}):base)
 if(s.growth){const d=s.growth.records[m.id],result=G.settleHit(s.growth,{id:m.id,round:s.growth.round,map:s.growth.map,generation:d.generation,seq:s.growth.watermark+1,seat:p.slot,amount:hit.amount,remaining:hit.remaining});if(result){syncGrowth(s);emit(p,"xp",{...result,x:m.x,y:m.y||floor});if(s.equipment)for(const drop of E.onDeath(s.equipment,s.growth,result,{x:m.x,layer:m.y||floor,safeSite:d.validSite===true}))emit(s.players[drop.seat-1],"drop",{item:drop.id,template:drop.template,x:m.x,y:m.y||floor})}}
 emit(p,end?'slam':'hit',{...hit,heavy,mob:m.id,x:m.x-face*19,y:(m.y||floor)-27,face,...(special?{key:a.kind,castId:a.castId}:{})})
 if(m.id===4)return
 if(s.chapter===3&&m.id<2&&m.hp&&m.age>=0&&m.age<72&&(end||(p.choice&&a.kind==='K'))){
  m.age=114;emit(p,'interrupt',{mob:m.id,x:m.x,y:m.y-93})
 }
 const interrupt=m.hp&&(end||(p.choice&&a.kind==='K'))&&m.lead&&m.lead.age>=0&&m.lead.age<72
 if(m.duet&&!special){
  const {hits}=m.duet,partner=3-p.slot,last=hits[partner-1]
  if(!m.duet.done&&end&&(!m.hp||interrupt)&&last!==null&&s.tick-last<=90){
   m.duet.done=true
   emit(p,'duet',{mob:m.id,x:m.x,y:floor-28,partner})
  }
  hits[p.slot-1]=s.tick
 }
 if(!m.hp){
  if(m.lead)m.lead=null
  s.score=s.growth?Object.values(s.growth.records).filter(d=>d.kind!=="boss"&&d.first).length:s.score+1;m.fade=17;emit(p,'paper',{mob:m.id})
 }else if(interrupt){
  m.lead.age=-2
  emit(p,'interrupt',{mob:m.id,x:m.x,y:floor-93})
 }
}

function timers(p){
 for(const key of ['shield','cdK','cdL'])if(p[key])p[key]--
 if(!p.hp)return
 for(const key of ['safe','land'])if(p[key])p[key]--
 if(p.mpDelay)p.mpDelay--
 else if(p.mp<p.maxMp&&++p.mpTicks===24){p.mp++;p.mpTicks=0}
}
const field=s=>s?.chapter===3&&!s.boss
const support=p=>p.hp&&p.ground&&p.v===0?spans.findIndex(([x,end,y])=>p.x>=x&&p.x<end&&p.y===y):-1
function move(p,input,emit,s){
 const night=s.chapter===3
 const follow=action(p,input.edges||[],emit,input.dx,field(s)&&!p.ground),old=p.x
 const dx=p.act?.castId?0:input.dx||0
 // A downward impulse always crosses the origin top this tick (gravity is positive).
 // Only skip that surface for this crossing, never a second plate under the same foot.
 const skip=field(s)&&input.dropThrough&&!p.act?.castId?support(p):-1
 if(skip>=0){p.v=120;p.ground=false;p.land=0}
 else if(!input.dropThrough&&input.jump&&p.ground&&!p.act?.castId){p.v=-540;p.ground=false;p.land=0}
 if(p.act?.castId&&p.act.kind==='L'&&!p.choice)p.act.from=old
 p.x=clamp(p.x+follow+(dx*(p.choice&&p.holding?120:200)+p.push)/HZ,s.boss?2924:24,night?(s.boss?3816:s.power.some(Boolean)?2880:2300):2856)
 if(night&&Math.abs(p.x-Math.round(p.x))<1e-8)p.x=Math.round(p.x)
 p.push=Math.sign(p.push)*Math.max(0,Math.abs(p.push)-18)
 let surface=floor
 if(night){
  for(let i=0;i<spans.length;i++){
   const [a,b,y]=spans[i]
   if(i!==skip&&p.x>=a&&p.x<b&&p.y<=y)surface=Math.min(surface,y)
  }
 }else for(let [x,w,h] of boxes){
  if(p.x+18<=x||p.x-18>=x+w)continue
  if(p.y>floor-h)p.x=old<x?x-18:x+w+18
  else surface=floor-h
 }
 p.walk=p.x===old?0:p.walk+1
 p.v+=10.5;p.y+=p.v/HZ
 if(p.y>=surface){
  if(!p.ground){p.land=8;emit(p,'land',{x:p.x,y:surface})}
  if(night)p.layer=surface
  p.y=surface;p.v=0;p.ground=true
 }else p.ground=false
 if(field(s)&&p.act&&!p.act.castId&&!p.ground)p.act.air=true
}
// The leader's clock runs even while ordinary hit-stop freezes the body.
// -1 patrol, 0..71 warning, 72..107 moving front, 108..227 recovery.
function leadClock(m,players){
 const l=m.lead
 if(l.age===-2)l.age=108 // interruption tick itself is not recovery time
 else if(l.age>=0&&++l.age===228)l.age=-1
 if(l.age!==-1||m.stop||m.stun)return
 // Players are in seat order; ties keep the first live seat.
 let target=null,distance=Infinity
 for(const p of players){
  const d=Math.abs(p.x-m.x)
  if(p.hp&&d<=136&&d<distance){target=p;distance=d}
 }
 if(!target)return
 l.age=0;l.origin=m.x;l.face=m.dir=Math.sign(target.x-m.x)||m.dir
 if(m.duet){l.target=target.slot;l.spent.fill(false)}
 else l.spent=false
}
function hurt(s,p,m,push,emit){
 if(!canHarm(s,m))return
 if(p.shield){
  if(s.growth)G.support(s.growth,{id:m.id,generation:s.growth.records[m.id].generation,seat:p.shieldSource||p.slot})
  p.shield=0;p.safe=120
  emit(p,'block',{mob:m.id,x:p.x,y:p.y-56})
  return
 }
 cancel(p);emit(p,'hurt',{...damage(m,p,30),mob:m.id,x:p.x,y:p.y-56});p.safe=120;p.push=push*380
 if(!p.hp&&s.players.every(player=>!player.hp)){
  s.mode='lose'
  for(const enemy of s.mobs)if(enemy.lead)enemy.lead.age=-1
 }
}
function wave(m){
 const l=m.lead
 if(!l||l.age<72||l.age>=108)return null
 const end=(l.age-71)*5
 return {x:l.origin+end*l.face,end,face:l.face}
}
function strike(s,m,emit){
 const l=m.lead,w=wave(m)
 if(!w)return
 for(const p of s.players){
  if(!p.hp||p.safe||(m.duet?l.spent[p.slot-1]:l.spent))continue
  const d=(p.x-l.origin)*l.face
  if(floor-p.y<24&&d>=w.end-5&&d<=w.end){
   if(m.duet)l.spent[p.slot-1]=true
   else l.spent=true
   hurt(s,p,m,l.face,emit)
  }
 }
}
// Clip the visible and damaging fronts to the first solid box face.
function front(p,sign=p.act.face){
 const a=p.act,dash=a.kind==='L',x=dash?p.x:a.origin
 let edge=x+sign*(dash?36:(a.speed||8.75)*clamp(a.age-a.pre+1,0,a.span))
 if(p.layer)return clamp(edge,0,3840)
 for(const [left,w] of boxes){
  if(sign>0&&x<=left)edge=Math.min(edge,left)
  if(sign<0&&x>=left+w)edge=Math.max(edge,left+w)
 }
 return clamp(edge,0,2880)
}
function reaches(p,m,a){
 if(a.kind==='L'){
  if(p.choice||p.y<floor-40)return false
  return (m.x-a.from)*a.face>=0&&(front(p)-m.x)*a.face>=0
 }
 if(a.originY<floor-40)return false
 const sign=p.choice?(Math.sign(m.x-a.origin)||a.face):a.face
 const distance=(m.x-a.origin)*sign
 return distance>=(a.age-a.pre)*(a.speed||8.75)&&distance<=(front(p,sign)-a.origin)*sign
}
const spans=[[600,760,360],[740,1030,288],[1100,1390,288],[1460,1750,288],[1820,2140,288],[2120,2280,360]]
const plates=[3150,3600]
function studio(s){
 s.chapter=3;s.power=[false,false];s.bonus=false;s.cp=null;s.boss=null;s.disks=[false,false]
 for(const p of s.players)Object.assign(p,{x:100+60*(p.slot-1),layer:432})
 for(const m of s.mobs){
  const [a,b]=[[1290,1290],[1660,1660],[900,1150],[1470,1720]][m.id]
  Object.assign(m,{a,b,x:(a+b)/2,y:m.id<2?288:432})
  if(m.id<2){m.age=-1;m.spent=s.players.map(()=>false)}
 }
}
function checkpoint(s,cp){
 if(s.growth)G.setPhase(s.growth,"boss");if(s.equipment)E.phase(s.equipment,"boss")
 s.cp=cp;s.power=cp.power.slice();s.bonus=cp.bonus
 const hp=s.players.length*360+180
 s.boss={id:4,x:3500,y:432,hp,maxHp:hp,dir:-1,flash:0,age:0,phase:1,turn:0,kind:'intro',target:0,lock:3500,disk:-1,spent:s.players.map(()=>false)}
 for(const [i,p] of s.players.entries()){
  Object.assign(p,create([p.choice],1,3).players[0],{slot:i+1,x:3000+i*60,layer:432,hp:cp.stats[i][0],mp:cp.stats[i][1]})
 }
 for(const m of s.mobs){m.fade=m.flash=m.stun=m.stop=0;if(m.id<2)m.age=-1}
 syncGrowth(s)
}
function retry(old){
 if(old.growth){const g=old.growth;if(old.cp&&old.mode!=="win"){const s=create(old.players.map(p=>p.choice),3,1);s.mobs=JSON.parse(JSON.stringify(old.mobs));s.score=old.score;s.spawnTemplates=old.spawnTemplates;s.growth=G.retryCheckpoint(g,{round:g.round+1,mode:old.mode,checkpoint:true,bossHp:old.boss.maxHp});if(old.equipment)s.equipment=E.nextRound(old.equipment,{round:g.round+1,map:g.map,seats:old.players.map(p=>({slot:p.slot,choice:p.choice})),checkpoint:true});checkpoint(s,old.cp);return s}return create(old.players.map(p=>p.choice),g.chapter,1,{instance:g.instance,round:g.round+1,previous:g,room:g.room,equipment:!!old.equipment,previousEquipment:old.equipment})}
 const s=create(old.players.map(p=>p.choice),3,3)
 if(old.cp&&old.mode!=='win'){
  s.mobs=JSON.parse(JSON.stringify(old.mobs));s.score=old.score;checkpoint(s,old.cp)
 }
 return s
}
function nearest(s,m,distance,layer){
 let target=null
 for(const p of s.players){
  const d=Math.abs(p.x-m.x)
  if(p.hp&&p.layer===layer&&d<=distance&&(!target||d<distance)){target=p;distance=d}
 }
 return target
}
function ampClock(s,m){
 if(m.age>=0&&++m.age>=210)m.age=-1
 if(m.age>=0)return
 const q=nearest(s,m,210,288)
 if(q){m.age=0;m.dir=Math.sign(q.x-m.x)||m.dir;m.spent.fill(false)}
}
// All C03 field platforms are one-way. K travels independently of the moving feet.
// Return a world-space slice for both the active art and the contact test.
function airBand(p,sign=p.act.face){
 const a=p.act
 if(!a?.air||a.age<a.pre||a.age>=a.pre+a.span||a.kind==='L'&&p.choice)return null
 if(a.kind==='K'){
  const z=front(p,sign)
  return {x:z-sign*a.speed,y:a.originY-44,tip:z,half:8}
 }
 return {x:p.x,y:p.y-44,tip:clamp(p.x+sign*(a.kind==='L'?36:a.range),0,3840),half:20}
}
// Clip relative X and Y against one shared time interval. Independent broad
// phase boxes would hit at opposite ends of the tick when moving diagonally.
function crossing(x0,x1,y0,y1,length,half){
 let lo=0,hi=1
 function axis(a,b,min,max){
  if(a===b)return a>=min&&a<=max
  let left=(min-a)/(b-a),right=(max-a)/(b-a)
  lo=Math.max(lo,Math.min(left,right));hi=Math.min(hi,Math.max(left,right))
  return lo<=hi
 }
 return axis(x0,x1,0,length)&&axis(y0,y1,-52-half,half)
}
function airContact(p,m,from,mx){
 const a=p.act
 if(a.kind==='K'){
  for(const sign of p.choice?[-1,1]:[a.face]){
   const b=airBand(p,sign)
   if(b&&b.y-b.half<=m.y&&b.y+b.half>=m.y-52&&(mx-b.x)*sign>=0&&(m.x-b.tip)*sign<=0)return true
  }
  return false
 }
 const b=airBand(p)
 return !!b&&crossing((mx-from.x)*a.face,(m.x-p.x)*a.face,from.y-44-m.y,b.y-m.y,Math.abs(b.tip-b.x),b.half)
}
function intersects(p,m,from,mx){
 const a=p.act
 if(!a||a.age<a.pre||a.age>=a.pre+a.span||a.targets.includes(m.id))return false
 if(from&&a.air)return airContact(p,m,from,mx)
 const r=m.id===4?52:0
 if(a.kind==='K'){
  if(a.originY!==m.y)return false
  const d=(m.x-a.origin)*(p.choice?(Math.sign(m.x-a.origin)||1):a.face)
  return d+r>=(a.age-a.pre)*(a.speed||8.75)&&d-r<=(a.age-a.pre+1)*(a.speed||8.75)
 }
 if(p.layer!==m.y||p.y>m.y||p.y<m.y-40)return false
 if(a.kind==='L')return !p.choice&&(m.x-a.from)*a.face>=-r&&(m.x-p.x)*a.face<=36+r
 const d=(m.x-p.x)*a.face
 return d>=-r&&d<=a.range+r
}
const airborne=b=>b.kind==='drop'&&b.age>=72&&b.age<144
const opening=b=>b.kind==='drop'&&b.disk>=0&&b.age>=156
const duration=b=>b.kind==='drop'?(b.disk>=0?396:276):({intro:120,sweep:204,wave:264,change:90})[b.kind]
function plan(s,b){
 const order=b.phase===1?['sweep','wave','drop']:['drop','wave','sweep','wave']
 const q=nearest(s,b,Infinity,432)
 b.kind=order[b.turn];b.turn=(b.turn+1)%order.length
 b.age=0;b.target=q.slot;b.dir=Math.sign(q.x-b.x)||b.dir
 b.lock=b.x;b.disk=-1;b.spent.fill(false)
}
function changePhase(b){
 b.kind='change';b.age=0;b.phase=2;b.turn=0;b.disk=-1;b.target=0;b.lock=b.x;b.spent.fill(false)
}
function conductor(s,b){
 if(++b.age>=duration(b)){
  if(b.phase===1&&b.hp<=b.maxHp/2)changePhase(b)
  else plan(s,b)
 }
 if(b.kind!=='drop')return
 if(b.age<72)b.lock=clamp(s.players[b.target-1].x,2976,3764)
 if(b.age===72)b.disk=plates.findIndex((x,i)=>!s.disks[i]&&Math.abs(b.lock-x)<=36)
 if(b.age===144){b.x=b.lock;if(b.disk>=0)s.disks[b.disk]=true}
}
function danger(s,m,old,emit){
 const amp=m.id<2
 for(const [i,p] of s.players.entries()){
  if(!p.hp||p.safe||p.layer!==m.y||m.spent[i])continue
  const h=m.y-p.y,d=p.x-m.x,age=m.age
  let dir=Math.sign(d)||m.dir,hit=false
  if(m.kind==='sweep')hit=age>=90&&age<108&&h<64&&d*m.dir>=0&&d*m.dir<=180
  if(m.kind==='drop')hit=age>=144&&age<156&&h<48&&Math.abs(d)<=80
  if((amp||m.kind==='wave')&&h>=0&&h<24){
   const step=age-(amp?72:84)
   if(step>=0&&step<(amp?42:96))for(const sign of amp?[m.dir]:[-1,1]){
    const edge=m.x+step*5*sign
    if(!amp&&(edge<2924||edge>3816))continue
    const from=(old[i]-edge)*sign,to=(p.x-edge)*sign-5
    if(from*to<=0){hit=true;dir=sign;break}
   }
  }
  if(hit){m.spent[i]=true;hurt(s,p,m,dir,emit)}
 }
}
function studioStep(s,old,emit,feet){
 const b=s.boss
 if(b){
  if(b.flash)b.flash--
  conductor(s,b)
  if(b.kind==='intro'||airborne(b))return
  for(const p of s.players)if(b.hp&&p.hp&&intersects(p,b))connect(s,p,b,p.act,emit)
  if(!b.hp){
   b.kind='exit';b.age=0;b.target=0;b.disk=-1;s.mode='win'
   emit(s.players.find(p=>p.hp),'stage');return
  }
  if(b.phase===1&&b.hp<=b.maxHp/2&&!opening(b))changePhase(b)
  danger(s,b,old,emit)
  return
 }
 for(const m of s.mobs){
  if(!m.hp){if(m.fade)m.fade--;continue}
  if(m.flash)m.flash--
  const mx=m.x
  if(m.id<2&&canHarm(s,m))ampClock(s,m)
  else if(m.stop)m.stop--
  else if(m.stun){m.x=clamp(m.x+m.knock,m.a,m.b);m.stun--}
  else{m.x=clamp(m.x+m.dir*.5,m.a,m.b);if(m.x===m.a||m.x===m.b)m.dir=-m.dir}
  for(const p of s.players)if(m.hp&&p.hp&&intersects(p,m,feet[p.slot-1],mx))connect(s,p,m,p.act,emit)
 }
 for(const m of s.mobs)if(m.hp){
  if(m.id<2)danger(s,m,old,emit)
  else if(!m.stun&&!m.stop)for(const p of s.players){
   if(p.hp&&!p.safe&&p.layer===432&&p.y>394&&Math.abs(p.x-m.x)<42)hurt(s,p,m,p.x>m.x?1:-1,emit)
  }
 }
 if(s.mode!=='play')return
 const live=s.players.filter(p=>p.hp)
 for(const i of [0,1]){
  if(s.power[i]||(s.growth?(G.count(s.growth,i)!==2):(s.mobs[2*i].hp||s.mobs[2*i+1].hp)))continue
  if(live.some(p=>p.ground&&p.y===(i?432:288)&&p.x>=1940&&p.x<2020)){
   s.power[i]=true
   if(s.power[1-i]){
    s.bonus=true
    for(const p of live){p.hp=Math.min(90,p.hp+30);p.mp=Math.min(60,p.mp+20)}
   }
  }
 }
 if(s.power.some(Boolean)&&live.every(p=>p.ground&&p.x>=2500&&p.x<2700)){
  checkpoint(s,{power:s.power.slice(),bonus:s.bonus,stats:s.players.map(p=>p.hp?[p.hp,p.mp]:[90,60])})
 }
}
// Return this tick's events only. Consumers own playback, camera and particles.
function step(s,inputs=[]){
 const events=[]
 if(s.mode!=='play')return events
 s.tick++
 function emit(p,type,data){
  if(type==='land'&&s.lights){
   const i=boxes.findIndex(([x,w,h])=>data.y===floor-h&&data.x>=x&&data.x<=x+w)
   if(i>=0&&!s.lights[i])s.lights[i]=s.tick
  }
  events.push({tick:s.tick,index:events.length,slot:p.slot,type,...data})
 }
 for(const p of s.players)timers(p)
 const old=s.chapter===3?s.players.map(p=>p.x):null
 const feet=field(s)?s.players.map(({x,y})=>({x,y})):null
 for(const p of s.players)if(p.hp){
  const input=inputs[p.slot-1]||{}
  move(p,s.boss?.kind==='intro'&&s.boss.age<119?{dx:input.dx,jump:input.jump}:input,emit,s)
 }
 for(const p of s.players){
  const a=p.act
  if(!p.hp||!p.choice||a?.kind!=='L'||a.age!==a.pre)continue
  for(const other of s.players){
   if(other.hp&&other.layer===p.layer&&Math.hypot(p.x-other.x,p.y-other.y)<=120){other.shield=p.perks?.LShield||240;other.shieldSource=p.slot}
  }
 }
 growStep(s,emit)
 if(old){studioStep(s,old,emit,feet);pickupEquipment(s,emit);finishGrowth(s);return events}
 const hazards=[]
 for(let m of s.mobs){
  if(m.lead&&canHarm(s,m))leadClock(m,s.players)
  if(m.stop){
   m.stop--
   // Freeze the body, not an independently arriving partner's hit.
   if(!m.hp)continue
   if(s.players.length===1&&!s.players[0].act?.castId){
    if(m.lead)hazards.push(m)
    continue
   }
  }else{
   if(!m.hp){if(m.fade)m.fade--;continue}
   if(m.lead&&m.lead.age>=0){
    if(m.stun)m.stun--
   }else if(m.stun){m.x=clamp(m.x+m.knock,m.a,m.b);m.stun--}
   else m.x=clamp(m.x+m.dir*.5,m.a,m.b)
   if(!m.lead||m.lead.age<0){
    if(m.x<=m.a)m.dir=1
    if(m.x>=m.b)m.dir=-1
   }
   if(m.flash)m.flash--
  }
  hazards.push(m)
  // Stable P1/P2 order. Both attacks precede contact, even on the kill tick.
  for(const p of s.players){
   if(!m.hp)break
   const d=m.x-p.x,a=p.act
   if(p.hp&&a&&a.age>=a.pre&&a.age<a.pre+a.span&&!a.targets.includes(m.id)&&
      (a.castId?reaches(p,m,a):d*a.face>=0&&Math.abs(d)<=a.range&&p.y>=floor-40)){
    connect(s,p,m,a,emit)
   }
  }
 }
 for(const m of hazards){
  if(!m.hp)continue
  if(m.lead)strike(s,m,emit)
  if(s.mode==='lose'){finishGrowth(s);return events}
  if(!m.hp||m.stun)continue
  for(const p of s.players){
   const d=m.x-p.x
   if(p.hp&&!p.safe&&Math.abs(d)<42&&p.y>floor-38){
    hurt(s,p,m,d>=0?-1:1,emit)
    if(s.mode==='lose'){finishGrowth(s);return events}
   }
  }
 }
 if(s.score===4&&(!s.lights||s.lights.every(Boolean))){
  const winner=s.players.find(p=>p.hp&&p.x>=2700)
  if(winner){s.mode='win';emit(winner,'stage')}
 }
 pickupEquipment(s,emit);finishGrowth(s)
 return events
}
function pickupEquipment(s,emit){if(!s.equipment||s.mode!=="play"||s.boss)return;for(const p of s.players)if(p.ground&&p.hp)for(const id of E.autoPickup(s.equipment,{seat:p.slot,round:s.equipment.round,map:s.equipment.map,player:{slot:p.slot,hp:p.hp,x:p.x,layer:p.layer??p.y}})){const item=s.equipment.owners[p.slot].inventory.items.find(i=>i.id===id);emit(p,"pickup",{item:id,template:item.template,x:p.x,y:p.y})}}
function finishGrowth(s){if(!s.growth||s.mode==="play")return;const g=s.growth;if(s.mode==="win")G.clearChapter(g,{type:"stage",mode:"win",round:g.round,map:g.map});G.setPhase(g,"settled");if(s.equipment)E.phase(s.equipment,"settled")}
return {HZ,field,support,airBand,spans,plates,airborne,opening,retry,boxes,moves,skills,front,clamp,limit,create,release,step,wave}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=QQZRules
