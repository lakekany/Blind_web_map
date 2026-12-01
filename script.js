
/*************************************************
 * 소리로 찾는 버스 - 메인 JavaScript
 *************************************************/

// Google Apps Script 웹 앱 주소
const API_URL =
  'https://script.google.com/macros/s/AKfycbw5nur3JJ6fHEpqj0lXxpgvD6KmeBUytNv2MopRx2DaH8Qwow4BCOwDXtrhUNBmye1V/exec';

// 지도 초기 설정
const map = L.map('map').setView([37.5665, 126.9780], 14);

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 19
}).addTo(map);

let stationMarkers = [];
let selectedStation = null;
let voiceEnabled = true;
let recognition = null;

// HTML 요소
const stationInput = document.getElementById('stationInput');
const routeInput = document.getElementById('routeInput');
const stationResults = document.getElementById('stationResults');
const routeResults = document.getElementById('routeResults');
const arrivalResults = document.getElementById('arrivalResults');
const selectedStationBox = document.getElementById('selectedStation');
const statusBox = document.getElementById('status');

/*************************************************
 * 화면 및 음성 공통 기능
 *************************************************/

function setStatus(message) {
  statusBox.textContent = message;
}

function speak(message) {
  if (!voiceEnabled || !('speechSynthesis' in window)) return;

  window.speechSynthesis.cancel();

  const utterance = new SpeechSynthesisUtterance(message);
  utterance.lang = 'ko-KR';
  utterance.rate = 0.9;
  utterance.pitch = 1;

  window.speechSynthesis.speak(utterance);
}

function stopVoice() {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }

  if (recognition) {
    recognition.stop();
  }
}

function setLoading(element, message) {
  element.textContent = message;
}

/*************************************************
 * Google Apps Script JSONP 통신
 *************************************************/

function callApi(action, params = {}) {
  return new Promise((resolve, reject) => {
    const callbackName =
      'buscb_' + Date.now() + '_' +
      Math.random().toString(36).slice(2, 9);

    const query = new URLSearchParams({
      action: action,
      callback: callbackName,
      ...params
    });

    const script = document.createElement('script');
    script.src = API_URL + '?' + query.toString();

    let finished = false;

    const timer = setTimeout(() => {
      finish();
      reject(new Error('서버 응답 시간이 초과되었습니다.'));
    }, 20000);

    function finish() {
      if (finished) return;
      finished = true;

      clearTimeout(timer);
      delete window[callbackName];

      if (script.parentNode) {
        script.parentNode.removeChild(script);
      }
    }

    window[callbackName] = function(response) {
      finish();

      if (!response || response.success !== true) {
        reject(new Error(
          response && response.message
            ? response.message
            : '서버에서 데이터를 받아오지 못했습니다.'
        ));
        return;
      }

      resolve(response.data);
    };

    script.onerror = function() {
      finish();
      reject(new Error('서버 연결에 실패했습니다.'));
    };

    document.body.appendChild(script);
  });
}

/*************************************************
 * 정류장 검색
 *************************************************/

async function searchStations() {
  const keyword = stationInput.value.trim();

  if (!keyword) {
    setStatus('정류장 이름을 입력해 주세요.');
    speak('정류장 이름을 입력해 주세요.');
    stationInput.focus();
    return;
  }

  setLoading(stationResults, '정류장을 검색하고 있습니다...');
  setStatus('정류장을 검색하고 있습니다.');

  try {
    const data = await callApi('stations', {
      keyword: keyword
    });

    renderStations(data);

    if (data.length > 0) {
      setStatus(data.length + '개의 정류장을 찾았습니다.');
      speak(data.length + '개의 정류장을 찾았습니다.');
    } else {
      setStatus('검색 결과가 없습니다.');
      speak('검색 결과가 없습니다.');
    }
  } catch (error) {
    setStatus(error.message);
    stationResults.textContent = error.message;
    speak(error.message);
  }
}

/*************************************************
 * 주변 정류장 검색
 *************************************************/

