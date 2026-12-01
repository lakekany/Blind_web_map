
// =====================================
// 1. 기본 설정
// =====================================

// 기존에 배포한 Google Apps Script 주소
const APPS_SCRIPT_URL =
  "https://script.google.com/macros/s/AKfycbw5nur3JJ6fHEpqj0lXxpgvD6KmeBUytNv2MopRx2DaH8Qwow4BCOwDXtrhUNBmye1V/exec";

// 서울 시청 기본 지도 위치
const defaultPosition = [37.5665, 126.9780];

// 정류장 검색 반경 (미터)
const STATION_RADIUS = 500;

// =====================================
// 2. 지도 생성
// =====================================

const map = L.map("map").setView(defaultPosition, 15);

L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 19
}).addTo(map);

// 현재 위치와 목적지 마커
let currentMarker = null;
let destinationMarker = null;

// 주변 정류장 마커 저장
let stationMarkers = [];

// 실제 위치 정보
let currentLocation = null;

// 지도 클릭으로 위치를 지정하는 상태
let isPickingLocation = false;

// =====================================
// 3. 화면 요소
// =====================================

const statusMessage = document.getElementById("status-message");
const destinationInput = document.getElementById("destination-input");

const destinationResults =
  document.getElementById("destination-results");

const stationResults =
  document.getElementById("station-results");

const micButton = document.getElementById("mic-button");

const contrastButton = document.getElementById("contrast-button");
const increaseTextButton = document.getElementById("increase-text");
const decreaseTextButton = document.getElementById("decrease-text");
const locateButton = document.getElementById("locate-button");

const manualLocationButton =
  document.getElementById("manual-location-button");

const voiceToggle = document.getElementById("voice-toggle");

// =====================================
// 4. 음성 안내
// =====================================

let voiceEnabled = true;

function speak(message) {
  if (!voiceEnabled || !("speechSynthesis" in window)) {
    return;
  }

  window.speechSynthesis.cancel();

  const utterance = new SpeechSynthesisUtterance(message);
  utterance.lang = "ko-KR";
  utterance.rate = 1;
  utterance.pitch = 1;

  window.speechSynthesis.speak(utterance);
}

function showMessage(message, readAloud = false) {
  statusMessage.textContent = message;

  if (readAloud) {
    speak(message);
  }
}

// 음성 안내 켜기 / 끄기
voiceToggle.addEventListener("click", () => {
  voiceEnabled = !voiceEnabled;

  voiceToggle.setAttribute("aria-pressed", String(voiceEnabled));

  voiceToggle.querySelector("span:last-child").textContent =
    voiceEnabled ? "음성 켜짐" : "음성 꺼짐";

  if (voiceEnabled) {
    showMessage("음성 안내를 켰습니다.", true);
  } else {
    window.speechSynthesis?.cancel();
    showMessage("음성 안내를 껐습니다.");
  }
});

// =====================================
// 5. 고대비 모드
// =====================================

contrastButton.addEventListener("click", () => {
  const enabled = document.body.classList.toggle("high-contrast");

  contrastButton.setAttribute("aria-pressed", String(enabled));

  showMessage(
    enabled ? "고대비 모드를 켰습니다." : "고대비 모드를 껐습니다.",
    true
  );
});

// =====================================
// 6. 글자 크기 조절
// =====================================

let fontScale = 1;

function changeFontSize(amount) {
  fontScale = Math.max(0.8, Math.min(1.6, fontScale + amount));

  document.documentElement.style.setProperty(
    "--font-scale",
    fontScale
  );

  showMessage(
    amount > 0 ? "글자를 크게 변경했습니다." : "글자를 작게 변경했습니다.",
    true
  );
}

increaseTextButton.addEventListener("click", () => {
  changeFontSize(0.1);
});

decreaseTextButton.addEventListener("click", () => {
  changeFontSize(-0.1);
});

// =====================================
// 7. Google Apps Script JSONP 연결
// =====================================

