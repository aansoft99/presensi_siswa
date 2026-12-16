/*************************************************************
 * PRESENSI SISWA SMK NEGERI 1 PLUPUH — BACKEND APPS SCRIPT
 * ------------------------------------------------------------
 * Database : Google Spreadsheet (dibuat oleh setupDatabase())
 * Foto     : Google Drive (folder dibuat oleh setupDatabase())
 * API      : doGet()/doPost() dipanggil lewat Netlify Function
 *            (frontend TIDAK memanggil script ini langsung,
 *             supaya URL script + API_SECRET tidak terekspos)
 *
 * TIDAK ada face-recognition / pencocokan wajah.
 * Foto hanya disimpan sebagai bukti presensi.
 *
 * Langkah awal (sekali saja, dari editor Apps Script):
 *  1. Project Settings > Script Properties > tambah API_SECRET
 *     (isi string acak panjang, samakan dengan env di Netlify)
 *  2. Jalankan fungsi setupDatabase()
 *  3. Ganti password admin (lihat gantiPasswordAdminManual_)
 *  4. Deploy > New deployment > Web app
 *     Execute as: Me | Who has access: Anyone
 *************************************************************/

var TZ_ = 'Asia/Jakarta';
var CACHE_CONFIG_SEC_ = 60;      // setting + poligon (ringan, tetap segar)
var CACHE_SISWA_SEC_ = 600;      // data 1 siswa
var CACHE_TOKEN_SEC_ = 14400;    // 4 jam (maksimum CacheService 6 jam)
var PROP_SS_ = 'SPREADSHEET_ID';
var PROP_FOLDER_ = 'DRIVE_FOLDER_ID';
var PROP_SECRET_ = 'API_SECRET';

/* ==========================================================
   1) SETUP DATABASE — jalankan SEKALI dari editor Apps Script
   ========================================================== */
function setupDatabase() {
  // --- Spreadsheet ---
  var props = PropertiesService.getScriptProperties();
  var ssId = props.getProperty(PROP_SS_);
  var ss;
  if (ssId) {
    ss = SpreadsheetApp.openById(ssId);
  } else {
    ss = SpreadsheetApp.create('Presensi SMKN 1 Plupuh - Database');
    props.setProperty(PROP_SS_, ss.getId());
  }

  var defs = {
    'Siswa': ['NIS', 'Nama', 'Kelas', 'PIN_Hash', 'Aktif', 'PerangkatID', 'TerakhirLogin', 'Dibuat'],
    'Admin': ['Username', 'Password_Hash', 'Role', 'Aktif'],
    'Setting': ['Key', 'Nilai', 'Keterangan'],
    'Poligon': ['Urutan', 'NamaTitik', 'Latitude', 'Longitude'],
    'Presensi': ['ID', 'Tanggal', 'Waktu_Jakarta', 'NIS', 'Nama', 'Kelas', 'Jenis', 'Status',
      'Latitude', 'Longitude', 'Akurasi_m', 'JarakDariTitik_m', 'DiDalamPoligon',
      'FotoURL', 'FotoID', 'SkorAntiFake', 'AlasanAntiFake', 'PerangkatID', 'UserAgent', 'Keterangan']
  };

  Object.keys(defs).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.appendRow(defs[name]);
      sh.getRange(1, 1, 1, defs[name].length).setFontWeight('bold').setFrozenRows(1);
    }
  });

  // Sheet default bawaan spreadsheet baru -> hapus bila kosong & tidak terpakai
  var sheet1 = ss.getSheetByName('Sheet1');
  if (sheet1 && ss.getSheets().length > Object.keys(defs).length) sheet1.hideSheet();

  // --- Folder Drive untuk foto ---
  var folderId = props.getProperty(PROP_FOLDER_);
  var folder;
  if (folderId) {
    folder = DriveApp.getFolderById(folderId);
  } else {
    var found = DriveApp.getFoldersByName('Presensi SMKN1Plupuh - Foto');
    folder = found.hasNext() ? found.next() : DriveApp.createFolder('Presensi SMKN1Plupuh - Foto');
    props.setProperty(PROP_FOLDER_, folder.getId());
  }

  // --- Setting default (hanya diisi bila kosong) ---
  var setSh = ss.getSheetByName('Setting');
  if (setSh.getLastRow() <= 1) {
    defaultSettings_().forEach(function (r) { setSh.appendRow(r); });
  }

  // --- Poligon default KASAR di sekitar kampus (WAJIB disesuaikan admin
  //     dengan klik di peta satelit pada panel Admin!)
  // Pusat acuan publik sekolah: -7.4283, 110.8890 (Jl. Raya Sambirejo).
  var polSh = ss.getSheetByName('Poligon');
  if (polSh.getLastRow() <= 1) {
    var c = [-7.4283, 110.8890], dLat = 0.0009, dLng = 0.00135;
    [
      ['Titik 1 (NW)', c[0] + dLat, c[1] - dLng],
      ['Titik 2 (NE)', c[0] + dLat, c[1] + dLng],
      ['Titik 3 (SE)', c[0] - dLat, c[1] + dLng],
      ['Titik 4 (SW)', c[0] - dLat, c[1] - dLng]
    ].forEach(function (p, i) { polSh.appendRow([i + 1, p[0], p[1], p[2]]); });
  }

  // --- Admin default (WAJIB diganti! lihat gantiPasswordAdminManual_) ---
  var admSh = ss.getSheetByName('Admin');
  if (admSh.getLastRow() <= 1) {
    admSh.appendRow(['admin', hashSecret_('admin123'), 'ADMIN', 'YA']);
  }

  // --- 1 siswa contoh (hapus setelah data asli dimasukkan via panel admin) ---
  var sisSh = ss.getSheetByName('Siswa');
  if (sisSh.getLastRow() <= 1) {
    sisSh.appendRow(['12345678', 'SISWA CONTOH - HAPUS', 'XII RPL 1', hashSecret_('123456'), 'YA', '', '', fmtDateTime_(new Date())]);
  }

  clearConfigCache_();
  var msg =
    'SETUP SELESAI\n\n' +
    'Spreadsheet : ' + ss.getUrl() + '\n' +
    'ID Spreadsheet (tersimpan otomatis di Script Properties): ' + ss.getId() + '\n' +
    'Folder foto : ' + folder.getUrl() + '\n\n' +
    'SELANJUTNYA:\n' +
    '1. Jalankan gantiPasswordAdminManual_ setelah mengisi password baru di dalamnya.\n' +
    '2. Sesuaikan poligon di panel Admin (peta satelit).\n' +
    '3. Deploy > New deployment > Web app (Execute as: Me, Access: Anyone).\n' +
    '4. Salin URL /exec ke Netlify env APPS_SCRIPT_URL.';
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); }
  return msg;
}

