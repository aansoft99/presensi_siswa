/* Presensi Siswa SMKN 1 Plupuh — frontend ringan (tanpa framework).
 * Semua keputusan penting (sesi, di dalam poligon, anti fake-GPS, duplikat)
 * diambil/di-validasi ulang di server Apps Script. Kode di sini hanya
 * mengumpulkan sampel GPS mentah + foto kamera langsung, lalu mengirimnya. */
'use strict';

const API_BASE = '/api'; // redirect Netlify -> /.netlify/functions/api
const SCHOOL_CENTER = [-7.4283, 110.8890]; // acuan awal, diganti poligon server

const state = {
  config: null,
  me: null,               // {nis,nama,kelas}
  tokenSiswa: localStorage.getItem('tokenSiswa') || '',
  tokenAdmin: localStorage.getItem('tokenAdmin') || '',
  watchId: null,
  samples: [],            // sampel GPS mentah {lat,lng,acc,timestamp,receivedAt}
  gpsReady: false,
  median: null,
  cameraStream: null,
  photoData: null,        // base64 jpeg hasil kamera langsung
  photoAt: 0,
  clockOffsetMs: 0,
  studentMap: null, userMarker: null, accCircle: null, studentPoly: null,
  adminMap: null, adminPoly: null, adminMarkers: [], tempPoints: [],
  adminPresensiList: [],
};