// Apps Script에 요청하고 결과를 받아오는 함수
function callBusApi(action, params = {}) {
  return new Promise((resolve, reject) => {
    const callbackName =
      "buscb_" + Date.now() + "_" + Math.floor(Math.random() * 100000);

    const script = document.createElement("script");
    const url = new URL(APPS_SCRIPT_URL);

    url.searchParams.set("action", action);
    url.searchParams.set("callback", callbackName);

    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });

    const cleanup = () => {
      delete window[callbackName];
      script.remove();
    };

    window[callbackName] = (response) => {
      cleanup();

      if (response && response.ok) {
        resolve(response.data);
      } else {
        reject(new Error(response?.error || "버스 API 요청에 실패했습니다."));
      }
    };

    script.onerror = () => {
      cleanup();
      reject(new Error("Google Apps Script 서버에 연결하지 못했습니다."));
    };

    script.src = url.toString();
    document.head.appendChild(script);

    // 응답이 너무 오래 걸릴 때 종료
    setTimeout(() => {
      if (window[callbackName]) {
        cleanup();
        reject(new Error("서버 응답 시간이 초과되었습니다."));
      }
    }, 20000);
  });
}

// =====================================
// 8. 현재 위치 표시
// =====================================

function setCurrentLocation(latitude, longitude, source = "GPS") {
  currentLocation = {
    lat: latitude,
    lng: longitude
  };

  const position = [latitude, longitude];

  if (currentMarker) {
    currentMarker.setLatLng(position);
  } else {
    currentMarker = L.marker(position).addTo(map);
  }

  currentMarker.bindPopup(
    source === "GPS" ? "현재 내 위치" : "테스트 위치"
  );

  map.setView(position, 17);

  // 현재 위치 주변 정류장 검색
  searchNearbyStations(latitude, longitude);
}

// =====================================
// 9. GPS로 현재 위치 찾기
// =====================================

locateButton.addEventListener("click", () => {
  if (!navigator.geolocation) {
    showMessage("이 브라우저는 위치 기능을 지원하지 않습니다.", true);
    return;
  }

  showMessage("현재 위치를 확인하고 있습니다.", true);

  navigator.geolocation.getCurrentPosition(
    (position) => {
      const latitude = position.coords.latitude;
      const longitude = position.coords.longitude;
      const accuracy = position.coords.accuracy;

      setCurrentLocation(latitude, longitude, "GPS");

      showMessage(
        `현재 위치를 찾았습니다. 위치 오차 범위는 약 ${Math.round(accuracy)}미터입니다. 주변 정류장을 검색합니다.`,
        true
      );
    },

    (error) => {
      let message = "현재 위치를 가져오지 못했습니다.";

      if (error.code === 1) {
        message = "위치 권한이 거부되었습니다. 브라우저에서 위치 권한을 허용해 주세요.";
      } else if (error.code === 2) {
        message = "현재 위치를 확인할 수 없습니다.";
      } else if (error.code === 3) {
        message = "위치 확인 시간이 초과되었습니다.";
      }

      showMessage(message, true);
    },

    {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 5000
    }
  );
});

// =====================================
// 10. 지도에서 테스트 위치 지정
// =====================================

manualLocationButton.addEventListener("click", () => {
  isPickingLocation = !isPickingLocation;

  manualLocationButton.setAttribute(
    "aria-pressed",
    String(isPickingLocation)
  );

  if (isPickingLocation) {
    showMessage("지도에서 원하는 위치를 한 번 눌러 주세요.", true);
  } else {
    showMessage("지도 위치 지정을 취소했습니다.");
  }
});

map.on("click", (event) => {
  if (!isPickingLocation) return;

  isPickingLocation = false;

  manualLocationButton.setAttribute("aria-pressed", "false");

  setCurrentLocation(
    event.latlng.lat,
    event.latlng.lng,
    "MANUAL"
  );

  showMessage(
    "테스트 위치를 지정했습니다. 주변 정류장을 검색합니다.",
    true
  );
});