/* GANTI PASSWORD ADMIN:
 * 1) Ubah username/password di bawah ini.
 * 2) Jalankan fungsi ini SEKALI dari editor.
 * 3) Kembalikan password di bawah ini menjadi contoh lagi / hapus barisnya.
 *    (password yang tersimpan di sheet adalah HASH, bukan teks asli) */
function gantiPasswordAdminManual_() {
  var usernameBaru = 'admin';
  var passwordBaru = 'GANTI_DENGAN_PASSWORD_YANG_KUAT';
  setAdminPassword_(usernameBaru, passwordBaru);
  Logger.log('Password admin "' + usernameBaru + '" diperbarui (tersimpan sebagai hash).');
}

function defaultSettings_() {
  return [
    ['nama_sekolah', 'SMK Negeri 1 Plupuh', 'Nama tampil di aplikasi'],
    ['mode_presensi', 'OTOMATIS', 'OTOMATIS | MASUK_SAJA | PULANG_SAJA | TUTUP — OTOMATIS mengikuti jam di bawah'],
    ['masuk_mulai', '06:30', 'Awal window presensi masuk (semua hari sekolah)'],
    ['masuk_selesai', '07:00', 'Akhir window tepat waktu masuk'],
    ['masuk_batas_terlambat', '07:30', 'Masih boleh absen masuk (status TERLAMBAT) sampai jam ini. Samakan dgn masuk_selesai utk menutup presensi tepat 07:00'],
    ['pulang_mulai_senin_kamis', '15:15', 'Awal window pulang Senin-Kamis'],
    ['pulang_selesai_senin_kamis', '15:40', 'Akhir window pulang Senin-Kamis'],
    ['pulang_batas_senin_kamis', '15:40', 'Batas akhir mutlak pulang Senin-Kamis (samakan dgn pulang_selesai bila ingin ketat)'],
    ['pulang_mulai_jumat', '13:55', 'Awal window pulang Jumat'],
    ['pulang_selesai_jumat', '14:15', 'Akhir window pulang Jumat'],
    ['pulang_batas_jumat', '14:15', 'Batas akhir mutlak pulang Jumat'],
    ['sabtu_aktif', 'TIDAK', 'YA bila Sabtu adalah hari sekolah dgn jam sama seperti Senin-Kamis'],
    ['minggu_aktif', 'TIDAK', 'YA hanya bila Minggu hari sekolah (sangat jarang)'],
    ['max_akurasi_meter', '40', 'GPS ditolak bila akurasi rata-rata lebih besar dari ini (meter)'],
    ['max_spread_meter', '40', 'GPS ditolak bila sebaran sampel terlalu liar (meter)'],
    ['radius_fallback_meter', '175', 'Dipakai HANYA bila poligon < 3 titik: jarak maksimum dari titik pusat sekolah (meter)'],
    ['foto_wajib', 'YA', 'YA = absen ditolak tanpa foto dari kamera langsung']
  ];
}

/* ==========================================================
   2) UTILITAS UMUM
   ========================================================== */
function getDb_() {
  var id = PropertiesService.getScriptProperties().getProperty(PROP_SS_);
  if (!id) throw new Error('Database belum dibuat. Jalankan setupDatabase() terlebih dahulu.');
  return SpreadsheetApp.openById(id);
}
function cache_() { return CacheService.getScriptCache(); }
function clearConfigCache_() {
  cache_().remove('config_settings');
  cache_().remove('config_polygon');
}
function sha256Hex_(text) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  return d.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}
function hashSecret_(secret) {
  var salt = PropertiesService.getScriptProperties().getProperty(PROP_SECRET_) || 'SMKN1PLUPUH';
  return sha256Hex_(salt + '::' + String(secret));
}
function setAdminPassword_(username, password) {
  var sh = getDb_().getSheetByName('Admin');
  var values = sh.getDataRange().getValues();
  var hash = hashSecret_(password);
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(username)) {
      sh.getRange(i + 1, 2).setValue(hash);
      return;
    }
  }
  sh.appendRow([username, hash, 'ADMIN', 'YA']);
}
function fmtDate_(date) { return Utilities.formatDate(date, TZ_, 'yyyy-MM-dd'); }
function fmtTime_(date) { return Utilities.formatDate(date, TZ_, 'HH:mm:ss'); }
function fmtDateTime_(date) { return Utilities.formatDate(date, TZ_, 'yyyy-MM-dd HH:mm:ss'); }
function normalizeTanggal_(v) {
  if (v instanceof Date) return fmtDate_(v);
  var s = String(v || '');
  return s.length >= 10 ? s.substring(0, 10) : s;
}
function sheetObjects_(sheet) {
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  var head = values[0].map(String);
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var o = {};
    head.forEach(function (h, c) { o[h] = values[i][c]; });
    o.__row = i + 1;
    out.push(o);
  }
  return out;
}
function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function fail_(message, extra) {
  var o = { success: false, message: message };
  if (extra) Object.keys(extra).forEach(function (k) { o[k] = extra[k]; });
  return o;
}
function checkSecret_(provided) {
  var expected = PropertiesService.getScriptProperties().getProperty(PROP_SECRET_);
  if (!expected) return true; // belum diset: izinkan, tapi README mewajibkan mengisinya
  return String(provided || '') === String(expected);
}
function requireSecretOrFail_(body) {
  return checkSecret_(body && body._secret) ? null : fail_('Akses API ditolak (secret tidak cocok).');
}

