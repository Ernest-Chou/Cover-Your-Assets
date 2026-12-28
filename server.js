const express=require('express'),app=express(),http=require('http').createServer(app),io=require('socket.io')(http);
app.use(express.static(__dirname+'/public'));
// 面額與張數在這裡改
const ASSETS=[['Cash',10000,10],['Piggy Bank',5000,10],['Bank Account',10000,10],['Coins',5000,10],['Stamps',10000,10],['Baseball Cards',5000,10],['Stocks',10000,10],['Jewels',15000,10],['Car',15000,10],['Home',20000,8]];
const WILDS=[['Gold',50000,4],['Silver',25000,8]], GOAL=1000000, rooms=Object.create(null);
const shuffle=a=>{for(let i=a.length-1;i>0;i--){const j=Math.random()*(i+1)|0;[a[i],a[j]]=[a[j],a[i]]}return a};
const deckNew=()=>{let id=0,d=[];for(const [list,wild] of [[ASSETS,false],[WILDS,true]])for(const [name,value,n] of list)for(let i=0;i<n;i++)d.push({id:id++,name,value,wild});return shuffle(d)};
const limit=r=>r.players.length>=4?4:5;
const fits=(c,type)=>c.wild||c.name===type;
const take=(p,id)=>p.hand.splice(p.hand.findIndex(c=>c.id===id),1)[0];
const top=p=>p.tower[p.tower.length-1];
const stack=cards=>{cards.sort((a,b)=>a.wild-b.wild);return{type:cards[0].name,cards}};