// =====================================
// 11. 주변 버스 정류장 검색
// =====================================

async function searchNearbyStations(latitude, longitude) {
  stationResults.replaceChildren();

  clearStationMarkers();

  const heading = document.createElement("p");
  heading.className = "result-heading";
  heading.textContent = "주변 버스 정류장을 찾고 있습니다.";

  stationResults.appendChild(heading);

  try {
    const stations = await callBusApi("nearby", {
      lat: latitude,
      lng: longitude
    });

    stationResults.replaceChildren();

    if (!Array.isArray(stations) || stations.length === 0) {
      showMessage("주변에서 버스 정류장을 찾지 못했습니다.", true);
      return;
    }

    const resultHeading = document.createElement("p");
    resultHeading.className = "result-heading";
    resultHeading.textContent =
      `주변 버스 정류장 ${stations.length}개를 찾았습니다.`;

    stationResults.appendChild(resultHeading);

    stations.forEach((station) => {
      const lat = Number(station.gpsY);
      const lng = Number(station.gpsX);

      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        return;
      }

      const marker = L.marker([lat, lng]).addTo(map);

      // API에서 받은 정류장 이름을 안전하게 표시
      const popupContent = document.createElement("div");
      popupContent.textContent = station.name || "버스 정류장";
      marker.bindPopup(popupContent);

      stationMarkers.push(marker);

      const button = document.createElement("button");
      button.type = "button";
      button.className = "result-item";

      const name = document.createElement("strong");
      name.textContent = station.name || "이름 없는 정류장";

      const details = document.createElement("small");
      const distance =
        station.distanceMeters ??
        station.apiDistance ??
        station.dist;

      details.textContent =
        `정류장 번호: ${station.arsId || "정보 없음"}` +
        (distance !== undefined
          ? ` · 거리: 약 ${Math.round(Number(distance))}m`
          : "");

      const label = document.createElement("span");
      label.textContent = "지도에서 보기";

      const textGroup = document.createElement("span");
      textGroup.append(name, details);

      button.append(textGroup, label);

      button.addEventListener("click", () => {
        map.setView([lat, lng], 18);
        marker.openPopup();

        const message =
          `${station.name || "버스 정류장"}입니다. ` +
          `정류장 번호는 ${station.arsId || "확인할 수 없습니다"}입니다.`;

        showMessage(message, true);
      });

      stationResults.appendChild(button);
    });

    showMessage(
      `주변 버스 정류장을 ${stations.length}개 찾았습니다.`,
      true
    );

  } catch (error) {
    console.error(error);

    stationResults.replaceChildren();

    showMessage(
      `정류장 검색에 실패했습니다. ${error.message}`,
      true
    );
  }
}

function clearStationMarkers() {
  stationMarkers.forEach((marker) => {
    map.removeLayer(marker);
  });

  stationMarkers = [];
}

// =====================================
// 12. 목적지 검색
// =====================================