/* ==========================================================
   3) SETTING + POLIGON (di-cache — kunci performa)
   ========================================================== */
function getSettings_(bypassCache) {
  if (!bypassCache) {
    var c = cache_().get('config_settings');
    if (c) return JSON.parse(c);
  }
  var rows = sheetObjects_(getDb_().getSheetByName('Setting'));
  var s = {};
  rows.forEach(function (r) { s[String(r.Key)] = String(r.Nilai); });
  // gabung default bila ada key yang hilang di sheet
  defaultSettings_().forEach(function (r) { if (s[r[0]] === undefined) s[r[0]] = r[1]; });
  cache_().put('config_settings', JSON.stringify(s), CACHE_CONFIG_SEC_);
  return s;
}
function getPolygon_(bypassCache) {
  if (!bypassCache) {
    var c = cache_().get('config_polygon');
    if (c) return JSON.parse(c);
  }
  var rows = sheetObjects_(getDb_().getSheetByName('Poligon'));
  var pts = rows
    .filter(function (r) { return isFinite(parseFloat(r.Latitude)) && isFinite(parseFloat(r.Longitude)); })
    .sort(function (a, b) { return (parseInt(a.Urutan, 10) || 0) - (parseInt(b.Urutan, 10) || 0); })
    .map(function (r) { return { nama: String(r.NamaTitik || ''), lat: parseFloat(r.Latitude), lng: parseFloat(r.Longitude) }; });
  cache_().put('config_polygon', JSON.stringify(pts), CACHE_CONFIG_SEC_);
  return pts;
}
function getConfigPublic_() {
  var settings = getSettings_(false);
  var polygon = getPolygon_(false);
  var publicKeys = ['nama_sekolah', 'mode_presensi', 'masuk_mulai', 'masuk_selesai', 'masuk_batas_terlambat',
    'pulang_mulai_senin_kamis', 'pulang_selesai_senin_kamis', 'pulang_batas_senin_kamis',
    'pulang_mulai_jumat', 'pulang_selesai_jumat', 'pulang_batas_jumat',
    'max_akurasi_meter', 'max_spread_meter', 'radius_fallback_meter', 'foto_wajib'];
  var pub = {};
  publicKeys.forEach(function (k) { pub[k] = settings[k]; });
  var now = new Date();
  return {
    success: true,
    namaSekolah: settings.nama_sekolah || 'SMK Negeri 1 Plupuh',
    setting: pub,
    poligon: polygon,
    pusat: polygon.length ? centroid_(polygon) : { lat: -7.4283, lng: 110.8890 },
    serverNow: fmtDateTime_(now),
    sesi: getSessionInfo_(settings, now)
  };
}

/* ==========================================================
   4) JADWAL / SESI — selalu dihitung dari jam SERVER (Asia/Jakarta),
      jam dari HP siswa diabaikan untuk menentukan sesi.
   ========================================================== */
function toMinutes_(hhmm) {
  var p = String(hhmm || '').split(':');
  return (parseInt(p[0], 10) || 0) * 60 + (parseInt(p[1], 10) || 0);
}
function getSessionInfo_(settings, now) {
  now = now || new Date();
  var u = parseInt(Utilities.formatDate(now, TZ_, 'u'), 10); // 1=Senin .. 7=Minggu
  var namaHari = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'][u - 1] || '';
  var hhmmss = Utilities.formatDate(now, TZ_, 'HH:mm:ss');
  var nowMin = toMinutes_(hhmmss.substring(0, 5)) + parseInt(hhmmss.substring(6, 8), 10) / 60;

  var isJumat = (u === 5);
  var pulangMulai = isJumat ? settings.pulang_mulai_jumat : settings.pulang_mulai_senin_kamis;
  var pulangSelesai = isJumat ? settings.pulang_selesai_jumat : settings.pulang_selesai_senin_kamis;
  var pulangBatas = isJumat ? (settings.pulang_batas_jumat || pulangSelesai) : (settings.pulang_batas_senin_kamis || pulangSelesai);

  var info = {
    tanggal: fmtDate_(now), hari: namaHari, hariKe: u, jamServer: hhmmss,
    sesiAktif: null, statusDasar: null, keterangan: '',
    masukMulai: settings.masuk_mulai, masukSelesai: settings.masuk_selesai,
    masukBatasTerlambat: settings.masuk_batas_terlambat || settings.masuk_selesai,
    pulangMulai: pulangMulai, pulangSelesai: pulangSelesai, pulangBatas: pulangBatas,
    isJumat: isJumat
  };

  var mode = String(settings.mode_presensi || 'OTOMATIS').toUpperCase();
  if (mode === 'TUTUP') { info.keterangan = 'Presensi ditutup admin hari ini.'; return info; }
  if (u === 6 && String(settings.sabtu_aktif).toUpperCase() !== 'YA') { info.keterangan = 'Hari Sabtu libur (bisa diubah di Setting admin).'; return info; }
  if (u === 7 && String(settings.minggu_aktif).toUpperCase() !== 'YA') { info.keterangan = 'Hari Minggu libur.'; return info; }

  var mMulai = toMinutes_(info.masukMulai), mSelesai = toMinutes_(info.masukSelesai), mBatas = toMinutes_(info.masukBatasTerlambat);
  var pMulai = toMinutes_(pulangMulai), pSelesai = toMinutes_(pulangSelesai), pBatas = toMinutes_(pulangBatas);
  var bolehMasuk = (mode === 'OTOMATIS' || mode === 'MASUK_SAJA');
  var bolehPulang = (mode === 'OTOMATIS' || mode === 'PULANG_SAJA');

  if (bolehMasuk && nowMin >= mMulai && nowMin <= mSelesai) {
    info.sesiAktif = 'MASUK'; info.statusDasar = 'HADIR';
    info.keterangan = 'Window presensi MASUK sedang dibuka.';
  } else if (bolehMasuk && nowMin > mSelesai && nowMin <= mBatas) {
    info.sesiAktif = 'MASUK'; info.statusDasar = 'TERLAMBAT';
    info.keterangan = 'Window presensi MASUK (terlambat) sedang dibuka.';
  } else if (bolehPulang && nowMin >= pMulai && nowMin <= pBatas) {
    info.sesiAktif = 'PULANG'; info.statusDasar = 'PULANG';
    info.keterangan = 'Window presensi PULANG sedang dibuka.';
  } else if (nowMin < mMulai) {
    info.keterangan = 'Presensi masuk dibuka pukul ' + info.masukMulai + ' WIB.';
  } else if (nowMin > mBatas && nowMin < pMulai) {
    info.keterangan = 'Presensi masuk sudah ditutup. Pulang dibuka pukul ' + pulangMulai + ' WIB.';
  } else if (nowMin > pBatas) {
    info.keterangan = 'Presensi hari ini sudah ditutup.';
  }
  return info;
}