function deal(r){
  r.deck=deckNew();
  for(const p of r.players){p.hand=r.deck.splice(0,limit(r));p.tower=[]}
  r.discard=[r.deck.pop()];
  r.dealer=(r.dealer+1)%r.players.length;
  r.turn=(r.dealer+1)%r.players.length; // 座位順序視為順時針
  r.phase='play';r.duel=null;r.log='新的一場開始';
}
function send(r){
  const offline=r.players.filter(p=>!p.online).map(p=>p.name);
  r.players.forEach((p,i)=>p.online&&io.to(p.sid).emit('state',{
    code:r.code,me:i,phase:r.phase,turn:r.turn,offline,log:r.log,hand:p.hand||[],
    deck:r.deck?r.deck.length:0,discard:r.discard?r.discard[r.discard.length-1]:null,
    duel:r.duel&&{att:r.duel.att,def:r.duel.def,who:r.duel.who,type:r.duel.type,pile:r.duel.pile},
    players:r.players.map(q=>({pid:q.pid,name:q.name,online:q.online,total:q.total,count:(q.hand||[]).length,
      tower:(q.tower||[]).map(s=>({type:s.type,n:s.cards.length,value:s.cards.reduce((t,c)=>t+c.value,0)}))}))
  }));
}
function endTurn(r){
  const n=r.players.length;
  for(let k=0;k<n;k++){const p=r.players[(r.turn+k)%n];while(p.hand.length<limit(r)&&r.deck.length)p.hand.push(r.deck.pop())}
  if(r.players.every(p=>!p.hand.length)){
    for(const p of r.players)p.total+=p.tower.flatMap(s=>s.cards).reduce((t,c)=>t+c.value,0);
    const best=Math.max(...r.players.map(p=>p.total)),win=r.players.filter(p=>p.total===best);
    if(best>=GOAL&&win.length===1){r.phase='over';r.log=win[0].name+' 贏得遊戲！'}
    else{r.phase='roundEnd';r.log='本場結束，等房主開始下一場'}
    return;
  }
  do r.turn=(r.turn+1)%n;while(!r.players[r.turn].hand.length);
}
function finishDuel(r){
  const d=r.duel,winner=d.who===d.att?d.def:d.att; // 輪到誰出牌卻放棄，對方獲勝
  const s=r.players[d.def].tower.pop();
  r.players[winner].tower.push(stack([...s.cards,...d.pile]));
  r.log=r.players[winner].name+' 拿下了「'+s.type+'」資產疊';
  r.duel=null;r.phase='play';endTurn(r);
}
function advanceDuel(r){ // 換對方；有沒有牌都要自己按放棄（可以唬人）
  const d=r.duel;d.who=d.who===d.att?d.def:d.att;
}
function act(r,i,m){
  const p=r.players[i],ids=Array.isArray(m.ids)?[...new Set(m.ids)]:[];
  const cards=ids.map(id=>p.hand.find(c=>c.id===id));
  if(cards.includes(undefined))return'手上沒有這張牌';
  const [a,b]=cards;
  if(r.phase==='duel'){
    const d=r.duel;if(i!==d.who)return'還沒輪到你';
    if(m.type==='pass')return finishDuel(r);
    if(cards.length!==1||!fits(a,d.type))return'請選 1 張同類資產或萬用卡';
    d.pile.push(take(p,a.id));return advanceDuel(r);
  }
  if(r.phase!=='play'||i!==r.turn)return'還沒輪到你';
  if(m.type==='pair'){
    if(cards.length!==2||(a.wild&&b.wild)||(!a.wild&&!b.wild&&a.name!==b.name))return'要 2 張同類資產，或 1 資產加 1 萬用卡';
    p.tower.push(stack([take(p,a.id),take(p,b.id)]));r.log=p.name+' 打出一對';
  }else if(m.type==='match'){
    const t=r.discard[r.discard.length-1];
    if(cards.length!==1||!t||(a.wild&&t.wild)||(!a.wild&&!t.wild&&a.name!==t.name))return'這張牌不能和棄牌堆配對';
    p.tower.push(stack([r.discard.pop(),take(p,a.id)]));r.log=p.name+' 配走了棄牌';
  }else if(m.type==='steal'){
    const q=Number.isInteger(m.target)?r.players[m.target]:undefined;
    if(!p.tower.length)return'你要先有基礎資產才能搶';
    if(!q||q===p||q.tower.length<2)return'對方至少要有 2 疊才能搶';
    const type=top(q).type;
    if(cards.length!==1||!fits(a,type))return'請選 1 張「'+type+'」或萬用卡';
    r.duel={att:i,def:m.target,who:i,type,pile:[take(p,a.id)]};r.phase='duel';r.log=p.name+' 向 '+q.name+' 出手搶奪'+'';
    return advanceDuel(r);
  }else if(m.type==='discard'){
    if(cards.length!==1)return'請選 1 張要棄的牌';
    r.discard.push(take(p,a.id));if(r.deck.length)p.hand.push(r.deck.pop());r.log=p.name+' 棄了一張牌';
  }else return'未知的行動';
  endTurn(r);
}
io.on('connection',s=>{
  let r,me;
  const enter=(room,p)=>{r=room;me=p;p.sid=s.id;p.online=true;s.emit('joined',{code:r.code,token:p.token});
    io.to(r.players.map(q=>q.sid)).emit('photos',Object.fromEntries(r.players.map(q=>[q.pid,q.photo])));send(r)};
  const player=(name,photo)=>({pid:require('crypto').randomUUID().slice(0,8),
    photo:typeof photo==='string'&&photo.length<30000&&/^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(photo)?photo:'',name:String(name||'玩家').slice(0,10),token:require('crypto').randomUUID(),total:0,hand:[],tower:[]});
  s.on('create',m=>{if(r&&rooms[r.code]===r)return;let code;do code=String(1000+Math.random()*9000|0);while(rooms[code]);
    const p=player(m&&m.name,m&&m.photo);rooms[code]={code,players:[p],phase:'lobby',dealer:-1,log:'等待玩家加入'};enter(rooms[code],p)});
  s.on('join',m=>{if((r&&rooms[r.code]===r)||!m)return;const room=rooms[m.code];
    if(!room)return s.emit('err','找不到這個房號');
    if(room.phase!=='lobby'||room.players.length>=6)return s.emit('err','房間已開始或人數已滿');
    const p=player(m.name,m.photo);room.players.push(p);enter(room,p)});
  s.on('rejoin',m=>{if((r&&rooms[r.code]===r)||!m)return;const room=rooms[m.code],p=room&&room.players.find(x=>x.token===m.token);
    p?enter(room,p):s.emit('gone')});
  s.on('start',()=>{if(!r||r.players[0]!==me)return;
    if(r.phase==='lobby')r.players=r.players.filter(p=>p.online);
    else if(r.phase!=='roundEnd')return;
    if(r.players.length<2)return s.emit('err','至少要 2 人');
    if(r.players.some(p=>!p.online))return s.emit('err','有人離線中');
    deal(r);send(r)});
  s.on('act',m=>{if(!r||!m)return;if(r.players.some(p=>!p.online))return s.emit('err','遊戲暫停中');
    const e=act(r,r.players.indexOf(me),m);e?s.emit('err',e):send(r)});
  s.on('sync',()=>{if(!r||rooms[r.code]!==r)return;
    if(me.sid!==s.id)return s.emit('err','這位玩家已在另一個視窗開啟，重新整理可切回這裡');
    send(r)});
  s.on('close',()=>{if(!r||r.players[0]!==me)return;io.to(r.players.map(p=>p.sid)).emit('gone');delete rooms[r.code]});
  s.on('disconnect',()=>{if(r&&me.sid===s.id){me.online=false;send(r)}});
});
http.listen(process.env.PORT||3000,()=>console.log('http://localhost:'+(process.env.PORT||3000)));
