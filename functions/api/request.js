// Cloudflare Pages Function: POST /api/request (rev 2026-10-16)
// Logs website request-form submissions to Airtable (Requests table).
// The Web3Forms email is sent separately from the browser; this never blocks it.
const BASE_ID_DEFAULT = 'app6YIeS789McArMO';
const TABLE_DEFAULT = 'tbl9Cn3jENI92xq6o'; // Requests
const SERVICES = [
  'General question', 'Over-the-phone interpreting (OPI)', 'Video remote interpreting (VRI)',
  'In-person interpreting (Central California only)', 'Translation', 'Proofreading', 'Other',
];
const LIMITS = { name: 120, email: 200, phone: 40, organization: 200, service: 80, dialect: 80, when: 120, setting: 40, details: 5000 };
const MAX_BODY = 20000;

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const clean = (v, max) => (typeof v === 'string' ? v.replace(/\u0000/g, '').trim().slice(0, max) : '');

function toDate(s) {
  // Best effort: only set Date Needed if the free-text value parses to a real date.
  if (!s) return null;
  const withYear = /\b\d{4}\b/.test(s) ? s : s + ' ' + new Date().getFullYear();
  const d = new Date(withYear.replace(/\b(PT|PST|PDT)\b/i, '').replace(/,?\s*\d{1,2}(:\d{2})?\s*(am|pm)\b/i, ''));
  if (isNaN(d)) return null;
  return d.toISOString().slice(0, 10);
}

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Sign-off keeps the Gmail signature bar and PHI note. The name line is the
// brand, in the same serif, linking to the site. The next line is only the phone.
const SIGNATURE_TEXT =
  'J.P. Creative Hub <https://jpcreativehub.com>\n' +
  '916.318.5507\n\n' +
  'Please do not include protected health information in email.\n';
const SIGNATURE_HTML =
  '<table cellpadding="0" cellspacing="0" border="0" role="presentation" style="border-collapse:collapse;">' +
  '<tr><td style="border-left:1px solid #8a9a82;padding:2px 0 2px 14px;font-weight:normal;font-style:normal;">' +
  '<div style="font-family:Georgia,serif;font-size:16px;line-height:1.2;letter-spacing:0.05em;font-weight:normal;font-style:normal;">' +
  '<a href="https://jpcreativehub.com" style="font-family:Georgia,serif;font-size:16px;line-height:1.2;color:#3E5734;letter-spacing:0.05em;text-decoration:none;font-weight:normal;font-style:normal;">J.P. Creative Hub</a>' +
  '</div>' +
  '<div style="padding:5px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:1.3;letter-spacing:0.03em;font-weight:normal;font-style:normal;">' +
  '<a href="tel:+19163185507" style="font-family:Arial,Helvetica,sans-serif;font-size:11px;letter-spacing:0.03em;color:#3E5734;text-decoration:none;font-weight:normal;font-style:normal;">916.318.5507</a>' +
  '</div>' +
  '</td></tr>' +
  '<tr><td style="padding:10px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:9px;line-height:1.4;color:#8a9a82;font-weight:normal;font-style:normal;">Please do not include protected health information in email.</td></tr>' +
  '</table>';

const CONFIRMATION_SUBJECT = 'We received your request \u2013 J.P. Creative Hub';
const URGENT_ADDRESS = 'requests@secure.jpcreativehub.com';
const URGENT_MAILTO = 'mailto:' + URGENT_ADDRESS + '?subject=' + encodeURIComponent('URGENT: ' + CONFIRMATION_SUBJECT);

function confirmationMessage(f) {
  const phrase = f.service ? 'your request for ' + f.service : 'your request';
  const text =
    `Hi ${f.name},\n\n` +
    `Thank you for reaching out to J.P. Creative Hub! We received ${phrase} and will get back to you soon, usually within one business day.\n\n` +
    `If your request is urgent, reply to this email with URGENT at the start of the subject line.\n` +
    `Mark as urgent: ${URGENT_ADDRESS}\n\n` +
    `Warmly,\n` +
    SIGNATURE_TEXT;
  const html =
    `<p>Hi ${esc(f.name)},</p>` +
    `<p>Thank you for reaching out to J.P. Creative Hub! We received ${esc(phrase)} and will get back to you soon, usually within one business day.</p>` +
    `<p>If your request is urgent, reply to this email with URGENT at the start of the subject line. ` +
    `<a href="${URGENT_MAILTO}" style="color:#3E5734;font-size:13px;text-decoration:underline;font-weight:normal;font-style:normal;">Mark as urgent</a></p>` +
    `<p style="margin:0 0 8px;">Warmly,</p>` +
    SIGNATURE_HTML;
  return { text, html };
}