/* ==========================================================
   5) GEOGRAFI — point-in-polygon di SERVER (hasil HP tidak dipercaya)
   ========================================================== */
function haversineM_(lat1, lng1, lat2, lng2) {
  var R = 6371000, rad = Math.PI / 180;
  var dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
function centroid_(polygon) {
  var lat = 0, lng = 0;
  polygon.forEach(function (p) { lat += p.lat; lng += p.lng; });
  return { lat: lat / polygon.length, lng: lng / polygon.length };
}
function pointInPolygon_(lat, lng, polygon) {
  // Ray-casting: x = longitude, y = latitude
  var inside = false;
  for (var i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    var xi = polygon[i].lng, yi = polygon[i].lat;
    var xj = polygon[j].lng, yj = polygon[j].lat;
    var intersect = ((yi > lat) !== (yj > lat)) &&
      (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}
function median_(arr) {
  var s = arr.slice().sort(function (a, b) { return a - b; });
  var m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/* Validasi sampel GPS mentah dari browser.
 * Server MENGHITUNG ULANG semuanya: median, sebaran, kecepatan,
 * skor heuristik anti fake-GPS. Boolean "di dalam area" dari HP diabaikan. */
function validateSamples_(samples, settings, polygon) {
  var reasons = [];
  var clean = (samples || []).filter(function (s) {
    return s && isFinite(parseFloat(s.lat)) && isFinite(parseFloat(s.lng));
  }).map(function (s) {
    return {
      lat: parseFloat(s.lat), lng: parseFloat(s.lng),
      acc: isFinite(parseFloat(s.acc)) ? parseFloat(s.acc) : 999,
      ts: parseInt(s.timestamp, 10) || parseInt(s.receivedAt, 10) || 0
    };
  });
  if (clean.length < 3) {
    return { valid: false, reasons: ['Sampel GPS kurang dari 3. Tunggu GPS stabil lalu coba lagi.'] };
  }
  var medLat = median_(clean.map(function (s) { return s.lat; }));
  var medLng = median_(clean.map(function (s) { return s.lng; }));
  var avgAcc = clean.reduce(function (a, s) { return a + s.acc; }, 0) / clean.length;
  var spread = 0;
  clean.forEach(function (s) { spread = Math.max(spread, haversineM_(medLat, medLng, s.lat, s.lng)); });
  var tsArr = clean.map(function (s) { return s.ts; }).filter(function (t) { return t > 0; });
  var durationMs = tsArr.length >= 2 ? (Math.max.apply(null, tsArr) - Math.min.apply(null, tsArr)) : 0;

  var maxAcc = parseFloat(settings.max_akurasi_meter) || 40;
  var maxSpread = parseFloat(settings.max_spread_meter) || 40;
  if (avgAcc > maxAcc) reasons.push('Akurasi GPS terlalu buruk (rata-rata ' + Math.round(avgAcc) + ' m, batas ' + maxAcc + ' m). Coba di area terbuka / jauh dari atap metal.');
  if (spread > maxSpread) reasons.push('Posisi GPS meloncat-loncat (sebaran ' + Math.round(spread) + ' m). Tetap di tempat dan tunggu stabil.');
  if (durationMs > 0 && durationMs < 2500) reasons.push('Sampel GPS diambil terlalu cepat. Tunggu beberapa detik agar posisi terbaca stabil.');

  // --- Skor heuristik anti fake-GPS (semakin tinggi semakin mencurigakan) ---
  var score = 0, flags = [];
  var first = clean[0];
  var allIdentical = clean.every(function (s) { return s.lat === first.lat && s.lng === first.lng; });
  var allAccIdentical = clean.every(function (s) { return s.acc === first.acc; });
  // Khas fake GPS gratisan: satu titik diam, diset manual lalu dikunci.
  // GPS asli (bahkan saat orang diam) selalu punya jitter beberapa meter
  // dan akurasi yang berubah-ubah antar-sampel selama >4 detik.
  if (allIdentical) { score += 35; flags.push('koordinat persis sama di semua sampel (titik diam khas fake GPS)'); }
  if (allAccIdentical) { score += 25; flags.push('akurasi persis sama di semua sampel'); }
  if (spread < 0.5 && durationMs >= 4000) { score += 20; flags.push('tidak ada variasi posisi sama sekali selama ' + Math.round(durationMs / 1000) + ' detik'); }
  var rounded = clean.every(function (s) {
    return Math.abs(s.lat * 10000 - Math.round(s.lat * 10000)) < 1e-9 &&
           Math.abs(s.lng * 10000 - Math.round(s.lng * 10000)) < 1e-9;
  });
  if (rounded && clean.length >= 4) { score += 15; flags.push('koordinat tampak dibulatkan manual'); }

  for (var i = 1; i < clean.length; i++) {
    var dt = (clean[i].ts && clean[i - 1].ts) ? Math.abs(clean[i].ts - clean[i - 1].ts) : 0;
    var d = haversineM_(clean[i - 1].lat, clean[i - 1].lng, clean[i].lat, clean[i].lng);
    if (dt > 0 && dt < 3000 && d > 25) { score += 35; flags.push('lonjakan posisi tidak masuk akal (teleport)'); break; }
  }
  if (tsArr.length) {
    var newest = Math.max.apply(null, tsArr);
    var age = Date.now() - newest;
    if (age > 120000 || age < -120000) { score += 20; flags.push('stempel waktu GPS tidak wajar (jam HP diubah / replay?)'); }
  }
  if (score >= 50) reasons.push('Terdeteksi pola mencurigakan (kemungkinan fake GPS): ' + flags.join('; '));

  // --- Cek poligon / radius dari titik MEDIAN ---
  var insideCount = 0;
  clean.forEach(function (s) {
    var inside = polygon.length >= 3
      ? pointInPolygon_(s.lat, s.lng, polygon)
      : haversineM_(centroid_(polygon.length ? polygon : [{ lat: -7.4283, lng: 110.8890 }]).lat,
                    centroid_(polygon.length ? polygon : [{ lat: -7.4283, lng: 110.8890 }]).lng, s.lat, s.lng) <= (parseFloat(settings.radius_fallback_meter) || 175);
    if (inside) insideCount++;
  });
  var c = centroid_(polygon.length ? polygon : [{ lat: -7.4283, lng: 110.8890 }]);
  var medInside = polygon.length >= 3
    ? pointInPolygon_(medLat, medLng, polygon)
    : haversineM_(c.lat, c.lng, medLat, medLng) <= (parseFloat(settings.radius_fallback_meter) || 175);
  var distCentroid = haversineM_(c.lat, c.lng, medLat, medLng);
  if (!medInside) reasons.push('Posisi berada di LUAR area sekolah.');
  else if (insideCount / clean.length < 0.75) reasons.push('Sebagian besar sampel GPS berada di luar area sekolah.');

  return {
    valid: reasons.length === 0,
    reasons: reasons,
    medLat: medLat, medLng: medLng, avgAcc: avgAcc, spread: spread,
    durationMs: durationMs, score: score, flags: flags,
    inside: medInside && (insideCount / clean.length >= 0.75),
    insideRatio: insideCount / clean.length,
    distCentroid: distCentroid
  };
}

/* ==========================================================
   6) TOKEN & LOGIN
   ========================================================== */
function makeToken_(payload) {
  var token = Utilities.getUuid() + Utilities.getUuid();
  payload.exp = Date.now() + CACHE_TOKEN_SEC_ * 1000;
  cache_().put('token_' + sha256Hex_(token), JSON.stringify(payload), CACHE_TOKEN_SEC_);
  return token;
}
function getTokenPayload_(token) {
  if (!token) return null;
  var raw = cache_().get('token_' + sha256Hex_(String(token)));
  if (!raw) return null;
  var p = JSON.parse(raw);
  if (p.exp && Date.now() > p.exp) return null;
  return p;
}
function findSiswaByNis_(nis, bypassCache) {
  nis = String(nis || '');
  if (!bypassCache) {
    var c = cache_().get('siswa_' + nis);
    if (c) return JSON.parse(c);
  }
  var rows = sheetObjects_(getDb_().getSheetByName('Siswa'));
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].NIS) === nis) {
      var s = {
        __row: rows[i].__row, NIS: String(rows[i].NIS), Nama: String(rows[i].Nama),
        Kelas: String(rows[i].Kelas), PIN_Hash: String(rows[i].PIN_Hash),
        Aktif: String(rows[i].Aktif).toUpperCase(), PerangkatID: String(rows[i].PerangkatID || '')
      };
      cache_().put('siswa_' + nis, JSON.stringify(s), CACHE_SISWA_SEC_);
      return s;
    }
  }
  return null;
}
function publicSiswa_(s) {
  return { nis: s.NIS, nama: s.Nama, kelas: s.Kelas, perangkatBaru: false };
}
function handleLoginSiswa_(body) {
  var nis = String(body.nis || '').trim();
  var pin = String(body.pin || '');
  if (!nis || !pin) return fail_('NIS dan PIN wajib diisi.');
  var s = findSiswaByNis_(nis, false);
  if (!s || s.Aktif !== 'YA') return fail_('NIS tidak ditemukan / tidak aktif. Hubungi admin.');
  if (hashSecret_(pin) !== s.PIN_Hash) return fail_('PIN salah.');

  var deviceId = String(body.deviceId || '');
  var perangkatBaru = false;
  var sh = getDb_().getSheetByName('Siswa');
  if (deviceId && !s.PerangkatID) {
    sh.getRange(s.__row, 6).setValue(deviceId); // ikat perangkat pertama
    cache_().remove('siswa_' + nis);
  } else if (deviceId && s.PerangkatID && deviceId !== s.PerangkatID) {
    perangkatBaru = true; // login tetap boleh, tapi ditandai untuk absen
  }
  sh.getRange(s.__row, 7).setValue(fmtDateTime_(new Date()));

  var token = makeToken_({ role: 'SISWA', nis: nis });
  var out = publicSiswa_(s);
  out.perangkatBaru = perangkatBaru;
  return { success: true, message: 'Login berhasil.', token: token, siswa: out, config: getConfigPublic_() };
}
function handleLoginAdmin_(body) {
  var username = String(body.username || '').trim();
  var password = String(body.password || '');
  var rows = sheetObjects_(getDb_().getSheetByName('Admin'));
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].Username) === username &&
        String(rows[i].Aktif).toUpperCase() === 'YA' &&
        String(rows[i].Password_Hash) === hashSecret_(password)) {
      var token = makeToken_({ role: 'ADMIN', username: username });
      return { success: true, message: 'Login admin berhasil.', token: token, admin: { username: username }, config: getConfigPublic_() };
    }
  }
  return fail_('Username/password admin salah.');
}
function requireAdmin_(body) {
  var p = getTokenPayload_(body.token);
  if (!p || p.role !== 'ADMIN') return null;
  return p;
}
function requireSiswa_(body) {
  var p = getTokenPayload_(body.token);
  if (!p || p.role !== 'SISWA') return null;
  return p;
}