// OpenStreetMap의 Nominatim 장소 검색
async function searchDestination(query) {
  if (!query.trim()) {
    showMessage("목적지를 입력해 주세요.", true);
    return;
  }

  destinationResults.replaceChildren();

  const heading = document.createElement("p");
  heading.className = "result-heading";
  heading.textContent = "목적지를 검색하고 있습니다.";

  destinationResults.appendChild(heading);

  showMessage(`${query}을 검색하고 있습니다.`, true);

  try {
    const searchQuery = query + ", 서울, 대한민국";

    const url = new URL(
      "https://nominatim.openstreetmap.org/search"
    );

    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("q", searchQuery);
    url.searchParams.set("limit", "5");
    url.searchParams.set("countrycodes", "kr");
    url.searchParams.set("accept-language", "ko");

    const response = await fetch(url.toString());

    if (!response.ok) {
      throw new Error("장소 검색 서버에 연결하지 못했습니다.");
    }

    const results = await response.json();

    destinationResults.replaceChildren();

    if (!results.length) {
      showMessage("검색 결과가 없습니다. 다른 이름으로 검색해 주세요.", true);
      return;
    }

    const resultHeading = document.createElement("p");
    resultHeading.className = "result-heading";
    resultHeading.textContent = "목적지를 선택해 주세요.";

    destinationResults.appendChild(resultHeading);

    results.forEach((place) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "result-item";

      const title = document.createElement("strong");
      title.textContent = place.name || place.display_name;

      const address = document.createElement("small");
      address.textContent = place.display_name;

      button.append(title, address);

      button.addEventListener("click", () => {
        selectDestination(place);
      });

      destinationResults.appendChild(button);
    });

    showMessage(
      `목적지 검색 결과 ${results.length}개를 찾았습니다. 원하는 장소를 선택해 주세요.`,
      true
    );

  } catch (error) {
    console.error(error);

    destinationResults.replaceChildren();

    showMessage(
      `목적지 검색에 실패했습니다. ${error.message}`,
      true
    );
  }
}

// 목적지 선택
function selectDestination(place) {
  const latitude = Number(place.lat);
  const longitude = Number(place.lon);

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    showMessage("목적지 좌표를 확인할 수 없습니다.", true);
    return;
  }

  if (destinationMarker) {
    map.removeLayer(destinationMarker);
  }

  destinationMarker = L.marker([latitude, longitude]).addTo(map);

  const popupContent = document.createElement("div");
  popupContent.textContent = "목적지: " + (place.name || place.display_name);

  destinationMarker.bindPopup(popupContent).openPopup();

  map.setView([latitude, longitude], 17);

  destinationInput.value = place.name || place.display_name;

  destinationResults.replaceChildren();

  showMessage(
    `${place.name || place.display_name}을 목적지로 선택했습니다.`,
    true
  );
}

// 검색창에서 목적지 검색
document.getElementById("search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  searchDestination(destinationInput.value);
});

// =====================================
// 13. 음성 인식
// =====================================

const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

let recognition = null;
let isListening = false;

if (SpeechRecognition) {
  recognition = new SpeechRecognition();

  recognition.lang = "ko-KR";
  recognition.continuous = false;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onstart = () => {
    isListening = true;
    micButton.classList.add("listening");
    showMessage("목적지를 말씀해 주세요.");
  };

  recognition.onresult = (event) => {
    const result = event.results[0][0].transcript;

    destinationInput.value = result;

    showMessage(`${result}을 검색합니다.`, true);

    searchDestination(result);
  };

  recognition.onerror = (event) => {
    let message = "음성 인식 중 문제가 발생했습니다.";

    if (event.error === "not-allowed") {
      message = "마이크 권한을 허용해 주세요.";
    } else if (event.error === "no-speech") {
      message = "음성이 감지되지 않았습니다. 다시 말씀해 주세요.";
    } else if (event.error === "network") {
      message = "음성 인식 네트워크 오류가 발생했습니다.";
    }

    showMessage(message, true);
  };

  recognition.onend = () => {
    isListening = false;
    micButton.classList.remove("listening");
  };

} else {
  micButton.disabled = true;
  micButton.style.opacity = "0.5";
}

micButton.addEventListener("click", () => {
  if (!recognition) {
    showMessage("이 브라우저는 음성 인식을 지원하지 않습니다.", true);
    return;
  }

  if (isListening) {
    recognition.stop();
    return;
  }

  try {
    recognition.start();
  } catch (error) {
    showMessage("마이크를 시작할 수 없습니다. 다시 시도해 주세요.", true);
  }
});

// =====================================
// 14. 처음 화면 안내
// =====================================

window.addEventListener("load", () => {
  showMessage(
    "목적지를 검색하거나 내 위치 버튼을 눌러 주변 정류장을 찾아보세요."
  );
});
