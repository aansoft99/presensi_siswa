// Netlify Function: proxy tipis Frontend -> Apps Script Web App.
//
// Kenapa perlu proxy ini?
//  1. URL /exec Apps Script + API_SECRET tidak terekspos di browser.
//  2. Menghindari masalah CORS/redirect Apps Script dari browser.
//  3. POST yang di-redirect (302) Apps Script dipertahankan sebagai POST
//     (fetch bawaan akan mengubahnya jadi GET dan body foto hilang).
//
// Env yang wajib di-set di Netlify (Site settings > Environment variables):
//   APPS_SCRIPT_URL = https://script.google.com/macros/s/XXXX/exec
//   API_SECRET      = string acak yang sama dengan Script Properties Apps Script

const TIMEOUT_MS = 30000;

async function fetchPreservingPost(url, options, redirectsLeft) {
  const res = await fetch(url, { ...options, redirect: 'manual' });
  const isRedirect = [301, 302, 303, 307, 308].includes(res.status);
  const location = res.headers.get('location');
  if (!isRedirect || !location || redirectsLeft <= 0) return res;

  // Body hanya bisa dikirim ulang bila berupa string (payload JSON kita selalu string).
  const nextUrl = new URL(location, url).toString();
  return fetchPreservingPost(nextUrl, options, redirectsLeft - 1);
}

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
      fetchPreservingPost(
        isReadOnly
          ? `${scriptUrl}?action=${encodeURIComponent(action)}`
          : scriptUrl,
        isReadOnly
          ? { method: 'GET', signal, headers: { Accept: 'application/json' } }
          : {
              method: 'POST',
              signal,
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: upstreamBody,
            },
        5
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