/* ==========================================================
   7) FOTO — disimpan ke Drive. TIDAK ada pencocokan wajah.
   ========================================================== */
function savePhoto_(base64Data, nis, jenis, tanggal) {
  var raw = String(base64Data || '');
  var comma = raw.indexOf(',');
  if (comma >= 0) raw = raw.substring(comma + 1);
  raw = raw.replace(/\s+/g, '');
  if (!raw) throw new Error('Data foto kosong.');
  if (raw.length * 3 / 4 > 2500000) throw new Error('Foto terlalu besar (maks ±2,5 MB).');
  var bytes = Utilities.base64Decode(raw);
  var root = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty(PROP_FOLDER_));
  var ym = tanggal.substring(0, 7); // yyyy-MM
  var subs = root.getFoldersByName(ym);
  var folder = subs.hasNext() ? subs.next() : root.createFolder(ym);
  var name = tanggal + '_' + jenis + '_' + nis + '_' + Utilities.formatDate(new Date(), TZ_, 'HHmmss') + '.jpg';
  var file = folder.createFile(name, bytes, 'image/jpeg');
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return { url: file.getUrl(), id: file.getId(), name: name };
}

/* Indeks absensi hari ini (anti dobel) — di-cache, dibangun ulang dari sheet bila cache hilang. */
function getTodayIndex_(tanggal) {
  var key = 'absen_index_' + tanggal;
  var c = cache_().get(key);
  if (c) return JSON.parse(c);
  var rows = sheetObjects_(getDb_().getSheetByName('Presensi'));
  var idx = [];
  rows.forEach(function (r) {
    if (normalizeTanggal_(r.Tanggal) === tanggal) idx.push(String(r.NIS) + '|' + String(r.Jenis));
  });
  cache_().put(key, JSON.stringify(idx), 21600);
  return idx;
}