async function sendConfirmation(env, f) {
  // Auto-reply via Resend. Skips quietly if RESEND_API_KEY is not configured.
  if (!env.RESEND_API_KEY) return 'skipped';
  const { text, html } = confirmationMessage(f);
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: 'J.P. Creative Hub <info@jpcreativehub.com>',
        to: [f.email],
        reply_to: URGENT_ADDRESS,
        subject: CONFIRMATION_SUBJECT,
        text,
        html,
      }),
    });
    if (!r.ok) { console.error('Resend error', r.status, (await r.text()).slice(0, 300)); return 'failed'; }
    return 'sent';
  } catch (e) {
    console.error('Resend fetch failed', String(e));
    return 'failed';
  }
}


export async function onRequestPost(context) {
  const { request, env } = context;
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_BODY) return json({ ok: false, error: 'too_large' }, 413);

  let raw;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY) return json({ ok: false, error: 'too_large' }, 413);
    const ct = request.headers.get('Content-Type') || '';
    raw = ct.includes('application/json') ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text));
  } catch {
    return json({ ok: false, error: 'bad_request' }, 400);
  }
  if (!raw || typeof raw !== 'object') return json({ ok: false, error: 'bad_request' }, 400);

  // Honeypot: bots tick the hidden botcheck box. Pretend success, store nothing.
  if (raw.botcheck) return json({ ok: true });

  const f = {};
  for (const k in LIMITS) f[k] = clean(raw[k], LIMITS[k]);
  if (!f.name || !f.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) return json({ ok: false, error: 'invalid' }, 400);

  // Airtable save and the confirmation email run independently; neither blocks the other.
  const [airtable, email] = await Promise.all([saveToAirtable(env, f), sendConfirmation(env, f)]);
  if (airtable === 'not_configured') return json({ ok: false, error: 'not_configured', email }, 503);
  if (airtable !== 'saved') return json({ ok: false, error: 'upstream', email }, 502);
  return json({ ok: true, email });
}

async function saveToAirtable(env, f) {
  if (!env.AIRTABLE_TOKEN) return 'not_configured';

  const detailParts = [];
  if (f.when) detailParts.push('Date/time needed (as entered): ' + f.when);
  if (f.setting) detailParts.push('Setting: ' + f.setting);
  if (f.details) detailParts.push(f.details);

  const fields = {
    Name: f.name,
    Email: f.email,
    Status: 'New',
    'Submitted At': new Date().toISOString(),
  };
  if (f.phone) fields.Phone = f.phone;
  if (f.organization) fields.Organization = f.organization;
  if (SERVICES.includes(f.service)) fields.Service = f.service;
  else if (f.service) detailParts.unshift('Service (as entered): ' + f.service);
  if (f.dialect) fields['Language/Dialect'] = 'Hmong - ' + f.dialect;
  const d = toDate(f.when);
  if (d) fields['Date Needed'] = d;
  if (detailParts.length) fields.Details = detailParts.join('\n\n');

  const base = env.AIRTABLE_BASE_ID || BASE_ID_DEFAULT;
  const table = env.AIRTABLE_TABLE || TABLE_DEFAULT;
  try {
    const r = await fetch(`https://api.airtable.com/v0/${base}/${encodeURIComponent(table)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ records: [{ fields }], typecast: false }),
    });
    if (!r.ok) {
      console.error('Airtable error', r.status, (await r.text()).slice(0, 500));
      return 'failed';
    }
    return 'saved';
  } catch (e) {
    console.error('Airtable fetch failed', String(e));
    return 'failed';
  }
}

export function onRequest() {
  return json({ ok: false, error: 'method_not_allowed' }, 405);
}
