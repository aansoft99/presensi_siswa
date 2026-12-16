// Netlify Function: proxy tipis Frontend -> Apps Script Web App.
//
// Kenapa perlu proxy ini?
//  1. URL /exec Apps Script + API_SECRET tidak terekspos di browser.
//  2. Menghindari masalah CORS/redirect Apps Script dari browser.
//  3. Redirect 302 Apps Script WAJIB diikuti sebagai GET oleh fetch:
//     endpoint echo Google hanya menerima GET/HEAD (replay POST -> HTTP 405).
//     Body POST asli diteruskan server-side oleh Google lewat user_content_key,
//     jadi doPost di Apps Script tetap menerima payload lengkap.
//
// Env yang wajib di-set di Netlify (Site settings > Environment variables):
//   APPS_SCRIPT_URL = https://script.google.com/macros/s/XXXX/exec
//   API_SECRET      = string acak yang sama dengan Script Properties Apps Script

const TIMEOUT_MS = 30000;

// PENTING: jangan replay POST secara manual setelah redirect 302.
// fetch dengan redirect:'follow' akan mengikuti redirect sebagai GET,
// dan Google meneruskan body POST asli ke doPost via user_content_key.
// Replay POST manual justru dibalas HTTP 405 oleh endpoint echo Google.

async function withTimeout(promiseFn) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await promiseFn(ctrl.signal);
  } finally {
    clearTimeout(t);
  }
}

exports.handler = async (event) => {
  const scriptUrl = process.env.APPS_SCRIPT_URL;
  const apiSecret = process.env.API_SECRET || '';
  if (!scriptUrl || !scriptUrl.includes('/exec')) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        success: false,
        message: 'Server belum dikonfigurasi: APPS_SCRIPT_URL belum di-set di Netlify.',
      }),
    };
  }

  const qs = event.queryStringParameters || {};
  const action = qs.action || 'ping';
  let bodyObj = {};
  if (event.body) {
    try { bodyObj = event.body ? JSON.parse(event.body) : {}; } catch (e) { bodyObj = {}; }
  }
  if (!bodyObj.action) bodyObj.action = action;
  // Secret hanya ditambahkan di sisi server (Netlify -> Apps Script).
  if (apiSecret) bodyObj._secret = apiSecret;

  const method = (event.httpMethod || 'GET').toUpperCase();
  const isReadOnly = method === 'GET' && ['ping', 'get_config', 'cek_sesi'].includes(action);

  try {
    const upstreamBody = JSON.stringify(bodyObj);
    const res = await withTimeout((signal) =>
      fetch(
        isReadOnly
          ? `${scriptUrl}?action=${encodeURIComponent(action)}`
          : scriptUrl,
        isReadOnly
          ? { method: 'GET', signal, redirect: 'follow', headers: { Accept: 'application/json' } }
          : {
              method: 'POST',
              signal,
              redirect: 'follow',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: upstreamBody,
            }
      )
    );
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch (e) {
      json = { success: false, message: 'Respons Apps Script tidak valid (HTTP ' + res.status + '). Cek deployment Web App (access: Anyone) & log Netlify.' };
    }
    return {
      statusCode: 200, // Apps Script selalu 200; status sukses ada di body.success
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      body: JSON.stringify(json),
    };
  } catch (err) {
    console.error('Proxy Apps Script error:', err);
    return {
      statusCode: 502,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ success: false, message: 'Tidak dapat menghubungi server presensi: ' + err.message }),
    };
  }
};