/* ==========================================================
   8) PROSES ABSEN (inti sistem — semua keputusan di server)
   ========================================================== */
function handleAbsen_(body) {
  var auth = requireSiswa_(body);
  if (!auth) return fail_('Sesi login tidak berlaku. Silakan login ulang.');

  // Anti double-submit / replay: nonce sekali pakai + rate-limit 30 detik
  var nonce = String(body.nonce || '');
  if (!nonce || cache_().get('nonce_' + sha256Hex_(nonce))) return fail_('Permintaan ganda/terduplikasi ditolak. Muat ulang halaman lalu coba lagi.');
  if (cache_().get('rate_absen_' + auth.nis)) return fail_('Terlalu cepat. Tunggu ±30 detik lalu coba lagi.');

  var settings = getSettings_(false);
  var polygon = getPolygon_(false);
  var now = new Date();
  var sesi = getSessionInfo_(settings, now);
  if (!sesi.sesiAktif) {
    return fail_('Di luar jam presensi. ' + (sesi.keterangan || ''), { sesi: sesi });
  }

  var siswa = findSiswaByNis_(auth.nis, false);
  if (!siswa || siswa.Aktif !== 'YA') return fail_('Akun siswa tidak aktif.');

  // Foto wajib dari kamera langsung (frontend tidak menyediakan upload galeri)
  var fotoWajib = String(settings.foto_wajib || 'YA').toUpperCase() === 'YA';
  if (fotoWajib && !body.photoBase64) return fail_('Foto dari kamera wajib diambil sebelum absen.');

  // Validasi GPS di server (sampel mentah, bukan klaim dari HP)
  var v = validateSamples_(body.samples, settings, polygon);
  if (!v.valid) {
    return fail_(v.reasons.join(' '), { antiFakeScore: v.score, alasanAntiFake: v.flags.join('; '), sesi: sesi });
  }

  // Perangkat baru (ganti HP / fingerprint berbeda) -> tetap dicatat, ditandai jelas
  var deviceId = String(body.deviceId || '');
  var keterangan = [];
  if (deviceId && siswa.PerangkatID && deviceId !== siswa.PerangkatID) {
    keterangan.push('PERANGKAT BARU (perlu dicek admin)');
  }
  if (v.score >= 20) keterangan.push('Skor anti-fake GPS: ' + v.score + ' (' + v.flags.join('; ') + ')');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return fail_('Server sibuk, coba lagi beberapa detik.');
  try {
    var tanggal = sesi.tanggal;
    var index = getTodayIndex_(tanggal);
    var key = auth.nis + '|' + sesi.sesiAktif;
    if (index.indexOf(key) >= 0) {
      return fail_('Absen ' + sesi.sesiAktif + ' hari ini sudah tercatat untuk NIS ini.');
    }

    var foto = { url: '', id: '' };
    if (body.photoBase64) {
      foto = savePhoto_(body.photoBase64, auth.nis, sesi.sesiAktif, tanggal);
    }

    var sh = getDb_().getSheetByName('Presensi');
    var id = sha256Hex_(auth.nis + tanggal + sesi.sesiAktif + String(now.getTime())).substring(0, 16).toUpperCase();
    sh.appendRow([
      id, tanggal, fmtDateTime_(now), auth.nis, siswa.Nama, siswa.Kelas,
      sesi.sesiAktif, sesi.statusDasar,
      Math.round(v.medLat * 1000000) / 1000000, Math.round(v.medLng * 1000000) / 1000000,
      Math.round(v.avgAcc), Math.round(v.distCentroid), v.inside ? 'YA' : 'TIDAK',
      foto.url, foto.id, v.score, v.flags.join('; '),
      deviceId, String(body.userAgent || '').substring(0, 300), keterangan.join(' | ')
    ]);

    index.push(key);
    cache_().put('absen_index_' + tanggal, JSON.stringify(index), 21600);
    cache_().remove('admin_presensi_' + tanggal);
  } finally {
    lock.releaseLock();
  }

  cache_().put('nonce_' + sha256Hex_(nonce), '1', 300);
  cache_().put('rate_absen_' + auth.nis, '1', 30);
  return {
    success: true,
    message: 'Presensi ' + sesi.sesiAktif + ' (' + sesi.statusDasar + ') berhasil tercatat pukul ' + sesi.jamServer + ' WIB.',
    jenis: sesi.sesiAktif, status: sesi.statusDasar,
    waktuServer: fmtDateTime_(now), antiFakeScore: v.score, sesi: sesi
  };
}