function findNearbyStations() {
  if (!navigator.geolocation) {
    setStatus('이 브라우저에서는 위치 기능을 사용할 수 없습니다.');
    speak('위치 기능을 사용할 수 없습니다.');
    return;
  }

  setStatus('현재 위치를 확인하고 있습니다.');
  setLoading(stationResults, 'GPS 위치를 확인하고 있습니다...');
  speak('현재 위치를 확인하고 있습니다.');

  navigator.geolocation.getCurrentPosition(
    async function(position) {
      const lat = position.coords.latitude;
      const lng = position.coords.longitude;

      map.setView([lat, lng], 16);

      L.marker([lat, lng])
        .addTo(map)
        .bindPopup('현재 위치')
        .openPopup();

      try {
        setStatus('주변 정류장을 검색하고 있습니다.');

        const data = await callApi('nearby', {
          lat: lat,
          lng: lng,
          radius: 500
        });

        renderStations(data);

        if (data.length > 0) {
          setStatus('주변 정류장 ' + data.length + '개를 찾았습니다.');
          speak('주변 정류장 ' + data.length + '개를 찾았습니다.');
        } else {
          setStatus('주변 500미터 안에 검색된 정류장이 없습니다.');
          speak('주변에 정류장이 없습니다.');
        }
      } catch (error) {
        setStatus(error.message);
        stationResults.textContent = error.message;
        speak(error.message);
      }
    },
    function(error) {
      let message = '현재 위치를 가져오지 못했습니다.';

      if (error.code === 1) {
        message = '위치 권한을 허용해 주세요.';
      } else if (error.code === 2) {
        message = '현재 위치를 확인할 수 없습니다.';
      } else if (error.code === 3) {
        message = '위치 확인 시간이 초과되었습니다.';
      }

      setStatus(message);
      stationResults.textContent = message;
      speak(message);
    },
    {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 10000
    }
  );
}

/*************************************************
 * 정류장 결과 표시 및 지도 마커
 *************************************************/

function clearMarkers() {
  stationMarkers.forEach(marker => map.removeLayer(marker));
  stationMarkers = [];
}

function renderStations(stations) {
  stationResults.replaceChildren();
  clearMarkers();

  if (!Array.isArray(stations) || stations.length === 0) {
    stationResults.textContent = '검색된 정류장이 없습니다.';
    return;
  }

  stations.forEach((station, index) => {
    const card = document.createElement('article');
    card.className = 'result-card';

    const title = document.createElement('h3');
    title.textContent = station.stNm || '이름 없는 정류장';

    const ars = document.createElement('p');
    ars.textContent = '정류장 번호: ' + (station.arsId || '정보 없음');

    const distance = document.createElement('p');
    if (station.dist) {
      distance.textContent = '거리: ' + station.dist + 'm';
    }

    const selectButton = document.createElement('button');
    selectButton.textContent = '이 정류장 선택';
    selectButton.addEventListener('click', () => {
      selectStation(station);
    });

    card.append(title, ars, distance, selectButton);
    stationResults.appendChild(card);

    const lat = Number(station.gpsY);
    const lng = Number(station.gpsX);

    if (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= 33 && lat <= 39 &&
      lng >= 124 && lng <= 132
    ) {
      const marker = L.marker([lat, lng])
        .addTo(map)
        .bindPopup(
          document.createTextNode(station.stNm || '정류장')
        );

      marker.on('click', () => selectStation(station));
      stationMarkers.push(marker);

      if (index === 0 && stationMarkers.length === 1) {
        map.setView([lat, lng], 15);
      }
    }
  });
}

/*************************************************
 * 정류장 선택
 *************************************************/

function selectStation(station) {
  selectedStation = station;

  selectedStationBox.textContent =
    '선택된 정류장: ' + (station.stNm || '이름 없음') +
    ' / 정류장 번호: ' + (station.arsId || '정보 없음');

  setStatus((station.stNm || '정류장') + '을 선택했습니다.');

  speak(
    (station.stNm || '정류장') +
    '을 선택했습니다. 버스 도착 정보를 확인합니다.'
  );

  loadArrivals(station.stId);
}

/*************************************************
 * 버스 도착 정보
 *************************************************/

async function loadArrivals(stId) {
  if (!stId) {
    arrivalResults.textContent = '정류장 ID가 없습니다.';
    return;
  }

  setLoading(arrivalResults, '버스 도착 정보를 불러오는 중입니다.');

  try {
    const data = await callApi('arrivals', {
      stId: stId
    });

    renderArrivals(data);
  } catch (error) {
    arrivalResults.textContent = error.message;
    speak(error.message);
  }
}

function renderArrivals(arrivals) {
  arrivalResults.replaceChildren();

  if (!Array.isArray(arrivals) || arrivals.length === 0) {
    arrivalResults.textContent = '도착 예정인 버스 정보가 없습니다.';
    speak('도착 예정인 버스 정보가 없습니다.');
    return;
  }

  arrivals.forEach(bus => {
    const card = document.createElement('article');
    card.className = 'result-card';

    const title = document.createElement('h3');
    title.textContent = '버스 ' + (bus.busRouteNm || '번호 정보 없음');

    const first = document.createElement('p');
    first.className = 'arrival-time';
    first.textContent = '첫 번째 버스: ' +
      (bus.arrmsg1 || '정보 없음');

    const second = document.createElement('p');
    second.textContent = '두 번째 버스: ' +
      (bus.arrmsg2 || '정보 없음');

    const refreshButton = document.createElement('button');
    refreshButton.textContent = '도착 정보 새로고침';
    refreshButton.addEventListener('click', () => {
      loadArrivals(selectedStation.stId);
    });

    card.append(title, first, second, refreshButton);
    arrivalResults.appendChild(card);
  });

  const firstBus = arrivals[0];

  speak(
    '버스 ' + (firstBus.busRouteNm || '') +
    '. 첫 번째 버스는 ' +
    (firstBus.arrmsg1 || '정보 없음') +
    '. 두 번째 버스는 ' +
    (firstBus.arrmsg2 || '정보 없음')
  );
}

