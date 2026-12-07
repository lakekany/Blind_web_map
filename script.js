(() => {
'use strict';

const $ = id => document.getElementById(id);
const SERVER = 'https://script.google.com/macros/s/AKfycbzgvgGt1yMWD4xlCyH55F6OHHLwzOL48QmV6Ez2ou9YuB9--rO482PBTdGL56dEhU1S/exec';
const LIMIT = Object.freeze({
  walkAccuracy: 20, busAccuracy: 30, routeAccuracy: 100, fixAge: 10000,
  sampleGap: 1200, recoveryFixes: 3, approach: 20, stopFixes: 3, walkSpeed: 4, busSpeed: 35,
  locateTimeout: 18000, rerouteGap: 60000, requestTimeout: 15000, compassAge: 2500,
  compassWarning: 10000, compassSustain: 2000, arrivalAge: 45000, arrivalPoll: 60000,
  arrivalNearPoll: 30000, arrivalErrorPoll: 90000, arrivalLimitPoll: 300000, busStopRadius: 30
});
const STAGE = Object.freeze({
  IDLE: '안내 대기', SEARCHING: '검색 중', SELECT_DESTINATION: '목적지 선택',
  SELECT_BUS: '버스 경로 선택', READY: '승차 안내 시작 대기', WALK_TO_STOP: '승차 정류장 이동',
  VERIFY_STOP: '승차 정류장 확인', WAIT_BUS: '버스 대기', RIDING_BUS: '버스 탑승 중',
  PREPARE_ALIGHT: '하차 준비', VERIFY_ALIGHT: '하차 확인', WALK_TO_DESTINATION: '목적지 이동',
  COMPLETED: '안내 종료', PAUSED: '안내 일시 중지'
});
const WALKING = ['WALK_TO_STOP', 'WALK_TO_DESTINATION'];
const RIDING = ['RIDING_BUS', 'PREPARE_ALIGHT', 'VERIFY_ALIGHT'];
const TRIP = ['READY', ...WALKING, 'VERIFY_STOP', 'WAIT_BUS', ...RIDING, 'PAUSED'];
const NEXT = {
  IDLE: ['SEARCHING'], SEARCHING: ['IDLE', 'SELECT_DESTINATION', 'SELECT_BUS', 'READY'],
  SELECT_DESTINATION: ['SEARCHING', 'IDLE'], SELECT_BUS: ['SEARCHING', 'READY', 'IDLE'],
  READY: ['WALK_TO_STOP', 'WAIT_BUS', 'SEARCHING', 'COMPLETED', 'PAUSED'],
  WALK_TO_STOP: ['VERIFY_STOP', 'WAIT_BUS', 'PAUSED', 'COMPLETED'],
  VERIFY_STOP: ['WAIT_BUS', 'PAUSED', 'COMPLETED'],
  WAIT_BUS: ['RIDING_BUS', 'PAUSED', 'COMPLETED'],
  RIDING_BUS: ['PREPARE_ALIGHT', 'VERIFY_ALIGHT', 'WALK_TO_DESTINATION', 'PAUSED', 'COMPLETED'],
  PREPARE_ALIGHT: ['VERIFY_ALIGHT', 'WALK_TO_DESTINATION', 'PAUSED', 'COMPLETED'],
  VERIFY_ALIGHT: ['RIDING_BUS', 'PREPARE_ALIGHT', 'WALK_TO_DESTINATION', 'PAUSED', 'COMPLETED'],
  WALK_TO_DESTINATION: ['PAUSED', 'COMPLETED'],
  COMPLETED: ['SEARCHING', 'IDLE'], PAUSED: ['COMPLETED']
};

const defaults = {contrast: false, textSize: 100, voiceMode: 'all', rate: 1, readout: 'auto', wake: false};
let settings = {...defaults};
try {
  const saved = JSON.parse(localStorage.getItem('voice-bus-settings') || '{}');
  for (const key of Object.keys(defaults)) {
    const control = $(key);
    if (control.type === 'checkbox' && typeof saved[key] === 'boolean') settings[key] = saved[key];
    if (control.tagName === 'SELECT' && Array.from(control.options).some(option => option.value === String(saved[key]))) {
      settings[key] = saved[key];
    }
  }
} catch {}

function setText(id, message) {
  const el = $(id);
  el.textContent = message;
  if (el.hasAttribute('hidden') || ['routeSummary', 'progress', 'busLive'].includes(id)) el.hidden = !message;
}
function focus(el) {
  if (el && !document.hidden) el.focus();
}
const abortError = () => new DOMException('취소됨', 'AbortError');
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(abortError());
  const stop = () => { clearTimeout(timer); reject(abortError()); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  signal?.addEventListener('abort', stop, {once: true});
});
function messageOf(error, fallback) {
  return error instanceof AppError ? error.message : fallback;
}
class AppError extends Error {
  constructor(message, code = '') { super(message); this.code = code; }
}

class VoiceOutput {
  constructor() {
    this.queue = [];
    this.current = null;
    this.recent = new Map();
    this.last = {general: null, move: null, arrival: null, important: null};
    this.blocked = false;
    this.suspended = false;
    this.liveTimer = null;
  }
  canSpeak(priority, force) {
    return 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function' &&
      (force || (settings.readout !== 'reader' &&
      (settings.voiceMode === 'all' || (settings.voiceMode === 'important' && priority <= 1))));
  }
  valid(item) {
    return item.epoch === app.epoch && item.until > Date.now();
  }
  announce(text, {priority = 3, kind = 'general', key = text, ttl = 45000, repeat = false, force = false} = {}) {
    const item = {text, priority, kind, key, epoch: app.epoch, until: Date.now() + ttl, force};
    setText('status', text);
    if (!repeat) {
      this.last[kind] = item;
      if (priority <= 1 && kind !== 'arrival') this.last.important = item;
    }
    const now = Date.now();
    if (!repeat && (this.current?.key === key || this.queue.some(q => q.key === key) ||
        (this.recent.get(key) || 0) > now - 5000)) return;
    if (this.canSpeak(priority, force)) {
      if (priority === 0 && this.current?.priority > 0) this.cut();
      this.queue.push(item);
      this.queue.sort((a, b) => a.priority - b.priority);
      this.drain();
    } else if (settings.readout !== 'voice' || priority <= 1 || !window.speechSynthesis) {
      this.live(item);
    }
  }
  live(item) {
    if (this.suspended || !this.valid(item)) return;
    const target = item.priority === 0 ? $('urgent') : $('polite');
    if (this.liveTimer && this.livePriority === 0 && item.priority > 0) return;
    clearTimeout(this.liveTimer);
    target.textContent = '';
    this.livePriority = item.priority;
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      if (this.valid(item) && !this.suspended) target.textContent = item.text;
    }, 35);
  }
  drain() {
    if (this.current || this.blocked || this.suspended) return;
    this.queue = this.queue.filter(item => this.valid(item) && this.canSpeak(item.priority, item.force));
    const item = this.queue.shift();
    if (!item) return;
    this.current = item;
    this.recent.set(item.key, Date.now());
    if (this.recent.size > 60) this.recent.delete(this.recent.keys().next().value);
    const utterance = new SpeechSynthesisUtterance(item.text);
    utterance.lang = 'ko-KR';
    utterance.rate = Number(settings.rate);
    const finish = failed => {
      if (this.current !== item) return;
      clearTimeout(this.timer);
      this.current = null;
      if (failed) this.live(item);
      this.drain();
    };
    utterance.onend = () => finish(false);
    utterance.onerror = () => finish(true);
    this.timer = setTimeout(() => {
      this.cut();
      this.live(item);
      this.drain();
    }, Math.max(15000, item.text.length * 240));
    try { speechSynthesis.speak(utterance); } catch { finish(true); }
  }
  cut() {
    if (!this.current) return;
    this.current = null;
    clearTimeout(this.timer);
    speechSynthesis.cancel();
  }
  changeStage() {
    this.queue = [];
    this.cut();
    this.recent.clear();
    clearTimeout(this.liveTimer);
    this.liveTimer = null;
    $('polite').textContent = '';
    $('urgent').textContent = '';
  }
  remove(kind) {
    this.queue = this.queue.filter(item => item.kind !== kind);
    if (this.current?.kind === kind) this.cut();
    this.drain();
  }
  setListening(on) {
    this.blocked = on;
    if (on && this.current) {
      if (this.valid(this.current) && this.current.kind !== 'boarding') this.queue.unshift(this.current);
      this.cut();
    }
    if (!on) this.drain();
  }
  repeat() {
    const item = [this.last.move, this.last.general, this.last.important, this.last.arrival]
      .find(entry => entry && this.valid(entry));
    this.announce(item?.text || STAGE[app.state] + ' 단계입니다.', {
      priority: item?.priority ?? 3, repeat: true
    });
  }
}
const voice = new VoiceOutput();
const say = (message, options) => voice.announce(message, options);

async function api(params, signal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) throw abortError();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, {once: true});
    const timeout = setTimeout(abort, LIMIT.requestTimeout);
    let failure;
    try {
      const response = await fetch(SERVER + '?' + new URLSearchParams(params), {
        signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'follow'
      });
      if (!response.ok) throw new AppError('안내 서버에 연결하지 못했습니다.', response.status >= 500 ? 'TRANSIENT' : 'HTTP');
      let result;
      try { result = await response.json(); } catch {
        if (controller.signal.aborted) throw abortError();
        throw new AppError('안내 서버 응답을 읽지 못했습니다. 웹 앱 배포를 확인해 주세요.', 'FORMAT');
      }
      if (!result || typeof result.success !== 'boolean') throw new AppError('안내 서버 응답 형식이 다릅니다.', 'FORMAT');
      if (!result.success) throw new AppError(result.message || '경로 또는 버스 정보를 확인하지 못했습니다.', result.code || 'API');
      return result;
    } catch (error) {
      if (signal?.aborted) throw abortError();
      failure = error instanceof AppError ? error : new AppError('안내 서버 연결이 지연됩니다. 잠시 후 다시 시도해 주세요.', 'TRANSIENT');
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
    if (attempt || failure.code !== 'TRANSIENT') throw failure;
    await sleep(800, signal);
  }
}

const radians = Math.PI / 180;
function coord(x, y) {
  if ((typeof x !== 'number' && (typeof x !== 'string' || !x.trim())) ||
      (typeof y !== 'number' && (typeof y !== 'string' || !y.trim()))) return null;
  const p = [Number(x), Number(y)];
  return p.every(Number.isFinite) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90 ? p : null;
}
const pointList = data => Array.isArray(data) ? data.map(p => Array.isArray(p) && coord(p[0], p[1])).filter(Boolean) : [];
function distance(a, b) {
  const d = (b[1] - a[1]) * radians;
  const e = (b[0] - a[0]) * radians;
  const h = Math.sin(d / 2) ** 2 + Math.cos(a[1] * radians) * Math.cos(b[1] * radians) * Math.sin(e / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}
function compareSpeed(a, b, speed) {
  return !a || distance(a.point, b.point) <= a.accuracy + b.accuracy + speed * (b.time - a.time) / 1000;
}
function readFix(raw) {
  const c = raw.coords;
  const p = coord(c.longitude, c.latitude);
  if (!p || !Number.isFinite(c.accuracy) || c.accuracy <= 0 || !Number.isFinite(raw.timestamp) ||
      raw.timestamp > Date.now() + 1000 || Date.now() - raw.timestamp > LIMIT.fixAge) return null;
  return {point: p, accuracy: c.accuracy, time: raw.timestamp};
}
const geoMessage = error => ({
  1: '위치 권한이 거부되었습니다. 브라우저에서 위치 권한을 허용해 주세요.',
  2: '현재 위치를 받아오지 못했습니다. 기기의 위치 설정을 확인해 주세요.',
  3: '위치를 확인하는 데 시간이 초과되었습니다.'
})[error?.code] || '이 브라우저에서 위치를 확인할 수 없습니다.';

function locateOnce(signal, desired = LIMIT.walkAccuracy) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    if (!navigator.geolocation) return reject(new AppError(geoMessage()));
    let watch, best, done = false;
    const finish = (error, useBest = true) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (watch !== undefined) navigator.geolocation.clearWatch(watch);
      signal?.removeEventListener('abort', abort);
      if (useBest && best && Date.now() - best.time <= LIMIT.fixAge) resolve(best);
      else reject(error || new AppError(geoMessage({code: 3})));
    };
    const abort = () => finish(abortError(), false);
    const timer = setTimeout(() => finish(), LIMIT.locateTimeout);
    signal?.addEventListener('abort', abort, {once: true});
    watch = navigator.geolocation.watchPosition(raw => {
      const fix = readFix(raw);
      if (!fix) return;
      if (!best || fix.accuracy <= best.accuracy || fix.time - best.time > 5000) best = fix;
      if (fix.accuracy <= desired) finish();
    }, error => {
      if (error.code === 1) finish(new AppError(geoMessage(error)), false);
    }, {enableHighAccuracy: true, maximumAge: 0, timeout: LIMIT.locateTimeout});
  });
}