/* ==========================================================
   9) ADMIN: SETTING, POLIGON, DATA SISWA, REKAP
   ========================================================== */
var SETTING_KEYS_ = ['nama_sekolah', 'mode_presensi', 'masuk_mulai', 'masuk_selesai', 'masuk_batas_terlambat',
  'pulang_mulai_senin_kamis', 'pulang_selesai_senin_kamis', 'pulang_batas_senin_kamis',
  'pulang_mulai_jumat', 'pulang_selesai_jumat', 'pulang_batas_jumat',
  'sabtu_aktif', 'minggu_aktif', 'max_akurasi_meter', 'max_spread_meter', 'radius_fallback_meter', 'foto_wajib'];

function handleSaveSetting_(body) {
  if (!requireAdmin_(body)) return fail_('Khusus admin.');
  var err = requireSecretOrFail_(body);
  if (err) return err;
  var incoming = body.setting || {};
  var sh = getDb_().getSheetByName('Setting');
  var rows = sheetObjects_(sh);
  var rowByKey = {};
  rows.forEach(function (r) { rowByKey[String(r.Key)] = r.__row; });
  SETTING_KEYS_.forEach(function (k) {
    if (incoming[k] === undefined || incoming[k] === null || incoming[k] === '') return;
    var val = String(incoming[k]).trim();
    if (k.indexOf('_mulai') >= 0 || k.indexOf('_selesai') >= 0 || k.indexOf('_terlambat') >= 0) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(val)) throw new Error('Format jam tidak valid untuk ' + k);
    }
    if (rowByKey[k]) sh.getRange(rowByKey[k], 2).setValue(val);
    else sh.appendRow([k, val, '']);
  });
  clearConfigCache_();
  return { success: true, message: 'Setting disimpan & langsung berlaku.', config: getConfigPublic_() };
}

function handleSavePolygon_(body) {
  if (!requireAdmin_(body)) return fail_('Khusus admin.');
  var err = requireSecretOrFail_(body);
  if (err) return err;
  var points = (body.poligon || []).filter(function (p) { return isFinite(parseFloat(p.lat)) && isFinite(parseFloat(p.lng)); });
  if (points.length < 3) return fail_('Poligon membutuhkan minimal 3 titik.');
  var sh = getDb_().getSheetByName('Poligon');
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, 4).clearContent();
  points.forEach(function (p, i) {
    sh.appendRow([i + 1, String(p.nama || ('Titik ' + (i + 1))), parseFloat(p.lat), parseFloat(p.lng)]);
  });
  clearConfigCache_();
  return { success: true, message: 'Poligon disimpan (' + points.length + ' titik).', config: getConfigPublic_() };
}

