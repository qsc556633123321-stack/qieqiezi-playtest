// QQZ004. One call advances one 120 Hz tick. State and events are JSON-safe.
'use strict'
const QQZRules=(()=>{
const HZ=120,boxes=[[380,90,56],[1450,110,72]],floor=432
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v))
function create(choices=[0],chapter=1,level=1){
 if(!Array.isArray(choices)||choices.length<1||choices.length>2||choices.some(x=>x!==0&&x!==1))throw new RangeError('Invalid character slots')
 const players=choices.map((choice,i)=>({
  slot:i+1,choice,x:100,y:floor,v:0,dir:1,hp:3,safe:0,act:null,chain:0,charge:0,stop:0,push:0,land:0,ground:true,walk:0,
  holding:false,buffer:false,comboFace:1,aim:1
 }))
 if(players.length===1&&(level===2||level===3)){
  Object.assign(players[0],{level,skill:false,chargeLimit:48})
 }
 const mobs=[[620,840],[1040,1280],[1680,1870],[2110,2450]].map(([a,b],id)=>({
  id,a,b,x:(a+b)/2,dir:-1,hp:players.length+1,flash:0,stun:0,stop:0,fade:0
 }))
 const state={tick:0,mode:'play',score:0,players,mobs}
 if(chapter===2&&players.length===1)state.lights=[0,0]
 return state
}
const limit=p=>p.chargeLimit??48
function release(p){
 if(p.level)p.chargeLimit=48
 p.holding=p.buffer=false;p.chain=p.charge=0
}
const moves={
 sweep:[6,10,18,94], rise:[8,12,22,112], tap:[12,14,22,118], heavy:[8,14,34,136]
}
function begin(p,kind,pre=moves[kind][0],face=p.dir){
 const [,span,end,range]=moves[kind]
 p.act={kind,pre,span,end,range,age:0,face,targets:[]}
 if(kind==='sweep'&&p.skill){
  p.act.range=p.level===2?114:124
  p.skill=false
 }
 p.chain=0;p.buffer=false
}
function cancel(p){
 if(p.level)p.chargeLimit=48
 p.act=null;p.chain=p.stop=p.charge=0;p.buffer=p.holding=false
}
function action(p,edges,emit){
 let frozen=p.stop>0
 if(frozen)p.stop--
 else if(p.act){
  let a=p.act
  if(++a.age>=a.pre+a.span+a.end)p.act=null
 }
 for(let press of edges){
  if(!p.choice){
   if(press&&p.chain)p.buffer=true
   else if(press&&!p.act)begin(p,'sweep')
  }else if(press&&!p.act&&!p.holding){
   if(p.level){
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
 if(a&&a.age===a.pre)emit(p,'swish')
 return a&&a.kind==='rise'&&a.age>=8&&a.age<20?a.face:0
}
function connect(s,p,m,a,emit){
 a.targets.push(m.id)
 let end=a.kind==='rise'||a.kind==='heavy'
 if(a.kind==='sweep'){p.chain=30;p.comboFace=a.face}
 if(end&&p.level&&a.targets.length===1)p.skill=true
 p.stop=m.stop=end?7:4
 m.stun=18;m.flash=10;m.knock=a.face*(p.choice?18:8)/18
 m.hp=Math.max(0,m.hp-(a.kind==='heavy'?2:1))
 emit(p,end?'slam':'hit',{mob:m.id,x:m.x-a.face*19,y:floor-27,face:a.face})
 if(!m.hp){s.score++;m.fade=17;emit(p,'paper',{mob:m.id})}
}

// dx: -1/0/1, jump: press edge, edges: ordered J down (1) / up (0).
function move(p,input,emit){
 for(let k of ['safe','land'])if(p[k])p[k]--
 const dx=input.dx||0
 if(dx)p.dir=dx
 if(input.jump&&p.ground){p.v=-540;p.ground=false;p.land=0}
 let follow=action(p,input.edges||[],emit),old=p.x
 p.x=clamp(p.x+follow+(dx*200+p.push)/HZ,24,2856)
 p.push=Math.sign(p.push)*Math.max(0,Math.abs(p.push)-18)
 let surface=floor
 for(let [x,w,h] of boxes){
  if(p.x+18<=x||p.x-18>=x+w)continue
  if(p.y>floor-h)p.x=old<x?x-18:x+w+18
  else surface=floor-h
 }
 p.walk=p.x===old?0:p.walk+1
 p.v+=10.5;p.y+=p.v/HZ
 if(p.y>=surface){
  if(!p.ground){p.land=8;emit(p,'land',{x:p.x,y:surface})}
  p.y=surface;p.v=0;p.ground=true
 }else p.ground=false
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
 for(const p of s.players)if(p.hp)move(p,inputs[p.slot-1]||{},emit)
 for(let m of s.mobs){
  if(m.stop){m.stop--;continue}
  if(!m.hp){if(m.fade)m.fade--;continue}
  if(m.stun){m.x=clamp(m.x+m.knock,m.a,m.b);m.stun--}
  else m.x=clamp(m.x+m.dir*.5,m.a,m.b)
  if(m.x<=m.a)m.dir=1
  if(m.x>=m.b)m.dir=-1
  if(m.flash)m.flash--
  // Stable P1/P2 order. Both attacks precede contact, even on the kill tick.
  for(const p of s.players){
   if(!m.hp)break
   const d=m.x-p.x,a=p.act
   if(p.hp&&a&&a.age>=a.pre&&a.age<a.pre+a.span&&!a.targets.includes(m.id)&&d*a.face>=0&&Math.abs(d)<=a.range&&p.y>=floor-40){
    connect(s,p,m,a,emit)
   }
  }
  if(!m.hp||m.stun)continue
  for(const p of s.players){
   const d=m.x-p.x
   if(p.hp&&!p.safe&&Math.abs(d)<42&&p.y>floor-38){
    cancel(p);emit(p,'hurt',{mob:m.id});p.safe=120;p.push=d>=0?-380:380
    if(!--p.hp&&s.players.every(player=>!player.hp)){s.mode='lose';return events}
   }
  }
 }
 if(s.score===4&&(!s.lights||s.lights.every(Boolean))){
  const winner=s.players.find(p=>p.hp&&p.x>=2700)
  if(winner){s.mode='win';emit(winner,'stage')}
 }
 return events
}
return {HZ,boxes,moves,clamp,limit,create,release,step}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=QQZRules