const mapView = {
  map: null, places: null, geocoder: null, prep: null, overlays: [], user: null,
  initialize() {
    if (this.prep) return this.prep;
    this.prep = (async () => {
      const config = await api({action: 'config'});
      if (typeof config.jsKey !== 'string' || !/^[a-f0-9]{32}$/i.test(config.jsKey)) {
        throw new AppError('카카오 지도 JavaScript 키를 확인해 주세요.');
      }
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        const fail = () => {
          clearTimeout(timer);
          script.remove();
          reject(new AppError('카카오 지도를 불러오지 못했습니다. 등록 도메인과 앱 권한을 확인해 주세요.'));
        };
        const timer = setTimeout(fail, LIMIT.requestTimeout);
        script.src = 'https://dapi.kakao.com/v2/maps/sdk.js?' + new URLSearchParams({
          appkey: config.jsKey, libraries: 'services', autoload: 'false'
        });
        script.onerror = fail;
        script.onload = () => {
          if (!window.kakao?.maps?.load) return fail();
          kakao.maps.load(() => { clearTimeout(timer); resolve(); });
        };
        document.head.append(script);
      });
      this.places = new kakao.maps.services.Places();
      this.geocoder = new kakao.maps.services.Geocoder();
      setText('mapStatus', '지도를 열면 경로를 볼 수 있습니다.');
      if ($('mapPanel').open) this.show();
    })().catch(error => {
      this.prep = null;
      setText('mapStatus', messageOf(error, '카카오 지도를 열 수 없습니다.'));
      throw error;
    });
    return this.prep;
  },
  latLng(p) { return new kakao.maps.LatLng(p[1], p[0]); },
  show() {
    if (!this.places) return;
    if (!this.map) this.map = new kakao.maps.Map($('map'), {center: this.latLng([126.978, 37.5665]), level: 5});
    this.map.relayout();
    this.draw();
    if (app.lastFix) this.updateUser(app.lastFix.point);
  },
  draw() {
    if (!this.map) return;
    for (const overlay of this.overlays) overlay.setMap(null);
    this.overlays = [];
    const bounds = new kakao.maps.LatLngBounds();
    let count = 0;
    const point = p => { const value = this.latLng(p); bounds.extend(value); count++; return value; };
    for (const [p, title] of [
      [app.target?.point, app.target?.name],
      [app.trip?.verified?.stops[0]?.point, app.trip?.bus.board],
      [app.trip?.verified?.stops[app.trip.verified.alightIndex]?.point, app.trip?.bus.alight]
    ]) {
      if (p) this.overlays.push(new kakao.maps.Marker({map: this.map, position: point(p), title}));
    }
    const lines = app.trip?.walk
      ? [{points: app.trip.walk.geometry.map(item => item.point), type: 'WALKING'}]
      : app.trip?.bus.lines || [];
    for (const line of lines) {
      if (line.points.length < 2) continue;
      this.overlays.push(new kakao.maps.Polyline({
        map: this.map, path: line.points.map(point), strokeWeight: 6, strokeOpacity: .9,
        strokeColor: line.type === 'BUS' ? '#13814f' : '#145bc6',
        strokeStyle: line.type === 'BUS' ? 'solid' : 'shortdash'
      }));
    }
    if (count === 1) this.map.setCenter(bounds.getSouthWest());
    if (count > 1) this.map.setBounds(bounds);
  },
  updateUser(p, pan = false) {
    if (!this.map) return;
    const position = this.latLng(p);
    if (this.user) this.user.setPosition(position);
    else this.user = new kakao.maps.Marker({map: this.map, position, title: '현재 위치'});
    if (pan) this.map.panTo(position);
  },
  service(signal, start) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(abortError());
      const abort = () => finish(abortError());
      const timer = setTimeout(() => finish(new AppError('카카오 장소 응답이 지연됩니다.')), LIMIT.requestTimeout);
      const finish = (error, value) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(value);
      };
      signal.addEventListener('abort', abort, {once: true});
      try {
        start((rows, status) => {
          if (status === kakao.maps.services.Status.OK && Array.isArray(rows)) finish(null, rows);
          else if (status === kakao.maps.services.Status.ZERO_RESULT) finish(null, []);
          else finish(new AppError('카카오 장소 정보를 확인하지 못했습니다.'));
        });
      } catch { finish(new AppError('카카오 장소 정보를 확인하지 못했습니다.')); }
    });
  }
};

const normalize = text => String(text || '').normalize('NFKC').replace(/[^가-힣a-zA-Z0-9]/g, '').toLowerCase();
function parseBus(data, start, end) {
  const routes = Array.isArray(data?.routes) ? data.routes : [];
  return routes.flatMap(route => {
    const props = route?.properties;
    const items = Array.isArray(route?.steps) ? route.steps : [];
    const buses = items.filter(s => s?.properties?.type === 'BUS');
    if (props?.type !== 'BUS' || props.transfers !== 0 || !Number.isFinite(props.totalTime) ||
        props.totalTime < 0 || buses.length !== 1 || items.some(s => !['BUS', 'WALKING'].includes(s?.properties?.type))) return [];
    const step = buses[0];
    const stopNames = Array.isArray(step.properties.stops) ? step.properties.stops.map(s => s?.name?.trim?.() || '') : [];
    const names = Array.isArray(step.properties.vehicles)
      ? [...new Set(step.properties.vehicles.map(v => v?.name?.trim?.()).filter(Boolean))] : [];
    if (!names.length || stopNames.length < 2 || !stopNames.every(Boolean)) return [];
    const index = items.indexOf(step);
    const walkDistance = list => {
      if (list.some(s => !Number.isFinite(s.properties.distance) || s.properties.distance < 0)) return null;
      return list.reduce((total, s) => total + s.properties.distance, 0);
    };
    const before = index > 0 ? walkDistance(items.slice(0, index)) : null;
    const after = index + 1 < items.length ? walkDistance(items.slice(index + 1)) : null;
    const lines = items.map(s => ({type: s.properties.type, points: pointList(s.path?.points)}));
    const busPoints = lines[index].points;
    const canCheck = busPoints.length >= 2;
    const approach = canCheck ? distance(start, busPoints[0]) : 750;
    const departure = canCheck ? distance(end, busPoints.at(-1)) : 750;
    return names.map(name => ({
      names: [name], stopNames, board: stopNames[0], alight: stopNames.at(-1), minutes: Math.ceil(props.totalTime / 60),
      before, after, fare: Number.isFinite(props.fare?.value) ? props.fare.value : null,
      lines, hints: busPoints.length >= 2 ? [busPoints[0], busPoints.at(-1)] : null,
      score: props.totalTime + ((before ?? approach) + (after ?? departure)) * .8 + (canCheck ? 0 : 180)
    }));
  }).sort((a, b) => a.score - b.score).filter((candidate, i, all) =>
    all.findIndex(other => other.names[0] === candidate.names[0] &&
      other.stopNames.join('|') === candidate.stopNames.join('|')) === i
  ).slice(0, 5);
}
function busText(b, detail = false) {
  const text = `${b.names.join(' 또는 ')}번 버스. ${b.board} 승차, ${b.alight} 하차. 환승 없이 약 ${b.minutes}분.`;
  if (!detail) return text;
  const meters = value => value === null ? '확인 불가' : `약 ${Math.round(value)}미터`;
  return `${text} 승차 전 도보 ${meters(b.before)}, 하차 후 도보 ${meters(b.after)}.` +
    (b.fare === null ? '' : ` 예상 요금 ${b.fare}원.`) + ' 보행 접근성 정보는 확인되지 않았습니다.';
}
function parseWalk(data, target, approximate) {
  const route = data?.route;
  if (!Array.isArray(route?.legs) || !route.legs.every(leg => Array.isArray(leg.steps))) {
    throw new AppError('도보 경로 형식이 올바르지 않습니다.');
  }
  const steps = route.legs.flatMap(leg => leg.steps).map(step => ({
    points: pointList(step?.path?.points), text: typeof step?.properties?.guidance === 'string' ? step.properties.guidance : '',
    length: step?.properties?.distance
  }));
  const geometry = [];
  const marks = [];
  let total = 0;
  let gap = false;
  for (const step of steps) {
    if (step.points.length < 2) { gap = true; continue; }
    const previous = geometry.at(-1);
    if (previous && distance(previous.point, step.points[0]) > 40) gap = true;
    if (step.text) marks.push({at: total, text: step.text});
    for (const p of step.points) {
      const last = geometry.at(-1);
      const segment = last ? distance(last.point, p) : 0;
      if (last && segment < .1) continue;
      total += segment;
      geometry.push({point: p, at: total});
    }
  }
  if (!geometry.length) throw new AppError('도보 경로에 위치 정보가 없습니다.');
  const trackable = !approximate && !gap && geometry.length >= 2 && distance(geometry.at(-1).point, target.point) <= 40;
  return {steps, geometry, marks, total, target, trackable, approximate, progress: 0,
    step: -1, spoken: new Set(), off: 0, projection: null};
}
function project(walk, q) {
  let best = null;
  let ambiguous = false;
  for (let i = 1; i < walk.geometry.length; i++) {
    const a = walk.geometry[i - 1], b = walk.geometry[i];
    if (b.at < walk.progress - 25 || a.at > walk.progress + 65) continue;
    const k = Math.cos(q[1] * radians);
    const ax = (a.point[0] - q[0]) * k, ay = a.point[1] - q[1];
    const dx = (b.point[0] - a.point[0]) * k, dy = b.point[1] - a.point[1];
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    const at = a.at + t * (b.at - a.at);
    if (at < walk.progress - 25 || at > walk.progress + 65) continue;
    const d = Math.hypot(ax + t * dx, ay + t * dy) * 111195;
    if (best && Math.abs(d - best.d) < 7 && Math.abs(at - best.at) > 30) ambiguous = true;
    if (!best || d < best.d) {
      if (best && best.d - d >= 7) ambiguous = false;
      best = {at, d};
    }
  }
  return ambiguous ? null : best;
}

const app = {
  state: 'IDLE', epoch: 0, session: 0, sequence: 0, jobs: new Map(), target: null, trip: null,
  choices: [], cursor: 0, confirm: null, awaitingQuery: false, lastFix: null, pause: null,
  transition(to, {focusStage = true} = {}) {
    const from = this.state;
    const returning = from === 'PAUSED' && this.pause?.from === to;
    if (!NEXT[from]?.includes(to) && !returning) return false;
    this.epoch++;
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
    gps.stop();
    compass.stop();
    arrivals.stop();
    closeBoarding(false);
    voice.changeStage();
    clearConfirmation();
    this.awaitingQuery = false;
    this.state = to;
    setText('progress', '');
    setText('busLive', '');
    render();
    if (focusStage) focus($('stage'));
    updateWake();
    return true;
  },
  job(name) {
    this.jobs.get(name)?.controller.abort();
    const job = {controller: new AbortController(), epoch: this.epoch, session: this.session, id: ++this.sequence};
    this.jobs.set(name, job);
    const signal = job.controller.signal;
    return {
      signal,
      valid: () => !signal.aborted && this.epoch === job.epoch && this.session === job.session &&
        this.jobs.get(name)?.id === job.id,
      done: () => { if (this.jobs.get(name)?.id === job.id) this.jobs.delete(name); }
    };
  }
};