function upsertSiswa_(row) {
  var sh = getDb_().getSheetByName('Siswa');
  var rows = sheetObjects_(sh);
  var nis = String(row.nis || '').trim();
  var nama = String(row.nama || '').trim();
  var kelas = String(row.kelas || '').trim();
  var aktif = String(row.aktif || 'YA').toUpperCase() === 'YA' ? 'YA' : 'TIDAK';
  if (!nis || !nama) throw new Error('NIS dan Nama wajib diisi.');
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].NIS) === nis) {
      sh.getRange(rows[i].__row, 2).setValue(nama);
      sh.getRange(rows[i].__row, 3).setValue(kelas);
      if (row.pin) sh.getRange(rows[i].__row, 4).setValue(hashSecret_(String(row.pin)));
      sh.getRange(rows[i].__row, 5).setValue(aktif);
      cache_().remove('siswa_' + nis);
      return 'update';
    }
  }
  if (!row.pin) throw new Error('Siswa baru wajib diberi PIN.');
  sh.appendRow([nis, nama, kelas, hashSecret_(String(row.pin)), aktif, '', '', fmtDateTime_(new Date())]);
  return 'baru';
}
function handleSimpanSiswa_(body) {
  if (!requireAdmin_(body)) return fail_('Khusus admin.');
  var err = requireSecretOrFail_(body);
  if (err) return err;
  try {
    var mode = upsertSiswa_(body.siswa || {});
    return { success: true, message: 'Data siswa (' + mode + ') disimpan.' };
  } catch (e) { return fail_(String(e.message || e)); }
}
function handleImportSiswa_(body) {
  if (!requireAdmin_(body)) return fail_('Khusus admin.');
  var err = requireSecretOrFail_(body);
  if (err) return err;
  var list = body.list || [];
  var ok = 0, errors = [];
  list.forEach(function (r, idx) {
    try { upsertSiswa_(r); ok++; }
    catch (e) { errors.push('Baris ' + (idx + 1) + ' (' + (r.nis || '?') + '): ' + e.message); }
  });
  return { success: true, message: 'Import selesai: ' + ok + ' siswa berhasil.', errors: errors };
}
function handleHapusSiswa_(body) {
  if (!requireAdmin_(body)) return fail_('Khusus admin.');
  var err = requireSecretOrFail_(body);
  if (err) return err;
  var nis = String(body.nis || '');
  var sh = getDb_().getSheetByName('Siswa');
  var rows = sheetObjects_(sh);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].NIS) === nis) {
      sh.deleteRow(rows[i].__row);
      cache_().remove('siswa_' + nis);
      return { success: true, message: 'Siswa ' + nis + ' dihapus.' };
    }
  }
  return fail_('NIS tidak ditemukan.');
}
function handleResetPerangkat_(body) {
  if (!requireAdmin_(body)) return fail_('Khusus admin.');
  var err = requireSecretOrFail_(body);
  if (err) return err;
  var nis = String(body.nis || '');
  var s = findSiswaByNis_(nis, true);
  if (!s) return fail_('NIS tidak ditemukan.');
  getDb_().getSheetByName('Siswa').getRange(s.__row, 6).setValue('');
  cache_().remove('siswa_' + nis);
  return { success: true, message: 'Perangkat ' + nis + ' direset. Siswa login dari HP baru akan terikat ulang.' };
}
function handleListSiswa_(body) {
  if (!requireAdmin_(body)) return fail_('Khusus admin.');
  var rows = sheetObjects_(getDb_().getSheetByName('Siswa'));
  return {
    success: true,
    list: rows.map(function (r) {
      return { nis: String(r.NIS), nama: String(r.Nama), kelas: String(r.Kelas), aktif: String(r.Aktif), adaPerangkat: String(r.PerangkatID || '') !== '' };
    })
  };
}
function handleAdminPresensi_(body) {
  if (!requireAdmin_(body)) return fail_('Khusus admin.');
  var tanggal = normalizeTanggal_(body.tanggal || fmtDate_(new Date()));
  var cacheKey = 'admin_presensi_' + tanggal;
  var cached = cache_().get(cacheKey);
  if (cached) return JSON.parse(cached);
  var rows = sheetObjects_(getDb_().getSheetByName('Presensi'))
    .filter(function (r) { return normalizeTanggal_(r.Tanggal) === tanggal; });
  var out = {
    success: true, tanggal: tanggal,
    list: rows.map(function (r) {
      return {
        waktu: String(r.Waktu_Jakarta), nis: String(r.NIS), nama: String(r.Nama), kelas: String(r.Kelas),
        jenis: String(r.Jenis), status: String(r.Status), lat: r.Latitude, lng: r.Longitude,
        akurasi: r.Akurasi_m, fotoUrl: String(r.FotoURL || ''), skorAntiFake: r.SkorAntiFake,
        alasan: String(r.AlasanAntiFake || ''), keterangan: String(r.Keterangan || '')
      };
    })
  };
  cache_().put(cacheKey, JSON.stringify(out), 60);
  return out;
}
function handleRiwayat_(body) {
  var auth = requireSiswa_(body);
  if (!auth) return fail_('Sesi login tidak berlaku.');
  var rows = sheetObjects_(getDb_().getSheetByName('Presensi'))
    .filter(function (r) { return String(r.NIS) === auth.nis; })
    .slice(-30).reverse();
  return {
    success: true,
    list: rows.map(function (r) {
      return {
        tanggal: normalizeTanggal_(r.Tanggal), waktu: String(r.Waktu_Jakarta),
        jenis: String(r.Jenis), status: String(r.Status), fotoUrl: String(r.FotoURL || '')
      };
    })
  };
}
function handleLogout_(body) {
  if (body.token) cache_().remove('token_' + sha256Hex_(String(body.token)));
  return { success: true, message: 'Logout berhasil.' };
}

/* ==========================================================
   10) ROUTER API  (doGet untuk baca ringan, doPost untuk mutasi)
   ========================================================== */
function route_(action, body) {
  switch (action) {
    case 'ping': return { success: true, message: 'API Presensi SMKN 1 Plupuh aktif.', serverNow: fmtDateTime_(new Date()) };
    case 'get_config': return getConfigPublic_();
    case 'cek_sesi': return { success: true, sesi: getSessionInfo_(getSettings_(false), new Date()), serverNow: fmtDateTime_(new Date()) };
    case 'login_siswa': return handleLoginSiswa_(body);
    case 'login_admin': return handleLoginAdmin_(body);
    case 'logout': return handleLogout_(body);
    case 'absen': return handleAbsen_(body);
    case 'riwayat': return handleRiwayat_(body);
    case 'save_setting': return handleSaveSetting_(body);
    case 'save_polygon': return handleSavePolygon_(body);
    case 'simpan_siswa': return handleSimpanSiswa_(body);
    case 'import_siswa': return handleImportSiswa_(body);
    case 'hapus_siswa': return handleHapusSiswa_(body);
    case 'reset_perangkat': return handleResetPerangkat_(body);
    case 'list_siswa': return handleListSiswa_(body);
    case 'admin_presensi': return handleAdminPresensi_(body);
    default: return fail_('Action tidak dikenal: ' + action);
  }
}
function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    return jsonOut_(route_(String(p.action || 'ping'), p));
  } catch (err) {
    return jsonOut_(fail_(String(err.message || err)));
  }
}
function doPost(e) {
  try {
    var body = {};
    if (e && e.postData && e.postData.contents) body = JSON.parse(e.postData.contents);
    else if (e && e.parameter) body = e.parameter;
    var action = String(body.action || ((e && e.parameter && e.parameter.action) || 'ping'));
    // Action publik (ping/get_config/cek_sesi/login) tidak wajib secret di body.
    // Action sensitif wajib secret yang hanya diketahui Netlify Function.
    var sensitive = ['absen', 'save_setting', 'save_polygon', 'simpan_siswa', 'import_siswa', 'hapus_siswa', 'reset_perangkat', 'list_siswa', 'admin_presensi'];
    if (sensitive.indexOf(action) >= 0) {
      var err = requireSecretOrFail_(body);
      if (err) return jsonOut_(err);
    }
    return jsonOut_(route_(action, body));
  } catch (err) {
    return jsonOut_(fail_(String(err.message || err)));
  }
}