/*************************************************
 * 버스 번호 검색
 *************************************************/

async function searchRoutes() {
  const keyword = routeInput.value.trim();

  if (!keyword) {
    setStatus('버스 번호를 입력해 주세요.');
    speak('버스 번호를 입력해 주세요.');
    routeInput.focus();
    return;
  }

  setLoading(routeResults, '버스 노선을 검색하고 있습니다.');

  try {
    const data = await callApi('routes', {
      keyword: keyword
    });

    renderRoutes(data);

    if (data.length > 0) {
      setStatus('버스 노선 ' + data.length + '개를 찾았습니다.');
      speak('버스 노선 ' + data.length + '개를 찾았습니다.');
    } else {
      setStatus('검색된 버스 노선이 없습니다.');
      speak('검색된 버스 노선이 없습니다.');
    }
  } catch (error) {
    routeResults.textContent = error.message;
    setStatus(error.message);
    speak(error.message);
  }
}

function renderRoutes(routes) {
  routeResults.replaceChildren();

  if (!Array.isArray(routes) || routes.length === 0) {
    routeResults.textContent = '검색 결과가 없습니다.';
    return;
  }

  routes.forEach(route => {
    const card = document.createElement('article');
    card.className = 'result-card';

    const title = document.createElement('h3');
    title.textContent = '버스 ' + (route.busRouteNm || '번호 없음');

    const start = document.createElement('p');
    start.textContent = '기점: ' + (route.stBegin || '정보 없음');

    const end = document.createElement('p');
    end.textContent = '종점: ' + (route.stEnd || '정보 없음');

    card.append(title, start, end);
    routeResults.appendChild(card);
  });
}

/*************************************************
 * 음성 인식
 *************************************************/

function startVoiceSearch(target) {
  const SpeechRecognition =
    window.SpeechRecognition ||
    window.webkitSpeechRecognition;

  if (!SpeechRecognition) {
    setStatus('현재 브라우저는 음성 인식을 지원하지 않습니다.');
    speak('음성 인식을 지원하지 않는 브라우저입니다.');
    return;
  }

  if (recognition) {
    recognition.stop();
  }

  recognition = new SpeechRecognition();
  recognition.lang = 'ko-KR';
  recognition.continuous = false;
  recognition.interimResults = false;

  setStatus('말씀해 주세요.');

  recognition.onresult = function(event) {
    const text = event.results[0][0].transcript.trim();

    if (target === 'station') {
      stationInput.value = text;
      searchStations();
    } else {
      routeInput.value = text.replace(/\s/g, '');
      searchRoutes();
    }
  };

  recognition.onerror = function(event) {
    setStatus('음성 인식 오류: ' + event.error);
    speak('음성을 인식하지 못했습니다.');
  };

  recognition.onend = function() {
    recognition = null;
  };

  recognition.start();
}

/*************************************************
 * 버튼 이벤트
 *************************************************/

document.getElementById('stationSearchBtn')
  .addEventListener('click', searchStations);

document.getElementById('nearbyBtn')
  .addEventListener('click', findNearbyStations);

document.getElementById('routeSearchBtn')
  .addEventListener('click', searchRoutes);

document.getElementById('stationMicBtn')
  .addEventListener('click', () => startVoiceSearch('station'));

document.getElementById('routeMicBtn')
  .addEventListener('click', () => startVoiceSearch('route'));

stationInput.addEventListener('keydown', event => {
  if (event.key === 'Enter') searchStations();
});

routeInput.addEventListener('keydown', event => {
  if (event.key === 'Enter') searchRoutes();
});

document.getElementById('largeTextBtn')
  .addEventListener('click', () => {
    document.body.classList.toggle('large-text');
  });

document.getElementById('contrastBtn')
  .addEventListener('click', () => {
    document.body.classList.toggle('high-contrast');
  });

document.getElementById('stopVoiceBtn')
  .addEventListener('click', stopVoice);

document.getElementById('voiceToggle')
  .addEventListener('click', event => {
    voiceEnabled = !voiceEnabled;

    event.target.textContent =
      voiceEnabled ? '음성 안내 켜짐' : '음성 안내 꺼짐';

    if (!voiceEnabled) {
      stopVoice();
    } else {
      speak('음성 안내를 켰습니다.');
    }
  });

/*************************************************
 * 시작
 *************************************************/

window.addEventListener('load', () => {
  setStatus('소리로 찾는 버스에 오신 것을 환영합니다.');
  speak('소리로 찾는 버스에 오신 것을 환영합니다.');
});