const activeWalking = () => WALKING.includes(app.state) && app.trip?.walkEnabled;
function currentLeg() {
  const phase = app.state === 'PAUSED' ? app.pause?.from : app.state;
  if (phase === 'WALK_TO_DESTINATION') return app.target;
  const t = app.trip;
  if (t?.verified) return {point: t.verified.stops[0].point, name: t.bus.board};
  return null;
}
function newButton(label, action, secondary = true) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.dataset.action = action;
  button.classList.toggle('secondary', secondary);
  return button;
}
function resultText(index, detailed = false) {
  const row = app.choices[index];
  if (!row) return '';
  return app.state === 'SELECT_BUS' ? busText(row, detailed) : `${row.name}, ${row.address || '주소 확인 불가'}`;
}
function renderResults() {
  const isSelection = ['SELECT_DESTINATION', 'SELECT_BUS'].includes(app.state);
  $('results').hidden = !isSelection;
  $('resultList').replaceChildren();
  if (!isSelection) return;
  const bus = app.state === 'SELECT_BUS';
  setText('resultsCount', `${app.choices.length}개 결과 · ${app.cursor + 1}번째 ${bus ? '경로' : '장소'}`);
  for (const [i] of app.choices.entries()) {
    const li = document.createElement('li');
    const button = newButton(resultText(i), 'select');
    button.dataset.index = String(i);
    button.setAttribute('aria-label', `${i + 1}번 ${bus ? '경로' : '장소'}: ${resultText(i)}`);
    if (i === app.cursor) button.setAttribute('aria-current', 'true');
    li.append(button);
    $('resultList').append(li);
  }
}
function renderActions() {
  const rows = {
    SEARCHING: [['취소', 'cancel']],
    SELECT_DESTINATION: [['취소', 'cancel']],
    SELECT_BUS: [['검색한 목적지 확인', 'routeDetail'], ['취소', 'cancel']],
    READY: [['승차 정류장 안내 시작', 'start'], ['정류장 도착 확인', 'confirmStop'], ['정류장 다시 확인', 'resolve'], ['경로 자세히 듣기', 'routeDetail']],
    WALK_TO_STOP: [['정류장 도착 확인', 'confirmStop'], ['방향 확인', 'direction'], ['다음 안내', 'nextStep'], ['안내 일시 중지', 'pause'], ['경로 다시 검색', 'reroute']],
    VERIFY_STOP: [['정류장 도착 확인', 'confirmStop'], ['정류장 정보', 'routeDetail'], ['안내 일시 중지', 'pause']],
    WAIT_BUS: [['버스 도착 정보', 'arrival'], ['탑승 도움 요청', 'boardingHelp'], ['버스 탑승 확인', 'board'], ['안내 일시 중지', 'pause']],
    RIDING_BUS: [['남은 정류장', 'remaining'], ['하차 준비', 'prepare'], ['하차 확인', 'alightCheck'], ['안내 일시 중지', 'pause']],
    PREPARE_ALIGHT: [['남은 정류장', 'remaining'], ['하차 확인', 'alightCheck'], ['안내 일시 중지', 'pause']],
    VERIFY_ALIGHT: [['하차 완료', 'alight'], ['아직 탑승 중', 'stillRiding'], ['남은 정류장', 'remaining'], ['안내 일시 중지', 'pause']],
    WALK_TO_DESTINATION: [
      ...(!app.trip?.walkEnabled ? [['목적지 안내 시작', 'start']] : [['방향 확인', 'direction']]),
      ['다음 안내', 'nextStep'], ['경로 다시 검색', 'reroute'], ['안내 일시 중지', 'pause']
    ],
    PAUSED: [['안내 재개', 'resume'],
      ...(app.pause?.from === 'WALK_TO_STOP' ? [['정류장 도착 확인', 'confirmStop']] : []),
      ...(WALKING.includes(app.pause?.from) ? [['경로 다시 검색', 'reroute'], ['다음 안내', 'nextStep']] : [])],
    COMPLETED: [['목적지 검색', 'searchPrompt']],
    IDLE: [['목적지 검색', 'searchPrompt'], ...(app.target ? [['경로 다시 검색', 'reroute']] : [])]
  };
  const actions = [...(rows[app.state] || [])];
  if (app.trip?.allowApprox && (WALKING.includes(app.state) || WALKING.includes(app.pause?.from))) {
    actions.push(['참고용 도보 경로 조회', 'approximate']);
  }
  if (TRIP.includes(app.state)) actions.push(['안내 종료', 'end']);
  const existing = $('actions');
  if (existing.dataset.layout === JSON.stringify(actions)) return;
  existing.dataset.layout = JSON.stringify(actions);
  const focused = existing.contains(document.activeElement) ? document.activeElement.dataset.action : null;
  existing.replaceChildren(...actions.map(([label, action], i) => newButton(label, action, i !== 0)));
  if (focused) focus(Array.from(existing.children).find(el => el.dataset.action === focused) || $('stage'));
}
function renderWalk() {
  const walk = app.trip?.walk;
  $('walkDetails').hidden = !walk;
  $('walkSteps').replaceChildren();
  if (!walk) return;
  for (const [i, step] of walk.steps.entries()) {
    if (!step.text) continue;
    const item = document.createElement('li');
    const button = newButton(stepDescription(step, i), 'walkStep');
    button.dataset.index = String(i);
    item.append(button);
    $('walkSteps').append(item);
  }
}
function renderSummary() {
  const t = app.trip;
  if (!t) {
    setText('routeSummary', app.target ? '목적지: ' + app.target.name + ', ' + (app.target.address || '주소 확인 불가') : '');
    return;
  }
  const official = t.verified;
  const selectedBus = official ? official.busNumber + '번. ' : '';
  const verified = official
    ? `승차 정류장 번호 ${official.arsId.split('').join(' ')}. 다음 정류장 ${official.stops[1].name} 방면.`
    : (t.verificationMessage || '공식 승차 정류장과 운행 방향을 확인하는 중입니다.');
  setText('routeSummary', selectedBus + busText(t.bus) + ' ' + verified);
}
function render() {
  setText('stage', STAGE[app.state]);
  renderSummary();
  renderResults();
  renderActions();
  renderWalk();
}
function clearConfirmation() {
  app.confirm = null;
  $('confirmation').hidden = true;
  $('confirmActions').replaceChildren();
}
function askConfirmation(text, yes, no = () => say('기존 안내를 계속합니다.')) {
  app.confirm = {yes, no};
  $('confirmation').hidden = false;
  setText('confirmText', text);
  $('confirmActions').replaceChildren(
    newButton('확인', 'yes', false), newButton('취소', 'no')
  );
  focus($('confirmHeading'));
  say(text);
}
function answerConfirmation(yes) {
  if (!app.confirm) return false;
  const prompt = app.confirm;
  clearConfirmation();
  focus($('stage'));
  (yes ? prompt.yes : prompt.no)();
  return true;
}

function releaseTrip() {
  app.session++;
  app.target = null;
  app.trip = null;
  app.pause = null;
  app.choices = [];
  app.cursor = 0;
  app.lastFix = null;
  if (mapView.user) { mapView.user.setMap(null); mapView.user = null; }
}
function finishTrip(text = '이동 안내를 종료했습니다.') {
  const to = TRIP.includes(app.state) ? 'COMPLETED' : 'IDLE';
  if (!NEXT[app.state].includes(to)) return say(text);
  stopRecognition();
  releaseTrip();
  app.transition(to);
  mapView.draw();
  say(text, {priority: 0});
}
function searchRequested(raw) {
  const query = String(raw || '').trim().slice(0, 100);
  if (!query) return dispatch('searchPrompt');
  if (TRIP.includes(app.state)) {
    askConfirmation(`현재 안내를 종료하고 ${query} 검색을 시작할까요?`, () => {
      finishTrip();
      searchPlace(query);
    });
    return;
  }
  searchPlace(query);
}
async function searchPlace(query) {
  if (app.state !== 'SEARCHING') {
    releaseTrip();
    app.transition('SEARCHING');
  } else {
    releaseTrip();
    voice.changeStage();
    render();
  }
  mapView.draw();
  const job = app.job('search');
  $('destination').value = query;
  say(query + ' 검색 중입니다.');
  try {
    await mapView.initialize();
    if (!job.valid()) return;
    const rows = await mapView.service(job.signal, done => mapView.places.keywordSearch(query, done));
    if (!job.valid()) return;
    app.choices = rows.flatMap(row => {
      const point = coord(row.x, row.y);
      return point && typeof row.place_name === 'string' && row.place_name.trim()
        ? [{name: row.place_name.trim(), address: row.road_address_name || row.address_name || '', point}] : [];
    }).slice(0, 5);
    if (!app.choices.length) {
      app.transition('IDLE');
      return say('검색 결과가 없습니다. 다른 장소명이나 주소를 입력해 주세요.');
    }
    app.transition('SELECT_DESTINATION');
    say(`목적지 ${app.choices.length}개를 찾았습니다. 첫 번째 결과, ${resultText(0)}. 원하는 결과 번호를 말하거나 선택하세요.`);
  } catch (error) {
    if (!job.valid()) return;
    app.transition('IDLE');
    say(messageOf(error, '목적지 검색에 실패했습니다.'), {priority: 1});
  } finally { job.done(); }
}
async function findBus() {
  if (!app.target) return say('먼저 목적지를 선택해 주세요.');
  if (app.state !== 'SEARCHING' && !app.transition('SEARCHING')) return;
  const job = app.job('bus');
  say(`${app.target.name}, ${app.target.address || '주소 확인 불가'}. 이 목적지까지 환승 없는 버스 경로를 검색합니다.`);
  try {
    const fix = await locateOnce(job.signal, LIMIT.busAccuracy);
    if (!job.valid()) return;
    app.lastFix = fix;
    mapView.updateUser(fix.point);
    if (fix.accuracy > LIMIT.routeAccuracy) throw new AppError(`위치 오차가 약 ${Math.round(fix.accuracy)}미터입니다. 위치를 확인한 뒤 경로를 다시 검색해 주세요.`);
    const result = await api(routeParams('bus', fix.point, app.target.point), job.signal);
    if (!job.valid()) return;
    app.choices = parseBus(result.data, fix.point, app.target.point);
    app.cursor = 0;
    if (!app.choices.length) throw new AppError('환승 없는 버스 경로를 찾지 못했습니다. 다른 목적지를 검색해 주세요.');
    app.transition('SELECT_BUS');
    say(`환승 없는 버스 경로 ${app.choices.length}개입니다. 첫 번째 경로. ${resultText(0)} 원하는 경로 번호를 말하거나 선택하세요.`);
  } catch (error) {
    if (!job.valid()) return;
    app.transition('IDLE');
    say(messageOf(error, '버스 경로를 검색하지 못했습니다.'), {priority: 1});
  } finally { job.done(); }
}
function routeParams(action, start, end) {
  return {action, start_x: start[0], start_y: start[1], end_x: end[0], end_y: end[1]};
}
function selectResult(i) {
  if (!['SELECT_DESTINATION', 'SELECT_BUS'].includes(app.state) || !app.choices[i]) return say('선택할 수 있는 해당 번호가 없습니다.');
  if (app.state === 'SELECT_DESTINATION') {
    const target = app.choices[i];
    return askConfirmation(`목적지가 ${target.name}, ${target.address || '주소 확인 불가'} 맞나요?`, () => {
      app.target = target;
      mapView.draw();
      findBus();
    }, () => say('다른 목적지 검색 결과를 선택해 주세요.'));
  }
  app.trip = {
    bus: app.choices[i], verified: null, verificationMessage: '', walk: null, walkEnabled: false,
    allowApprox: false, ride: null, lastReroute: 0, unaligned: 0
  };
  app.transition('READY');
  mapView.draw();
  say(busText(app.trip.bus) + ' 공식 정류장과 운행 방향을 확인 중입니다. 이동은 안내 시작을 요청하면 진행합니다.');
  resolveStop();
}
function busNumberKey(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s*\((?:심야|출근|퇴근)\)\s*$/u, '')
    .replace(/번$/u, '').replace(/[^가-힣a-zA-Z0-9()\-]/g, '').toLowerCase();
}
function validResolution(result, bus) {
  const route = result.route;
  if (!route || !/^\d{5}$/.test(route.arsId) || !/^\d+$/.test(route.routeId) || !/^\d+$/.test(route.stationId) ||
      typeof route.busNumber !== 'string' || busNumberKey(route.busNumber) !== busNumberKey(bus.names[0]) ||
      !Array.isArray(route.stops) || route.alightIndex !== bus.stopNames.length - 1 ||
      route.alightIndex < 1 || route.alightIndex >= route.stops.length) return null;
  const stops = route.stops.map(s => ({name: s.name, id: s.id, order: s.order, point: coord(s.x, s.y)}));
  if (stops.some((s, i) => !s.name || !s.point || !/^\d+$/.test(s.id) || !Number.isInteger(s.order) ||
      (i > 0 && s.order !== stops[i - 1].order + 1) ||
      (i <= route.alightIndex && normalize(s.name) !== normalize(bus.stopNames[i]))) ||
      stops[0].id !== route.stationId || stops[0].order !== route.order) return null;
  return {...route, stops};
}
async function resolveStop() {
  if (app.state !== 'READY' || !app.trip) return;
  const t = app.trip;
  if (!t.bus.hints) {
    t.verificationMessage = '경로에 비교할 정류장 위치가 없어 공식 정류장을 확인할 수 없습니다. 현장에서 정류장과 운행 방향을 확인해 주세요.';
    renderSummary();
    return say(t.verificationMessage, {priority: 1});
  }
  const job = app.job('resolve');
  const [board, alight] = t.bus.hints;
  try {
    const result = await api({
      action: 'resolve', buses: JSON.stringify(t.bus.names), stops: JSON.stringify(t.bus.stopNames),
      bx: board[0], by: board[1], ax: alight[0], ay: alight[1]
    }, job.signal);
    if (!job.valid()) return;
    const verified = validResolution(result, t.bus);
    if (!verified) throw new AppError('공식 정류장 정보를 확인하려면 Google Apps Script를 업데이트해 주세요.');
    t.verified = verified;
    t.verificationMessage = '';
    renderSummary();
    mapView.draw();
    say(`${verified.busNumber}번. ${t.bus.board}, 정류장 번호 ${verified.arsId.split('').join(' ')}. 다음 정류장은 ${verified.stops[1].name}입니다. 원하는 경우 승차 정류장 안내를 시작하세요.`, {priority: 1});
  } catch (error) {
    if (!job.valid()) return;
    t.verificationMessage = messageOf(error, '공식 정류장과 운행 방향을 확인하지 못했습니다.') +
      ' 실제 정류장과 버스 운행 방향을 확인해 주세요.';
    renderSummary();
    say(t.verificationMessage, {priority: 1});
  } finally { job.done(); }
}

