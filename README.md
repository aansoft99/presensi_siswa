# Presensi Siswa SMK Negeri 1 Plupuh (Masuk & Pulang)

Sistem presensi berbasis **lokasi di dalam poligon area sekolah**, dengan:

- **Google Apps Script** (`Kode.gs`) sebagai API + database **Google Spreadsheet**
- **Google Drive** untuk menyimpan foto presensi (dari kamera langsung, **tanpa pencocokan wajah**)
- **Netlify** untuk hosting website + Netlify Function sebagai proxy API
- Peta **citra satelit** (Leaflet + Esri, gratis tanpa API key) — poligon digambar admin dengan klik di atas gedung/halaman sekolah
- **CacheService** Apps Script untuk setting, poligon, data siswa, token, indeks absensi (aplikasi ringan)

> **Penting soal fake GPS:** tidak ada sistem web yang bisa 100% mustahil dibobol.
> Yang dibuat di sini adalah **pertahanan berlapis gratis** yang membuat fake GPS
> (termasuk yang gratisan) mudah terdeteksi dan ditolak server. Detail & batasannya
> ada di bagian *"Anti Fake GPS"* di bawah — baca sebelum dipakai resmi.

---

## Struktur file

| File | Fungsi |
|---|---|
| `Kode.gs` | Backend Apps Script: `setupDatabase()`, API (`doGet`/`doPost`), validasi server |
| `appsscript.json` | Manifest Apps Script (timezone Asia/Jakarta, scope) |
| `netlify.toml` | Konfigurasi Netlify: publish `frontend/`, redirect `/api` → function |
| `netlify/functions/api.js` | Proxy Fetching ke Apps Script (menyembunyikan URL script + secret, menjaga POST saat redirect) |
| `frontend/index.html` | Halaman siswa + panel admin (satu halaman) |
| `frontend/css/style.css` | Tampilan mobile-first, tanpa framework |
| `frontend/js/app.js` | GPS sampling, kamera, peta satelit, panel admin |

---

## Cara kerja singkat

1. Siswa login NIS + PIN → server mengikat **perangkat (HP) pertama**.
2. Browser meminta GPS **dengan akurasi tinggi, tanpa cache posisi lama** (`maximumAge: 0`),
   lalu mengumpulkan **beberapa sampel** selama ±5 detik.
3. Siswa mengambil **foto dari kamera langsung** (tidak ada tombol upload galeri), foto dikompresi di HP (±100–200 KB) agar ringan.
4. Frontend mengirim sampel GPS mentah + foto ke server lewat Netlify Function.
5. **Server yang memutuskan semuanya**: sesi (masuk/pulang) dari jam server WIB, posisi median dari
   sampel, apakah di dalam poligon, skor anti fake-GPS, anti dobel per hari, 1 HP terikat.
6. Foto disimpan ke Drive (subfolder per bulan), baris presensi ditambah ke sheet `Presensi`.

Jadwal bawaan (semua bisa diganti di panel Admin tanpa ubah kode):

| | Masuk | Pulang |
|---|---|---|
| Senin–Kamis | 06.30–07.00 | 15.15–15.40 |
| Jumat | 06.30–07.00 | 13.55–14.15 |

Ada tambahan `masuk_batas_terlambat` (bawaan 07.30): lewat 07.00 sampai 07.30
absen tetap diterima dengan status **TERLAMBAT**. Bila ingin presensi masuk
tertutup tepat 07.00, samakan nilai itu dengan `masuk_selesai` di panel Admin.

---

## Langkah 1 — Siapkan kode Apps Script

