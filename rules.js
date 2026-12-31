// QQZ004. One call advances one 120 Hz tick. State and events are JSON-safe.
'use strict'
const QQZRules=(()=>{
const HZ=120,boxes=[[380,90,56],[1450,110,72]],floor=432
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v))
function create(choices=[0],chapter=1,level=1){
 if(!Array.isArray(choices)||choices.length<1||choices.length>2||choices.some(x=>x!==0&&x!==1))throw new RangeError('Invalid character slots')
 const players=choices.map((choice,i)=>({
  slot:i+1,choice,x:100,y:floor,v:0,dir:1,hp:90,maxHp:90,mp:60,maxMp:60,mpDelay:0,mpTicks:0,cdK:0,cdL:0,shield:0,castId:0,safe:0,act:null,chain:0,charge:0,stop:0,push:0,land:0,ground:true,walk:0,
  holding:false,buffer:false,comboFace:1,aim:1
 }))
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
 return state
}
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
function cast(p,key,emit){
 const {cost,cd,pre,span,end}=skills[p.choice][key]
 if((p.level||1)<(key==='K'?2:3)||!p.ground||p.holding||p.act||p['cd'+key]||p.mp<cost)return
 p.mp-=cost;p.mpDelay=240;p.mpTicks=0;p['cd'+key]=cd
 p.chain=0;p.buffer=false
 const castId=++p.castId,face=p.dir
 p.act={kind:key,castId,age:0,pre,span,end,face,origin:p.x,originY:p.y,targets:[]}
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
function action(p,edges,emit,dx){
 let frozen=p.stop>0
 if(frozen)p.stop--
 else if(p.act){
  let a=p.act
  if(++a.age>=a.pre+a.span+a.end)p.act=null
 }
 if(dx&&!p.act?.castId)p.dir=dx
 for(let press of edges){
  if(press==='K'||press==='L'){
   if(!frozen)cast(p,press,emit)
   continue
  }
  if(press!==1&&press!==0)continue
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
 if(end&&p.level&&a.targets.length===1)p.skill=true
 if(!special){
  p.stop=end?7:4
  m.stop=Math.max(m.stop,p.stop)
  m.stun=18;m.knock=face*(p.choice?18:8)/18
 }
 m.flash=10
 const heavy=special||a.kind==='heavy',hit=damage(p,m,heavy?60:30)
 emit(p,end?'slam':'hit',{...hit,heavy,mob:m.id,x:m.x-face*19,y:floor-27,face,...(special?{key:a.kind,castId:a.castId}:{})})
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
  s.score++;m.fade=17;emit(p,'paper',{mob:m.id})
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
function move(p,input,emit){
 const follow=action(p,input.edges||[],emit,input.dx),old=p.x
 const dx=p.act?.castId?0:input.dx||0
 if(input.jump&&p.ground&&!p.act?.castId){p.v=-540;p.ground=false;p.land=0}
 if(p.act?.castId&&p.act.kind==='L'&&!p.choice)p.act.from=old
 p.x=clamp(p.x+follow+(dx*(p.choice&&p.holding?120:200)+p.push)/HZ,24,2856)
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
 if(p.shield){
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
 let edge=x+sign*(dash?36:8.75*clamp(a.age-a.pre+1,0,a.span))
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
 return distance>=(a.age-a.pre)*8.75&&distance<=(front(p,sign)-a.origin)*sign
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
 for(const p of s.players)if(p.hp)move(p,inputs[p.slot-1]||{},emit)
 for(const p of s.players){
  const a=p.act
  if(!p.hp||!p.choice||a?.kind!=='L'||a.age!==a.pre)continue
  for(const other of s.players){
   if(other.hp&&Math.hypot(p.x-other.x,p.y-other.y)<=120)other.shield=240
  }
 }
 const hazards=[]
 for(let m of s.mobs){
  if(m.lead)leadClock(m,s.players)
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
  if(s.mode==='lose')return events
  if(!m.hp||m.stun)continue
  for(const p of s.players){
   const d=m.x-p.x
   if(p.hp&&!p.safe&&Math.abs(d)<42&&p.y>floor-38){
    hurt(s,p,m,d>=0?-1:1,emit)
    if(s.mode==='lose')return events
   }
  }
 }
 if(s.score===4&&(!s.lights||s.lights.every(Boolean))){
  const winner=s.players.find(p=>p.hp&&p.x>=2700)
  if(winner){s.mode='win';emit(winner,'stage')}
 }
 return events
}
return {HZ,boxes,moves,skills,front,clamp,limit,create,release,step,wave}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=QQZRules