function startGuidance() {
  const t = app.trip;
  if (app.state === 'READY') {
    if (!t.verified) return say('공식 승차 정류장 위치가 확인되지 않아 도보 안내를 시작할 수 없습니다. 정류장을 직접 확인한 뒤 정류장 도착 확인을 이용하세요.', {priority: 1});
    app.transition('WALK_TO_STOP');
    t.walkEnabled = true;
    updateWake();
    say('승차 정류장 안내를 시작합니다. 주변 상황을 직접 확인해 주세요.');
    loadWalk();
  } else if (app.state === 'WALK_TO_DESTINATION') {
    if (t.walkEnabled) return say('목적지 자동 안내가 진행 중입니다.');
    t.walkEnabled = true;
    renderActions();
    updateWake();
    say('목적지 도보 안내를 시작합니다. 현재 위치에서 경로를 다시 확인합니다.');
    loadWalk();
  } else say('현재 단계에서 안내를 새로 시작할 수 없습니다. 현재 이동 상태를 확인해 주세요.');
}
function stepDescription(step, i) {
  const length = Number.isFinite(step.length) && step.length >= 0 ? ` 약 ${Math.round(step.length)}미터.` : '';
  return `${i + 1}번째 도보 경로. ${step.text || '상세 안내 없음'}.${length}`;
}
function readStep(index) {
  const walk = app.trip?.walk;
  if (!walk || walk.approximate) return say('수동으로 읽을 수 있는 정확한 도보 경로가 없습니다.');
  const start = Number.isInteger(index) ? index : walk.step + 1;
  const i = walk.steps.findIndex((step, j) => j >= start && step.text);
  if (i === -1) return say('마지막 도보 경로입니다. 실제 도착 여부를 확인해 주세요.');
  walk.step = i;
  say(stepDescription(walk.steps[i], i) + ' 주변 상황과 신호를 직접 확인해 주세요.',
    {priority: 2, kind: 'move', repeat: true});
}
async function loadWalk({approximate = false, fromFix = null} = {}) {
  const t = app.trip;
  const target = currentLeg();
  if (!t || !target) return say('도보 목표 위치를 확인하지 못했습니다.', {priority: 1});
  const job = app.job('walk');
  t.unaligned = 0;
  if (t.walkEnabled) {
    gps.stop();
    compass.stop();
  }
  t.allowApprox = false;
  renderActions();
  try {
    const fix = fromFix || await locateOnce(job.signal);
    if (!job.valid()) return;
    app.lastFix = fix;
    mapView.updateUser(fix.point);
    if (fix.accuracy > LIMIT.routeAccuracy && !approximate) {
      t.allowApprox = true;
      throw new AppError(`현재 위치 오차가 약 ${Math.round(fix.accuracy)}미터입니다. 위치를 확인하거나 참고용 경로를 조회해 주세요.`, 'POSITION');
    }
    if (distance(fix.point, target.point) + fix.accuracy <= LIMIT.approach && !approximate && t.walkEnabled) {
      t.walk = null;
      if (app.state === 'WALK_TO_STOP') {
        gps.start('walk');
        say('승차 정류장 주변으로 보입니다. 위치를 다시 확인하는 중입니다.', {priority: 2});
        return;
      }
      gps.start('walk');
      return say('목적지 주변으로 보입니다. 위치를 다시 확인하는 중입니다.', {priority: 2});
    }
    const result = await api(routeParams('walk', fix.point, target.point), job.signal);
    if (!job.valid()) return;
    t.walk = parseWalk(result.data, target, approximate);
    if (t.walk.trackable && distance(t.walk.geometry[0].point, fix.point) > 40) t.walk.trackable = false;
    renderWalk();
    mapView.draw();
    const summary = `${target.name}까지 도보 경로 약 ${Math.round(t.walk.total)}미터입니다.`;
    if (approximate) {
      renderActions();
      updateWake();
      return say('위치 오차가 큰 참고용 경로입니다. ' + summary, {priority: 1});
    }
    if (!t.walk.trackable && t.walkEnabled) {
      pauseGuidance('route', '연속된 도보 경로를 확인하지 못했습니다. 안내를 일시 중지합니다. 수동 경로 확인이나 경로 다시 검색을 이용해 주세요.');
      return;
    }
    say(summary + (t.walkEnabled ? '' : ' 원할 때 목적지 안내 시작을 요청하세요.'), {priority: 2, kind: 'move'});
    if (t.walkEnabled) {
      gps.start('walk');
      compass.attachIfAllowed();
    }
  } catch (error) {
    if (!job.valid()) return;
    const text = messageOf(error, '도보 경로를 확인하지 못했습니다.');
    if (t.walkEnabled) pauseGuidance('route', text + ' 도보 안내를 일시 중지합니다.');
    else say(text, {priority: 1});
  } finally { job.done(); }
}

const gps = {
  watch: null, timer: null, mode: null, token: 0, previous: null, good: 0, started: 0, sampled: 0, atTarget: 0, lastGood: 0,
  start(mode, seed = null) {
    this.stop();
    this.mode = mode;
    this.started = Date.now();
    this.previous = seed;
    this.lastGood = seed?.time || 0;
    if (!navigator.geolocation) return this.fail(geoMessage(), true);
    const token = this.token;
    this.watch = navigator.geolocation.watchPosition(raw => {
      if (this.token === token) this.update(raw);
    }, error => {
      if (this.token === token) this.fail(geoMessage(error), error.code === 1);
    }, {enableHighAccuracy: true, maximumAge: 0, timeout: LIMIT.fixAge});
    this.timer = setInterval(() => {
      if (Date.now() - (this.lastGood || this.started) > LIMIT.fixAge) this.fail('위치 갱신이 중단되었습니다.');
    }, 1200);
  },
  stop() {
    this.token++;
    if (this.watch !== null) navigator.geolocation?.clearWatch(this.watch);
    clearInterval(this.timer);
    this.watch = this.timer = this.mode = this.previous = null;
    this.good = this.sampled = this.lastGood = this.atTarget = 0;
  },
  fail(detail, permission = false) {
    this.good = this.atTarget = 0;
    if (app.trip?.walk) {
      app.trip.walk.off = 0;
      app.trip.walk.projection = null;
    }
    if (app.trip?.ride) app.trip.ride.candidate = null;
    if (app.state === 'PAUSED') {
      if (permission && app.pause?.reason === 'gps') {
        app.pause.reason = 'permission';
        this.stop();
        say(detail, {priority: 0});
      }
      return;
    }
    const text = '현재 위치를 정확하게 확인할 수 없어 이동 안내를 일시 중지합니다. 안전한 곳에서 위치가 확인될 때까지 기다려 주세요.';
    pauseGuidance(permission ? 'permission' : 'gps', text + (detail ? ' ' + detail : ''));
  },
  update(raw) {
    const fix = readFix(raw);
    const riding = this.mode === 'bus';
    const limit = riding ? LIMIT.busAccuracy : LIMIT.walkAccuracy;
    const speed = riding ? LIMIT.busSpeed : LIMIT.walkSpeed;
    if (!fix || fix.accuracy > limit) return this.fail(fix ? `위치 오차 약 ${Math.round(fix.accuracy)}미터입니다.` : '최근 위치를 확인할 수 없습니다.');
    if (this.previous && fix.time <= this.previous.time) return;
    if (this.previous && fix.time - this.previous.time > LIMIT.fixAge) {
      // The position after a gap can start a new sample run, but cannot advance the old route.
      this.fail('위치가 다시 들어왔습니다. 이어지는 위치를 확인합니다.');
      if (app.state === 'PAUSED' && app.pause?.reason === 'gps') this.previous = fix;
      return;
    }
    if (!compareSpeed(this.previous, fix, speed)) return this.fail('위치가 비정상적으로 크게 바뀌었습니다.');
    this.previous = fix;
    this.lastGood = fix.time;
    app.lastFix = fix;
    mapView.updateUser(fix.point);
    if (fix.time - this.sampled < LIMIT.sampleGap) return;
    this.sampled = fix.time;
    if (++this.good < LIMIT.recoveryFixes) return;
    if (app.state === 'PAUSED') {
      if (app.pause?.reason === 'gps') resumeGuidance(fix);
      return;
    }
    if (riding) trackRide(fix);
    else if (activeWalking()) trackWalk(fix);
  }
};