1. Buka [script.google.com](https://script.google.com) dengan akun Google sekolah → **New project**.
2. Hapus isi editor `Code.gs` bawaan, lalu tempel seluruh isi file lokal `Kode.gs` ke dalamnya (nama file di editor tetap boleh `Code.gs`; yang penting isinya).
3. Aktifkan & isi `appsscript.json` (file pengatur proyek: timezone, izin akses web app, dan cakupan Spreadsheet/Drive):
   1. Klik ikon **gerigi / Project Settings** di bilah kiri paling bawah editor.
   2. Cari **"Show `appsscript.json` manifest file in editor"**, nyalakan sakelarnya.
   3. Klik ikon **Editor `</>`** (ikon kedua dari atas di bilah kiri) untuk kembali ke editor kode — daftar file tidak tampil di halaman Project Settings. Di panel file sebelah kiri sekarang muncul `Code.gs` dan di bawahnya `appsscript.json` — klik file `appsscript.json` itu.
   4. Tekan `Ctrl+A` untuk memilih isi bawaan, hapus, lalu tempel seluruh isi file lokal `appsscript.json` dari repo ini.
   5. Tekan `Ctrl+S` untuk menyimpan. Jangan mengubah tanda kurung/koma di dalamnya.
4. Set `API_SECRET` lewat **Script Properties** (di halaman Project Settings yang sama):
   1. Buat nilainya secara acak, minimal 32 karakter. Di Windows (PowerShell) bisa memakai:
      `$b = New-Object byte[] 32; $r = [System.Security.Cryptography.RandomNumberGenerator]::Create(); $r.GetBytes($b); (-join ($b | ForEach-Object { $_.ToString('x2') }))`
   2. Di bagian **Script properties**, klik untuk menambah property:
      - **Property:** `API_SECRET` (huruf besar persis seperti ini, pakai underscore)
      - **Value:** string acak hasil langkah 1 — tanpa tanda kutip, tanpa spasi.
   3. Klik **Save script properties**.
   4. Simpan nilai yang sama persis di tempat aman — nilai ini wajib sama dengan env `API_SECRET` di Netlify pada Langkah 3. `API_SECRET` adalah kunci komunikasi server-ke-server (Netlify Function ↔ Apps Script), **bukan** password login admin/siswa, dan jangan pernah ditulis di kode `frontend/`.
   > `SPREADSHEET_ID` dan `DRIVE_FOLDER_ID` jangan diisi manual — `setupDatabase()` (Langkah 1.5) akan membuat dan mengisinya otomatis. Jangan dihapus setelah muncul.
5. Jalankan fungsi **`setupDatabase()`** (pilih dari dropdown fungsi → Run). Izinkan semua izin yang diminta (Spreadsheet & Drive).
   - Script membuat spreadsheet **"Presensi SMKN 1 Plupuh - Database"**, folder Drive **"Presensi SMKN1Plupuh - Foto"**, semua sheet, setting & poligon awal.
   - ID spreadsheet + folder tersimpan otomatis di Script Properties (`SPREADSHEET_ID`, `DRIVE_FOLDER_ID`).
6. **Ganti password admin**: di `Kode.gs` fungsi `gantiPasswordAdminManual_()`, isi username & password baru, jalankan sekali, lalu kembalikan isinya jadi contoh. (Password tersimpan sebagai hash SHA-256, bukan teks asli.)
   - Default awal: username `admin`, password `admin123` — **wajib diganti**.
   - Ada juga 1 siswa contoh `12345678` / PIN `123456` di sheet `Siswa` — hapus setelah data asli masuk.

### Isi spreadsheet hasil `setupDatabase()`

| Sheet | Kolom |
|---|---|
| `Siswa` | NIS, Nama, Kelas, PIN_Hash, Aktif, PerangkatID, TerakhirLogin, Dibuat |
| `Admin` | Username, Password_Hash, Role, Aktif |
| `Setting` | Key, Nilai, Keterangan |
| `Poligon` | Urutan, NamaTitik, Latitude, Longitude |
| `Presensi` | ID, Tanggal, Waktu_Jakarta, NIS, Nama, Kelas, Jenis, Status, Latitude, Longitude, Akurasi_m, JarakDariTitik_m, DiDalamPoligon, FotoURL, FotoID, SkorAntiFake, AlasanAntiFake, PerangkatID, UserAgent, Keterangan |

> ⚠️ Jangan mengisi PIN siswa langsung di sheet (kolomnya hash). Masukkan siswa lewat
> **panel Admin → Data Siswa** (tunggal atau import CSV `NIS,Nama,Kelas,PIN` per baris).

## Langkah 2 — Deploy API Apps Script

1. **Deploy → New deployment → ⚙ Web app**
   - Description: `Presensi API v1`
   - Execute as: **Me**
   - Who has access: **Anyone** (wajib, karena yang memanggil adalah Netlify Function;
     keamanannya dari `API_SECRET` yang hanya dipegang Netlify + token login siswa/admin)
2. Salin URL **`.../macros/s/.../exec`** — inilah `APPS_SCRIPT_URL` untuk Netlify.
3. Uji cepat di browser: buka `<URL>/exec?action=ping` → harus balas `{"success":true,...}`.
   Buka `<URL>/exec?action=get_config` → harus ada `setting`, `poligon`, `sesi`.

Setiap mengubah `Kode.gs` setelah deploy: **Deploy → Manage deployments → Edit (✏) → New version**,
URL `/exec` tetap sama sehingga Netlify tidak perlu diubah.

## Langkah 3 — Deploy website ke Netlify

File lokal dibagi dua tujuan — jangan tertukar:

| File lokal | Ditaruh di |
|---|---|
| `Kode.gs` | **Apps Script saja** — tempel isinya ke file `Code.gs` di script.google.com |
| `appsscript.json` | **Apps Script saja** — tempel isinya ke manifest `appsscript.json` di editor |
| `frontend/` (`index.html`, `css/`, `js/`) | **Netlify** — ini tampilan websitenya |
| `netlify/functions/api.js` | **Netlify** — Function proxy ke Apps Script |
| `netlify.toml` | **Root repo** (di samping folder `frontend/` & `netlify/`) |
| `README.md` | Bebas — hanya panduan, tidak ikut ter-deploy |

> Cara yang benar dan paling anti-ribet: **seluruh folder ini di-push ke GitHub sebagai
> satu repo, lalu Netlify mengimpor repo itu.** `netlify.toml` di root repo memberi tahu
> Netlify: publish = `frontend`, functions = `netlify/functions` — jadi tidak perlu
> menyeret file satu-satu ke Netlify.

### 3A. Push folder ke GitHub

Paling mudah memakai **GitHub Desktop** ([desktop.github.com](https://desktop.github.com)):

1. Buka GitHub Desktop → login GitHub → **File → Add local repository** → pilih folder
   `presensi_appscript` ini. Bila ditanya belum repo, klik **create a repository**.
2. Klik **Publish repository** (nama mis. `presensi-smkn1-plupuh`, centang *Keep this code private* boleh).

Alternatif lewat web GitHub: **New repository** → **uploading an existing file** →
seret *isi* folder ini (folder `frontend`, folder `netlify`, `netlify.toml`, …).

> ⚠️ Struktur di GitHub harus persis:
> ```
> <root repo>/
> ├── frontend/…
> ├── netlify/functions/api.js
> ├── netlify.toml
> └── README.md
> ```
> Jangan sampai ada folder dobel `presensi_appscript/presensi_appscript/` di dalamnya —
> itu kesalahan paling sering saat upload manual.

### 3B. Hubungkan Netlify ke repo

1. Buka [app.netlify.com](https://app.netlify.com) → **Add new site → Import an existing project**.
2. Pilih **GitHub**, izinkan akses, lalu pilih repo `presensi-smkn1-plupuh`.
3. Pada layar build settings pastikan:
   - **Branch:** `main`
   - **Build command:** kosongkan (sudah diatur `netlify.toml`: `command = ""`)
   - **Publish directory:** `frontend`
   - **Functions directory** (bila ditanya): `netlify/functions`
4. Klik **Deploy site**, tunggu build selesai (±1 menit).

### 3C. Isi environment variables, lalu redeploy

1. Di halaman situs Netlify → **Site configuration → Environment variables → Add a variable**, tambahkan dua variabel ini. **Scopes-nya pilih "All scopes"** — penting, karena yang membaca nilai ini adalah Netlify Function, bukan hanya build:

   | Nama | Nilai |
   |---|---|
   | `APPS_SCRIPT_URL` | URL `/exec` dari Langkah 2 |
   | `API_SECRET` | Sama persis dengan Script Properties pada Langkah 1 |

2. Setelah menyimpan env, **wajib redeploy**: tab **Deploys → Trigger deploy → Deploy site**.
   Tanpa redeploy, Function tetap memakai env lama/kosong.
3. Uji: buka `https://<situs-kamu>.netlify.app/api?action=ping` → harus balas
   `{"success":true,...}`. Bila muncul *"APPS_SCRIPT_URL belum di-set"* berarti env belum
   tersimpan / scopes bukan All / belum redeploy.

Website wajib dibuka lewat **HTTPS** (Netlify otomatis) — GPS dan kamera browser
menolak jalan di HTTP biasa.

## Langkah 4 — Atur poligon sekolah (WAJIB sebelum dipakai)

Koordinat awal (`-7.4283, 110.8890`, sekitar Jl. Raya Sambirejo) hanyalah **perkiraan kasar**
dari data publik sekolah, bukan batas halaman yang sesungguhnya.

1. Buka website → tab **Admin** → login.
2. Bagian **Poligon Area Sekolah**: klik peta satelit mengikuti **batas halaman sekolah**
   (minimal 3 titik; klik berurutan searah jarum jam).
3. **Simpan Poligon**. Uji: berdiri *di luar* garis hijau → absen harus ditolak;
   berdiri *di dalam* → harus diterima.

## Langkah 5 — Masukkan data siswa

Panel Admin → **Data Siswa**: isi satu-satu, atau **Import CSV** dengan format
`NIS,Nama,Kelas,PIN` per baris. PIN dibagikan per siswa oleh wali kelas/admin.
Pertama kali siswa login dari HP-nya, HP itu terikat ke NIS tersebut.
Bila siswa ganti HP: Admin → **Reset HP** pada barisnya.

## Langkah 6 — Uji end-to-end (checklist)

- [ ] HP Android (Chrome): login siswa contoh berhasil, peta satelit tampil, poligon tergambar.
- [ ] GPS di luar sekolah → checklist "Di dalam area" merah, tombol absen tidak aktif.
- [ ] GPS di dalam sekolah + tunggu ±5 detik → checklist hijau semua.
- [ ] Kamera belakang terbuka, foto tertangkap dengan stempel nama/NIS; absen berhasil; data + foto muncul di sheet `Presensi` & Drive.
- [ ] Absen kedua jenis yang sama hari yang sama → ditolak ("sudah tercatat").
- [ ] Ubah jam di panel Admin (mis. masuk dimulai = menit ini) → sesi berubah tanpa redeploy.
- [ ] Uji fake GPS (HP uji coba): aktifkan aplikasi fake GPS gratis, set titik **di dalam sekolah** → absen harus **ditolak** dengan alasan pola mencurigakan (titik diam persis). Lihat bagian bawah.
- [ ] Panel Admin: rekap hari ini, unduh CSV, foto bisa dibuka (link Drive).

---

## Panel Admin bisa apa saja?

- Mengubah semua jadwal (masuk/pulang Senin-Kamis & Jumat, mode `OTOMATIS/MASUK_SAJA/PULANG_SAJA/TUTUP`, Sabtu aktif/tidak, batas akurasi GPS, foto wajib), perubahan **langsung berlaku** (cache dibersihkan).
- Menggambar ulang poligon sekolah di atas citra satelit.
- CRUD siswa, import CSV massal, reset ikatan HP per siswa.
- Melihat rekap per tanggal (waktu, jenis, status, skor anti fake-GPS, link foto, keterangan "PERANGKAT BARU") + unduh CSV.

## Ringan & cache

- `CacheService`: setting+poligon 60 detik, data 1 siswa 10 menit, token 4 jam, indeks absensi hari ini, rekap admin 60 detik. Simpan setting/poligon/siswa otomatis membersihkan cache terkait.
- Halaman statis dilayani CDN Netlify; CSS/JS di-cache 1 jam via header.
- Sekali tulis presensi memakai `LockService` hanya untuk append + cek dobel, jadi antrean saat banyak siswa absen bersamaan tetap aman.
- Foto dikompresi di HP (maks 800px, JPEG 0.72) sebelum dikirim.

## Anti Fake GPS — yang dilakukan (dan batas jujurnya)

**Kenapa fake GPS gratisan relatif mudah ditangkap:** aplikasi gratis umumnya hanya bisa
mengunci **satu titik statis** — koordinatnya persis sama terus, nilai akurasinya tidak berubah,
koordinatnya sering "bulat" (mis. `…8300`), tidak ada jitter seperti GPS asli yang selalu
bergerak beberapa meter meski orangnya diam, dan fitur joystick/routanya dibatasi.

Pertahanan berlapis yang dipasang:

1. **Server menentukan segalanya** — sesi & jam dari jam server (Asia/Jakarta). Jam HP diubah
   tidak berpengaruh. Jenis absen (masuk/pulang) tidak dipercaya dari HP.
2. **Poligon dihitung di server** (ray-casting) dari **median sampel GPS**, dan mayoritas
   sampel harus di dalam poligon. Klaim "saya di dalam" dari browser diabaikan.
3. **Sampel wajib stabil**: ≥3 sampel, rentang waktu ≥±2,5 dtk (UI mengumpulkan ±5 dtk),
   akurasi rata-rata ≤ batas setting (bawaan 40 m), sebaran ≤ 40 m. `maximumAge: 0` melarang
   browser memakai posisi cache lama.
4. **Skor heuristik fake-GPS di server** (≥50 = ditolak): koordinat identik di semua sampel
   (+35), akurasi identik (+25), tanpa variasi sama sekali ≥4 detik (+20), koordinat tampak
   dibulatkan manual (+15), lonjakan teleport antar-sampel (+35), stempel waktu GPS tidak
   wajar / replay (+20). Jadi titik diam khas fake GPS gratisan minimal kena 35+25+20 = **ditolak**.
5. **Foto kamera langsung**: tidak ada input file galeri; kamera dibuka saat itu juga, foto
   diberi stempel, dan hanya diterima bila baru (<3 menit di UI). Foto **tidak dicocokkan
   wajahnya** — hanya bukti visual untuk admin memeriksa.
6. **Ikatan perangkat**: 1 NIS terikat 1 fingerprint HP. Ganti HP → absen tetap tercatat
   tapi ditandai `PERANGKAT BARU` dan skornya dicatat untuk diaudit admin.
7. **Anti dobel & replay**: 1 siswa 1 catatan per jenis per hari; `nonce` sekali pakai
   mencegah submit ganda; rate-limit 30 detik per siswa.
8. **API tersembunyi**: browser hanya bicara ke Netlify Function; `API_SECRET` dan URL script
   tidak terekspos. PIN/password di sheet berupa hash SHA-256.

**Batas yang harus diakui:** Web Geolocation API tidak menyediakan flag resmi "lokasi ini
palsu". Peretas yang sangat ahli (HP root/emulator yang dimodifikasi untuk meniru jitter GPS
asli secara meyakinkan) masih *bisa* mengelabui lapisan heuristik mana pun di web.
Karena itu: (a) foto + perangkat + skor disimpan sebagai jejak audit untuk guru,
(b) bila sekolah butuh jaminan mutlak di masa depan, jalan keluarnya adalah **aplikasi Android
native dengan Play Integrity / attestation perangkat** — itu proyek terpisah di luar web gratis ini.

## Troubleshooting

| Gejala | Penyebab & perbaikan |
|---|---|
| "APPS_SCRIPT_URL belum di-set" | Env Netlify belum diisi / belum redeploy setelah menambah env. |
| "Respons Apps Script tidak valid" | Deployment belum memakai *access: Anyone*, URL salah (pakai yang `/exec`, bukan `/dev`), atau izin Spreadsheet/Drive belum diberikan. Cek `exec?action=ping`. |
| GPS tidak jalan / minta izin terus | Situs harus HTTPS; aktifkan *Location* di HP & izinkan lokasi untuk browser; coba di luar ruangan. |
| Akurasi selalu > 40 m di dalam kelas | Wajar di gedung beton/metal. Naikkan `max_akurasi_meter` di panel Admin (mis. 60) — konsekuensinya pertahanan melonggar, hanya bila perlu. |
| Kamera gagal dibuka | Situs HTTP, atau izin kamera ditolak browser. Buka lewat URL `https://` Netlify dan izinkan kamera. |
| Absen selalu "titik diam / fake GPS" padahal asli | HP tertentu (mode hemat baterai / provider lokasi tertentu) menghasilkan koordinat sama persis berulang. Matikan *battery saver* untuk browser, aktifkan "Wi-Fi scanning"/lokasi presisi, coba jauh dari atap. Lalu ulangi. |
| Ubah setting tidak berdampak | Tunggu maks 60 detik (cache) — atau simpan ulang dari panel Admin agar cache langsung dibersihkan. |
| Foto tidak muncul di Drive | Cek Script Properties `DRIVE_FOLDER_ID` valid & izin Drive saat menjalankan `setupDatabase()`; cek barisnya di sheet `Presensi` kolom `FotoURL`. |
| Banyak ERR saat jam masuk bersamaan | Kuota harian Apps Script/Spreadsheet; beri jeda, jangan semua siswa menekan absen di detik yang sama. Cache sudah membantu; bila antre panjang, tambahkan pintu masuk/gelombang absen per kelas. |

## Biaya & kuota (semua gratis, perlu diingat)

- **Apps Script**: ada kuota harian (runtime & URL fetch). Untuk ±1000 siswa biasanya cukup,
  tetapi jam masuk serentak adalah beban terberat — kertas kerja di atas sudah memakai cache
  untuk mengurangi jumlah baca sheet.
- **Drive**: foto ±0,1–0,2 MB. 1000 siswa × 2 absen × 200 hari ≈ 40–80 GB/tahun — **melebihi
  kuota personal 15 GB**. Gunakan akun Google Workspace sekolah (kuota jauh lebih besar),
  dan/atau arsipkan/hapus foto tahun sebelumnya secara berkala.
- **Netlify & Leaflet/Esri**: gratis untuk skala sekolah; tile satelit Esri untuk pemakaian wajar.
Deploy ulang setelah env Netlify diisi.
Deploy ulang setelah APPS_SCRIPT_URL dibuat non-secret.
