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
  function stopRefresh(r,d){if((r.area==='H01'||r.area==='H02'))return false;return r.chapter===3?count(r,d.route)>=2:count(r)>=4;}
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
  function clearChapter(r,victory){if((r.area==='H01'||r.area==='H02'))return 0;if(victory?.type!=='stage'||victory.mode!=='win'||victory.round!==r.round||victory.map!==r.map)return 0;const ready=r.chapter===3?(count(r,0)===2||count(r,1)===2)&&Object.values(r.records).some(d=>d.kind==='boss'&&d.settled):count(r)===4;if(ready&&r.progress.cleared.length===r.chapter-1)r.progress.cleared.push(r.chapter);return 0;}
  const isRespawn = d=>d.kind==='normal'||d.kind==='amp';
  function safe(d,players){return players.every(p=>p.hp<=0||p.layer!==d.layer||Math.abs(p.x-d.x)>120);}
  function advance(r,players){
    if(r.phase!=='play')return [];
    if(!Array.isArray(players)||players.some(p=>!Number.isFinite(p.hp)||!Number.isFinite(p.layer)||!Number.isFinite(p.x)))throw Error('authoritative players required');
    r.tick++;const events=[];
    for(const d of Object.values(r.records)){
      if(!(isRespawn(d)||r.area==='H02'&&d.kind==='singer')||!d.settled||stopRefresh(r,d))continue;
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
  function forecast(r,id){const d=r.records[id];if(!d||!(isRespawn(d)||r.area==='H02'&&d.kind==='singer')||!d.settled||stopRefresh(r,d)||r.phase==='boss'||r.phase==='settled')return null;const age=r.tick-d.deadAt;if(d.blocked)return {state:'blocked'};if(age<1080)return null;return {state:'warning',steps:d.safeFrom===null?1440-age:Math.max(0,1440-age,120-(r.tick-d.safeFrom))};}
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
// H01 keeps c1 as its layout/equipment evidence code only.
function hunt(s){
 if(s.tick||s.players.length!==1||s.growth.room||s.growth.chapter!==1)throw Error('H01')
 s.growth.area='H01';s.growth.chapter=0
}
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
  if(s.mine?m.kind!=='amp':!m.y||m.id===2||m.id===3){
  m.stop=Math.max(m.stop,p.stop)
  m.stun=18;m.knock=face*(p.choice?18:8)/18
  }
 }
 m.flash=10
 const heavy=special||a.kind==='heavy',base=heavy?60:30,hit=damage(p,m,s.equipment?E.damage(s.equipment,p.slot,base,m.hp,{direct:true}):base)
 if(s.growth){const d=s.growth.records[m.id],result=G.settleHit(s.growth,{id:m.id,round:s.growth.round,map:s.growth.map,generation:d.generation,seq:s.growth.watermark+1,seat:p.slot,amount:hit.amount,remaining:hit.remaining});if(result){syncGrowth(s);emit(p,"xp",{...result,x:m.x,y:m.y||floor});if(s.equipment&&!s.mine&&s.growth.area!=="H01")for(const drop of E.onDeath(s.equipment,s.growth,result,{x:m.x,layer:m.y||floor,safeSite:d.validSite===true}))emit(s.players[drop.seat-1],"drop",{item:drop.id,template:drop.template,x:m.x,y:m.y||floor})}}
 emit(p,end?'slam':'hit',{...hit,heavy,mob:m.id,x:m.x-face*19,y:(m.y||floor)-27,face,...(special?{key:a.kind,castId:a.castId}:{})})
 if(m.id===4)return
 if((s.mine?m.kind==='amp':s.chapter===3&&m.id<2)&&m.hp&&m.age>=0&&m.age<72&&(end||(p.choice&&a.kind==='K'))){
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
  emit(p,'interrupt',{mob:m.id,x:m.x,y:(m.y||floor)-93})
 }
}

