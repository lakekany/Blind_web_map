(() => {
'use strict';
const $ = id => document.getElementById(id);
let awaitingStart=false;
let map, places, userMarker, targetMarker, position, choices=[], last='', size=18, recognition, listening=false, requestId=0;
function say(text){if('speechSynthesis' in window){speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(text);u.lang='ko-KR';speechSynthesis.speak(u);}}
function announce(text){last=text;$('status').textContent=text;say(text);}
const SERVER='https://script.google.com/macros/s/AKfycbzgvgGt1yMWD4xlCyH55F6OHHLwzOL48QmV6Ez2ou9YuB9--rO482PBTdGL56dEhU1S/exec';
async function server(params){const r=await fetch(SERVER+'?'+new URLSearchParams(params),{credentials:'omit',redirect:'follow',cache:'no-store'});if(!r.ok)throw new Error('중간 서버 HTTP '+r.status);try{return await r.json();}catch(e){throw new Error('중간 서버 응답이 JSON이 아닙니다. 배포 권한을 확인하세요.');}}
async function loadMap(){let key;try{const config=await server({action:'config'});if(!config.success||!config.jsKey)throw new Error('JS 키 등록을 확인하세요.');key=config.jsKey;}catch(e){announce('지도 설정 서버 연결 실패: '+e.message);return;}const s=document.createElement('script');s.src='https://dapi.kakao.com/v2/maps/sdk.js?appkey='+encodeURIComponent(key)+'&libraries=services&autoload=false';s.onerror=()=>announce('지도 로딩 실패. 키, 등록 도메인, 카카오맵 사용 설정을 확인하세요.');s.onload=()=>{if(!window.kakao?.maps?.load){announce('카카오 지도 인증에 실패했습니다. 키와 도메인을 확인하세요.');return;}kakao.maps.load(()=>{try{map=new kakao.maps.Map($('map'),{center:new kakao.maps.LatLng(37.5665,126.978),level:5});places=new kakao.maps.services.Places();announce('목적지를 입력하거나 음성 검색 버튼을 누르세요.');}catch(e){announce('지도 초기화 실패. 카카오맵 설정을 확인하세요.');}});};document.head.appendChild(s);}
function locate(){if(!navigator.geolocation){announce('이 브라우저는 위치 기능을 지원하지 않습니다.');return;}announce('현재 위치를 확인합니다.');navigator.geolocation.getCurrentPosition(p=>{position=p.coords;if(map){const point=new kakao.maps.LatLng(position.latitude,position.longitude);if(!userMarker)userMarker=new kakao.maps.Marker({map,position:point,title:'현재 위치'});else userMarker.setPosition(point);map.panTo(point);}announce('현재 위치를 확인했습니다. 예상 오차 '+Math.round(position.accuracy)+'미터입니다.');},e=>announce(({1:'위치 권한이 거부되었습니다. 브라우저 설정을 확인하세요.',2:'현재 위치를 확인할 수 없습니다. 기기의 위치 설정을 확인하세요.',3:'위치 확인 시간이 초과되었습니다. 다시 시도하세요.'})[e.code]||'위치 확인 실패'),{enableHighAccuracy:true,timeout:30000,maximumAge:0});}
$('location').onclick=locate;
function search(text){text=text.trim();if(!text)return;if(!places){announce('지도가 아직 준비되지 않았습니다. 서버 연결을 확인하세요.');return;}clearRoute();selected=null;const id=++requestId;choices=[];$('results').replaceChildren();$('destination').value=text;announce(text+' 검색 중입니다.');places.keywordSearch(text,(data,status)=>{if(id!==requestId)return;if(status!==kakao.maps.services.Status.OK){announce(status===kakao.maps.services.Status.ZERO_RESULT?'검색 결과가 없습니다.':'장소 검색에 실패했습니다.');return;}choices=data.slice(0,5);choices.forEach((p,i)=>{const b=document.createElement('button');b.textContent=`${i+1}. ${p.place_name} — ${p.road_address_name||p.address_name}`;b.onclick=()=>choose(i);$('results').appendChild(b);});announce(choices.map((p,i)=>`${i+1}번, ${p.place_name}, ${p.road_address_name||p.address_name}`).join('. ')+'. 원하는 번호를 말하거나 선택하세요.');});}
let routeLine, routeVersion=0, selected, steps=[], stepIndex=0, watchId=null;
let approximate=false;
function clearRoute(){awaitingStart=false;resetNav();routeVersion++;approximate=false;$('approx').hidden=true;if(routeLine)routeLine.setMap(null);steps=[];stepIndex=0;$('nextStep').disabled=true;$('routeSteps').replaceChildren();}
function getPosition(){return new Promise((resolve,reject)=>{if(!navigator.geolocation){reject(new Error('위치 기능을 지원하지 않습니다.'));return;}let best=null,watch=null,done=false;const finish=(error)=>{if(done)return;done=true;clearTimeout(timer);if(watch!==null)navigator.geolocation.clearWatch(watch);if(best)resolve(best);else reject(error||new Error('위치 확인 시간이 초과되었습니다.'));};const timer=setTimeout(()=>finish(),18000);watch=navigator.geolocation.watchPosition(p=>{if(!best||p.coords.accuracy<best.coords.accuracy)best=p;if(p.coords.accuracy<=30)finish();},e=>{if(e.code===1)finish(new Error('위치 권한이 거부되었습니다.'));},{enableHighAccuracy:true,timeout:15000,maximumAge:0});});}
function updateMarker(c){position=c;const point=new kakao.maps.LatLng(c.latitude,c.longitude);if(!userMarker)userMarker=new kakao.maps.Marker({map,position:point,title:'현재 위치'});else userMarker.setPosition(point);}
function startWatch(){if(watchId!==null)return;watchId=navigator.geolocation.watchPosition(p=>{if(map)updateMarker(p.coords);track(p);},()=>{if(active)hold("GPS 신호를 확인할 수 없어 안내를 일시 중단합니다.");}, {enableHighAccuracy:true,maximumAge:5000,timeout:30000});}
function readStep(){if(active){announce("자동 안내 중입니다. 수동 단계 확인은 자동 안내를 중지한 뒤 이용하세요.");return;}if(approximate){announce('위치가 부정확하여 단계별 보행 안내를 제공하지 않습니다.');return;}if(!steps.length)return;const p=steps[stepIndex].properties;announce(`${stepIndex+1}번째 안내. ${p.guidance||'경로를 따라 이동'} . ${Math.round(p.distance||0)}미터.`);}
$('nextStep').onclick=()=>{if(active)return;if(stepIndex+1<steps.length){stepIndex++;readStep();}else announce('마지막 안내입니다. 실제 도착 여부는 확인되지 않았습니다.');};
async function walk(p,allowApprox=false){clearRoute();const id=routeVersion;announce('현재 위치를 확인하고 도보 경로를 검색합니다.');try{const fix=await getPosition();if(id!==routeVersion)return;updateMarker(fix.coords);const error=Math.round(fix.coords.accuracy);if(error>100&&!allowApprox){$('approx').hidden=false;announce(`현재 위치 예상 오차 ${error}미터입니다. 경로가 부정확할 수 있습니다. 경로 검색으로 다시 시도하거나 참고용 경로라고 말하세요.`);return;}approximate=error>100;const result=await server({action:'walk',start_x:String(fix.coords.longitude),start_y:String(fix.coords.latitude),end_x:p.x,end_y:p.y});if(id!==routeVersion)return;if(!result.success)throw new Error(result.message||('카카오 경로 오류 HTTP '+result.httpStatus+' / '+(result.data?.status||result.data?.code||'응답 확인 필요')));const data=result.data;const route=data.route;steps=route.legs.flatMap(l=>l.steps);const points=steps.flatMap(s=>s.path?.points||[]).map(([x,y])=>new kakao.maps.LatLng(y,x));if(!points.length)throw new Error('경로 좌표가 없습니다.');routeLine=new kakao.maps.Polyline({map,path:points,strokeWeight:7,strokeColor:'#005bff',strokeOpacity:0.9});const bounds=new kakao.maps.LatLngBounds();points.forEach(pt=>bounds.extend(pt));map.setBounds(bounds);const summary=`${p.place_name}까지 도보 ${Math.round(route.properties.totalDistance)}미터, 약 ${Math.ceil(route.properties.totalTime/60)}분입니다.`;steps.forEach((s,i)=>{const b=document.createElement('button');b.textContent=`${i+1}. ${s.properties.guidance||'이동'} (${s.properties.distance}m)`;b.disabled=approximate;b.onclick=()=>{stepIndex=i;readStep();};$('routeSteps').appendChild(b);});$('nextStep').disabled=approximate||!steps.length;prepareNav(steps,p);startWatch();awaitingStart=!approximate&&!$('navToggle').disabled&&!rerouting;announce(approximate?`위치 오차 ${error}미터. 참고용 경로입니다. 실제 보행 안내로 사용하지 마세요. ${summary}`:summary+(awaitingStart?' 자동 안내를 시작할까요? 원할 때 음성 검색 버튼을 누르고 네 또는 자동 안내 시작이라고 말하세요.':rerouting?' 경로를 다시 계산했습니다.':' 자동 안내에 필요한 경로 정보가 부족합니다.'));}catch(e){if(id===routeVersion)announce(e instanceof TypeError?'중간 서버 연결 실패. 웹 앱 공개 배포와 네트워크를 확인하세요.':(e.message||'위치 확인 실패'));}}
$('approx').onclick=()=>{if(selected&&!$('approx').hidden)walk(selected,true);};
$('retryRoute').onclick=()=>selected?walk(selected):announce('먼저 목적지를 선택하세요.');
function choose(i){const p=choices[i];if(!p){announce('해당 번호의 검색 결과가 없습니다.');return;}const point=new kakao.maps.LatLng(Number(p.y),Number(p.x));if(!targetMarker)targetMarker=new kakao.maps.Marker({map,position:point,title:p.place_name});else{targetMarker.setPosition(point);targetMarker.setTitle(p.place_name);}map.panTo(point);choices=[];$('results').replaceChildren();selected=p;walk(p);}
$('searchForm').onsubmit=e=>{e.preventDefault();search($('destination').value);};$('repeat').onclick=()=>say(last);$('contrast').onclick=()=>{const on=document.body.classList.toggle('high');$('contrast').setAttribute('aria-pressed',String(on));announce(on?'고대비 모드 켜짐':'고대비 모드 꺼짐');};function resize(delta){size=Math.max(14,Math.min(30,size+delta));document.documentElement.style.setProperty('--size',size+'px');announce('글자 크기 '+size);}$('larger').onclick=()=>resize(2);$('smaller').onclick=()=>resize(-2);
function command(t){t=t.trim();const compact=t.replace(/[\s.,!?。！？]/g,'');if(awaitingStart&&['예','네','응','시작','시작해줘','좋아','아니','아니요','아니오','나중에'].includes(compact)){awaitingStart=false;if(['아니','아니요','아니오','나중에'].includes(compact))announce('안내를 시작하지 않습니다. 원할 때 안내 시작이라고 말하세요.');else beginNav();return;}const numbers={'일':1,'이':2,'삼':3,'사':4,'오':5,'첫번째':1,'두번째':2,'세번째':3,'네번째':4,'다섯번째':5};const n=compact.replace(/번$/,'');if(choices.length&&(/^[1-5]$/.test(n)||numbers[n])){choose((numbers[n]||Number(n))-1);return;}if(['안내시작','자동안내시작','길안내시작','안내재개','안내중지','자동안내중지','안내정지'].includes(compact)){if(compact==='안내중지'||compact==='자동안내중지'||compact==='안내정지')stopNav();else beginNav();return;}if(['방향확인','어느방향','방향안내'].includes(compact)){directionEnabled=true;directionState="";enableCompass();checkDirection(true);return;}if(compact==='참고용경로')$('approx').click();else if(compact==='다음안내')$('nextStep').click();else if(compact==='경로검색')$('retryRoute').click();else if(compact==='현재위치')locate();else if(compact==='다시듣기')say(last);else if(compact==='고대비')$('contrast').click();else if(compact==='글자크게')resize(2);else if(compact==='글자작게')resize(-2);else search(t);}
const SR=window.SpeechRecognition||window.webkitSpeechRecognition;if(SR){recognition=new SR();recognition.lang='ko-KR';recognition.onstart=()=>{listening=true;$('mic').setAttribute('aria-pressed','true');$('mic').textContent='🎙 듣는 중 — 종료';};recognition.onend=()=>{listening=false;$('mic').setAttribute('aria-pressed','false');$('mic').textContent='🎙 음성 검색';};recognition.onresult=e=>command(e.results[0][0].transcript);recognition.onerror=e=>announce('음성 인식 오류: '+e.error);}$('mic').onclick=()=>{if(!recognition){announce('음성 인식을 지원하는 Chrome 등의 브라우저를 이용하세요.');return;}if(listening){recognition.stop();return;}if('speechSynthesis' in window)speechSynthesis.cancel();try{recognition.start();}catch(e){announce('음성 인식을 다시 시도하세요.');}};

// Local route tracking; no API calls for ordinary GPS updates.
let active=false, geometry=[], marks=[], total=0, destinationPoint=null;
let progress=0, nextMark=0, spoken=new Set(), held=false, offCount=0, arrivalCount=0, lastFix=0, lastSample=0, lastReroute=0, rerouting=false;
const rad=Math.PI/180;
function distance(a,b){const d=(b[1]-a[1])*rad,e=(b[0]-a[0])*rad;const h=Math.sin(d/2)**2+Math.cos(a[1]*rad)*Math.cos(b[1]*rad)*Math.sin(e/2)**2;return 6371000*2*Math.asin(Math.sqrt(Math.min(1,h)));}
function resetNav(){directionEnabled=false;directionState="";active=false;geometry=[];marks=[];total=0;destinationPoint=null;progress=0;nextMark=0;spoken.clear();held=false;offCount=0;arrivalCount=0;lastFix=0;lastSample=0;$('progress').textContent='';$('navToggle').disabled=true;$('navToggle').textContent='자동 안내 시작';}
function prepareNav(items,p){destinationPoint=[Number(p.x),Number(p.y)];for(const step of items){const pts=(step.path?.points||[]).filter(q=>Array.isArray(q)&&q.length>=2&&Number.isFinite(Number(q[0]))&&Number.isFinite(Number(q[1]))).map(q=>[Number(q[0]),Number(q[1])]);if(!pts.length)continue;const prev=geometry.at(-1);if(prev&&distance(prev.p,pts[0])>40){geometry=[];break;}for(let i=0;i<pts.length;i++){const last=geometry.at(-1);const d=last?distance(last.p,pts[i]):0;if(last&&d<0.1){if(i===0&&step.properties?.guidance)marks.push({s:total,text:String(step.properties.guidance)});continue;}total+=d;geometry.push({p:pts[i],s:total});if(i===0&&step.properties?.guidance)marks.push({s:total,text:String(step.properties.guidance)});}}
$('navToggle').disabled=approximate||geometry.length<2||total<=0;if(!approximate&&geometry.length<2)$('progress').textContent='자동 안내에 필요한 연속 경로 좌표가 부족합니다.';}
function beginNav(){awaitingStart=false;if($('navToggle').disabled||approximate||geometry.length<2){announce('정확한 경로를 먼저 검색하세요.');return;}if(active)return;active=true;held=false;offCount=0;arrivalCount=0;lastFix=Date.now();lastSample=0;$('navToggle').textContent='자동 안내 중지';$('nextStep').disabled=true;startWatch();directionState="";initialDirectionPending=true;wrongSince=0;lastWarning=0;directionEnabled=true;enableCompass();announce('자동 안내를 시작합니다. 안전한 곳에 멈춰 휴대전화를 화면이 위로 향하게 몸의 정면에 들어주세요. 방향 센서 권한이 필요하면 방향 확인 버튼을 누르세요.');}
function stopNav(){directionEnabled=false;awaitingStart=false;if(rerouting){routeVersion++;rerouting=false;}active=false;$('navToggle').textContent='자동 안내 시작';$('nextStep').disabled=approximate||!steps.length;announce('자동 안내를 중지했습니다.');}
$('navToggle').onclick=()=>active?stopNav():beginNav();
function hold(msg){if(!held){held=true;announce(msg);}$('progress').textContent=msg;}
function project(q){let best=null;for(let i=1;i<geometry.length;i++){const a=geometry[i-1],b=geometry[i];const k=Math.cos(q[1]*rad);const ax=(a.p[0]-q[0])*k,ay=a.p[1]-q[1],bx=(b.p[0]-q[0])*k,by=b.p[1]-q[1];const dx=bx-ax,dy=by-ay;const t=Math.max(0,Math.min(1,-(ax*dx+ay*dy)/(dx*dx+dy*dy||1)));const s=a.s+t*(b.s-a.s);if(s<progress-35||s>progress+100)continue;const d=Math.hypot(ax+t*dx,ay+t*dy)*111195;if(!best||d<best.d)best={s,d};}return best;}
function track(fix){if(!active||listening||document.hidden)return;const now=Date.now(),c=fix.coords;if(!Number.isFinite(c.accuracy)||c.accuracy>20||now-fix.timestamp>10000){offCount=0;arrivalCount=0;hold('GPS 정확도가 낮아 자동 안내를 일시 중단합니다.');return;}lastFix=now;if(now-lastSample<1500)return;lastSample=now;const q=[c.longitude,c.latitude],hit=project(q);if(!hit||hit.d>Math.max(35,c.accuracy*2)){arrivalCount=0;offCount++;hold('경로에서 벗어났을 수 있습니다. 위치를 확인합니다.');if(offCount>=3&&now-lastReroute>60000&&!rerouting&&selected){lastReroute=now;rerouting=true;active=false;const target=selected;walk(target).then(()=>{rerouting=false;if(selected===target&&!$('navToggle').disabled)beginNav();});}return;}offCount=0;if(held){held=false;announce('GPS 위치가 확인되어 자동 안내를 재개합니다.');}progress=Math.max(progress,hit.s);const remain=Math.max(0,total-progress);$('progress').textContent=`남은 경로 약 ${Math.round(remain)}m · GPS 오차 ${Math.round(c.accuracy)}m`;if(remain<=20&&distance(q,destinationPoint)<=20&&c.accuracy<=10){if(++arrivalCount>=3){active=false;$('navToggle').textContent='자동 안내 시작';announce('목적지 주변에 접근했습니다. 정확한 입구와 실제 도착 여부를 확인하세요.');}return;}arrivalCount=0;while(nextMark<marks.length&&marks[nextMark].s<progress-15)nextMark++;const m=marks[nextMark];if(!m)return;const d=m.s-progress;const band=d<=15?15:d<=40?40:d<=100?100:0;if(band&&!spoken.has(nextMark+':'+band)){spoken.add(nextMark+':'+band);announce(`경로 안내 지점까지 약 ${Math.max(0,Math.round(d))}미터. ${m.text}. 실제 주변 상황을 확인하세요.`);}}
setInterval(()=>{if(active&&!listening&&!document.hidden&&Date.now()-lastFix>15000)hold('GPS 위치 갱신이 지연되어 안내를 일시 중단합니다.');},5000);
document.addEventListener('visibilitychange',()=>{if(document.hidden&&active){held=true;offCount=0;arrivalCount=0;}else if(active){held=false;hold('화면이 다시 열렸습니다. 새로운 GPS 위치를 확인합니다.');}});


let compass=null, compassTime=0, compassQuality=false, compassBound=false, directionEnabled=false, directionState='', initialDirectionPending=false, wrongSince=0, lastWarning=0;
function norm(a){return ((a%360)+360)%360;}
function delta(a,b){return norm(a-b+180)-180;}
function bearing(a,b){const x=(b[0]-a[0])*rad,y1=a[1]*rad,y2=b[1]*rad;return norm(Math.atan2(Math.sin(x)*Math.cos(y2),Math.cos(y1)*Math.sin(y2)-Math.sin(y1)*Math.cos(y2)*Math.cos(x))/rad);}
function compassEvent(e){
  if(!Number.isFinite(e.beta)||!Number.isFinite(e.gamma)||Math.abs(e.beta)>35||Math.abs(e.gamma)>35){compassQuality=false;return;}
  if((screen.orientation?.angle ?? window.orientation ?? 0)!==0){compassQuality=false;return;}
  let h=null;
  if(Number.isFinite(e.webkitCompassHeading)&&Number.isFinite(e.webkitCompassAccuracy)&&e.webkitCompassAccuracy>=0&&e.webkitCompassAccuracy<=25)h=e.webkitCompassHeading;
  else if((e.absolute===true||e.type==='deviceorientationabsolute')&&Number.isFinite(e.alpha))h=360-e.alpha;
  if(h===null)return;
  compass=norm(h);compassTime=Date.now();compassQuality=true;
}
async function enableCompass(){
  if(compassBound)return;
  if(!window.DeviceOrientationEvent){$('headingStatus').textContent='방향 센서 미지원';return;}
  try{if(typeof DeviceOrientationEvent.requestPermission==='function'&&await DeviceOrientationEvent.requestPermission()!=='granted')throw Error('권한 거부');
  if(!compassBound){window.addEventListener('deviceorientationabsolute',compassEvent);window.addEventListener('deviceorientation',compassEvent);compassBound=true;}
  }catch(e){$('headingStatus').textContent='방향 확인 버튼을 직접 눌러 센서 권한을 허용하세요.';}
}
function pointAt(s){for(let i=1;i<geometry.length;i++){const a=geometry[i-1],b=geometry[i];if(s<=b.s){const t=Math.max(0,Math.min(1,(s-a.s)/(b.s-a.s||1)));return [a.p[0]+t*(b.p[0]-a.p[0]),a.p[1]+t*(b.p[1]-a.p[1])];}}return geometry.at(-1)?.p;}
function checkDirection(force){
 if(!active||listening||document.hidden)return false;
 const now=Date.now();
 if(held||!lastSample||now-lastFix>10000||!compassQuality||now-compassTime>2500){
   wrongSince=0;
   if(force)announce('현재 방향을 확인할 수 없습니다. GPS와 방향 센서 권한을 확인하세요.');
   return false;
 }
 if(total-progress<8)return false;
 const a=pointAt(progress),b=pointAt(Math.min(total,progress+12));
 if(!a||!b||distance(a,b)<3)return false;
 const d=delta(bearing(a,b),compass),hour=norm(Math.round(d/30)*30)/30||12;
 const msg=Math.abs(d)<=20?'휴대전화 방향이 경로 방향과 대략 일치합니다.':`경로는 휴대전화 기준 약 ${hour}시 방향입니다.`;
 if(Math.abs(d)>=90){if(!wrongSince)wrongSince=now;}else wrongSince=0;
 if(force||initialDirectionPending){
   if(!force&&window.speechSynthesis?.speaking)return false;
   initialDirectionPending=false;lastWarning=now;announce(msg+' 실제 보행로와 주변 안전을 확인하세요.');
 }else if(wrongSince&&now-wrongSince>=2000&&now-lastWarning>=20000&&!window.speechSynthesis?.speaking){
   lastWarning=now;announce('경로 방향에서 크게 벗어났습니다. '+msg+' 안전한 곳에서 방향을 확인하세요.');
 }
 return false;
}
$('direction').onclick=async()=>{await enableCompass();if(!active){announce('경로를 검색하고 자동 안내를 시작한 뒤 방향을 확인하세요.');return;}directionEnabled=true;directionState='';checkDirection(true);};
setInterval(()=>{if(active&&directionEnabled&&!held&&!listening&&!document.hidden)checkDirection(false);},700);

loadMap();
})();