function pauseGuidance(reason, text) {
  if (!TRIP.includes(app.state) || app.state === 'PAUSED') {
    if (reason === 'user') say(app.state === 'PAUSED' ? '이미 일시 중지 중입니다.' : '일시 중지할 이동 안내가 없습니다.');
    return;
  }
  const from = app.state;
  const mode = RIDING.includes(from) ? 'bus' : 'walk';
  stopRecognition();
  app.pause = {from, reason, mode};
  app.transition('PAUSED', {focusStage: reason === 'user'});
  if (reason === 'gps' && !document.hidden) gps.start(mode);
  say(text, {priority: 0, kind: 'important'});
}
function resumeGuidance(fix = null) {
  if (app.state !== 'PAUSED' || !app.pause) return say('재개할 안내가 없습니다.');
  if (document.hidden) return;
  const saved = app.pause;
  const t = app.trip;
  if (!fix && ['gps', 'permission', 'background'].includes(saved.reason) &&
      ((RIDING.includes(saved.from) && t.verified) || (WALKING.includes(saved.from) && t.walkEnabled))) {
    if (gps.watch !== null) return say('연속 위치를 다시 확인하고 있습니다.');
    saved.reason = 'gps';
    gps.start(saved.mode);
    return say('연속 위치를 다시 확인한 뒤 안내를 재개합니다.');
  }
  if (fix && WALKING.includes(saved.from) && t.walkEnabled && t.walk) {
    const hit = project(t.walk, fix.point);
    if (!hit || hit.d > Math.max(22, fix.accuracy)) {
      gps.stop();
      saved.reason = 'route';
      say('현재 위치가 다시 확인되었습니다. 기존 도보 경로와 현재 위치를 연결할 수 없습니다. 경로 다시 검색을 이용해 주세요.', {priority: 0});
      return;
    }
    t.walk.projection = hit;
    t.walk.off = 0;
  }
  if (t.ride) {
    if (fix && t.verified) {
      const expected = t.verified.stops[t.ride.index + 1];
      const last = t.verified.stops[t.ride.index];
      t.ride.uncertain = ![last, expected].some(stop => stop && distance(stop.point, fix.point) <= LIMIT.busStopRadius);
    } else t.ride.uncertain = true;
    t.ride.candidate = null;
  }
  app.transition(saved.from, {focusStage: !fix});
  app.pause = null;
  const lead = fix ? '현재 위치가 다시 확인되었습니다. ' :
    saved.reason === 'background' ? '화면이 다시 활성화되어 안내를 재개합니다. 잠금 중에는 위치를 추적하지 못할 수 있습니다. ' : '안내를 재개합니다. ';
  say(lead + phaseText(), {priority: 1, kind: 'important'});
  if (saved.from === 'READY' && !t.verified) resolveStop();
  if (saved.from === 'WAIT_BUS') arrivals.refresh(false);
  if (RIDING.includes(saved.from) && t.verified) gps.start('bus', fix);
  if (WALKING.includes(saved.from) && t.walkEnabled) {
    if (t.walk?.trackable) { gps.start('walk', fix); compass.attachIfAllowed(); }
    else if (fix && !t.walk && currentLeg() && isNear(fix, currentLeg().point)) gps.start('walk', fix);
    else loadWalk({fromFix: fix});
  }
}
function isNear(fix, point) {
  const d = distance(fix.point, point);
  // The uncertainty circle must fit within the approach radius for an automatic prompt.
  return d + fix.accuracy <= LIMIT.approach;
}
function trackWalk(fix) {
  const t = app.trip;
  const walk = t.walk;
  const target = currentLeg();
  if (!target) return;
  const hit = walk?.trackable ? project(walk, fix.point) : null;
  const near = isNear(fix, target.point);
  const aligned = !walk || (hit && hit.d <= Math.max(18, fix.accuracy) && walk.total - hit.at <= LIMIT.approach);
  if (near && aligned) {
    if (++gps.atTarget < LIMIT.stopFixes) return;
    if (app.state === 'WALK_TO_STOP') {
      t.walkEnabled = false;
      app.transition('VERIFY_STOP', {focusStage: false});
      say('승차 정류장 주변에 접근했습니다. 실제 정류장과 버스 운행 방향을 확인해 주세요. 확인한 뒤 정류장 도착 확인을 이용하세요.', {priority: 1, kind: 'move'});
    } else {
      finishTrip('목적지 주변에 접근했습니다. 정확한 입구와 실제 도착 여부를 확인해 주세요.');
    }
    return;
  }
  gps.atTarget = 0;
  if (!walk?.trackable) {
    if (++t.unaligned >= LIMIT.stopFixes) pauseGuidance('route', '현재 위치를 도보 경로와 연결할 수 없어 안내를 일시 중지합니다. 경로를 다시 검색해 주세요.');
    return;
  }
  if (!hit || hit.d > Math.max(18, fix.accuracy)) {
    walk.projection = null;
    if (++walk.off === 2) say('현재 위치를 보행 경로에 맞추기 어렵습니다. 주변을 직접 확인해 주세요.', {priority: 1, kind: 'move'});
    if (walk.off >= 3) {
      if (Date.now() - t.lastReroute > LIMIT.rerouteGap) {
        t.lastReroute = Date.now();
        say('현재 위치에서 도보 경로를 다시 확인합니다.', {priority: 1});
        loadWalk({fromFix: fix});
      } else {
        pauseGuidance('route', '보행 경로가 불확실하여 안내를 일시 중지합니다. 현재 위치를 확인하고 경로를 다시 검색해 주세요.');
      }
    }
    return;
  }
  walk.off = 0;
  walk.projection = hit;
  walk.progress = Math.max(walk.progress, hit.at);
  const remaining = Math.max(0, walk.total - walk.progress);
  setText('progress', `남은 도보 경로 약 ${Math.round(remaining)}m · 위치 오차 약 ${Math.round(fix.accuracy)}m`);
  if (voice.blocked) return;
  const index = walk.marks.findIndex(mark => mark.at >= walk.progress - 10);
  const cue = walk.marks[index];
  if (!cue) return;
  const toCue = Math.max(0, cue.at - walk.progress);
  const band = toCue <= 15 ? 15 : toCue <= 40 ? 40 : toCue <= 100 ? 100 : 0;
  if (band && !walk.spoken.has(`${index}:${band}`)) {
    walk.spoken.add(`${index}:${band}`);
    say(`경로 안내 지점까지 약 ${Math.round(toCue)}미터. ${cue.text}. 주변 상황과 신호를 직접 확인해 주세요.`,
      {priority: 2, kind: 'move', ttl: 16000});
  }
}
function confirmStop() {
  const phase = app.state === 'PAUSED' ? app.pause?.from : app.state;
  if (!['READY', 'WALK_TO_STOP', 'VERIFY_STOP'].includes(phase)) return say('승차 정류장 안내 단계에서 확인할 수 있습니다.');
  const t = app.trip;
  const expected = t.verified
    ? `${t.bus.board} 정류장, 번호 ${t.verified.arsId.split('').join(' ')}. ${t.verified.stops[1].name} 방면.`
    : `${t.bus.board} 정류장. 앱에서 정류장 번호와 운행 방향을 확인하지 못했습니다.`;
  askConfirmation(expected + ' 실제 정류장과 운행 방향을 직접 확인했나요?', () => {
    if (app.state === 'PAUSED') {
      app.transition(phase, {focusStage: false});
      app.pause = null;
    }
    t.walkEnabled = false;
    t.walk = null;
    app.transition('WAIT_BUS');
    mapView.draw();
    say('정류장 확인을 기록했습니다. 실제 차량 번호와 방향을 확인한 뒤 탑승을 알려 주세요.', {priority: 1, kind: 'important'});
    if (t.verified) arrivals.schedule(1200);
    else say('검증된 정류장 정보가 없어 실시간 도착 정보를 확인할 수 없습니다.', {priority: 2, kind: 'arrival'});
  });
}

const arrivals = {
  timer: null, expires: null, busy: false, requested: false, generation: 0, lastNotice: '', lastEta: null, lastState: '',
  stop() {
    clearTimeout(this.timer);
    clearTimeout(this.expires);
    this.expires = this.timer = null;
    this.generation++;
    this.busy = this.requested = false;
    this.lastNotice = this.lastState = '';
    this.lastEta = null;
  },
  schedule(ms) {
    clearTimeout(this.timer);
    if (app.state === 'WAIT_BUS' && app.trip?.verified && !document.hidden) {
      this.timer = setTimeout(() => this.refresh(false), ms);
    }
  },
  async refresh(explicit) {
    if (app.state !== 'WAIT_BUS' && !(explicit && ['READY', 'WALK_TO_STOP', 'VERIFY_STOP'].includes(app.state))) {
      return say('승차 안내 또는 버스 대기 단계에서 실시간 도착 정보를 확인할 수 있습니다.');
    }
    const t = app.trip;
    const route = t.verified;
    if (!route) return say('확인된 정류장 번호와 노선이 없어 실시간 도착 정보를 확인할 수 없습니다.', {priority: 1});
    if (document.hidden) return;
    this.requested ||= explicit;
    if (this.busy) return;
    this.busy = true;
    clearTimeout(this.timer);
    clearTimeout(this.expires);
    const generation = this.generation;
    const job = app.job('arrival');
    let next = LIMIT.arrivalPoll;
    setText('busLive', '실시간 도착 정보 확인 중');
    try {
      const data = await api({
        action: 'arrival', routeId: route.routeId, stationId: route.stationId,
        arsId: route.arsId, order: route.order
      }, job.signal);
      if (!job.valid()) return;
      const now = Date.now();
      if (data.valid !== true || !Number.isFinite(data.queriedAt) || data.queriedAt > now + 5000 ||
          now - data.queriedAt > LIMIT.arrivalAge || !Number.isFinite(data.observedAt) ||
          data.observedAt > now + 5000 || now - data.observedAt > LIMIT.arrivalAge ||
          data.routeId !== route.routeId || data.stationId !== route.stationId ||
          data.arsId !== route.arsId || data.order !== route.order ||
          typeof data.busNumber !== 'string' || busNumberKey(data.busNumber) !== busNumberKey(route.busNumber) ||
          !data.arrival || typeof data.arrival.message !== 'string' ||
          !['scheduled', 'approaching', 'atStop', 'unknown'].includes(data.arrival.status)) {
        throw new AppError('최신 도착 정보와 정류장·노선 일치 여부를 확인하지 못했습니다.', 'STALE');
      }
      const {status, message, seconds} = data.arrival;
      const eta = Number.isFinite(seconds) && seconds > 0 ? seconds : null;
      const bucket = status === 'atStop' ? 'atStop' : status === 'approaching' ? 'approaching' :
        eta !== null && eta <= 75 ? 'soon' : eta !== null ? `eta:${Math.ceil(eta / 180)}` : `info:${message}`;
      const jumped = eta !== null && this.lastEta !== null && eta - this.lastEta >= 90;
      const special = bucket === 'soon' || bucket === 'approaching' || bucket === 'atStop';
      let spoken = `${route.busNumber}번, ${route.stops[1].name} 방면. ${message}.`;
      if (bucket === 'soon') spoken = `${route.busNumber}번 버스가 약 1분 안에 도착할 수 있습니다. ${message}.`;
      if (bucket === 'atStop' || bucket === 'approaching') {
        spoken = `서울시 안내에 따르면 ${route.busNumber}번 버스가 ${bucket === 'atStop' ? '정류장에 도착했습니다' : '정류장에 접근 중입니다'}. 앞에 있는 차량의 번호와 방향을 직접 확인해 주세요.`;
      }
      if (jumped) spoken = '도착 예정 시간이 늘어났습니다. ' + spoken;
      if (data.arrival.lowFloor === true) spoken += ' 서울시 정보에 따르면 첫 번째 차량은 저상버스입니다.';
      if (special) next = LIMIT.arrivalNearPoll;
      setText('busLive', `${spoken} · 조회 ${new Date(data.queriedAt).toLocaleTimeString('ko-KR', {timeZone: 'Asia/Seoul'})}`);
      if (this.requested || jumped || bucket !== this.lastState) {
        voice.remove('arrival');
        say(spoken, {priority: special ? 1 : 2, kind: 'arrival', ttl: LIMIT.arrivalAge - (now - data.observedAt), repeat: this.requested});
      }
      this.expires = setTimeout(() => {
        voice.remove('arrival');
        voice.last.arrival = null;
        setText('busLive', '도착 정보의 유효 시간이 지났습니다. 최신 정보를 다시 조회해 주세요.');
        if ($('status').textContent === spoken) setText('status', $('busLive').textContent);
      }, Math.max(0, LIMIT.arrivalAge - (Date.now() - data.observedAt)));
      this.lastState = bucket;
      this.lastNotice = '';
      this.lastEta = eta;
    } catch (error) {
      if (!job.valid()) return;
      next = error.code === 'LIMIT' ? LIMIT.arrivalLimitPoll : LIMIT.arrivalErrorPoll;
      const text = '실시간 버스 도착 정보 확인 불가. ' + messageOf(error, '연결 상태를 확인해 주세요.');
      voice.remove('arrival');
      voice.last.arrival = null;
      setText('busLive', text);
      if (this.requested || this.lastNotice !== text) say(text, {priority: 1, kind: 'arrival', repeat: this.requested});
      this.lastNotice = text;
      this.lastState = '';
      this.lastEta = null;
    } finally {
      job.done();
      if (generation === this.generation) {
        this.busy = this.requested = false;
        this.schedule(next);
      }
    }
  }
};