function timers(p){
 for(const key of ['shield','cdK','cdL'])if(p[key])p[key]--
 if(!p.hp)return
 for(const key of ['safe','land'])if(p[key])p[key]--
 if(p.mpDelay)p.mpDelay--
 else if(p.mp<p.maxMp&&++p.mpTicks===24){p.mp++;p.mpTicks=0}
}
const platforms=[[240,420,360],[400,1520,288],[1500,1680,360]]
const field=s=>!!s?.mine||s?.chapter===3&&!s.boss
const support=(p,spans0=spans)=>p.hp&&p.ground&&p.v===0?spans0.findIndex(([x,end,y])=>p.x>=x&&p.x<end&&p.y===y):-1
function move(p,input,emit,s){
 const night=s.chapter===3||s.mine,planks=s.mine?platforms:spans
 const follow=action(p,input.edges||[],emit,input.dx,field(s)&&!p.ground),old=p.x
 const dx=p.act?.castId?0:input.dx||0
 // A downward impulse always crosses the origin top this tick (gravity is positive).
 // Only skip that surface for this crossing, never a second plate under the same foot.
 const skip=field(s)&&input.dropThrough&&!p.act?.castId?support(p,planks):-1
 if(skip>=0){p.v=120;p.ground=false;p.land=0}
 else if(!input.dropThrough&&input.jump&&p.ground&&!p.act?.castId){p.v=-540;p.ground=false;p.land=0}
 if(p.act?.castId&&p.act.kind==='L'&&!p.choice)p.act.from=old
 p.x=clamp(p.x+follow+(dx*(p.choice&&p.holding?120:200)+p.push)/HZ,s.boss?2924:24,s.mine?1896:night?(s.boss?3816:s.power.some(Boolean)?2880:2300):2856)
 if(night&&Math.abs(p.x-Math.round(p.x))<1e-8)p.x=Math.round(p.x)
 p.push=Math.sign(p.push)*Math.max(0,Math.abs(p.push)-18)
 let surface=floor
 if(night){
  for(let i=0;i<planks.length;i++){
   const [a,b,y]=planks[i]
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
  if(p.hp&&(!m.y||p.layer===m.y)&&d<=136&&d<distance){target=p;distance=d}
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
  if((!m.y||p.layer===m.y&&p.y<=m.y)&&(m.y||floor)-p.y<24&&d>=w.end-5&&d<=w.end){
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
 const amp=s.mine?m.kind==='amp':m.id<2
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
 if(s.mine){mineStep(s,feet,emit);finishGrowth(s);return events}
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
 if(s.growth?.area!=='H01'&&s.score===4&&(!s.lights||s.lights.every(Boolean))){
  const winner=s.players.find(p=>p.hp&&p.x>=2700)
  if(winner){s.mode='win';emit(winner,'stage')}
 }
 if(s.growth?.area!=="H01")pickupEquipment(s,emit)
 finishGrowth(s)
 return events
}
function pickupEquipment(s,emit){if(!s.equipment||s.mode!=="play"||s.boss)return;for(const p of s.players)if(p.ground&&p.hp)for(const id of E.autoPickup(s.equipment,{seat:p.slot,round:s.equipment.round,map:s.equipment.map,player:{slot:p.slot,hp:p.hp,x:p.x,layer:p.layer??p.y}})){const item=s.equipment.owners[p.slot].inventory.items.find(i=>i.id===id);emit(p,"pickup",{item:id,template:item.template,x:p.x,y:p.y})}}
function finishGrowth(s){if(!s.growth||s.mode==="play")return;const g=s.growth;if(s.mode==="win")G.clearChapter(g,{type:"stage",mode:"win",round:g.round,map:g.map});G.setPhase(g,"settled");if(s.equipment)E.phase(s.equipment,"settled")}
function openMine(choice,round,progress){
 const s=create([choice]),slots=[]
 const routes=[['normal',520,760,432],['normal',1120,1360,432],['amp',620,820,288],['singer',1090,1320,288]]
 for(const m of s.mobs){
  const [kind,a,b,y]=routes[m.id],x=(a+b)/2,hp=kind==='singer'?150:60
  Object.assign(m,{kind,a,b,y,x,hp,maxHp:hp})
  if(kind==='amp')Object.assign(m,{age:-1,spent:[false]})
  if(kind==='singer')m.lead={age:-1,origin:0,face:-1,spent:false}
  slots.push({id:m.id,kind,x,layer:y,hp,route:null,validSite:true})
 }
 Object.assign(s.players[0],{x:96,layer:432})
 s.mine=true
 s.growth=G.createRun({instance:'mine',round,map:'H02',chapter:1,progress,slots})
 Object.assign(s.growth,{area:'H02',chapter:0})
 s.spawnTemplates=structuredClone(s.mobs)
 return s
}
function mineStep(s,feet,emit){
 for(const m of s.mobs){
  if(!m.hp){if(m.fade)m.fade--;continue}
  if(m.flash)m.flash--
  const x=m.x
  if(m.kind==='amp'){
   if(canHarm(s,m))ampClock(s,m)
  }else{
   if(m.lead&&canHarm(s,m))leadClock(m,s.players)
   if(m.stop)m.stop--
   else if(m.lead&&m.lead.age>=0){if(m.stun)m.stun--}
   else if(m.stun){m.x=clamp(x+m.knock,m.a,m.b);m.stun--}
   else {m.x=clamp(x+m.dir*.5,m.a,m.b);if(m.x===m.a||m.x===m.b)m.dir=-m.dir}
  }
  const p=s.players[0]
  if(intersects(p,m,feet[0],x))connect(s,p,m,p.act,emit)
 }
 for(const m of s.mobs)if(m.hp&&canHarm(s,m)){
  if(m.kind==='amp')danger(s,m,feet.map(f=>f.x),emit)
  else{
   if(m.lead)strike(s,m,emit)
   const p=s.players[0]
   if(p.hp&&!m.stun&&!m.stop&&!p.safe&&p.layer===m.y&&Math.abs(p.y-m.y)<38&&Math.abs(p.x-m.x)<42)hurt(s,p,m,p.x>m.x?1:-1,emit)
  }
  if(s.mode==='lose')break
 }
}
return {HZ,openMine,hunt,field,support,airBand,spans,plates,airborne,opening,retry,boxes,moves,skills,front,clamp,limit,create,release,step,wave}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=QQZRules

;
'use strict'
const QQZView=(()=>{
 const levels=[0]
 for(let n=1;n<=550;n++)if(QQZGrowth.level(n)>levels.length)levels.push(n)
 const freeze=o=>{if(o&&typeof o==='object'){for(const v of Object.values(o))freeze(v);Object.freeze(o)}return o}
 function battle(w,slot,chapter){
  const a=w.players[slot-1],b=w.boss,all=w.players,live=all.filter(x=>x.hp>0)
  if(!a)return null
  const bars=({slot,hp,maxHp,mp,maxMp})=>({slot,hp,maxHp,mp,maxMp})
  const skills=['J','K','L'].map((key,i)=>{
   const def=i?QQZRules.skills[a.choice][key]:null
   const cost=key==='L'&&!a.choice&&a.perks?a.perks.LCost:def?.cost??0
   const total=key==='K'&&a.choice&&a.perks?a.perks.KCooldown:def?.cd??0
   const cd=i?a['cd'+key]:0,seconds=Math.ceil(cd*10/QQZRules.HZ)/10
   const locked=(a.level||1)<i+1,low=a.mp<cost
   const busy=a.act||a.stop||a.holding||i&&!a.ground&&!QQZRules.field(w)
   const state=!a.hp?'倒地':locked?'Lv.'+(i+1):cd?seconds.toFixed(1)+'s':low?'缺魔':a.holding&&!i?'蓄力':busy?'动作中':'就绪'
   return {key,cost,total,cd,seconds,locked,low,state}
  })
  const boss=b&&{hp:b.hp,maxHp:b.maxHp,phase:b.phase,kind:b.kind,age:b.age,opening:QQZRules.opening(b)}
  const routes=w.power&&!b?w.power.map((lit,i)=>{
   const count=w.growth?QQZGrowth.count(w.growth,i):w.mobs.slice(2*i,2*i+2).filter(x=>!x.hp).length
   return {lit,count,ready:count===2}
  }):null
  const assembly=live.map(x=>({slot:x.slot,inside:!!x.ground&&x.y===432&&x.x>=2500&&x.x<2700}))
  return {self:bars(a),mate:all.length===2?bars(all[2-slot]):null,choice:a.choice,skills,boss,routes,assembly,
   x:a.x,y:a.y,active:w.power?.some(Boolean),bonus:w.bonus,lights:w.lights?.map(Boolean),score:w.score,
   lead:chapter===2&&w.mobs[3]?.lead?.age,shield:a.shield}
 }
 function read({world:w,team,mode,choice,slot,progress,town,tune,bag,manual}){
  const g=w.growth,owner=manual||w.equipment?.owners[slot],cfg=g?.configs[slot]
  const xp=team?.xp??progress.xp,level=QQZGrowth.level(xp),full=level===levels.length
  const cleared=team?.cleared??progress.cleared,s=team?.town??town,chapter=team?.chapter??g?.chapter??w.chapter??(w.lights?2:1)
  const pending=team?cfg?.pending:progress.points[choice],active=cfg?.active
  const gear=owner?{inventory:{items:owner.inventory.items.map(x=>({...x})),equipped:{...owner.inventory.equipped}},active:{...owner.active},revision:owner.revision}:null
  const equipped=gear?.inventory.equipped[choice],current=gear?.active[choice]
  const bonus=id=>QQZEquipment.templates[gear?.inventory.items.find(i=>i.id===id)?.template]?.bonus||0
  const waiting=gear?.inventory.items.filter(i=>i.state==='pending').length||0
  const weapon='伤害 '+(30+bonus(current))+(current!==equipped?' → '+(30+bonus(equipped)):'')+(waiting?' 待领 '+waiting:'')
  const identity={instance:g?.instance??'menu',round:team?.round??g?.round??0,sceneSeq:s?.sceneSeq??0,tick:w.tick,revision:team?.rev??[g?.soloRevision,owner?.revision,s?.seats[0]?.seq,choice,mode].join('/')}
  const guide=s?.quest==='idle'?'找舞台管理员接取「点亮开场灯」':s?.quest==='pending'?'试灯完成，回报管理员':s?.quest==='delivered'?'试灯成功！下一站：'+(cleared.includes(2)?'午夜星轨':'回声后台'):'去开场舞台，赶走四团杂音，再登台！'
  return freeze({manual:!!manual,seated:!!team,battle:mode==="play"||mode==="win"||mode==="lose"?battle(w,slot,chapter):null,identity,mode,choice,slot,xp,level,full,base:levels[level-1],goal:levels[level]??levels[level-1],gear,weapon,waiting,
   sp:{active:{...active},pending:{...pending},remaining:level-1-(pending?.K||0)-(pending?.L||0)},
   preview:tune?QQZGrowth.skillStats(choice,xp,tune.points):null,
   tune:tune&&{...tune,points:{...tune.points}},bag:bag&&{...bag},clears:[...cleared],
   doors:QQZTown.doors(cleared).map(x=>({...x})),lit:!!s&&QQZTown.lights(s,cleared),guide,quest:s?.quest,
   hint:s?.quest==='accepted'&&chapter===1?QQZTown.hint(s,w):'',chapter})
 }
 const tokens=freeze({ink:'#352442',paper:'#fff7e9',focus:'#86edcd',accent:'#623b92',gap:12,outline:3,
  title:[26,19,16,700,1.2],body:[16,14,12,400,1.45],hud:[16,14,12,600,1.3],number:[18,15,12,700,1.3],warn:[18,15,12,700,1.3]})
 const font=(size,weight=600)=>weight+' '+size+'px "Segoe UI",Arial,"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",system-ui,sans-serif'
 const widths=new Map()
 function width(c,v,str,size=18,role='hud'){
  const key=[v.width,v.dpr,role,size,str].join('|')
  if(!widths.has(key)){
   if(widths.size>=384)widths.clear()
   c.font=font(Math.max(size,Math.ceil(tokens[role][v.band]*960/v.width)),tokens[role][3])
   widths.set(key,c.measureText(str).width)
  }
  return widths.get(key)
 }
 function viewport(canvas){
  const width=canvas.getBoundingClientRect().width,band=width>=960?0:width>=540?1:2
  return {width,band,dpr:devicePixelRatio,hits:[],min:Math.ceil(tokens.body[band]*960/Math.max(1,width)),button:Math.ceil([36,32,30][band]*960/Math.max(1,width))}
 }
 function text(c,v,str,x,y,size,color,align,role){
  const spec=tokens[role||'hud']
  c.fillStyle=color;c.textAlign=align
  const px=role?Math.max(size,Math.ceil(spec[v.band]*960/v.width)):Math.max(16,size)
  c.font=font(px,spec[3]);c.fillText(str,x,y)
 }
 function inventory(v,m,c,rect,icon,T){
  const b=m.bag,o=m.gear,{items,equipped}=o.inventory,h=items.filter(i=>i.state==='held'),p=m.waiting
  const item=id=>items.find(x=>x.id===id),t=x=>T[x?.template],bonus=id=>t(item(id))?.bonus||0
  const cur=item(b.id),q=t(cur),r=b.role,e=equipped[r],same=cur&&e===cur.id,n=bonus(e),a=bonus(o.active[r]),to=same?0:q?.bonus||0
  const {focus,ink,paper}=tokens,g='#ffda88',night='#251635',wine='#603c72',names=['茄茄子','茄汁包']
  const band=v.band,tiny=band===2,wide=!band,K=960/[960,540,360][band],W=[768,500,344][band],H=[360,244,184][band],z=[18,14,12][band],bh=[40,32,30][band]
  function txt(s,x,y,color=paper,size=z,align='center'){
   c.fillStyle=color;c.textAlign=align;c.textBaseline='middle';c.font=font(size,650);c.fillText(s,x,y)
  }
  function hit(key,x,y,w,h){v.hits.push({key,panel:'bag',x:480+(x-W/2)*K,y:270+(y-H/2)*K,w:w*K,h:h*K})}
  function btn(key,s,x,y,w,on=false){
   rect(x,y,w,bh,on?focus:wine,9,1.3,on?paper:g);txt(s,x+w/2,y+bh/2,on?ink:paper)
   hit(key,x,y,w,bh)
  }
  c.save()
  if(m.mode==='play'){
   const D=t(item(o.active[m.choice])),s=D?D.name+' +'+D.bonus:'空槽'
   const x=tiny?185:wide?177:221,u=Math.max(v.min,19),mate=m.battle.mate
   rect(6,tiny?434:436,x*2,62,night,10,1,g)
   txt((tiny?s.replace('星灯','').replace('节拍',''):s)+' '+h.length+(m.manual?'/8':'/4 待'+p),x+5,452,g,u)
   const info=m.manual?'战中只读 · 回镇换装':mate?'只读 P'+mate.slot+' HP'+mate.hp+' MP'+mate.mp:tiny?'战中只读 · 结算换装':'战斗中仅查看，结算后换装'
   txt(info,x+5,482,paper,u)
   hit('KeyB',6,436,x*2,60);c.restore();return
  }
  rect(0,0,960,540,'#180d2cde')
  c.translate(480,270);c.scale(K,K);c.translate(-W/2,-H/2)
  const bg=c.createLinearGradient(0,0,W,H)
  bg.addColorStop(0,'#553770');bg.addColorStop(.6,'#291b45');bg.addColorStop(1,'#44244e')
  rect(0,0,W,H,bg,16,2,g);rect(5,5,W-10,H-10,null,12,1,'#af7e7366')
  if(m.manual){
   if(v4&&b.list){
    const mid=W/2,rows=['取消'],p=data4.inventory.legacyPending
    if(b.ask){
     txt('永久放弃，不可恢复',mid,H*.2,g,z+3)
     txt('#'+b.id,mid,H*.37);txt(gearText(cur),mid,H*.5)
     rows.push('确认放弃')
    }else{
     txt('旧档待领 '+(p.length||'无')+' · '+(b.free?'可整理 #'+b.id:'仅限无引用的新装备'),mid,H*.14,g)
     for(const u of p)rows.push('领 '+gearText(u))
     if(b.free)rows.push('放弃这件')
    }
    rows.forEach((s,i)=>btn('row'+i,s,10+i%2*(mid-6),(b.ask?H*.63:H*.26)+Math.floor(i/2)*(bh+5),mid-14,b.sel===i))
    if(why4||b.err)txt(why4||b.err,mid,H-14,g)
    c.restore();return
   }
   const page=b.slot?Math.floor((item(e)?.slot||0)/4):Math.floor(b.pos/4)
   const cols=tiny?2:4,first=tiny?page*4:0,sz=wide?62:tiny?40:44
   const sx=wide?26:tiny?11:15,sy=wide?92:tiny?46:57,gap=wide?12:8
   const eq=item(e),title=names[r]+' · 武器'
   txt('✦  背包  '+h.length+'/8',sx,tiny?24:wide?42:27,g,z+2,'left')
   txt(title,wide?390:tiny?234:275,tiny?24:wide?42:27,paper,z+1)
   btn('KeyB','×',W-bh-9,9,bh)
   function cellL(x,y,i,u,slot){
    const on=slot?b.slot:!b.slot&&b.pos===i
    if(on)rect(x-3,y-3,sz+6,sz+6,null,11,2,focus)
    rect(x,y,sz,sz,u?paper:'#c9bcd0',9,2,slot?g:lineColor)
    if(u){
     icon(u.template,x+sz/2,y+sz*.43,sz*.87)
     const linked=u.id===e
     rect(x,y+sz-z-1,sz,z+2,wine,5)
     txt((linked?'★':'')+'#'+u.id,x+sz/2,y+sz-z/2,linked?g:paper)
    }else if(slot)txt('空槽',x+sz/2,y+sz/2,ink)
    hit(slot?'slot':'cell'+i,x,y,sz,sz)
   }
   const lineColor='#a98cad'
   for(let j=0;j<2*cols;j++)cellL(sx+j%cols*(sz+gap),sy+Math.floor(j/cols)*(sz+gap),j+first,items.find(x=>x.slot===j+first))
   const ex=wide?359:tiny?112:241,ey=wide?116:tiny?47:84
   cellL(ex,ey,-1,eq,true)
   const tx=wide?582:tiny?248:392,ty=wide?89:tiny?57:66,dy=wide?35:tiny?20:26
   rect(tx-(wide?140:tiny?86:94),ty-dy*.6,wide?280:tiny?172:188,dy*4.15,night,9,1,lineColor)
   txt(cur?'#'+cur.id+' '+q.name:'空位',tx,ty,g,z+1)
   txt(cur?q.rarity+' · 直接伤害 +'+q.bonus:'站稳后按 Z 拾取',tx,ty+dy)
   txt(cur?q.choice!==r?'其他角色':(same?'卸下':'换上')+'后 轻击 '+(30+n)+'→'+(30+to):'或点地面武器',tx,ty+dy*2)
   txt(cur?.source?'旧档保护':'本轮 +'+a+' · 下轮 +'+n,tx,ty+dy*3,focus)
   if(tiny){txt((page+1)+'/2',132,112,g);btn('flip','翻页',10,149,52)}
   else txt(v4?'方向键选择   Tab 整理 / 武器槽':'方向键选择   Tab 武器槽   Esc 关闭',wide?242:143,wide?257:185,paper,z)
   const note=h.length===8?'背包已满，物品仍在地上':v4?write4?'出镇生效':'临时未保存':'出镇生效 · 退出或刷新清空'
   if(v4)btn('tidy','整理背包 · 待领'+data4.inventory.legacyPending.length,tiny?69:18,H-bh-10,tiny?134:170,b.action);else    txt(note,tiny?69:wide?48:18,H-bh/2-10,g,z,'left')
   if(q&&q.choice===r)btn('Enter',same?'卸下':e?'替换':'装备',W-(tiny?103:135),H-bh-10,tiny?90:116,!b.action)
   c.restore();return
  }
  const y=[36,26,23][band],name=names[r]
  txt((m.seated?'P'+m.slot+' ':'✦ ')+'物品栏 '+h.length+'/4',wide?116:tiny?63:77,y,g,z+2)
  txt((tiny?'武器 · ':'角色装备 · ')+name,wide?323:tiny?212:236,y,paper,z+1)
  btn('KeyB','×',W-bh-10,9,bh)
  function cell(x,y,d,i,j){
   const slot=j===-1,on=slot?b.slot:!b.pending&&!b.slot&&(i?b.id===i.id:!b.id&&b.pos===j)
   if(on)rect(x-3,y-3,d+6,d+6,null,11,2,focus)
   rect(x,y,d,d,i?paper:'#cbbbd1',9,2,slot?g:'#8c6f92')
   if(i){
    icon(i.template,x+d/2,y+d/2,d-3)
    const eq=equipped[t(i).choice]===i.id
    if(!slot&&eq){
     txt('★',x+d-8,y+8,wine,14)
     rect(x,y+d-z-2,d,z+2,wine,5)
     txt((wide?'已装':'')+names[t(i).choice],x+d/2,y+d-z/2-1,g,wide?12:z)
    }
    txt(t(i).bonus===6?'◆':'◇',x+8,y+8,ink,14)
   }else if(slot)txt('空槽',x+d/2,y+d/2,ink)
   hit(slot?'slot':'cell'+j,x,y,d,d)
  }
  for(let j=0;j<4;j++)cell(tiny?16+j*47:(wide?38:22)+j%2*(wide?84:59),tiny?47:(wide?83:51)+(j>>1)*(wide?84:59),[68,48,38][band],h[j],j)
  if(tiny)rect(214,45,1,42,g)
  else txt('武器',wide?322:45,wide?200:194,g)
  cell([282,81,257][band],[92,171,45][band],[80,46,42][band],item(e),-1)
  const x=[570,316,172][band],fy=[90,68,105][band],dy=[35,26,17][band],by=H-bh-10
  rect(tiny?12:wide?393:153,fy-dy*.72,tiny?320:wide?355:326,dy*(tiny?3:3.4),night,9,1,'#806080')
  if(q){
   txt((b.pending?'待领 ':'')+q.name+' · '+q.rarity+(q.bonus===6?'◆':'◇')+' · '+q.source,x,fy,g)
   const preview=b.pending?'领取后可装备':(same?'卸下后':'换上后')+' 轻击 '+(30+n)+'→'+(30+to)+'  重击 '+(60+n)+'→'+(60+to)
   txt('直接伤害 +'+q.bonus+'  '+preview,x,fy+dy,paper,wide?16:z)
   const live=m.mode==='win'||m.mode==='lose'
   txt((live?'本轮 +'+a+' → 下轮 +':'已选配置 +')+n+(same?' · 已装':'')+(live&&a!==n?' · 下轮生效':''),x,fy+dy*2,focus)
  }else{
   txt(!items.length?'还没捡到武器。':b.slot?'武器槽为空':'空位',x,fy,g)
   txt(!items.length?'打败普通怪，走近掉落物拾取。':p?'有未拾取物品，可在待领取中查看':'选中物品后可查看详情',x,fy+dy)
   txt('已选配置 +'+n,x,fy+dy*2,focus)
  }
  const note=b.busy?'等待确认':b.message||(h.length===4?'物品栏已满，仍可换装':p?'待领物品不占格':'方向键选择 · Tab 切区')
  if(!tiny&&(!wide||b.message||p||h.length===4))txt(note,x,fy+dy*3.5,g)
  if(tiny&&p&&b.message)txt(note,169,by+15,g)
  const left=tiny?12:wide?32:155
  if(b.pending){
   btn('Escape','返回',left,by,60)
   if(p>1){btn('ArrowLeft','‹',left+68,by,bh);btn('ArrowRight','›',left+74+bh,by,bh)}
  }else if(p)btn('pending','待领取 '+p,left,by,wide?140:94)
  else if(tiny)txt(note,left,by+15,g,z,'left')
  if(wide)txt('方向键选物   Tab 切区   Enter 确认   Esc 返回',237,268,paper,16)
  if(q&&!b.busy)btn('Enter','Enter  '+(b.pending?'领取':same?'卸下':e?'替换':'装备'),W-(wide?196:123),by,wide?168:110,true)
  c.restore()
 }
 function surface(v,m,{c,rect,icon,templates,sheet}){
  v.hits.length=0
  if(m.bag)return inventory(v,m,c,rect,icon,templates)
  const a=m.tune,s=m.preview,id=m.choice,d=v.band,tiny=d===2,wide=!d
  const W=[756,510,348][d],H=[342,268,190][d],z=[18,15,12][d],k=960/[960,540,360][d]
  const {focus,paper,ink}=tokens,gold='#ffda8c',night='#241636',line='#a987b6',dim='#dbcae4'
  c.save()
  rect(0,0,960,540,'#180e2bde')
  c.translate(480,270);c.scale(k,k);c.translate(-W/2,-H/2)
  function txt(str,x,y,color=paper,size=z,align='left'){
   c.font=font(size,650);c.textAlign=align;c.textBaseline='middle';c.fillStyle=color;c.fillText(str,x,y)
  }
  function hit(key,x,y,w,h){
   v.hits.push({panel:'tune',key,version:a.version,x:480+(x-W/2)*k,y:270+(y-H/2)*k,w:w*k,h:h*k})
  }
  const bg=c.createLinearGradient(0,0,W,H)
  bg.addColorStop(0,'#583776');bg.addColorStop(.62,'#281c45');bg.addColorStop(1,'#4d2756')
  rect(0,0,W,H,bg,17,2,gold);rect(5,5,W-10,H-10,null,13,1,'#e4bf8444')
  const cy=wide?39:31
  txt((m.seated?'P'+m.slot+' ':'✦ ')+(id?'茄汁包':'茄茄子')+'  Lv.'+s.level+(tiny?'':'   技能调音台'),wide?30:16,cy,gold,z+3)
  txt((a.draft?'草稿 ':'剩余 ')+s.remaining+' / '+(s.level-1)+' SP',W-71,cy,focus,z+2,'right')
  rect(W-53,cy-21,42,42,night,12,1.3,gold);txt('×',W-32,cy,paper,25,'center');hit('KeyP',W-53,cy-21,42,42)
  const defs=QQZRules.skills[id],sec=n=>(n/120).toFixed(1)+'秒'
  const hold=a.busy?'正在分配':a.denied?'投票后不可分配':a.draft?'草稿 · Enter 确认或 Esc 取消':''
  for(const [i,key] of ['K','L'].entries()){
   const selected=key===a.key,n=a.points[key],lvl=i+2,locked=s.level<lvl
   const name=(id?['震场重锤','守拍钟罩']:['星音回旋','流光跃奏'])[i]
   const limit=locked?'Lv.'+lvl+' 解锁':n===3?'已满阶':!s.remaining?'SP 不足':''
   const next=limit?null:QQZGrowth.skillStats(id,m.xp,{...a.points,[key]:n+1})
   const effect=f=>id?sec(i?f.LShield:f.KCooldown):i?f.LCost:f.KRange
   const what=id?i?'护盾时长':'冷却时间':i?'耗魔':'射程'
   const value=what+' '+effect(s)+(next?' → '+effect(next):'')
   const x=wide?25:tiny?11+i*167:14+i*245,y=wide?88+i*90:60,w=wide?238:tiny?159:182,h=wide?74:tiny?42:55
   rect(x,y,w,h,selected?'#694178':night,12,selected?2:1,selected?focus:line)
   hit(i?'ArrowRight':'ArrowLeft',x,y,w,h)
   const sc=wide?58:tiny?34:42
   if(sheet.ready)c.drawImage(sheet.image,(i+1)*96,id*96,96,96,x+5,y+(h-sc)/2,sc,sc)
   txt(key+'  '+name,x+sc+10,y+h/2,selected?gold:paper)
   txt(n+'/3',x+w-9,y+h/2,focus,z,'right')
   if(tiny&&!selected)continue
   const pw=wide?58:tiny?48:46,px=tiny?284:x+w+8,py=tiny?119:y+(h-pw)/2
   const able=!limit&&!hold
   rect(px,py,pw,pw,able?focus:'#392748',12,1.6,able?paper:line)
   txt(key+'＋',px+pw/2,py+pw/2,able?ink:dim,z+2,'center')
   if(able)hit('plus'+key,px,py,pw,pw)
   if(!selected)continue
   const dx=wide?368:tiny?17:28,dy=wide?105:tiny?120:144,step=wide?39:tiny?18:26
   rect(dx-9,dy-step*.64,wide?371:tiny?267:472,step*3.1,night,12,1,'#947598')
   const def=defs[key],cost=!id&&i?s.LCost:def.cost,cd=id&&!i?s.KCooldown:def.cd
   txt('Lv.'+lvl+'   '+key+' · '+name+'   '+cost+' MP   CD '+sec(cd),dx,dy,paper)
   txt(value+(limit?'   · '+limit:''),dx,dy+step,gold,z+1)
   const active=m.sp.active[key]
   txt((m.battle?'本轮 '+active+' 阶  /  ':'')+(a.draft?'草稿 ':'配置 ')+n+' 阶'+(a.temp?' · 临时，未保存':a.note?' · '+a.note:m.battle&&active!==n?' · 下轮生效':''),dx,dy+step*2,focus)
  }
  txt(hold||(tiny?'左右选技 · 上下调点 · 回车确认 · 下轮生效':'左右选技能　上下调点　回车确认　Esc 返回　下轮生效'),W/2,H-(wide?38:tiny?15:24),hold?gold:dim,z,'center')
  c.restore()
 }
 function home(v,m,{c,rect,oval,star,path,actor,sky,at},ui){
  const narrow=v.band===2,z=v.min,plum='#241334',wine='#553463',cream='#fff3d8',gold='#ffd781',ice='#91ffec'
  const {panel,focus,ready,temporary,reason,version,audio,phase}=ui
  const chapters=['开场舞台','回声后台','午夜星轨'],n=m.clears.length,next=chapters[Math.min(2,n)]
  const label=(s,x,y,k=19,color=cream,r='hud')=>text(c,v,s,x,y,k,color,'center',r)
  function fade(y,h,...colors){
   const g=c.createLinearGradient(0,y,0,y+h)
   colors.forEach((s,i)=>g.addColorStop(i/(colors.length-1),s));return g
  }
  function button(key,s,x,y,w,h,lit=false){
   const hot=focus===key,edge=hot?ice:lit?cream:'#ddab7f'
   rect(x,y+4,w,h,'#1b0e32',h*.28)
   rect(x,y,w,h,lit?fade(y,h,'#fff6c5','#ffcf73','#f39967'):fade(y,h,'#593466','#2d1a47'),h*.28,2,edge)
   if(hot)rect(x-4,y-4,w+8,h+8,null,h*.32,4,ice)
   label(s,x+w/2,y+h/2,lit?24:20,lit?plum:cream)
   v.hits.push({key,panel,x,y,w,h})
  }
  rect(0,0,960,540,plum)
  sky()
  rect(0,0,960,540,fade(0,540,'#160c3bb0','#42125061','#130f2d'))
  for(let j=0;j<4;j++){
   const x=520+j*150
   path('M'+x+' 0l19 0 85 373 -182 0Z',fade(0,370,j%2?'#ff94a577':'#86eaff6b','#fff8e800'),0)
  }
  for(let i=0;i<3;i++){
   c.beginPath();c.ellipse(745,236,246+i*28,165+i*28,-.32,0,Math.PI*2)
   c.strokeStyle=i===1?'#ffdc8cbb':'#f6bdf95c';c.lineWidth=i===1?3:1;c.stroke()
   for(let j=0;j<19;j++){
    const a=i*9+j*1.31
    star(488+Math.cos(a*7)*454,219+Math.sin(a*17)*187,(j%4+1)*(1.3+.6*Math.sin(phase/44+j)),i===1?ice:cream)
   }
  }
  oval(767,402,337,66,fade(336,134,'#745179','#39254f','#221738'),3,'#f8c797')
  for(let i=0;i<30;i++)oval(473+i*18,421+39*Math.sin(i*.09),3,3,cream)
  function podium(id,x,y,k,front){
   const r=k*52
   oval(x,y+11,r,17,plum,3,front?gold:'#c894f2')
   oval(x,y-1,r,17,front?'#ffb484':'#9863ab',3,cream)
   oval(x,y,r*.83,11,front?'#fff2b1':'#daabe3')
   c.save();c.shadowColor=front?'#ffd792':'#ccaaff';c.shadowBlur=front?26:10
   actor(id,x,y,k);c.restore()
  }
  if(!narrow)podium(1-m.choice,864,286,1.39,false)
  podium(m.choice,narrow?775:657,narrow?295:338,narrow?2.4:2.37,true)
  const x=narrow?26:36,w=narrow?566:473,cx=x+w/2
  rect(x-12,14,w+24,narrow?308:378,fade(14,360,'#1e0d3ddd','#361746ee'),28,2,'#edc48a99')
  const ty=narrow?65:85
  at(cx,ty,()=>{
   c.font=font(narrow?60:54,900);c.textAlign='center'
   const title='茄茄子：星灯奇旅'
   c.lineWidth=15;c.strokeStyle='#2b123f';c.strokeText(title,0,4)
   c.lineWidth=8;c.strokeStyle='#a44971';c.strokeText(title,0,3)
   c.fillStyle=fade(-28,54,'#fffde6','#ffefb5','#ffb359');c.fillText(title,0,0)
   path('M-154 34 Q0 52 185 25 Q0 60 -154 34',gold,0)
   star(179,26,16,cream);star(-187,-30,10,gold)
  },-.045)
  if(!ready){label('正在读取进度',cx,220,26);return}
  if(v4&&!offer){
   rect(0,422,960,118,plum)
   label('仅限本浏览器本网站保存 · 旧档须自选导入',480,451,22,ice)
   label('RC1 非官方单机测试 · 与主播及所属方无关联',480,504,21)
  }
  if(v4&&!page4){button('Enter','进入星灯镇 · 四区冒险',x,151,w,78,true);button('old','旧章回放',x,240,w,78);return}
  if(v4&&offer){
   const {a,v:ver}=offer,{items,legacyPending:q,equipped}=a.inventory,l=G.level(a.xp)
   rect(25,12,910,516,plum,24,3,gold)
   label('旧档 v'+ver+'   Lv.'+l+'   XP '+a.xp+'   已清章 '+(a.cleared.join('/')||'无'),480,49,30,gold)
   a.points.forEach(({K,L},i)=>label((i===a.choice?'◆ ':'')+['茄茄子','茄汁包'][i]+'   K '+K+'   L '+L+'   剩余 SP '+(l-1-K-L),480,97+i*43,28))
   label('装备 '+(items.length||'无')+'   穿戴 '+(equipped.filter(Boolean).length||'无')+'   待领 '+(q.length||'无'),480,187,28,ice)
   items.concat(q).forEach((u,i)=>label(gearText(u)+'   '+(u.state==='pending'?'待领':equipped.includes(u.id)?'穿戴中':'持有'),480,231+i*41,26))
   label('保留旧档，导入一次，之后进度各自独立',480,399,28,gold)
   button('Escape','取消',110,431,330,82,true);button('import','确认导入',520,431,330,82);return
  }
  const summary='Lv.'+m.level+'   EXP '+m.xp+(m.full?' 满级':' / '+m.goal)+'    已通 '+n+'/3'
  label(v4?note4||(why4?why4+' · 临时模式':page4===2?'建立新档后不能再导入旧档':data4?'独立存档 · '+data4.xp+' XP':'独立新档'):summary,cx,narrow?129:167,22,gold)
  if(!v4&&!narrow){
   rect(x+35,189,w-70,9,'#150d2d',5)
   rect(x+35,189,(w-70)*(m.full?1:(m.xp-m.base)/(m.goal-m.base)),9,ice,5)
  }
  const y=narrow?240:301
  button('Enter',v4?(why4?'临时游玩':data4?'继续旅程':page4===2?'确认建档':'开始新旅程'):(!n&&!m.xp?'开始旅程 · '+next:n===3?'已通关 · 回放 '+next:'继续旅程 · '+next)+'  ›',x,y,w,80,true)
  const names=['茄茄子','茄汁包']
  for(let j=0;j<2;j++){
   const on=j===m.choice,bx=narrow?26+458*j:on?547:769,by=narrow?324:on?366:308
   const bw=narrow?445:on?215:178
   const key='actor'+j
   button(key,(on?'◆ ':'')+names[j],bx,by,bw,narrow?80:60,on)
   if(narrow){c.save();c.beginPath();c.rect(bx+12,by+3,105,74);c.clip();actor(j,bx+62,by+100,1.04);c.restore()}
   else v.hits.push({key,panel,x:on?546:781,y:on?74:100,w:on?213:170,h:on?284:197})
  }
  if(v4){if(page4===1&&!data4&&!why4){button('Escape','返回',x,y-79,w*.32,65);button('read','从旧档导入',x+w*.34,y-79,w*.66,65)}else if(page4<3)button('Escape','返回',x,y-79,w,65);return}
  const a=narrow?155:213
  button('hunt','从星灯镇出发',x,a,w*.51,76,true)
  label('试验进度',x+w*.75,a+20,20,gold)
  label('仅本次有效',x+w*.75,a+55,20,ice)
  if(temporary)button('why','临时说明',narrow?633:584,12,208,60)
  const nav=[['KeyT','T 星灯镇'],['KeyP','P 角色技能'],['KeyB','B 背包'],['audio','设置']]
  if(n)nav.push(['replay','回放'])
  const width=904/nav.length
  nav.forEach(([k,s],i)=>button(k,s,28+i*width,narrow?413:433,width-9,narrow?80:58))
  rect(0,500,960,40,plum)
  label(ui.release+' '+version+' · 非官方 · 与主播及所属方无官方关联',480,520,17)
  if(panel==='menu'){if(ui.volumeHint){rect(554,16,396,52,plum,19,2,gold);label(audio,752,42,20)}return}
  v.hits.length=0
  rect(0,0,960,540,'#130b29dd')
  rect(86,40,788,458,fade(40,460,wine,plum),30,3,gold)
  label(({audio:'声音设置',why:'进度说明',replay:'章节回放'})[panel],480,99,34,gold,'title')
  if(panel==='why'){
   label('本次进度仅在当前窗口保留',480,179,24)
   label(reason,480,243,22,ice)
   label('刷新或关闭页面可能丢失未保存进度',480,310,20)
  }
  if(panel==='audio'){
   label(audio,480,186,30,ice)
   ;[['ArrowDown','− 10%'],['KeyM','M 静音 / 恢复'],['ArrowUp','+ 10%']].forEach(([k,s],j)=>button(k,s,121+241*j,250,232,80))
  }
  if(panel==='replay')for(let j=0;j<n;j++)button(['Digit1','Digit2','Enter'][j],chapters[j],118+j*243,218,228,80)
  button('Escape','返回游戏',295,371,370,80)
 }
 function mapPage(v,{c,star,rect},cursor){
 const {geo:g,pit}=H01,here=area(),names=['星灯镇','星灯草甸','回声矿廊','指挥官舞台'],ids=['admin','meadow','mine','stage']
 const amber='#ffdb91',ice='#8fffe2',ink='#291638',word=(s,x,y,f='#fff0dd')=>text(c,v,s,x,y,25,f,'center','hud')
 rect(0,0,960,540,'#180b2aab')
 rect(25,16,910,508,'#261639fa',30,3,amber)
 word('茄茄子：星灯奇旅   /   '+names[here]+' · 位置 '+Math.round(here?p.x:townActors[0].x),480,57,amber)
 function box(i,s,x,y,w,h){
  const hot=cursor===i
  rect(x,y,w,h,hot?amber:'#503064',18,3,hot?ice:'#bb829c')
  word(s,x+w/2,y+h/2,hot?ink:'#fff0dd')
  v.hits.push({panel:'atlas',key:'m'+i,x,y,w,h})
 }
 names.forEach((s,i)=>{
  const x=46+i*220
  box(i,s,x,111,207,88)
  if(i===here)star(x+104,108,17,ice)
 })
 const j=cursor===4?here:cursor,d=g.at(ids[j]),x=townActors[0].x
 word((here?'镇内':g.near(x,ids[j])?'就在这里':x<d?'向右 →':'← 向左')+'  '+['管理员','西口','东站矿轨门','东站舞台门'][j]+' '+d+'  ·  '+['安全区','建议 Lv1','建议 Lv2','建议 Lv4'][j],480,242,ice)
 word(['在门口按两次回车前往目的地','回镇：地面西口 '+g.at('meadow'),'回镇：地面两端 '+pit.at('left')+' / '+pit.at('right'),'撤退：Esc 选返回星灯镇 · 结算按回车'][j],480,296)
 word(patrol()+'  ·  '+(trial.lit?'已完成':trial.count<0||trial.count===4?'前往镇内管理员':'前往星灯草甸清怪'),480,356,amber)
 box(4,'返回菜单',315,410,330,90)
}
function pause(v,{c,rect,star},{sheet,keys,cursor,audio,room,temporary,scene,chapter}){
  if(sheet==='atlas')return mapPage(v,{c,rect,star},cursor);const narrow=v.band===2,z=Math.max(v.min,18),h=Math.max(v.button,52)
  const live=!v4&&room&&scene==='play',w=narrow?440:368
  const x=live?room.left?18:942-w:480-w/2,mid=x+w/2
  const gold='#ffdc91',mint='#97ffea',cream='#fff3dc',dark='#231632'
  const menu=sheet==='pause',options=sheet==='options',ask=sheet==='confirm'
  const exit=room?.exit||'返回选角'
  const heading=menu&&v4?'茄茄子：星灯奇旅':menu?room?.title||(scene==='play'?'已暂停':'操作菜单'):options?'声音设置':ask?exit+'？':'请稍候'
  const line=menu&&v4&&temporary?why4+' · 临时':menu?room?.tip||(v4?(scene==='town'?'星灯镇':world.mine?'回声矿廊':'星灯草甸'):null)||(scene==='play'?chapter===0?'H01 轨旁猎场':['开场舞台','回声后台','午夜星轨演播厅'][chapter-1]:scene==='town'?'星灯镇 · 安全区':'战斗结果已保留'):
   options?audio.split('　')[0]:ask?room?.risk||(v4?'位置和地面物品不保留':'本局位置不会保留'):'等待回应'
  const words={atlas:'四区路线',resume:room?.resume||'继续游戏',options:'声音设置',quit:exit,cancel:'取消',yes:'确认'+exit,less:'− 10%',more:'+ 10%',mute:audio.includes('已静音')?'恢复':'静音',back:'返回'}
  const n=menu?keys.length:ask||options?2:0,gap=12,bar=h+gap,H=134+n*bar+(ask&&!room?38:0)
  const y=live?Math.max(124,485-H):(temporary&&!v4?227:263)-H/2
  const label=(s,X,Y,k,color)=>text(c,v,s,X,Y,k,color,'center','hud')
  function fade(top,span,a,b){const g=c.createLinearGradient(0,top,0,top+span);g.addColorStop(0,a);g.addColorStop(1,b);return g}
  if(!live)rect(0,0,960,540,'#170d2d88')
  rect(x,y+5,w,H,'#140b21be',28)
  rect(x,y,w,H,fade(y,H,'#543261fc','#20142ffa'),28,3,gold)
  rect(x+7,y+7,w-14,H-14,null,22,1,'#c989a2')
  if(!v4||!menu)for(let d of [-1,1])star(mid+d*(w/2-40),y+39,11,gold)
  label(heading,mid,y+40,Math.max(28,z+3),gold)
  label(line,mid,y+85,z,live||ask?'#ffbba3':cream)
  if(ask&&!room)label('未保存的进度会丢失',mid,y+123,z,cream)
  const span=w-52
  keys.forEach((key,i)=>{
   const small=options&&i<3,bw=small?(span-20)/3:span,bx=x+26+(small?i*(bw+10):0)
   const by=y+116+(ask&&!room?38:0)+(options?(small?0:1):i)*bar,hot=i===cursor
   rect(bx,by+4,bw,h,dark,16)
   rect(bx,by,bw,h,hot?fade(by,h,'#fff4be','#ffae65'):fade(by,h,'#643e72','#361f49'),16,2,hot?cream:'#dc9a93')
   if(hot)rect(bx-4,by-4,bw+8,h+8,null,19,3,mint)
   label(words[key],bx+bw/2,by+h/2,21,hot?dark:cream)
   v.hits.push({panel:sheet,key,x:bx,y:by,w:bw,h})
  })
  if(temporary&&!v4){rect(237,441,486,48,dark,12);label('本次进度仅在当前窗口保留',480,465,z,gold)}
 }
 return {pause,read,viewport,text,width,font,tokens,surface,home}
})()

;
'use strict'
function area(){return mode==='town'?0:world.battle?3:world.mine?2:1}
const QQZClient=(()=>{
 const held=new Set(), movement=['KeyA','KeyD','ArrowLeft','ArrowRight']
 let route, viewport, last, acc=0, started=false
 function release(){
  held.clear();touch=null;if(trial)trial.arm=trial.intent=null
  if(route)route.release()
  else {jump=dropThrough=false;edges=[];townTarget=null;QQZRules.release(p)}
 }
 let touch=null,serial=0
 function config(){
  const f=route?.config(),s=route?.state
  return {points:{...(f?f.pending:soloSession.progress.points[choice])},revision:f?f.revision:world.growth.soloRevision,xp:s?.xp??soloSession.progress.xp,
   denied:!!(s&&(s.seats[route.slot-1].vote||s.town.seats[route.slot-1].vote)),busy:!!route?.allocating,temp:!route&&volatile}
 }
 function syncTune(force=false){
  if(!tune)return
  const next=config()
  if(force||['revision','xp','denied','busy'].some(k=>tune[k]!==next[k])){
   touch=null
   Object.assign(tune,next,{draft:false,version:++serial})
  }
 }
 function tuneKey(k){
  touch=null
  if(k==='Escape'||k==='KeyP'){tune=null;return}
  syncTune()
  if(k==='ArrowLeft'||k==='ArrowRight'){tune.key=k==='ArrowLeft'?'K':'L';return}
  if(tune.denied||tune.busy)return
  const add=k==='plusK'||k==='plusL',key=add?k[4]:tune.key
  if(add&&tune.draft)return
  if(add||k==='ArrowUp'||k==='ArrowDown'){
   const value={...tune.points,[key]:tune.points[key]+(k==='ArrowDown'?-1:1)}
   try{G.skillStats(choice,tune.xp,value)}catch{return}
   if(!add){
    tune.points=value
    const saved=config().points
    tune.draft=value.K!==saved.K||value.L!==saved.L
    return
   }
   tune.key=key
  }else if(k!=='Enter')return
  else if(!tune.draft){tune=null;return}
  const points=add?{...tune.points,[key]:tune.points[key]+1}:tune.points
  tune.note=''
  if(route)route.allocate({points,revision:tune.revision})
  else{
   const g=world.growth
   G.setPhase(g,'menu')
   if(G.allocateSolo(g,choice,points,tune.revision)){progress();tune.note='下轮生效'}
   else tune.note='配置已变，请重试'
  }
  if(!add)tune=null
  else syncTune(true)
 }
 function soloGear(req){if(world.equipment){const result=E.action(world.equipment,1,{...req,seat:1,round:world.equipment.round});bag.message=result.ok?"已确认 · 下一轮生效":"操作未生效";if(result.ok){bag.slot=bag.pending=false;bag.message=req.op==='claim'?'已领取':'下轮生效';progress()}}}
function soloDown(k){
 if(v4&&mode==='menu'){if(k==='old'){location.hash='old';location.reload()}else if(page4&&movement.includes(k))choice=1-choice;else select4(k);return}
  if(k==='hunt'&&mode==='menu'){embark();return}
 if(world.battle&&k==='KeyR')return; if(passage(k)){keys.add(k);return}
 if(k==='KeyT'&&mode!=='play'||k==='Enter'&&mode==='town'){soloTownPress(k);keys.add(k);return}
 if((k==='Digit1'||k==='Digit2'&&cleared>=2)&&mode==='menu'&&chapterGame()&&cleared){
  reset('play',k==='Digit1'?1:2);sound.play('select');return
 }
 if(mode==='town'){if(k==='Escape')reset('menu');keys.add(k);return}
 if(mode==='menu'){
  if(['ArrowLeft','ArrowRight','KeyA','KeyD'].includes(k)){choice=1-choice;preview=0;if(chapterGame())progress();sound.play('select')}
  if(k==='Enter'){reset('play',chapterGame()?Math.min(3,cleared+1):1);sound.play('select')}
 }else if(k==='Escape'){reset('menu');preview=0}
 else if(k==='KeyR'&&(mode!=='play'||currentChapter===3))reset('play',currentChapter,!!world.growth||currentChapter===3)
 else if(mode==='win'&&chapterGame()&&currentChapter<3&&k==='Enter')reset('play',currentChapter+1)
 else if(mode==='play'){
  if(k==='Space'&&p.ground){
    if(QQZRules.field(world)&&(keys.has('KeyS')||keys.has('ArrowDown'))){dropThrough=true;jump=false}
    else if(!dropThrough)jump=true
   }
  if(k==='KeyJ')edges.push(1)
  if(k==='KeyK'||k==='KeyL')edges.push(k[3])
 }
 keys.add(k)
}
 let layer='',focus='',volumeUntil=0
 let sheet='',cursor=0,stamp='',pointerUntil=0
 const rows={atlas:['m0','m1','m2','m3','m4'],pause:['resume','options','quit',...(['#old','#H01'].includes(location.hash)?[]:['atlas'])],options:['less','mute','more','back'],confirm:['cancel','yes'],leaving:[]}
 function boundary(){
  const s=route?.state
  return route?[route.slot,s?.round,s?.town?.sceneSeq,s?.town?.epoch,s?.world?.mode,mode].join('/'):mode
 }
 function show(next='',at=0){
  sheet=next;cursor=at;focus='';acc=0;last=performance.now()
  if(viewport)viewport.hits.length=0
 }
 function current(){
  if(!sheet)return false
  if(stamp===boundary()&&!route?.protected())return true
  show();return false
 }
 function openPause(){
  stamp=boundary()
  if(!route&&soloTown?.seats[0].arm){soloTownCommand('cancel');townNotice=''}
  release()
  if(!route)sound.clear()
  show('pause')
 }
 function control(k,reverse){
  if(!current()||sheet==='leaving')return
  const list=rows[sheet]
  if(k==='Tab'||movement.includes(k)||k==='ArrowDown'||k==='ArrowUp'){
   const prev=k==='Tab'?reverse:['KeyA','ArrowLeft','ArrowUp'].includes(k)
   cursor=(cursor+list.length+(prev?-1:1))%list.length;return
  }
  if(k==='Enter')k=list[cursor]
  if(k==='Escape')k=sheet==='pause'?'resume':'back'
  if(k==='KeyM')k='mute'
  if(sheet==='atlas'){
   if(k==='back'||k==='m4')show('pause',3)
   else if(list.includes(k))cursor=list.indexOf(k)
   return
  }
  if(k==='atlas')show('atlas',area())
  else if(k==='resume')show()
  else if(k==='options')show('options')
  else if(k==='quit')show('confirm')
  else if(k==='cancel'||k==='back')show('pause',sheet==='confirm'?2:1)
  else if(k==='yes'&&sheet==='confirm'){
   if(route){show('leaving');route.leave()}
   else if(world.battle){show();returnStage()}else{show();endTrial();reset('menu');preview=0}
  }else if(['less','mute','more'].includes(k)){
   if(sheet==='options')cursor=list.indexOf(k)
   sound.adjust(k==='less'?-10:k==='more'?10:0,!route)
  }
 }
 function blur(){
  touch=null
  if(sheet==='confirm')show('pause')
  release()
 }
 function panel(){return sheet||(bag?'bag':tune?'tune':layer||mode)}
 function navigate(k,reverse=false){
  const id=panel()
  if(k==='Tab'){
   const list=[...new Set(viewport?.hits.filter(x=>x.panel===id).map(x=>x.key))]
   if(list.length)focus=list[!focus&&reverse?list.length-1:(list.indexOf(focus)+(reverse?-1:1)+list.length)%list.length]
   return
  }
  if(k==='Enter'&&focus)k=focus
  focus=''
  if(k==='Escape'){if(layer){layer='';return}return k}
  if(layer){
   if(layer==='replay'&&['Digit1','Digit2','Enter'].includes(k)&&cleared>=({Digit1:1,Digit2:2,Enter:3})[k]){layer='';return k}
   if(layer==='audio'&&['ArrowUp','ArrowDown','KeyM'].includes(k))return k
   return
  }
  if(bag||tune)return k
  if(k==='ArrowUp'||k==='ArrowDown'||k==='KeyM')volumeUntil=performance.now()+1050
  if(k==='audio'||k==='why'&&volatile||k==='replay'&&cleared){layer=k;return}
  if(k==='actor0'||k==='actor1')return Number(k[5])===choice?null:'ArrowRight'
  return k
 }
 function home(){
  const temporary=soloReady&&(volatile||!writer||soloSession.mode!=='persistent')
  const reason=leaseReason||'暂时无法安全保存，原因未确认'
  const sky=()=>{const img=nightSheets.sky;if(img.ready)c.drawImage(img.image,355,54,960,540,0,0,960,540)}
  const actor=(id,x,y,k)=>hero(x,y,k,{choice:id,dir:id===choice?1:-1,ground:true,v:0},id)
  QQZView.home(viewport,frameView,{c,rect,oval,star,path,at,sky,actor},{panel:layer||'menu',focus,ready:soloReady,temporary,reason,release:document.documentElement.dataset.release.includes('公开')?'公开单机测试':'单机测试',version:document.documentElement.dataset.version,volumeHint:performance.now()<volumeUntil,audio:sound.status(),phase:preview})
 }
 function intent(k,digit,trusted,reverse=false){
  if(document.hidden||held.has(k)||(!route&&!soloReady)||route?.blocked(k))return
  if(trusted)sound.unlock()
  if(sheet){control(k,reverse);return}
  if(k==='guide'&&mode==='town'&&!bag&&!tune){openPause();show('atlas');return}
  if(k==='Escape'&&!tune&&!bag&&(route?route.slot:mode!=='menu')){openPause();return}
  if(!route&&!bag&&!tune&&mode==='menu'){
   k=navigate(k,reverse);if(!k)return
  }
  if(v4&&mode==='menu'){soloDown(k);return}
  if(!route||route.panels()){
   if(bag){
    const req=gearIntent(k)
    if(req)route?route.gear(req):soloGear(req)
    return
   }
   if(tune){tuneKey(k);return}
   if(world.battle&&mode!=='play'){
    if(k==='KeyR')startStage()
    else if(k==='Enter'||k==='KeyT')returnStage()
    return
   }
   if(k==='KeyB'){release();openBag();return}
   if(k==='KeyP'&&mode!=='play'){
    release()
    tune={key:'K'};syncTune(true)
    return
   }
  }
  if(k==='KeyZ'&&hunting()){held.add(k);askLoot();return}
  if(k==='KeyM'){sound.adjust(0);return}
  if(mode==='menu'&&(k==='ArrowUp'||k==='ArrowDown')){sound.adjust(k==='ArrowUp'?10:-10);return}
  if(k==='KeyS'&&!(mode==='play'&&QQZRules.field(world)))return
  if(route){held.add(k);route.down(k,digit)}
  else soloDown(k)
 }
 function up(k){
  if(!held.delete(k))return
  if(route)route.up(k)
  else{
   if(trial&&k==='Enter')trial.up=true
   if(townTarget&&['Enter','KeyT'].includes(k))soloTownCommand('release',townTarget)
   if(k==='KeyJ'&&mode==='play')edges.push(0)
  }
 }
 function key(e){
  if(e.type==='keydown'&&(e.isComposing||e.keyCode===229||e.altKey||e.metaKey||e.ctrlKey))return
  const k=e.code==='NumpadEnter'?'Enter':e.code
  if(k==='Tab'&&!bag&&!sheet&&(route||mode!=='menu'))return
  if(!(k==='KeyZ'&&hunting())&&!['Tab',...movement,'KeyJ','KeyK','KeyL','KeyB','KeyP','KeyT','KeyM','KeyR','KeyS','ArrowDown','ArrowUp','Enter','Escape','Space','Digit1','Digit2'].includes(k)&&!route?.accepts(k,e.key))return
  e.preventDefault()
  if(e.type==='keyup')up(k)
  else if(!e.repeat){if(!touch?.drop)touch=null;if(k==='KeyP'&&trial)trial.intent=touch=null;const target=k==='Enter'&&focus?focus:k;intent(k,e.key,e.isTrusted,e.shiftKey);if(target!==k)up(target.startsWith('actor')?'ArrowRight':target)}
 }
 function target(e){
  const r=c.canvas.getBoundingClientRect(),x=(e.clientX-r.left)*960/r.width,y=(e.clientY-r.top)*540/r.height
  if(r.width!==viewport.width)return
  return viewport.hits.find(h=>x>=h.x&&x<h.x+h.w&&y>=h.y&&y<h.y+h.h&&h.panel===panel())
 }
 function track(e){
  if(!touch||touch.id!==e.pointerId)return
  const {key,version,bounds,drop}=touch
  if(drop){if(!hunting()||drop!==trial.seq||bounds!==box()||target(e)?.key!==key||['pointerleave','pointercancel'].includes(e.type))touch=null;else if(e.type==='pointerup'){touch=null;askLoot(key)}return}
  if(e.type==='pointercancel'||e.type==='pointerleave'||version!==tune?.version||bounds!==box()||target(e)?.key!==key){touch=null;return}
  if(e.type!=='pointerup')return
  const secure=touch.secure;touch=null
  if(secure){pointerUntil=performance.now()+245;focus='';intent(key,'',e.isTrusted);return}
  syncTune()
  if(version!==tune?.version)return
  if(key.startsWith('plus'))pointerUntil=performance.now()+320
  intent(key,'',e.isTrusted)
 }
 function box(){const r=c.canvas.getBoundingClientRect();return [r.left,r.top,r.width,r.height,devicePixelRatio].join('/')}
 function pointer(e){
  touch=null
  if(!e.isPrimary||e.button!==0||!frameView||frameView.mode!==mode)return
  const hit=target(e)
  if(!hit||held.has(hit.key))return
  if(hit.drop&&hunting()){touch={key:hit.key,drop:hit.drop,id:e.pointerId,bounds:box()};e.preventDefault();return}
  if(tune){
   if(hit.version!==tune.version||hit.key.startsWith('plus')&&performance.now()<pointerUntil)return
   touch={id:e.pointerId,key:hit.key,version:tune.version,bounds:box()}
   e.preventDefault();return
  }
  if(performance.now()<pointerUntil)return
  if(v4&&(bag?.list||offer||hit.key==='read')){touch={secure:true,key:hit.key,id:e.pointerId,bounds:box()};e.preventDefault();return}
  if(sheet||bag&&hit.key==='Enter')pointerUntil=performance.now()+245
  focus='';intent(hit.key,'',e.isTrusted);up(hit.key.startsWith('actor')?'ArrowRight':hit.key)
 }
 function frame(now){
  acc+=Math.max(0,Math.min(.1,(now-last)/1000));last=now
  current()
  if(route){if(mode==='menu')preview+=acc*HZ;acc=0}
  else if(sheet)acc=0
  else while(acc>=1/HZ){step();acc-=1/HZ}
  if(mode!=='menu'){layer=focus=''}
  syncTune()
  viewport=QQZView.viewport(c.canvas)
  frameView=QQZView.read({world,mode,choice,team:route?.state,slot:route?.slot||1,progress:soloSession?.progress,town:soloTown,tune,bag,manual:fieldBag()?gearOwner():null})
  if(route)route.render(now)
  else draw()
  if(current()){viewport.hits.length=0;QQZView.pause(viewport,{c,rect,star},{sheet,keys:rows[sheet],cursor,audio:sound.status(),room:world.battle?{exit:'返回星灯镇',tip:'B01 指挥官舞台',risk:mode==='play'?'撤退无奖励':'返回星灯镇'}:route?.menu(),chapter:frameView.chapter,temporary:!route&&volatile,scene:mode})}
  requestAnimationFrame(frame)
 }
 function start(adapter){
  if(started)throw Error('duplicate client')
  started=true;route=adapter;last=performance.now()
  addEventListener('keydown',key);addEventListener('keyup',key)
  addEventListener('blur',blur);addEventListener('pagehide',blur)
  document.addEventListener('visibilitychange',()=>{if(document.hidden)blur()})
  c.canvas.addEventListener('pointerdown',pointer)
  for(const k of ['pointermove','pointerleave','pointerup','pointercancel'])c.canvas.addEventListener(k,track)
  addEventListener('resize',()=>{touch=null})
  requestAnimationFrame(frame)
 }
 return {start,held,movement,home,get modal(){return !!sheet},get focus(){return focus},get viewport(){return viewport}}
})()
let frameView

;
/* QQZ Common SFX Clean candidate. Original procedural synthesis; no external media. */
(function(root,factory){const api=factory();root.QQZCommonSfx=api})(typeof globalThis==='object'?globalThis:this,function(){
'use strict';
const T=2*Math.PI, R=24000;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
/* Each recipe: [length seconds, peak, priority, partials, noise, reflections].
   Partials [start sec, start Hz, end Hz, peak, decay sec, duration sec, initial phase].
   Every layer is baked into ONE mono buffer; no additional live voices per effect. */
const recipe={
 select:[.075,.23,0,[[0,940,790,.55,.027,.071,.3],[.011,1460,1290,.20,.015,.048,.8]],null,0],
 swish0:[.115,.31,0,[[0,490,1050,.38,.052,.11,.4],[.012,1240,710,.25,.041,.09,.9],[.015,2240,1480,.08,.023,.065,.1]],[.24,.060,.108,1300,3200],.015],
 swish1:[.135,.33,0,[[0,230,110,.49,.073,.13,.7],[.009,550,305,.31,.053,.12,.2],[.026,1060,740,.19,.038,.091,.9]],[.17,.05,.12,500,2400],.04],
 hit0:[.148,.38,2,[[0,205,135,.42,.063,.145,.2],[0,475,380,.49,.055,.128,.9],[.003,980,785,.30,.038,.101,1.4],[.001,2150,1780,.205,.015,.043,.7]],[.115,.012,.032,950,3600],.058],
 hit1:[.175,.39,2,[[0,153,95,.61,.065,.169,.4],[.002,385,235,.44,.052,.15,1.3],[.003,850,775,.31,.056,.149,.2],[.002,1420,1370,.22,.032,.092,1]],[.09,.014,.038,650,3300],.075],
 slam0:[.212,.44,4,[[0,178,100,.66,.082,.207,.9],[0,382,265,.46,.072,.185,.1],[.004,868,655,.28,.062,.17,1.4],[.002,1630,1230,.21,.037,.115,.7],[.002,2740,2180,.052,.012,.035,.5]],[.125,.02,.05,450,3300],.085],
 slam1:[.258,.48,4,[[0,125,58,.61,.112,.25,.8],[.003,291,210,.59,.096,.235,.1],[.006,565,480,.34,.081,.215,1.5],[.005,980,830,.26,.051,.15,.5],[.003,2080,1720,.19,.026,.079,.9]],[.10,.023,.065,390,3400],.10],
 ready:[.19,.30,1,[[0,530,540,.40,.057,.13,.2],[.055,782,790,.38,.05,.13,.8],[.055,1430,1430,.22,.049,.13,1.4]],null,.055],
 hurt0:[.182,.35,4,[[0,338,190,.56,.075,.176,.1],[.003,610,342,.34,.062,.157,.9],[.001,1220,780,.19,.033,.092,.3]],[.10,.019,.045,590,2600],.04],
 hurt1:[.205,.36,4,[[0,265,128,.57,.079,.198,.2],[.004,510,270,.34,.067,.169,1.2],[.003,1090,690,.13,.031,.10,.8]],[.095,.024,.055,470,2700],.05],
 paper:[.14,.23,1,[[0,740,610,.45,.040,.108,.3],[.023,1140,970,.23,.031,.105,1.2],[.04,1780,1460,.09,.021,.076,.9]],[.10,.015,.044,950,3000],.02],
 stage:[.46,.38,3,[[0,293.665,293.665,.31,.095,.22,.1],[0,587.33,587.33,.13,.079,.18,.4],[.105,440,440,.37,.10,.235,.2],[.105,880,880,.13,.077,.18,.5],[.215,523.251,523.251,.4,.115,.24,.3],[.215,784,784,.16,.098,.23,.55]],null,.07],
 lose:[.40,.28,3,[[0,392,330,.40,.10,.21,.1],[.135,261.63,244,.36,.095,.26,.5],[.22,196,185,.27,.071,.17,.9]],null,.05],
 land0:[.075,.16,0,[[0,158,92,.63,.025,.071,.3],[.002,346,232,.24,.019,.063,.9]],null,.025],
 land1:[.095,.18,0,[[0,123,70,.64,.035,.090,.35],[.002,277,196,.25,.024,.074,1]],null,.035],
 cast0K:[.205,.29,3,[[0,440,830,.32,.052,.12,.2],[.058,1250,1820,.20,.06,.13,.8],[.10,780,590,.40,.052,.10,.45],[.10,1570,1370,.15,.035,.085,.3]],[.14,.042,.10,900,2900],.045],
 cast0L:[.177,.31,3,[[0,380,775,.36,.056,.13,.7],[.036,910,1700,.20,.039,.11,.1],[.067,560,290,.42,.052,.108,.2],[.067,1610,1060,.13,.027,.082,1]],[.13,.036,.09,730,3200],.045],
 cast1K:[.242,.33,3,[[0,224,382,.38,.078,.14,.4],[.07,526,730,.24,.054,.12,.2],[.15,145,92,.53,.05,.09,.1],[.15,755,705,.31,.046,.09,1.3],[.15,1700,1550,.13,.023,.075,.8]],[.07,.04,.105,520,2800],.075],
 cast1L:[.209,.30,3,[[0,335,505,.38,.073,.15,.2],[.04,700,890,.24,.058,.14,.8],[.1,1160,1160,.31,.054,.10,.3],[.1,1940,1940,.11,.032,.10,.5]],null,.087],
 block:[.152,.31,3,[[0,307,255,.44,.044,.145,.2],[.003,688,650,.43,.05,.139,.8],[.003,1201,1140,.25,.042,.13,1.2],[.001,2350,2220,.10,.017,.058,.4]],[.07,.011,.032,850,3300],.085],
 interrupt:[.162,.29,3,[[0,392,290,.46,.045,.155,.2],[.014,885,1060,.29,.042,.13,.7],[.022,1760,1580,.12,.025,.096,1.3]],[.08,.013,.037,790,3250],.055],
 duet:[.24,.31,3,[[0,330,330,.35,.073,.18,.2],[.027,495,495,.36,.076,.21,.7],[.076,660,660,.22,.069,.16,.5],[.076,1320,1320,.10,.043,.125,1]],null,.063],
 pickup:[.12,.19,0,[[0,660,725,.43,.038,.11,.2],[.035,980,980,.24,.04,.08,.6]],null,.035]
};
const specs=Object.freeze(Object.fromEntries(Object.entries(recipe).map(([id,v])=>[id,Object.freeze({duration:v[0],peak:v[1],priority:v[2]})])));
function playable(name){return Object.hasOwn(recipe,name)}
function resolve(name,choice=0){
 if(playable(name))return name;
 if(['swish','hit','slam','hurt','land'].includes(name))return name+(choice===1?1:0);
 return null;
}
function eventKey(e,world){
 if(!e||!world||!Array.isArray(world.players)||typeof e.type!=='string')return null;
 const p=world.players.find(a=>a.slot===e.slot);
 if(e.type==='stage')return world.mode==='win'&&p?'stage':null;
 if(e.type==='cast'){
  if(!p||![0,1].includes(p.choice)||!['K','L'].includes(e.key)||!Number.isSafeInteger(e.castId)||e.castId<=0)return null;
  return 'cast'+p.choice+e.key;
 }
 if(['hit','slam','swish','hurt','land'].includes(e.type)){
  if(!p||![0,1].includes(p.choice))return null;
  if(e.type==='hit'&&e.heavy===true)return 'slam'+p.choice;
  return resolve(e.type,p.choice);
 }
 if(['ready','paper','block','interrupt','duet','pickup'].includes(e.type))return p?e.type:null;
 // XP/drop/respawn do not generate repeated incidental audio.
 return null;
}
function render(name,rate=R){
 if(!playable(name))throw RangeError('unknown sfx '+name);
 if(!Number.isFinite(rate)||rate<8000||rate>192000)throw RangeError('invalid sample rate');
 const [seconds,target,priority,parts,noise,room]=recipe[name],n=Math.round(rate*seconds),dry=new Float32Array(n),out=new Float32Array(n);
 // Oscillators are analytic chirps (continuous phase); all amplitudes have click-free attack/release.
 const endSlope=Math.max(1,Math.round(rate*.0075));
 for(const [offset,f1,f2,amp,dec,dur,phase] of parts){
  const start=Math.round(rate*offset),len=Math.max(2,Math.round(rate*dur)),p0=T*phase;
  const attack=Math.min(Math.round(rate*.0035),Math.max(1,Math.floor(len/4)));
  const rel=Math.min(Math.round(rate*.018),Math.max(1,Math.floor(len/3)));
  const a=f1,b=f2-f1;
  for(let j=0;j<len&&start+j<n;j++){
   const t=j/rate,u=j/len;
   // quadratic chirp frequency ramp; all component frequencies <3.7kHz
   const ph=p0+T*(a*t+b*t*u*.5);
   const env=Math.min(1,j/attack,(len-1-j)/rel)*Math.exp(-t/dec);
   dry[start+j]+=amp*Math.sin(ph)*env;
  }
 }
 if(noise){
  const [gain,dec,dur,lo,hi]=noise,limit=Math.min(n,Math.round(dur*rate));
  // A short, band-limited material attack; never emit raw white noise.
  // 2nd-order low-pass cascaded + high-pass difference. No persistent sand bed.
  let state=0x9832af,lp1=0,lp2=0,hp=0;
  const hiA=1-Math.exp(-T*Math.min(hi,rate*.32)/rate),loA=1-Math.exp(-T*lo/rate);
  for(let i=0;i<limit;i++){
   state=(Math.imul(1664525,state)+1013904223)>>>0;const r=state/2147483648-1;
   lp1+=hiA*(r-lp1);lp2+=hiA*(lp1-lp2);hp+=loA*(lp2-hp);
   let t=i/rate,env=Math.min(1,t/.002,(limit-1-i)/(rate*.010))*Math.exp(-t/dec);
   dry[i]+=gain*(lp2-hp)*env;
  }
 }
 let refl=0,mx=0;
 const d1=Math.round(rate*.026),d2=Math.round(rate*.052);
 for(let i=0;i<n;i++){
  const echo=room*((i>=d1?dry[i-d1]:0)+(i>=d2?.46*dry[i-d2]:0));
  refl+=(echo-refl)*.5;
  out[i]=(dry[i]+refl)*Math.min(1,i/(rate*.0025),(n-1-i)/endSlope);
  mx=Math.max(mx,Math.abs(out[i]));
 }
 if(mx<1e-8)throw Error('silent recipe '+name);
 // Offline crest control: smooth local-envelope dynamic gain, not sample clipping.
 // It lifts the mid/body without making a single sharp spike dominate normalization.
 const block=Math.max(2,Math.round(rate*.006)),levels=[];
 for(let o=0;o<n;o+=block){let p=0;for(let j=o;j<Math.min(n,o+block);j++)p=Math.max(p,Math.abs(out[j]));levels.push(p)}
 let maxAfter=0,envGain=1;
 for(let i=0;i<n;i++){const k=Math.floor(i/block),a=levels[k]||0,b=levels[Math.min(k+1,levels.length-1)]||0,u=(i%block)/block,
  local=Math.max(a*(1-u)+b*u,levels[Math.max(0,k-1)]*.75,levels[Math.min(levels.length-1,k+1)]*.5),
  wanted=Math.min(2.45,(mx/Math.max(local,mx*.15))**.58);
  envGain+=(wanted-envGain)*Math.min(1,1/(rate*.004));out[i]*=envGain;maxAfter=Math.max(maxAfter,Math.abs(out[i]));}
 for(let i=0;i<n;i++)out[i]*=target/maxAfter;
 return out;
}
// Drop-in replacement curve for the shared audio bus: linear at normal SFX gains,
// continuously differentiable soft knee above .50. Same 40% master unchanged.
function cleanTransfer(x){const sign=Math.sign(x),a=Math.min(1,Math.abs(x));return sign*(a<=.50?a*1.15:.575+.25*(1-Math.exp(-1.15*(a-.50)/.25)))}
// Optional shared pre-WaveShaper trim, only while C03 Boss is active and voices overlap.
// Integrator applies this to one shared preMix gain, not to individual clips or master volume.
function sharedHeadroom(count,bossActive){return !bossActive?1:count>=7?.60:count>=5?.68:count>=4?.84:1}
function cleanCurve(size=1025){if(!Number.isInteger(size)||size<257||size%2===0)throw RangeError('odd curve size');return Float32Array.from({length:size},(_,i)=>cleanTransfer(2*i/(size-1)-1))}
function create({ctx,bus,active,cut,release,budget=.60}){
 if(!ctx||!bus||!(active instanceof Map)||typeof cut!=='function'||typeof release!=='function')throw TypeError('shared adapter required');
 const group=ctx.createGain();group.gain.value=1;group.connect(bus);
 const owned=new Map(),cache=new Map();let enabled=true,disposed=false,limit=clamp(budget,.25,.72),groupTarget=1;
 function prune(){for(const s of owned.keys())if(!active.has(s))owned.delete(s)}
 function balance(immediate=false){
  prune();const sum=[...owned.values()].reduce((s,r)=>s+r.peak,0),target=sum?Math.min(1,limit/sum):1;
  const p=group.gain,now=ctx.currentTime||0;
  if(Math.abs(groupTarget-target)<1e-5&&!immediate)return;
  const ramp=target<groupTarget?.002:.040;groupTarget=target;
  try{
   if(typeof p.cancelAndHoldAtTime==='function')p.cancelAndHoldAtTime(now);
   else{p.cancelScheduledValues?.(now);p.setValueAtTime?.(p.value,now)}
   if(immediate||typeof p.linearRampToValueAtTime!=='function'){p.setValueAtTime?.(target,now);p.value=target}
   else p.linearRampToValueAtTime(target,now+ramp);
  }catch{p.value=target}
 }
 function setBudget(v){if(!Number.isFinite(v))return;limit=clamp(v,.25,.72);balance()}
 function stop(s){
  if(!owned.has(s))return;
  owned.delete(s);try{cut(s)}catch{};balance();
 }
 function clear(){for(const s of [...owned.keys()])stop(s);balance(true)}
 function setEnabled(on){enabled=!!on;if(!enabled)clear()}
 function buffer(id){if(!cache.has(id)){const a=render(id),b=ctx.createBuffer(1,a.length,R);b.copyToChannel(a,0);cache.set(id,b)}return cache.get(id)}
 function play(raw,choice=0,offset=0){
  if(disposed||!enabled||ctx.state!=='running')return null;
  const id=resolve(raw,choice);if(!id)return null;
  if(!Number.isFinite(offset)||offset<0||offset>=specs[id].duration)return null;
  const spec=specs[id],q=spec.priority;
  prune();
  if(active.size>=8){
   let victim;
   for(const[s,v]of active)if(v<=q&&(!victim||v<active.get(victim)))victim=s;
   if(!victim)return null;
   if(owned.has(victim))stop(victim);else try{cut(victim)}catch{};
   if(active.size>=8)return null;
  }
  let s;
  try{
   s=ctx.createBufferSource();s.buffer=buffer(id);s.connect(group);
   active.set(s,q);owned.set(s,{id,peak:spec.peak});balance();
   s.onended=()=>{owned.delete(s);try{release(s)}catch{};balance()};
   // New voices begin after a 2ms headroom ramp; each clip itself fades in over 2.5–3.5ms.
   s.start((ctx.currentTime||0)+.003,offset);return s;
  }catch{if(s&&owned.has(s))stop(s);return null}
 }
 function playEvent(e,w){
  const id=eventKey(e,w);if(!id||!Number.isSafeInteger(e.tick)||!Number.isSafeInteger(w.tick))return null;
  const age=w.tick-e.tick;if(age<0||age>24)return null;
  // Cast lead is aligned to actual pre window on delayed accepted snapshots. Other impacts keep their transient.
  const offset=e.type==='cast'?age/120:0;return play(id,0,offset);
 }
 function dispose(){if(disposed)return;disposed=true;clear();cache.clear();try{group.disconnect()}catch{}}
 return {play,playEvent,setEnabled,setBudget,clear,dispose,stats(){prune();return {own:owned.size,total:active.size,groupTarget,budget:limit,peakBound:[...owned.values()].reduce((s,r)=>s+r.peak,0)*groupTarget,cache:[...cache.keys()]}}};
}
return {render,resolve,eventKey,create,specs,cleanTransfer,cleanCurve,sharedHeadroom,RATE:R};
});