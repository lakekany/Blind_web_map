
// =====================================
// 1. 지도 만들기
// =====================================

// 서울 시청을 기본 지도 중심으로 설정
const defaultPosition = [37.5665, 126.9780];

const map = L.map("map").setView(defaultPosition, 15);

// OpenStreetMap 지도 타일
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxZoom: 19
}).addTo(map);

// 기본 위치 마커
let currentMarker = L.marker(defaultPosition)
  .addTo(map)
  .bindPopup("기본 지도 위치");

// 현재 위치 마커와 정확도 원
let accuracyCircle = null;


// =====================================
// 2. 화면 요소 가져오기
// =====================================

const statusMessage = document.getElementById("status-message");
const destinationInput = document.getElementById("destination-input");
const micButton = document.getElementById("mic-button");

const contrastButton = document.getElementById("contrast-button");
const increaseTextButton = document.getElementById("increase-text");
const decreaseTextButton = document.getElementById("decrease-text");
const locateButton = document.getElementById("locate-button");
const voiceToggle = document.getElementById("voice-toggle");


// =====================================
// 3. 음성 안내 기능
// =====================================

let voiceEnabled = true;

function speak(message) {
  if (!voiceEnabled) return;

  if (!("speechSynthesis" in window)) {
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

  const label = voiceToggle.querySelector("span:last-child");

  if (voiceEnabled) {
    label.textContent = "음성 켜짐";
    showMessage("음성 안내를 켰습니다.", true);
  } else {
    label.textContent = "음성 꺼짐";

    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    showMessage("음성 안내를 껐습니다.");
  }
});


// =====================================
// 4. 고대비 모드
// =====================================

contrastButton.addEventListener("click", () => {
  const enabled = document.body.classList.toggle("high-contrast");

  contrastButton.setAttribute("aria-pressed", String(enabled));

  if (enabled) {
    showMessage("고대비 모드를 켰습니다.", true);
  } else {
    showMessage("고대비 모드를 껐습니다.", true);
  }
});


// =====================================
// 5. 글자 크기 조절
// =====================================

let fontScale = 1;

function changeFontSize(amount) {
  fontScale += amount;

  // 글자 크기는 최소 0.8배, 최대 1.6배
  fontScale = Math.max(0.8, Math.min(1.6, fontScale));

  document.documentElement.style.setProperty(
    "--font-scale",
    fontScale
  );

  if (amount > 0) {
    showMessage("글자를 크게 변경했습니다.", true);
  } else {
    showMessage("글자를 작게 변경했습니다.", true);
  }
}

increaseTextButton.addEventListener("click", () => {
  changeFontSize(0.1);
});

decreaseTextButton.addEventListener("click", () => {
  changeFontSize(-0.1);
});


// =====================================
// 6. 현재 위치 찾기
// =====================================

locateButton.addEventListener("click", () => {
  if (!navigator.geolocation) {
    showMessage("이 기기에서는 위치 기능을 사용할 수 없습니다.", true);
    return;
  }

  showMessage("현재 위치를 확인하고 있습니다.", true);

  navigator.geolocation.getCurrentPosition(
    (position) => {
      const latitude = position.coords.latitude;
      const longitude = position.coords.longitude;
      const accuracy = position.coords.accuracy;

      const currentPosition = [latitude, longitude];

      // 지도 이동
      map.setView(currentPosition, 17);

      // 기존 마커 위치 변경
      currentMarker.setLatLng(currentPosition);
      currentMarker.bindPopup("현재 내 위치");

      // GPS 정확도 원 표시
      if (accuracyCircle) {
        map.removeLayer(accuracyCircle);
      }

      accuracyCircle = L.circle(currentPosition, {
        radius: accuracy,
        color: "#1769AA",
        fillColor: "#3388FF",
        fillOpacity: 0.15
      }).addTo(map);

      showMessage(
        `현재 위치를 찾았습니다. 위치 오차 범위는 약 ${Math.round(accuracy)}미터입니다.`,
        true
      );
    },

    (error) => {
      let message = "현재 위치를 가져오지 못했습니다.";

      if (error.code === 1) {
        message = "위치 권한이 거부되었습니다. 브라우저 설정에서 위치 권한을 허용해 주세요.";
      } else if (error.code === 2) {
        message = "현재 위치를 확인할 수 없습니다.";
      } else if (error.code === 3) {
        message = "위치 확인 시간이 초과되었습니다. 다시 시도해 주세요.";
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
// 7. 목적지 입력 기능
// =====================================

document.getElementById("search-form").addEventListener("submit", (event) => {
  event.preventDefault();

  const destination = destinationInput.value.trim();

  if (!destination) {
    showMessage("목적지를 먼저 입력해 주세요.", true);
    destinationInput.focus();
    return;
  }

  showMessage(
    `${destination}을 목적지로 입력했습니다. 실제 목적지 검색 기능은 다음 단계에서 연결합니다.`,
    true
  );
});


// =====================================
// 8. 마이크 음성 인식 기능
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

    showMessage(`입력한 목적지는 ${result}입니다.`, true);
  };

  recognition.onerror = (event) => {
    let message = "음성 인식 중 문제가 발생했습니다.";

    if (event.error === "not-allowed") {
      message = "마이크 권한이 거부되었습니다. 브라우저에서 마이크 권한을 허용해 주세요.";
    } else if (event.error === "no-speech") {
      message = "음성이 감지되지 않았습니다. 다시 말해 주세요.";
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

  showMessage(
    "이 브라우저에서는 음성 인식을 지원하지 않습니다. 크롬 브라우저를 사용해 주세요."
  );
}


// 마이크 버튼 누르기
micButton.addEventListener("click", () => {
  if (!recognition) {
    showMessage("음성 인식을 지원하지 않는 브라우저입니다.", true);
    return;
  }

  if (isListening) {
    recognition.stop();
    return;
  }

  try {
    recognition.start();
  } catch (error) {
    showMessage("마이크를 시작할 수 없습니다. 잠시 후 다시 시도해 주세요.", true);
  }
});


// =====================================
// 9. 처음 화면 안내
// =====================================

window.addEventListener("load", () => {
  showMessage(
    "버스 길 안내 서비스입니다. 목적지를 입력하거나 마이크 버튼을 눌러 말씀해 주세요."
  );
});