function boardingHelp() {
  if (app.state !== 'WAIT_BUS') return say('버스 대기 단계에서 탑승 도움을 요청할 수 있습니다.');
  const trip = app.trip;
  const number = trip.verified?.busNumber || trip.bus.names[0];
  const text = `저는 시각장애인입니다. ${number}번 버스에 탑승하려고 합니다. 도움을 부탁드립니다.`;
  setText('boardingText', text);
  $('boardingHelp').hidden = false;
  focus($('boardingHeading'));
  say(text, {priority: 1, kind: 'boarding', force: true, repeat: true});
}
function closeBoarding(restore = true) {
  const visible = !$('boardingHelp').hidden;
  $('boardingHelp').hidden = true;
  voice.remove('boarding');
  if (visible && restore) focus($('actions').querySelector('[data-action="boardingHelp"]'));
}
function board() {
  if (app.state !== 'WAIT_BUS') return say('정류장과 실제 차량을 확인한 뒤 탑승을 알려 주세요.');
  const t = app.trip;
  t.ride = {index: 0, candidate: null, uncertain: !t.verified, verifiedProgress: false,
    warnedSkip: false, verifyFrom: 'RIDING_BUS'};
  app.transition('RIDING_BUS');
  if (t.verified?.alightIndex === 1) {
    app.transition('PREPARE_ALIGHT', {focusStage: false});
  }
  say('탑승 확인을 기록했습니다. ' + (t.verified?.alightIndex === 1 ? '다음 정류장이 하차 목표입니다. ' : '') +
    `목표 하차 정류장은 ${t.bus.alight}입니다. 차량 안내 방송을 함께 확인해 주세요.` +
    (t.verified ? '' : '공식 정류장 순서를 확인하지 못해 남은 정류장 수를 안내할 수 없습니다.'), {priority: 1, kind: 'important'});
  if (t.verified) gps.start('bus');
}
function ridePhase(state, preserve = true) {
  const seed = gps.previous;
  const t = app.trip;
  const tracking = gps.mode === 'bus';
  if (!app.transition(state, {focusStage: !preserve})) return false;
  if (tracking && t.verified) gps.start('bus', seed);
  return true;
}
function prepareAlight(automatic = false) {
  if (!RIDING.includes(app.state)) return say('버스에 탑승한 상태에서 하차 준비를 확인할 수 있습니다.');
  const t = app.trip;
  if (app.state === 'RIDING_BUS') ridePhase('PREPARE_ALIGHT', automatic);
  const where = automatic
    ? (t.ride.index === 0 ? '다음 정류장이 목표 하차 정류장입니다. ' : '노선 순서와 현재 위치를 기준으로 다음 정류장이 목표 하차 정류장으로 추정됩니다. ')
    : '';
  say(where + `하차 목표는 ${t.bus.alight}입니다. 차량 안내 방송과 실제 정류장을 확인해 주세요.`, {priority: 1, kind: 'move'});
}
function askAlight() {
  if (!RIDING.includes(app.state)) return say('버스 탑승 이후에 하차를 확인할 수 있습니다.');
  if (app.state !== 'VERIFY_ALIGHT') {
    app.trip.ride.verifyFrom = app.state;
    ridePhase('VERIFY_ALIGHT', false);
  }
  say('버스에서 실제로 내렸다면 하차 완료를 선택하거나 내렸어라고 말해 주세요.', {priority: 1});
}
function alight() {
  if (!RIDING.includes(app.state)) return say('버스 탑승 이후에 하차를 확인할 수 있습니다.');
  const t = app.trip;
  t.walk = null;
  t.walkEnabled = false;
  t.allowApprox = false;
  app.transition('WALK_TO_DESTINATION');
  say(`하차 확인을 기록했습니다. ${app.target.name}까지 도보 경로를 확인할게요. 이동 안내는 목적지 안내 시작을 선택하면 진행합니다.`, {priority: 1, kind: 'important'});
  loadWalk();
}
function trackRide(fix) {
  const t = app.trip, route = t.verified, ride = t.ride;
  if (!RIDING.includes(app.state) || !route || !ride) return;
  const possible = route.stops.map((s, i) => ({i, d: distance(fix.point, s.point)}))
    .filter(hit => hit.d <= LIMIT.busStopRadius + fix.accuracy);
  const uniquelyClose = possible.length === 1 && possible[0].d + fix.accuracy <= LIMIT.busStopRadius;
  if (!uniquelyClose) { ride.candidate = null; return; }
  const i = possible[0].i;
  if (i <= ride.index) {
    ride.candidate = null;
    return;
  }
  if (ride.candidate?.i !== i) ride.candidate = {i, count: 0};
  if (++ride.candidate.count < 2) return;
  ride.candidate = null;
  if (i !== ride.index + 1) {
    ride.uncertain = true;
    if (i > route.alightIndex && ride.index === route.alightIndex - 1 && i === route.alightIndex + 1) {
      alightWarning(true);
    } else if (!ride.warnedSkip) {
      ride.warnedSkip = true;
      say('현재 위치와 노선의 정류장 순서가 맞지 않아 정류장 경과를 확인할 수 없습니다. 차량 안내 방송을 확인해 주세요.', {priority: 1, kind: 'move'});
    }
    return;
  }
  ride.index = i;
  ride.verifiedProgress = true;
  ride.uncertain = false;
  const remaining = route.alightIndex - i;
  setText('progress', `최근 정류장 추정: ${route.stops[i].name} · ${remaining >= 0 ? '하차 목표까지 약 ' + remaining + '곳' : '목표 정류장을 지났을 수 있음'}`);
  if (remaining === 1 && app.state === 'RIDING_BUS') prepareAlight(true);
  else if (remaining === 0) {
    if (app.state !== 'VERIFY_ALIGHT') {
      ride.verifyFrom = app.state;
      ridePhase('VERIFY_ALIGHT');
    }
    say(`${t.bus.alight} 주변으로 추정됩니다. 차량 안내 방송과 실제 정류장을 확인하세요. 내린 뒤 하차 완료를 알려 주세요.`, {priority: 1, kind: 'move'});
  } else if (remaining < 0) alightWarning();
}
function alightWarning(skipped = false) {
  const ride = app.trip.ride;
  if (ride.warnedPast) return;
  ride.warnedPast = true;
  say((skipped ? '다음 정류장 주변으로 추정됩니다. ' : '') +
    '목표 하차 정류장을 지났을 수 있습니다. 이동 안내를 유지합니다. 차량 안내 방송을 확인하거나 기사에게 문의해 주세요.', {priority: 1, kind: 'move'});
}
function remainingText() {
  const t = app.trip;
  if (!t?.ride) return '버스에 탑승한 상태에서 남은 정류장을 확인할 수 있습니다.';
  const target = `목표 하차 정류장은 ${t.bus.alight}입니다.`;
  const route = t.verified, ride = t.ride;
  if (!route || ride.uncertain || (ride.verifiedProgress && (!gps.lastGood || Date.now() - gps.lastGood > LIMIT.fixAge))) {
    return target + ' 현재 남은 정류장 수를 확인할 수 없습니다. 차량 안내 방송을 확인해 주세요.';
  }
  const remaining = route.alightIndex - ride.index;
  if (remaining < 0 || ride.warnedPast) return target + ' 목표 정류장을 지났을 수 있습니다.';
  if (remaining === 0) return target + ' 현재 목표 정류장 주변으로 추정됩니다.';
  const previous = ride.verifiedProgress ? `최근 ${route.stops[ride.index].name} 주변을 지난 것으로 추정됩니다. ` : '승차 시점 기준 경로에는 ';
  return `${target} ${previous}${remaining}곳 남았습니다. 차량 안내 방송을 확인해 주세요.`;
}

const degrees = value => ((value % 360) + 360) % 360;
function bearing(a, b) {
  const x = (b[0] - a[0]) * radians, y1 = a[1] * radians, y2 = b[1] * radians;
  return degrees(Math.atan2(Math.sin(x) * Math.cos(y2),
    Math.cos(y1) * Math.sin(y2) - Math.sin(y1) * Math.cos(y2) * Math.cos(x)) / radians);
}
const compass = {
  bound: false, permission: false, timer: null, value: null, first: true, wrongSince: 0, lastWarning: 0,
  receive(event) {
    const angle = screen.orientation?.angle ?? window.orientation ?? 0;
    let heading = null;
    if (angle === 0 && Number.isFinite(event.beta) && Number.isFinite(event.gamma) &&
        Math.abs(event.beta) <= 35 && Math.abs(event.gamma) <= 35) {
      if (Number.isFinite(event.webkitCompassHeading) && event.webkitCompassHeading >= 0 &&
          Number.isFinite(event.webkitCompassAccuracy) && event.webkitCompassAccuracy >= 0 &&
          event.webkitCompassAccuracy <= 25) heading = event.webkitCompassHeading;
      else if ((event.absolute === true || event.type === 'deviceorientationabsolute') &&
          Number.isFinite(event.alpha)) heading = 360 - event.alpha;
    }
    if (heading !== null) compass.value = {heading: degrees(heading), time: Date.now()};
    else if (event.type === 'deviceorientationabsolute' || Number.isFinite(event.webkitCompassHeading) ||
        !Number.isFinite(event.beta) || !Number.isFinite(event.gamma) ||
        Math.abs(event.beta) > 35 || Math.abs(event.gamma) > 35 || angle !== 0) compass.value = null;
  },
  attachIfAllowed() {
    const Sensor = window.DeviceOrientationEvent;
    if (this.bound || !Sensor || !activeWalking() || document.hidden ||
        (typeof Sensor.requestPermission === 'function' && !this.permission)) return;
    for (const event of ['deviceorientationabsolute', 'deviceorientation']) window.addEventListener(event, this.receive);
    this.bound = true;
    this.timer = setInterval(() => this.read(false), 700);
  },
  async request(gesture) {
    if (!activeWalking()) return say('도보 자동 안내 중에 방향을 확인할 수 있습니다.');
    const Sensor = window.DeviceOrientationEvent;
    if (!Sensor) return say('이 브라우저에서는 방향 센서를 지원하지 않습니다.', {priority: 1});
    const token = app.epoch;
    if (typeof Sensor.requestPermission === 'function' && !this.permission) {
      if (!gesture) return say('방향 확인 버튼을 직접 눌러 센서 권한을 요청해 주세요.', {priority: 1});
      try {
        const answer = await Sensor.requestPermission();
        if (token !== app.epoch) return;
        this.permission = answer === 'granted';
        if (!this.permission) throw new Error('denied');
      } catch {
        if (token === app.epoch) say('방향 센서 권한을 사용할 수 없습니다. 브라우저의 센서 권한을 확인해 주세요.', {priority: 1});
        return;
      }
    }
    this.attachIfAllowed();
    if (!this.read(true)) {
      say('방향을 확인할 수 없습니다. GPS와 센서를 확인하고, 멈춘 상태에서 화면을 위로 향하게 들어 주세요.', {priority: 1});
    }
  },
  read(explicit) {
    const now = Date.now();
    const walk = app.trip?.walk;
    const p = walk?.projection;
    if (!activeWalking() || !p || !gps.lastGood || now - gps.lastGood > LIMIT.fixAge ||
        !this.value || now - this.value.time > LIMIT.compassAge || voice.blocked || document.hidden) {
      this.wrongSince = 0;
      return false;
    }
    if (walk.total - p.at < 8) return false;
    const a = pointAt(walk, p.at);
    const b = pointAt(walk, p.at + 12);
    if (!a || !b || distance(a, b) < 3) return false;
    const delta = degrees(bearing(a, b) - this.value.heading + 180) - 180;
    if (Math.abs(delta) >= 90) this.wrongSince ||= now;
    else this.wrongSince = 0;
    const mismatch = this.wrongSince && now - this.wrongSince >= LIMIT.compassSustain &&
      now - this.lastWarning >= LIMIT.compassWarning;
    if (explicit || this.first || mismatch) {
      const hour = degrees(Math.round(delta / 30) * 30) / 30 || 12;
      const text = `경로는 휴대전화 기준 약 ${hour}시 방향입니다. 주변 보행로와 신호는 직접 확인해 주세요.`;
      this.first = false;
      this.lastWarning = now;
      say(text, {priority: 2, kind: 'move', key: 'direction:' + hour, ttl: 6500, repeat: explicit});
    }
    return true;
  },
  stop() {
    if (this.bound) {
      for (const event of ['deviceorientationabsolute', 'deviceorientation']) window.removeEventListener(event, this.receive);
    }
    clearInterval(this.timer);
    this.bound = false;
    this.timer = this.value = null;
    this.first = true;
    this.wrongSince = this.lastWarning = 0;
  }
};
function pointAt(walk, at) {
  for (let i = 1; i < walk.geometry.length; i++) {
    const a = walk.geometry[i - 1], b = walk.geometry[i];
    if (at > b.at) continue;
    const t = Math.max(0, (at - a.at) / (b.at - a.at));
    return [a.point[0] + t * (b.point[0] - a.point[0]), a.point[1] + t * (b.point[1] - a.point[1])];
  }
  return walk.geometry.at(-1)?.point;
}