/* ---------------- util ---------------- */
function $(id) { return document.getElementById(id); }
function show(el, on) { el.classList.toggle('hidden', !on); }
function alertBox(boxEl, text, kind) {
  boxEl.className = 'alert ' + (kind || '');
  boxEl.textContent = text;
  boxEl.classList.remove('hidden');
}
function hideAlert(boxEl) { boxEl.classList.add('hidden'); }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function deviceId() {
  let id = localStorage.getItem('deviceId');
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));
    localStorage.setItem('deviceId', id);
  }
  return id;
}
function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2);
}
async function apiCall(action, payload, method) {
  const url = API_BASE + '?action=' + encodeURIComponent(action);
  const opts = { method: method || 'POST', headers: { 'Accept': 'application/json' } };
  if ((method || 'POST') === 'POST') {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify({ ...(payload || {}), action });
  }
  const res = await fetch(url, opts);
  const text = await res.text();
  try { return JSON.parse(text); }
  catch (e) { throw new Error('Respons server tidak valid (HTTP ' + res.status + ').'); }
}
function haversineM(aLat, aLng, bLat, bLng) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad, dLng = (bLng - aLng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
function pointInPolygon(lat, lng, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lng !== undefined ? polygon[i].lng : polygon[i][1];
    const yi = polygon[i].lat !== undefined ? polygon[i].lat : polygon[i][0];
    const xj = polygon[j].lng !== undefined ? polygon[j].lng : polygon[j][1];
    const yj = polygon[j].lat !== undefined ? polygon[j].lat : polygon[j][0];
    if (((yi > lat) !== (yj > lat)) && (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}
function median(arr) {
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/* ---------------- peta satelit (Leaflet + Esri, gratis tanpa API key) ---------------- */
function satelliteLayers() {
  const sat = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    { attribution: 'Esri, Maxar, Earthstar Geographics', maxZoom: 20 }
  );
  const label = L.tileLayer(
    'https://{s}.basemaps.cartocdn.com/light_only_labels/{z}/{x}/{y}{r}.png',
    { attribution: '© OpenStreetMap contributors © CARTO', pane: 'shadowPane', maxZoom: 20 }
  );
  return [sat, label];
}
function createStudentMap() {
  if (state.studentMap) return;
  const center = state.config && state.config.pusat ? [state.config.pusat.lat, state.config.pusat.lng] : SCHOOL_CENTER;
  const map = L.map('mapStudent', { zoomControl: true }).setView(center, 18);
  satelliteLayers().forEach((l) => l.addTo(map));
  state.studentMap = map;
  drawStudentPolygon();
}
function drawStudentPolygon() {
  if (!state.studentMap || !state.config) return;
  const poly = state.config.poligon || [];
  if (state.studentPoly) { state.studentMap.removeLayer(state.studentPoly); state.studentPoly = null; }
  if (poly.length >= 3) {
    state.studentPoly = L.polygon(poly.map((p) => [p.lat, p.lng]), {
      color: '#00c853', weight: 3, fillColor: '#00c853', fillOpacity: 0.12,
    }).addTo(state.studentMap);
    state.studentMap.fitBounds(state.studentPoly.getBounds(), { padding: [24, 24] });
  } else {
    const c = state.config.pusat || { lat: SCHOOL_CENTER[0], lng: SCHOOL_CENTER[1] };
    state.studentPoly = L.circle([c.lat, c.lng], {
      radius: parseInt((state.config.setting || {}).radius_fallback_meter || '175', 10),
      color: '#00c853', weight: 3, fillColor: '#00c853', fillOpacity: 0.12,
    }).addTo(state.studentMap);
  }
}
function updateUserMarker(lat, lng, acc) {
  if (!state.studentMap) return;
  if (!state.userMarker) {
    state.userMarker = L.marker([lat, lng], {
      icon: L.divIcon({ className: 'user-dot', html: '<i></i>', iconSize: [18, 18] }),
    }).addTo(state.studentMap);
    state.accCircle = L.circle([lat, lng], { radius: acc || 30, color: '#1a73e8', weight: 1, fillOpacity: 0.08 }).addTo(state.studentMap);
  } else {
    state.userMarker.setLatLng([lat, lng]);
    state.accCircle.setLatLng([lat, lng]);
    state.accCircle.setRadius(Math.max(acc || 30, 5));
  }
}
function createAdminMap() {
  if (state.adminMap) { state.adminMap.invalidateSize(); renderAdminPolygon(); return; }
  const center = state.config && state.config.pusat ? [state.config.pusat.lat, state.config.pusat.lng] : SCHOOL_CENTER;
  const map = L.map('mapAdmin').setView(center, 18);
  satelliteLayers().forEach((l) => l.addTo(map));
  state.adminMap = map;
  map.on('click', (e) => {
    state.tempPoints.push({ nama: 'Titik ' + (state.tempPoints.length + 1), lat: e.latlng.lat, lng: e.latlng.lng });
    renderAdminPolygon();
  });
  renderAdminPolygon();
}
function renderAdminPolygon() {
  if (!state.adminMap) return;
  if (state.adminPoly) { state.adminMap.removeLayer(state.adminPoly); state.adminPoly = null; }
  state.adminMarkers.forEach((m) => state.adminMap.removeLayer(m));
  state.adminMarkers = [];
  const pts = state.tempPoints.map((p) => [p.lat, p.lng]);
  state.tempPoints.forEach((p, i) => {
    const m = L.marker([p.lat, p.lng]).bindTooltip((i + 1) + '. ' + (p.nama || '')).addTo(state.adminMap);
    state.adminMarkers.push(m);
  });
  if (pts.length >= 3) {
    state.adminPoly = L.polygon(pts, { color: '#00c853', weight: 3, fillColor: '#00c853', fillOpacity: 0.12 }).addTo(state.adminMap);
  } else if (pts.length >= 2) {
    state.adminPoly = L.polyline(pts, { color: '#00c853', weight: 3 }).addTo(state.adminMap);
  }
  $('polygonList').innerHTML = state.tempPoints.length
    ? state.tempPoints.map((p, i) => '<li>' + (i + 1) + '. ' + esc(p.nama || '') + ' — ' + p.lat.toFixed(6) + ', ' + p.lng.toFixed(6) + '</li>').join('')
    : '<li>Belum ada titik. Klik peta satelit untuk menambah.</li>';
}

/* ---------------- jam server & sesi ---------------- */
function setClockFromServer(serverNow) {
  // Format "yyyy-MM-dd HH:mm:ss" WIB -> hitung dari komponen UTC agar
  // tidak bergantung timezone HP.
  const m = String(serverNow || '').match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return;
  const serverUtcMs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  state.clockOffsetMs = serverUtcMs - Date.now();
}
setInterval(() => {
  const d = new Date(Date.now() + state.clockOffsetMs);
  const p = (n) => String(n).padStart(2, '0');
  const el = $('serverClock');
  if (el) el.textContent = p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
}, 1000);

function renderSession() {
  const cfg = state.config;
  if (!cfg || !cfg.sesi) return;
  const s = cfg.sesi, st = cfg.setting || {};
  if (cfg.namaSekolah) $('schoolName').textContent = cfg.namaSekolah;
  let label = 'Presensi Belum Dibuka', detail = s.keterangan || '';
  if (s.sesiAktif === 'MASUK') {
    label = s.statusDasar === 'TERLAMBAT' ? 'Presensi Masuk — Terlambat' : 'Presensi Masuk Dibuka';
    detail = 'Window ' + s.masukMulai + '–' + s.masukSelesai + ' WIB (batas terlambat ' + s.masukBatasTerlambat + ') • ' + s.hari + ', ' + s.tanggal;
  } else if (s.sesiAktif === 'PULANG') {
    label = 'Presensi Pulang Dibuka';
    detail = 'Window ' + s.pulangMulai + '–' + s.pulangSelesai + ' WIB • ' + s.hari + ', ' + s.tanggal;
  } else {
    detail = (s.keterangan || '') + ' • ' + s.hari + ', ' + s.tanggal +
      ' • Masuk ' + (st.masuk_mulai || s.masukMulai) + '–' + (st.masuk_selesai || s.masukSelesai) +
      ' • Pulang ' + s.pulangMulai + '–' + s.pulangSelesai;
  }
  $('sesiLabel').textContent = label;
  $('sesiDetail').textContent = detail;
  updateAbsenButton();
}
function updateAbsenButton() {
  const btn = $('btnAbsen');
  if (!state.me) return;
  const s = state.config && state.config.sesi;
  if (s && s.sesiAktif) {
    btn.textContent = s.sesiAktif === 'MASUK'
      ? (s.statusDasar === 'TERLAMBAT' ? 'Absen Masuk (Terlambat)' : 'Absen Masuk')
      : 'Absen Pulang';
  } else {
    btn.textContent = 'Presensi (di luar jam)';
  }
  btn.disabled = !(state.gpsReady && state.photoData && s && s.sesiAktif);
}

/* ---------------- GPS: sampling 5 detik, tanpa posisi dari cache ---------------- */
function setCheck(id, ok, value, bad) {
  const li = $(id);
  li.classList.toggle('ok', !!ok);
  li.classList.toggle('bad', !!bad);
  li.querySelector('b').textContent = value;
}
function evaluateGps() {
  const cfg = state.config || {};
  const st = cfg.setting || {};
  const maxAcc = parseFloat(st.max_akurasi_meter || '40');
  const maxSpread = parseFloat(st.max_spread_meter || '40');
  const recent = state.samples.slice(-6);
  $('chkSampleVal').textContent = String(state.samples.length);
  if (recent.length < 3) {
    setCheck('chkGps', false, 'menunggu sampel…');
    setCheck('chkAcc', false, '—');
    setCheck('chkArea', false, '—');
    state.gpsReady = false; state.median = null;
    updateAbsenButton(); return;
  }
  const medLat = median(recent.map((s) => s.lat));
  const medLng = median(recent.map((s) => s.lng));
  state.median = { lat: medLat, lng: medLng };
  const avgAcc = recent.reduce((a, s) => a + s.acc, 0) / recent.length;
  let spread = 0;
  recent.forEach((s) => { spread = Math.max(spread, haversineM(medLat, medLng, s.lat, s.lng)); });
  const spanMs = recent[recent.length - 1].timestamp - recent[0].timestamp;
  const allIdentical = recent.every((s) => s.lat === recent[0].lat && s.lng === recent[0].lng);
  const allAccIdentical = recent.every((s) => s.acc === recent[0].acc);

  // Deteksi pola fake GPS gratisan di HP: titik & akurasi persis sama terus.
  const statisMencurigakan = allIdentical && allAccIdentical && spanMs >= 3000;

  const poly = cfg.poligon || [];
  let inside;
  if (poly.length >= 3) inside = pointInPolygon(medLat, medLng, poly);
  else {
    const c = cfg.pusat || { lat: SCHOOL_CENTER[0], lng: SCHOOL_CENTER[1] };
    inside = haversineM(c.lat, c.lng, medLat, medLng) <= parseFloat(st.radius_fallback_meter || '175');
  }

  setCheck('chkGps', spanMs >= 4000 && spread <= maxSpread && !statisMencurigakan,
    statisMencurigakan ? 'statis persis — dicurigai fake GPS' : (Math.round(spanMs / 1000) + ' dtk, sebaran ' + Math.round(spread) + ' m'),
    statisMencurigakan || spread > maxSpread);
  setCheck('chkAcc', avgAcc <= maxAcc, '±' + Math.round(avgAcc) + ' m (maks ' + maxAcc + ' m)', avgAcc > maxAcc);
  setCheck('chkArea', inside, inside ? 'di dalam area sekolah' : 'di luar area sekolah', !inside);
  $('chkSample').classList.toggle('ok', recent.length >= 4);
  $('chkSampleVal').textContent = state.samples.length + ' sampel';

  state.gpsReady = spanMs >= 4000 && avgAcc <= maxAcc && spread <= maxSpread && inside && !statisMencurigakan;
  updateUserMarker(medLat, medLng, avgAcc);
  updateAbsenButton();
}
function startGps() {
  if (!navigator.geolocation) { alertBox($('alertBox'), 'Browser/HP ini tidak mendukung GPS.', 'err'); return; }
  if (state.watchId !== null) return;
  state.watchId = navigator.geolocation.watchPosition(
    (pos) => {
      state.samples.push({
        lat: pos.coords.latitude, lng: pos.coords.longitude,
        acc: pos.coords.accuracy || 999,
        timestamp: pos.timestamp || Date.now(), receivedAt: Date.now(),
      });
      if (state.samples.length > 14) state.samples.splice(0, state.samples.length - 14);
      evaluateGps();
    },
    (err) => {
      alertBox($('alertBox'), 'GPS tidak dapat dibaca: ' + err.message + '. Aktifkan Lokasi/Location di HP dan izinkan akses lokasi untuk situs ini, lalu muat ulang.', 'err');
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 } // maximumAge 0 = jangan pakai posisi cache lama
  );
}
function stopGps() {
  if (state.watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(state.watchId);
  state.watchId = null; state.samples = []; state.gpsReady = false;
}

/* ---------------- kamera langsung (bukan upload galeri) ---------------- */
function fitCameraWrap_() {
  // Kotak kamera DIPAKSA portrait 3:4 (bukan mengikuti aspek frame sensor
  // yang sering landscape). object-fit:cover lalu memotong frame dari
  // tengah — wajah tetap di tengah, dan crop capture memakai wilayah
  // yang sama persis dengan yang terlihat di preview.
  const v = $('camVideo');
  if (!v) return;
  const wrap = v.parentElement;
  const card = wrap && wrap.parentElement;
  if (!wrap || !card) return;
  const cs = getComputedStyle(card);
  const available = card.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  if (available <= 0) return;
  const ar = 0.75; // portrait 3:4 selalu
  const maxH = Math.max(260, Math.round(window.innerHeight * 0.62));
  let w = available;
  let h = w / ar;
  if (h > maxH) { h = maxH; w = Math.round(h * ar); }
  wrap.style.width = Math.round(w) + 'px';
  wrap.style.height = Math.round(h) + 'px';
  wrap.style.aspectRatio = 'auto';
}
window.addEventListener('resize', fitCameraWrap_);

async function startCamera() {
  // Presensi memakai SELFIE kamera depan ('user'), portrait 3:4.
  // Fallback ke kamera belakang hanya bila perangkat tidak punya kamera depan.
  const attempts = [
    { facing: 'user', constraints: { facingMode: { ideal: 'user' }, width: { ideal: 720 }, height: { ideal: 960 }, aspectRatio: { ideal: 0.75 } } },
    { facing: 'environment', constraints: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, aspectRatio: { ideal: 4 / 3 } } },
  ];
  let lastError = null;
  for (const attempt of attempts) {
    try {
      state.cameraStream = await navigator.mediaDevices.getUserMedia({
        video: attempt.constraints, audio: false,
      });
      state.cameraFacing = attempt.facing;
      break;
    } catch (e) {
      lastError = e;
      state.cameraStream = null;
    }
  }
  if (!state.cameraStream) {
    alertBox($('alertBox'), 'Kamera tidak dapat dibuka: ' + (lastError ? lastError.message : '') + '. Izinkan akses kamera untuk situs ini (wajib HTTPS).', 'err');
    return;
  }
  const v = $('camVideo');
  v.srcObject = state.cameraStream;
  v.onloadedmetadata = fitCameraWrap_;
  if (v.readyState >= 1) fitCameraWrap_();
  v.classList.toggle('selfie', state.cameraFacing === 'user');
  show($('camPlaceholder'), false);
  show($('btnCapture'), true);
  show($('btnCamera'), false);
}
function stopCamera() {
  if (state.cameraStream) state.cameraStream.getTracks().forEach((t) => t.stop());
  state.cameraStream = null;
}
function serverTimeForWatermark_() {
  // Waktu server WIB (koreksi offset dari serverNow), fallback jam HP bila offset belum ada.
  const useServer = !!state.clockOffsetMs;
  const d = new Date(Date.now() + (state.clockOffsetMs || 0));
  const p = (n) => String(n).padStart(2, '0');
  const Y = useServer ? d.getUTCFullYear() : d.getFullYear();
  const M = useServer ? d.getUTCMonth() + 1 : d.getMonth() + 1;
  const D = useServer ? d.getUTCDate() : d.getDate();
  const hh = useServer ? d.getUTCHours() : d.getHours();
  const mm = useServer ? d.getUTCMinutes() : d.getMinutes();
  const ss = useServer ? d.getUTCSeconds() : d.getSeconds();
  return p(D) + '/' + p(M) + '/' + Y + ' ' + p(hh) + ':' + p(mm) + ':' + p(ss) + ' WIB';
}
function watermarkLocation_() {
  const last = state.samples.length ? state.samples[state.samples.length - 1] : null;
  const point = state.median || (last ? { lat: last.lat, lng: last.lng } : null);
  if (!point) return 'Lokasi GPS: belum tersedia';
  const recent = state.samples.slice(-6);
  const avgAcc = recent.length ? Math.round(recent.reduce((a, s) => a + (s.acc || 0), 0) / recent.length) : null;
  const cfg = state.config || {};
  const poly = cfg.poligon || [];
  let insideText;
  if (poly.length >= 3) {
    insideText = pointInPolygon(point.lat, point.lng, poly) ? 'DI DALAM AREA' : 'DI LUAR AREA';
  } else {
    const c = cfg.pusat || { lat: SCHOOL_CENTER[0], lng: SCHOOL_CENTER[1] };
    const rad = parseFloat((cfg.setting || {}).radius_fallback_meter || '175');
    insideText = haversineM(c.lat, c.lng, point.lat, point.lng) <= rad ? 'DI DALAM AREA' : 'DI LUAR AREA';
  }
  return point.lat.toFixed(6) + ', ' + point.lng.toFixed(6) +
    ' • GPS ±' + (avgAcc === null ? '?' : avgAcc) + ' m • ' + insideText;
}
function capturePhoto() {
  const v = $('camVideo');
  if (!v.videoWidth) return;
  // Hasil foto SELALU portrait 3:4 (720x960): crop dari tengah frame
  // sumber — wilayah yang sama dengan yang terlihat di preview portrait,
  // apa pun orientasi asli frame kamera HP. Ukuran ini juga membuat
  // payload ringan untuk Apps Script (±100-200 KB setelah kompresi JPEG).
  const targetAR = 0.75;
  let srcW = v.videoWidth, srcH = v.videoHeight;
  if (srcW / srcH > targetAR) { srcW = Math.round(srcH * targetAR); }
  else { srcH = Math.round(srcW / targetAR); }
  const sx = Math.round((v.videoWidth - srcW) / 2);
  const sy = Math.round((v.videoHeight - srcH) / 2);
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 960;
  const ctx = canvas.getContext('2d');
  if (state.cameraFacing === 'user') {
    // Samakan hasil foto dengan preview selfie (tercermin horizontal).
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(v, sx, sy, srcW, srcH, 0, 0, canvas.width, canvas.height);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  // Watermark foto: teks putih DI TENGAH, di bawah wajah (sekitar 84% tinggi gambar).
  // Baris 1: nama/NIS + waktu server WIB. Baris 2: koordinat GPS + akurasi + status area.
  const wmLine1 = (state.me ? state.me.nama + ' (' + state.me.nis + ') • ' : '') + serverTimeForWatermark_();
  const wmLine2 = watermarkLocation_();
  function fitFont_(text, weight, maxPx, maxWidth) {
    let px = maxPx;
    ctx.font = weight + ' ' + px + 'px sans-serif';
    while (ctx.measureText(text).width > maxWidth && px > 10) {
      px -= 1;
      ctx.font = weight + ' ' + px + 'px sans-serif';
    }
    return ctx.measureText(text).width;
  }
  const wmW1 = fitFont_(wmLine1, 'bold', 15, canvas.width - 40);
  const wmW2 = fitFont_(wmLine2, '', 13, canvas.width - 40);
  const boxW = Math.min(canvas.width - 16, Math.max(wmW1, wmW2) + 28);
  const boxH = 64;
  const boxX = Math.round((canvas.width - boxW) / 2);
  const boxY = Math.max(0, Math.round(canvas.height * 0.84 - boxH / 2));
  ctx.fillStyle = 'rgba(0,0,0,.55)';
  if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(boxX, boxY, boxW, boxH, 12); ctx.fill(); }
  else { ctx.fillRect(boxX, boxY, boxW, boxH); }
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.shadowColor = 'rgba(0,0,0,.85)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  fitFont_(wmLine1, 'bold', 15, canvas.width - 40);
  ctx.fillText(wmLine1, canvas.width / 2, boxY + 24);
  fitFont_(wmLine2, '', 13, canvas.width - 40);
  ctx.fillText(wmLine2, canvas.width / 2, boxY + 46);
  ctx.textAlign = 'left';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  state.photoData = canvas.toDataURL('image/jpeg', 0.72);
  state.photoAt = Date.now();
  const img = $('camPreviewImg');
  img.src = state.photoData;
  fitCameraWrap_();
  show(img, true); show(v, false);
  show($('btnCapture'), false); show($('btnRetake'), true);
  setCheck('chkCam', true, 'foto diambil ' + new Date().toLocaleTimeString('id-ID'));
  updateAbsenButton();
}
function resetPhoto() {
  state.photoData = null; state.photoAt = 0;
  show($('camPreviewImg'), false); show($('camVideo'), true);
  show($('btnCapture'), !!state.cameraStream); show($('btnRetake'), false);
  setCheck('chkCam', false, 'belum diambil');
  updateAbsenButton();
}

/* ---------------- alur siswa ---------------- */
async function loadConfig() {
  const cfg = await apiCall('get_config', null, 'GET');
  if (!cfg.success) throw new Error(cfg.message || 'Gagal memuat konfigurasi.');
  state.config = cfg;
  setClockFromServer(cfg.serverNow);
  renderSession();
  if (state.studentMap) drawStudentPolygon();
  return cfg;
}
function showAbsenPanel() {
  show($('loginCard'), false);
  show($('absenCard'), true);
  if (state.me) {
    $('helloStudent').textContent = 'Halo, ' + state.me.nama + '!';
    $('studentInfo').textContent = 'NIS ' + state.me.nis + ' • Kelas ' + state.me.kelas;
  }
  createStudentMap();
  fitCameraWrap_();
  setTimeout(() => { if (state.studentMap) state.studentMap.invalidateSize(); fitCameraWrap_(); }, 60);
  startGps();
}
async function loadRiwayat() {
  if (!state.tokenSiswa) return;
  const r = await apiCall('riwayat', { token: state.tokenSiswa });
  if (!r.success) return;
  $('riwayatList').innerHTML = r.list.length
    ? r.list.map((x) => '<li><span><b>' + esc(x.jenis) + '</b> • ' + esc(x.status) + '<br>' + esc(x.tanggal) + ' ' + esc(x.waktu) + ' WIB</span>' +
      (x.fotoUrl ? '<a href="' + esc(x.fotoUrl) + '" target="_blank" rel="noopener">Foto</a>' : '') + '</li>').join('')
    : '<li>Belum ada riwayat.</li>';
}
function toWebSafeBase64_(dataUrl) {
  // Ubah base64 standar (+ dan /) menjadi web-safe (- dan _) agar payload
  // foto tidak rusak saat melewati redirect Apps Script / form encoding.
  const raw = String(dataUrl || '').substring(String(dataUrl || '').indexOf(',') + 1);
  return raw.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function submitAbsen() {
  const btn = $('btnAbsen');
  if (!state.gpsReady || !state.photoData) return;
  if (Date.now() - state.photoAt > 3 * 60 * 1000) {
    alertBox($('alertBox'), 'Foto sudah lebih dari 3 menit. Ambil foto baru sebelum absen.', 'warn');
    resetPhoto(); return;
  }
  btn.disabled = true; btn.textContent = 'Mengirim ke server…';
  try {
    const r = await apiCall('absen', {
      token: state.tokenSiswa,
      samples: state.samples.slice(-8),     // sampel mentah -> divalidasi ulang di server
      photoBase64: toWebSafeBase64_(state.photoData),
      deviceId: deviceId(),
      userAgent: navigator.userAgent,
      nonce: uuid(),
    });
    if (r.success) {
      alertBox($('alertBox'), r.message + (r.antiFakeScore ? ' (skor anti fake-GPS: ' + r.antiFakeScore + ')' : ''), 'ok');
      resetPhoto();
      await loadRiwayat();
    } else {
      alertBox($('alertBox'), r.message || 'Absen gagal.', 'err');
    }
  } catch (e) {
    alertBox($('alertBox'), 'Gagal menghubungi server: ' + e.message + '. Periksa koneksi internet lalu coba lagi.', 'err');
  } finally {
    await loadConfig().catch(() => {});
    updateAbsenButton();
  }
}
function logoutSiswa() {
  apiCall('logout', { token: state.tokenSiswa }).catch(() => {});
  localStorage.removeItem('tokenSiswa');
  state.tokenSiswa = ''; state.me = null;
  stopGps(); stopCamera(); resetPhoto();
  show($('absenCard'), false); show($('loginCard'), true);
  hideAlert($('alertBox'));
}

/* ---------------- alur admin ---------------- */
function fillSettingForm() {
  const st = (state.config && state.config.setting) || {};
  const form = $('settingForm');
  Object.keys(st).forEach((k) => {
    const el = form.elements[k];
    if (el) el.value = st[k];
  });
}
async function loadAdminPresensi() {
  const tanggal = $('adminDate').value || undefined;
  const r = await apiCall('admin_presensi', { token: state.tokenAdmin, tanggal });
  if (!r.success) { alertBox($('alertAdmin'), r.message || 'Gagal memuat rekap.', 'err'); return; }
  state.adminPresensiList = r.list || [];
  const list = state.adminPresensiList;
  $('statHadir').textContent = list.filter((x) => x.jenis === 'MASUK').length;
  $('statTerlambat').textContent = list.filter((x) => x.status === 'TERLAMBAT').length;
  $('statPulang').textContent = list.filter((x) => x.jenis === 'PULANG').length;
  $('presensiTable').querySelector('tbody').innerHTML = list.length
    ? list.slice().reverse().map((x) =>
        '<tr><td>' + esc(x.waktu) + '</td><td>' + esc(x.nis) + '</td><td>' + esc(x.nama) + '</td><td>' + esc(x.kelas) + '</td>' +
        '<td>' + esc(x.jenis) + '</td><td>' + esc(x.status) + '</td><td>' + esc(x.skorAntiFake) + (x.alasan ? '<br><small>' + esc(x.alasan) + '</small>' : '') + '</td>' +
        '<td>' + (x.fotoUrl ? '<a href="' + esc(x.fotoUrl) + '" target="_blank" rel="noopener">Lihat</a>' : '—') + '</td>' +
        '<td>' + esc(x.keterangan || '') + '</td></tr>').join('')
    : '<tr><td colspan="9">Tidak ada data pada tanggal ini.</td></tr>';
}
async function loadSiswaAdmin() {
  const r = await apiCall('list_siswa', { token: state.tokenAdmin });
  if (!r.success) { alertBox($('alertAdmin'), r.message || 'Gagal memuat siswa.', 'err'); return; }
  $('siswaTable').querySelector('tbody').innerHTML = (r.list || []).map((s) =>
    '<tr><td>' + esc(s.nis) + '</td><td>' + esc(s.nama) + '</td><td>' + esc(s.kelas) + '</td>' +
    '<td>' + (s.adaPerangkat ? 'YA' : 'belum') + '</td>' +
    '<td><button type="button" class="btn ghost" data-act="edit" data-nis="' + esc(s.nis) + '">Edit</button> ' +
    '<button type="button" class="btn ghost" data-act="reset" data-nis="' + esc(s.nis) + '">Reset HP</button> ' +
    '<button type="button" class="btn ghost" data-act="hapus" data-nis="' + esc(s.nis) + '">Hapus</button></td></tr>').join('')
    || '<tr><td colspan="5">Belum ada siswa.</td></tr>';
}
async function loadLogPenolakan() {
  const r = await apiCall('admin_log_penolakan', { token: state.tokenAdmin });
  if (!r.success) { alertBox($('alertAdmin'), r.message || 'Gagal memuat log penolakan.', 'err'); return; }
  $('logTable').querySelector('tbody').innerHTML = (r.list || []).length
    ? r.list.map((x) =>
        '<tr><td>' + esc(x.waktu) + '</td><td>' + esc(x.nis) + '</td><td>' + esc(x.nama) + '<br><small>' + esc(x.kelas) + '</small></td>' +
        '<td>' + esc(x.sesi) + '</td><td>' + esc(x.alasan) + (x.alasanAntiFake ? '<br><small>' + esc(x.alasanAntiFake) + '</small>' : '') + '</td>' +
        '<td>' + esc(x.skorAntiFake) + '</td><td>' + esc(x.diDalamPoligon || '—') + '</td></tr>').join('')
    : '<tr><td colspan="7">Belum ada percobaan absen yang ditolak.</td></tr>';
}
function showAdminPanel() {
  show($('adminLoginCard'), false);
  show($('adminPanel'), true);
  fillSettingForm();
  state.tempPoints = ((state.config && state.config.poligon) || []).map((p) => ({ nama: p.nama, lat: p.lat, lng: p.lng }));
  if ($('adminDate') && ! $('adminDate').value && state.config && state.config.sesi) $('adminDate').value = state.config.sesi.tanggal;
  setTimeout(createAdminMap, 60);
  loadAdminPresensi(); loadSiswaAdmin(); loadLogPenolakan();
}
function logoutAdmin() {
  apiCall('logout', { token: state.tokenAdmin }).catch(() => {});
  localStorage.removeItem('tokenAdmin');
  state.tokenAdmin = '';
  show($('adminPanel'), false); show($('adminLoginCard'), true);
  hideAlert($('alertAdmin'));
}
function exportCsv() {
  const rows = [['Waktu', 'NIS', 'Nama', 'Kelas', 'Jenis', 'Status', 'Lat', 'Lng', 'Akurasi', 'SkorAntiFake', 'FotoURL', 'Keterangan']];
  state.adminPresensiList.forEach((x) => rows.push([x.waktu, x.nis, x.nama, x.kelas, x.jenis, x.status, x.lat, x.lng, x.akurasi, x.skorAntiFake, x.fotoUrl, x.keterangan]));
  const csv = rows.map((r) => r.map((c) => '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"').join(',')).join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' }));
  a.download = 'presensi-' + ($('adminDate').value || 'semua') + '.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------------- navigasi tab ---------------- */
function selectTab(admin) {
  $('tabPresensi').classList.toggle('active', !admin);
  $('tabAdmin').classList.toggle('active', admin);
  show($('viewPresensi'), !admin);
  show($('viewAdmin'), admin);
  window.scrollTo({ top: 0 });
  if (!admin && state.me && state.studentMap) setTimeout(() => state.studentMap.invalidateSize(), 60);
  if (admin && state.tokenAdmin) setTimeout(createAdminMap, 60);
}

/* ---------------- wiring ---------------- */
document.addEventListener('DOMContentLoaded', async () => {
  $('tabPresensi').addEventListener('click', () => selectTab(false));
  $('tabAdmin').addEventListener('click', () => selectTab(true));

  try {
    await loadConfig();
  } catch (e) {
    alertBox($('alertBox'), 'Gagal memuat jadwal dari server: ' + e.message + ' Pastikan Netlify env APPS_SCRIPT_URL & API_SECRET sudah benar.', 'err');
  }
  setInterval(() => loadConfig().then(renderSession).catch(() => {}), 60000);

  // Pulihkan sesi siswa bila token masih berlaku
  if (state.tokenSiswa) {
    try {
      const r = await apiCall('riwayat', { token: state.tokenSiswa });
      if (r && r.success) {
        // data siswa diambil dari login terakhir yang tersimpan aman (NIS/nama/kelas saja)
        const saved = JSON.parse(localStorage.getItem('siswaProfil') || 'null');
        if (saved) { state.me = saved; showAbsenPanel(); loadRiwayat(); }
      } else { localStorage.removeItem('tokenSiswa'); state.tokenSiswa = ''; }
    } catch (e) { /* biarkan login manual */ }
  }

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault(); hideAlert($('alertBox'));
    try {
      const r = await apiCall('login_siswa', {
        nis: $('inputNis').value.trim(), pin: $('inputPin').value, deviceId: deviceId(),
      });
      if (!r.success) { alertBox($('alertBox'), r.message || 'Login gagal.', 'err'); return; }
      state.tokenSiswa = r.token;
      localStorage.setItem('tokenSiswa', r.token);
      state.me = r.siswa;
      localStorage.setItem('siswaProfil', JSON.stringify(r.siswa));
      if (r.config) { state.config = r.config; setClockFromServer(r.config.serverNow); renderSession(); }
      $('inputPin').value = '';
      showAbsenPanel(); loadRiwayat();
      alertBox($('alertBox'),
        r.siswa.perangkatBaru
          ? 'Login berhasil, tapi HP ini berbeda dari yang terdaftar. Absen tetap dicatat & ditandai "PERANGKAT BARU" untuk dicek admin.'
          : 'Login berhasil. Berdiri di dalam area sekolah, tunggu GPS stabil, lalu ambil foto.',
        r.siswa.perangkatBaru ? 'warn' : 'ok');
    } catch (err) {
      alertBox($('alertBox'), 'Gagal menghubungi server: ' + err.message, 'err');
    }
  });

  $('btnLogoutSiswa').addEventListener('click', logoutSiswa);
  $('btnCamera').addEventListener('click', startCamera);
  $('btnCapture').addEventListener('click', capturePhoto);
  $('btnRetake').addEventListener('click', resetPhoto);
  $('btnAbsen').addEventListener('click', submitAbsen);

  /* admin */
  $('adminLoginForm').addEventListener('submit', async (e) => {
    e.preventDefault(); hideAlert($('alertAdmin'));
    try {
      const r = await apiCall('login_admin', { username: $('inputAdminUser').value.trim(), password: $('inputAdminPass').value });
      if (!r.success) { alertBox($('alertAdmin'), r.message || 'Login admin gagal.', 'err'); return; }
      state.tokenAdmin = r.token;
      localStorage.setItem('tokenAdmin', r.token);
      $('inputAdminPass').value = '';
      if (r.config) { state.config = r.config; setClockFromServer(r.config.serverNow); }
      showAdminPanel();
    } catch (err) { alertBox($('alertAdmin'), 'Gagal menghubungi server: ' + err.message, 'err'); }
  });
  $('btnLogoutAdmin').addEventListener('click', logoutAdmin);

  $('settingForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const setting = {};
    for (const [k, v] of fd.entries()) if (v !== '') setting[k] = v;
    const r = await apiCall('save_setting', { token: state.tokenAdmin, setting });
    if (r.success) {
      state.config = r.config; renderSession(); fillSettingForm();
      alertBox($('alertAdmin'), r.message, 'ok');
    } else alertBox($('alertAdmin'), r.message || 'Gagal menyimpan setting.', 'err');
  });

  $('btnPolyUndo').addEventListener('click', () => { state.tempPoints.pop(); renderAdminPolygon(); });
  $('btnPolyClear').addEventListener('click', () => { state.tempPoints = []; renderAdminPolygon(); });
  $('btnPolySave').addEventListener('click', async () => {
    const r = await apiCall('save_polygon', { token: state.tokenAdmin, poligon: state.tempPoints });
    if (r.success) {
      state.config = r.config; renderSession(); drawStudentPolygon();
      alertBox($('alertAdmin'), r.message, 'ok');
    } else alertBox($('alertAdmin'), r.message || 'Gagal menyimpan poligon.', 'err');
  });

  $('siswaForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const r = await apiCall('simpan_siswa', {
      token: state.tokenAdmin,
      siswa: { nis: fd.get('nis'), nama: fd.get('nama'), kelas: fd.get('kelas'), pin: fd.get('pin') || undefined },
    });
    if (r.success) { alertBox($('alertAdmin'), r.message, 'ok'); e.target.reset(); loadSiswaAdmin(); }
    else alertBox($('alertAdmin'), r.message || 'Gagal menyimpan siswa.', 'err');
  });

  $('btnImport').addEventListener('click', async () => {
    const lines = $('importCsv').value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const list = lines.map((l) => {
      const p = l.split(/[,\t;]/).map((x) => x.trim());
      return { nis: p[0], nama: p[1], kelas: p[2] || '', pin: p[3] };
    });
    const r = await apiCall('import_siswa', { token: state.tokenAdmin, list });
    if (r.success) {
      alertBox($('alertAdmin'), r.message + (r.errors && r.errors.length ? ' Catatan: ' + r.errors.join(' • ') : ''), 'ok');
      loadSiswaAdmin();
    } else alertBox($('alertAdmin'), r.message || 'Import gagal.', 'err');
  });

  $('siswaTable').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const nis = btn.dataset.nis, act = btn.dataset.act;
    if (act === 'edit') {
      const row = btn.closest('tr').children;
      const f = $('siswaForm');
      f.elements.nis.value = nis;
      f.elements.nama.value = row[1].textContent;
      f.elements.kelas.value = row[2].textContent;
      f.elements.pin.value = '';
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const label = act === 'hapus' ? 'Hapus siswa ' + nis + '?' : 'Reset ikatan HP siswa ' + nis + '?';
    if (!confirm(label)) return;
    const action = act === 'hapus' ? 'hapus_siswa' : 'reset_perangkat';
    const r = await apiCall(action, { token: state.tokenAdmin, nis });
    alertBox($('alertAdmin'), r.message || 'Gagal.', r.success ? 'ok' : 'err');
    if (r.success) loadSiswaAdmin();
  });

  $('btnLoadPresensi').addEventListener('click', loadAdminPresensi);
  $('btnLoadLog').addEventListener('click', loadLogPenolakan);
  $('btnCsv').addEventListener('click', exportCsv);

  if (state.tokenAdmin) {
    // pulihkan panel admin bila token masih berlaku (dicek via list_siswa)
    apiCall('list_siswa', { token: state.tokenAdmin })
      .then((r) => { if (r && r.success) showAdminPanel(); })
      .catch(() => {});
  }
});