async function currentLocation() {
  const job = app.job('location');
  say('현재 위치를 확인합니다.');
  try {
    const fix = await locateOnce(job.signal, LIMIT.busAccuracy);
    if (!job.valid()) return;
    mapView.updateUser(fix.point, true);
    const accuracy = `예상 위치 오차는 약 ${Math.round(fix.accuracy)}미터입니다.`;
    let address = '';
    try {
      await mapView.initialize();
      if (!job.valid()) return;
      const rows = await mapView.service(job.signal, done => mapView.geocoder.coord2Address(...fix.point, done));
      address = rows[0]?.road_address?.address_name || rows[0]?.address?.address_name || '';
    } catch {}
    if (!job.valid()) return;
    if (Date.now() - fix.time > LIMIT.fixAge) return say('위치를 확인했지만 최신 위치를 다시 받아야 합니다. 현재 위치 확인을 다시 시도해 주세요.');
    say((address ? `현재 위치는 ${address} 주변입니다. ` : '위치를 확인했지만 주소를 확인하지 못했습니다. ') + accuracy);
  } catch (error) {
    if (job.valid()) say(messageOf(error, '현재 위치를 확인하지 못했습니다.'), {priority: 1});
  } finally { job.done(); }
}
function phaseText() {
  const t = app.trip;
  const destination = app.target ? ` 목적지는 ${app.target.name}입니다.` : '';
  const paused = app.state === 'PAUSED' && app.pause ? ` ${STAGE[app.pause.from]} 단계에서 중지했습니다.` : '';
  const number = t ? ` 이용 경로는 ${t.verified?.busNumber || t.bus.names[0]}번 버스입니다.` : '';
  const onBus = t?.ride && RIDING.includes(app.state) ? ' ' + remainingText() : '';
  return STAGE[app.state] + ' 단계입니다.' + paused + destination + number + onBus;
}
function resultNavigation(offset, read = true) {
  if (!['SELECT_DESTINATION', 'SELECT_BUS'].includes(app.state) || !app.choices.length) return say('확인할 검색 결과가 없습니다.');
  const next = app.cursor + offset;
  if (next < 0 || next >= app.choices.length) return say(next < 0 ? '첫 번째 결과입니다.' : '마지막 결과입니다.');
  app.cursor = next;
  const buttons = $('resultList').querySelectorAll('button');
  buttons.forEach((button, i) => {
    if (i === next) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  });
  setText('resultsCount', `${app.choices.length}개 결과 · ${next + 1}번째 ${app.state === 'SELECT_BUS' ? '경로' : '장소'}`);
  if (read) say(`${next + 1}번째 결과. ${resultText(next, true)}`, {repeat: true});
}
function reroute(approximate = false) {
  if (app.state === 'IDLE' && app.target && !approximate) return findBus();
  if (app.state === 'READY' && !approximate) return resolveStop();
  if (app.state === 'PAUSED' && ['WALK_TO_STOP', 'WALK_TO_DESTINATION'].includes(app.pause?.from)) {
    if (approximate) return loadWalk({approximate: true});
    const phase = app.pause.from;
    app.transition(phase);
    app.pause = null;
    render();
    say('현재 위치에서 도보 경로를 다시 확인합니다.');
    return loadWalk();
  }
  if (WALKING.includes(app.state)) {
    say('현재 위치에서 도보 경로를 다시 확인합니다.');
    return loadWalk({approximate});
  }
  say('현재 단계에서 경로를 다시 검색할 수 없습니다. 다른 목적지를 검색하려면 목적지 검색이라고 말해 주세요.');
}

const ACTION = {
  searchPrompt() {
    app.awaitingQuery = true;
    focus($('destination'));
    say('목적지 이름을 입력하거나 음성 검색을 다시 눌러 장소 이름을 말해 주세요.');
  },
  select: ({index}) => selectResult(index),
  previousResult: () => resultNavigation(-1),
  nextResult: () => resultNavigation(1),
  readResult: () => resultNavigation(0),
  start: startGuidance,
  pause: () => pauseGuidance('user', '이동 안내를 일시 중지했습니다. 기존 경로를 유지합니다.'),
  resume: () => resumeGuidance(),
  end: () => finishTrip(),
  location: currentLocation,
  status: () => say(phaseText(), {repeat: true}),
  direction: ({gesture}) => compass.request(gesture),
  nextStep: () => readStep(),
  walkStep: ({index}) => readStep(index),
  repeat: () => voice.repeat(),
  confirmStop,
  arrival: () => arrivals.refresh(true),
  boardingHelp,
  board,
  remaining: () => say(remainingText(), {priority: 2, kind: 'move', repeat: true}),
  prepare: () => prepareAlight(),
  alightCheck: askAlight,
  alight,
  stillRiding() {
    if (app.state !== 'VERIFY_ALIGHT') return;
    ridePhase(app.trip.ride.verifyFrom, false);
    say('버스 탑승 안내를 계속합니다. ' + remainingText(), {priority: 1, kind: 'move'});
  },
  reroute: () => reroute(),
  resolve: resolveStop,
  approximate: () => reroute(true),
  routeDetail() {
    if (!app.trip) return say(app.target ? `목적지는 ${app.target.name}, ${app.target.address || '주소 확인 불가'}입니다.` : '선택한 경로가 없습니다.');
    say($('routeSummary').textContent + ' ' + busText(app.trip.bus, true), {repeat: true});
  },
  help() {
    const labels = Array.from($('actions').children).slice(0, 4).map(button => button.textContent);
    say('목적지 검색, 현재 위치, 현재 이동 상태, 다시 듣기를 말할 수 있습니다.' +
      (labels.length ? ' 현재 단계에서 가능한 조작은 ' + labels.join(', ') + '입니다.' : ''), {repeat: true});
  },
  cancel() {
    if (answerConfirmation(false)) return;
    if (!$('boardingHelp').hidden) return closeBoarding();
    if (app.awaitingQuery) { app.awaitingQuery = false; return say('목적지 입력을 취소했습니다.'); }
    if (['SEARCHING', 'SELECT_DESTINATION', 'SELECT_BUS'].includes(app.state)) return finishTrip('경로 검색을 취소했습니다.');
    say('진행 중인 안내를 유지합니다. 안내 일시 중지 또는 안내 종료를 선택할 수 있습니다.');
  }
};
function dispatch(action, detail = {}) {
  if (action === 'yes' || action === 'no') return answerConfirmation(action === 'yes');
  if (app.confirm && !['end', 'cancel', 'location', 'status', 'repeat', 'help'].includes(action)) {
    return say('진행 중인 확인에 먼저 확인 또는 취소라고 답해 주세요.');
  }
  return ACTION[action]?.(detail);
}

const TERMS = {
  searchPrompt: ['목적지검색', '장소검색', '목적지찾기'],
  readResult: ['검색결과다시듣기', '결과다시듣기', '경로다시듣기', '현재검색결과', '결과다시읽어'],
  nextResult: ['다음검색결과', '다음결과', '다음경로', '다음장소'],
  previousResult: ['이전검색결과', '이전결과', '이전경로', '이전장소'],
  start: ['자동안내시작', '안내시작', '길안내시작', '승차정류장안내', '승차정류장안내시작', '목적지안내시작', '안내를시작해', '안내를시작'],
  pause: ['안내일시중지', '일시정지', '일시중지', '잠깐멈춰', '안내잠깐멈춰', '안내를일시중지'],
  resume: ['안내재개', '계속안내', '안내계속', '안내를재개', '안내계속해', '다시안내시작'],
  end: ['안내종료', '안내중지', '길안내종료', '버스안내중지', '자동안내중지', '안내그만', '안내를종료', '안내끝내'],
  location: ['현재위치', '내위치', '지금어디야', '여기가어디야', '현재위치알려', '현재위치알려줘'],
  status: ['현재이동상태', '이동상태', '현재상태', '지금어떤상태야', '이동상태알려'],
  direction: ['방향확인', '어느방향', '방향안내', '어느쪽이야', '방향알려'],
  nextStep: ['다음안내', '다음단계', '다음도보안내'],
  repeat: ['다시듣기', '다시말해', '안내다시', '한번더', '한번더읽어'],
  confirmStop: ['정류장도착확인', '정류장도착', '정류장에도착했어', '정류장도착했어', '정류소도착확인', '승차정류장확인'],
  arrival: ['버스도착정보', '도착정보', '버스언제와', '버스언제오나요', '버스언제도착해', '버스가언제와', '버스도착시간', '버스언제옵니까'],
  boardingHelp: ['탑승도움요청', '버스타게도와줘', '버스탑승도움', '탑승도움', '탑승도움부탁해'],
  board: ['버스탑승완료', '탑승완료', '버스탔어', '버스를탔어', '버스탔습니다', '탑승했어', '탑승했습니다', '버스에탔어요', '버스탑승확인'],
  remaining: ['남은정류장', '몇정류장남았어', '몇정거장남았어', '남은정류장수', '정류장몇개남았어', '몇정류장남았나요', '남은정거장'],
  prepare: ['하차준비', '내릴준비', '하차준비알려'],
  alightCheck: ['하차확인'],
  alight: ['하차완료', '내렸어', '버스에서내렸어', '하차했어', '내렸습니다', '하차했습니다'],
  stillRiding: ['아직탑승중', '아직안내렸어', '아직버스안'],
  reroute: ['경로다시검색', '경로재검색', '경로검색', '경로다시찾아', '경로를다시검색'],
  approximate: ['참고용경로', '참고용도보경로조회'],
  routeDetail: ['경로자세히듣기', '상세경로', '정류장정보'],
  help: ['도움말', '무슨말을할수있어', '사용방법', '명령어'],
  cancel: ['취소', '검색취소', '도움요청중단', '닫기']
};
function selectionNumber(text) {
  const token = text.replace(/(?:경로|장소|결과)$/u, '').replace(/(?:번째|번)$/u, '');
  return ({'1': 1, 일: 1, 일본: 1, 일본번: 1, 첫: 1, 첫째: 1, 하나: 1,
    '2': 2, 이: 2, 두: 2, 둘째: 2, 둘: 2, '3': 3, 삼: 3, 세: 3, 셋째: 3, 셋: 3,
    '4': 4, 사: 4, 네: 4, 넷째: 4, 넷: 4, '5': 5, 오: 5, 다섯: 5, 다섯째: 5})[token] || 0;
}
function command(raw) {
  const text = String(raw || '').normalize('NFKC').trim();
  const key = normalize(text);
  if (!key) return say('말씀을 듣지 못했습니다. 다시 시도해 주세요.');
  if (app.confirm) {
    if (['네', '예', '응', '확인', '확인했어', '맞아', '맞아요', '좋아요', '확인했습니다'].includes(key)) return answerConfirmation(true);
    if (['아니', '아니요', '아니오', '취소', '아직', '아직이요'].includes(key)) return answerConfirmation(false);
  }
  const cleaned = key.replace(/(?:해주세요|해주시겠어요|해줄래|부탁합니다|부탁해요|부탁해|해줘|이요|으로|하세요|요)$/u, '');
  const match = Object.keys(TERMS).find(action => TERMS[action].includes(key) || TERMS[action].includes(cleaned));
  if (match) return dispatch(match);
  const query = text.match(/^목적지\s*(?:검색|찾기)(?:\s*[:：]\s*|\s+)(.+)$/u) ||
    text.match(/^목적지\s+(.+?)\s*(?:검색|찾아)(?:\s*해\s*(?:줘|주세요))?$/u) ||
    text.match(/^(.+?)(?:\s*(?:까지|으로|로))\s*(?:가고\s*싶어요|가고\s*싶어|안내해\s*주세요|안내해\s*줘|검색해\s*줘|검색해\s*주세요|검색)$/u);
  if (query) return searchRequested(query[1]);
  if (app.awaitingQuery) {
    app.awaitingQuery = false;
    return searchRequested(text);
  }
  if (['SELECT_DESTINATION', 'SELECT_BUS'].includes(app.state)) {
    if (['선택', '이경로선택', '이장소선택', '현재결과선택'].includes(cleaned)) return selectResult(app.cursor);
    const selection = cleaned.replace(/(?:선택|골라|해|으로)$/u, '').replace(/(경로|장소|결과)(?:를|을)$/u, '$1');
    const number = cleaned === '네' || cleaned === '예' ? 0 : selectionNumber(selection);
    if (number) return selectResult(number - 1);
  }
  if (['고대비', '고대비모드', '글자크게', '글자작게'].includes(cleaned)) {
    if (cleaned.startsWith('고대비')) {
      $('contrast').checked = !settings.contrast;
      $('contrast').dispatchEvent(new Event('change'));
    } else {
      const sizes = [100, 125, 150, 175, 200];
      const next = sizes.indexOf(Number(settings.textSize)) + (cleaned.endsWith('크게') ? 1 : -1);
      $('textSize').value = sizes[Math.min(4, Math.max(0, next))];
      $('textSize').dispatchEvent(new Event('change'));
    }
    return;
  }
  say('명령을 이해하지 못했습니다. 현재 단계를 유지합니다. 다시 말하거나 도움말을 이용해 주세요.');
}

let recognition = null;
let micActive = false;
let micTimer = null;
let micResult = '';
let micFailure = '';
let micAborted = false;
function micMode(active) {
  micActive = active;
  $('mic').setAttribute('aria-pressed', String(active));
  setText('micLabel', active ? '음성 인식 종료' : '음성 검색 · 명령');
}
function stopRecognition() {
  if (!micActive) return;
  micAborted = true;
  try {
    recognition?.abort();
    if (micActive) {
      clearTimeout(micTimer);
      micTimer = setTimeout(endRecognition, 450);
    }
  } catch { endRecognition(); }
}
function endRecognition() {
  if (!micActive) return;
  clearTimeout(micTimer);
  micMode(false);
  navigator.vibrate?.(35);
  if (!micAborted) {
    if (micResult) command(micResult);
    else say(micFailure || '음성을 인식하지 못했습니다. 다시 시도하거나 화면의 버튼을 이용해 주세요.', {priority: 1});
  }
  voice.setListening(false);
}
function toggleMic() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) return say('이 브라우저는 음성 인식을 지원하지 않습니다. 목적지 입력란과 화면 버튼을 이용해 주세요.', {priority: 1});
  if (micActive) {
    try { recognition.stop(); } catch { endRecognition(); }
    return;
  }
  micResult = micFailure = '';
  micAborted = false;
  const instance = new Recognition();
  recognition = instance;
  instance.lang = 'ko-KR';
  instance.continuous = false;
  instance.interimResults = false;
  instance.onstart = () => {
    if (recognition !== instance || !micActive) return;
    setText('status', '음성 인식 중입니다. 말씀해 주세요.');
    if (settings.readout !== 'voice') voice.live({text: '음성 인식 시작.', epoch: app.epoch, priority: 3, until: Date.now() + 1000});
    navigator.vibrate?.(25);
  };
  instance.onresult = event => {
    if (recognition !== instance || !micActive) return;
    micResult = event.results[event.resultIndex || 0]?.[0]?.transcript || '';
  };
  instance.onerror = event => {
    if (recognition !== instance || !micActive) return;
    micFailure = ({
      'not-allowed': '마이크 권한이 거부되었습니다. 브라우저 설정에서 허용하거나 화면 버튼을 이용해 주세요.',
      'service-not-allowed': '음성 인식 서비스 권한이 거부되었습니다. 목적지 입력란과 화면 버튼을 이용해 주세요.',
      'audio-capture': '사용할 수 있는 마이크를 찾지 못했습니다.',
      'no-speech': '말씀을 듣지 못했습니다. 음성 인식을 다시 시작해 주세요.',
      network: '음성 인식 서비스에 연결할 수 없습니다. 목적지를 입력하거나 버튼을 이용해 주세요.'
    })[event.error] || '음성 인식에 실패했습니다. 다시 시도해 주세요.';
    clearTimeout(micTimer);
    micTimer = setTimeout(endRecognition, 700);
  };
  instance.onend = () => { if (recognition === instance) endRecognition(); };
  voice.setListening(true);
  micMode(true);
  try {
    instance.start();
    micTimer = setTimeout(() => {
      micFailure = '음성 인식 시간이 끝났습니다. 다시 시도해 주세요.';
      try { instance.abort(); } catch {}
      endRecognition();
    }, 12000);
  } catch {
    micFailure = '마이크를 시작하지 못했습니다. 브라우저 설정을 확인해 주세요.';
    endRecognition();
  }
}

let wakeLock = null, wakePending = false, wakeReported = false;
async function updateWake() {
  const active = !document.hidden && settings.wake && (activeWalking() || RIDING.includes(app.state) || app.state === 'WAIT_BUS');
  if (!active) {
    if (wakeLock) { const lock = wakeLock; wakeLock = null; try { await lock.release(); } catch {} }
    return;
  }
  if (wakePending || (wakeLock && !wakeLock.released)) return;
  if (!navigator.wakeLock?.request) {
    if (!wakeReported) say('화면 켜 두기를 지원하지 않는 브라우저입니다.', {priority: 1});
    wakeReported = true;
    return;
  }
  wakePending = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (document.hidden || !settings.wake || !(activeWalking() || RIDING.includes(app.state) || app.state === 'WAIT_BUS')) {
      await lock.release();
    } else wakeLock = lock;
  } catch {
    if (!wakeReported && !document.hidden) say('화면 켜 두기를 사용할 수 없습니다. 기기 설정을 확인해 주세요.', {priority: 1});
    wakeReported = true;
  } finally { wakePending = false; }
}
function applySettings() {
  document.body.classList.toggle('high', settings.contrast);
  document.documentElement.style.setProperty('--scale', Number(settings.textSize) / 100);
  for (const key of Object.keys(defaults)) {
    if (typeof defaults[key] === 'boolean') $(key).checked = settings[key];
    else $(key).value = settings[key];
  }
}
for (const key of Object.keys(defaults)) {
  $(key).addEventListener('change', () => {
    settings[key] = typeof defaults[key] === 'boolean' ? $(key).checked : $(key).value;
    applySettings();
    try { localStorage.setItem('voice-bus-settings', JSON.stringify(settings)); } catch {}
    if (key === 'voiceMode' || key === 'readout' || key === 'rate') voice.changeStage();
    if (key === 'wake') {
      wakeReported = false;
      say(settings.wake ? '안내 중 화면 켜 두기를 사용합니다.' : '화면 켜 두기를 해제했습니다.');
      updateWake();
    } else if (key === 'contrast') say(settings.contrast ? '고대비 모드를 켰습니다.' : '고대비 모드를 껐습니다.');
    else if (key === 'textSize') say('글자 크기 ' + settings.textSize + '퍼센트.');
  });
}
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  dispatch(button.dataset.action, {index: Number(button.dataset.index), gesture: event.isTrusted});
});
$('mic').addEventListener('click', toggleMic);
$('closeHelp').addEventListener('click', () => closeBoarding());
$('searchForm').addEventListener('submit', event => {
  event.preventDefault();
  searchRequested($('destination').value);
});
$('mapPanel').addEventListener('toggle', () => {
  if (!$('mapPanel').open) return;
  mapView.initialize().then(() => {
    if ($('mapPanel').open) mapView.show();
  }).catch(error => say(messageOf(error, '지도를 열지 못했습니다.'), {priority: 1}));
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    voice.suspended = true;
    stopRecognition();
    voice.changeStage();
    if (activeWalking() || RIDING.includes(app.state) || app.state === 'WAIT_BUS') {
      pauseGuidance('background', '화면이 비활성화되어 이동 안내를 일시 중지했습니다.');
    } else {
      arrivals.stop();
      gps.stop();
      compass.stop();
      app.jobs.get('location')?.controller.abort();
      if (app.state === 'PAUSED' && app.pause?.reason === 'gps') app.pause.reason = 'background';
    }
  } else {
    voice.suspended = false;
    voice.changeStage();
    if (app.state === 'PAUSED' && app.pause?.reason === 'background') {
      say('화면이 다시 활성화되었습니다. 잠금 중에는 위치를 추적하지 못할 수 있습니다.', {priority: 0});
      resumeGuidance();
    }
  }
  updateWake();
});
window.addEventListener('pagehide', () => {
  voice.suspended = true;
  if (activeWalking() || RIDING.includes(app.state) || app.state === 'WAIT_BUS') {
    pauseGuidance('background', '화면이 비활성화되어 이동 안내를 일시 중지했습니다.');
  }
  gps.stop();
  compass.stop();
  arrivals.stop();
  stopRecognition();
  voice.changeStage();
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  voice.suspended = false;
  if (activeWalking() || RIDING.includes(app.state) || app.state === 'WAIT_BUS') {
    pauseGuidance('background', '페이지가 다시 열렸습니다. 위치와 이동 상태를 다시 확인합니다.');
  }
  if (app.state === 'PAUSED' && app.pause?.reason === 'background') resumeGuidance();
});
function dockSize() {
  document.documentElement.style.setProperty('--dock-height', Math.ceil($('dock').getBoundingClientRect().height) + 'px');
}
if ('ResizeObserver' in window) new ResizeObserver(dockSize).observe($('dock'));
else window.addEventListener('resize', dockSize);
document.addEventListener('focusin', event => {
  if ($('dock').contains(event.target)) return;
  requestAnimationFrame(() => {
    const el = event.target;
    if (el === document.activeElement && el.getBoundingClientRect().bottom > $('dock').getBoundingClientRect().top) {
      el.scrollIntoView({block: 'center', inline: 'nearest'});
    }
  });
});
applySettings();
render();
dockSize();
})();
