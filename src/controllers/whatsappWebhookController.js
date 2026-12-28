// ============================================
// WHATSAPP WEBHOOK CONTROLLER
// Handles Meta Cloud API webhook for inbound messages.
//
// SETUP (one-time):
//   1. Add META_WHATSAPP_WEBHOOK_VERIFY_TOKEN to Render env vars.
//      Choose any random string, e.g. "eptomart_wh_2024_xk9"
//   2. In Meta Developer Dashboard → WhatsApp → Configuration → Webhook:
//      - Callback URL: https://your-backend.onrender.com/api/webhooks/whatsapp
//      - Verify Token: same value as META_WHATSAPP_WEBHOOK_VERIFY_TOKEN
//      - Subscribe to "messages" field
//   3. Click "Verify and Save" — Meta will call GET with a challenge; this
//      controller responds automatically.
//
// ADMIN REPLY:
//   Within 24h of a customer's message, admins can reply with free text.
//   After 24h only approved templates work (see sendWhatsApp.js).
// ============================================
'use strict';

const WhatsAppInboundMessage = require('../models/WhatsAppInboundMessage');
const { sendMetaWhatsApp }   = require('../utils/sendWhatsApp');

// ── GET /api/webhooks/whatsapp — Meta verification challenge ──────────────────
exports.verifyWebhook = (req, res) => {
  // express-mongo-sanitize strips query keys that contain dots (hub.mode etc.)
  // so we parse directly from the raw URL string instead of req.query
  const params    = new URL(req.url, 'http://localhost').searchParams;
  const mode      = params.get('hub.mode');
  const token     = params.get('hub.verify_token');
  const challenge = params.get('hub.challenge');
  const envToken  = process.env.META_WHATSAPP_WEBHOOK_VERIFY_TOKEN;

  if (mode === 'subscribe' && token === envToken) {
    console.log('[WhatsApp Webhook] Verification successful');
    return res.status(200).send(challenge);
  }
  console.warn('[WhatsApp Webhook] Verification failed — token mismatch or wrong mode');
  return res.status(403).json({ error: 'Forbidden' });
};

// ── POST /api/webhooks/whatsapp — Receive inbound messages ───────────────────
exports.receiveWebhook = async (req, res) => {
  // Always respond 200 immediately so Meta doesn't retry
  res.status(200).json({ status: 'ok' });

  try {
    const body = req.body;
    if (body.object !== 'whatsapp_business_account') return;

    const entries = body.entry || [];
    for (const entry of entries) {
      const changes = entry.changes || [];
      for (const change of changes) {
        if (change.field !== 'messages') continue;
        const value    = change.value || {};
        const messages = value.messages || [];
        const contacts = value.contacts || [];

        for (const msg of messages) {
          // Skip status updates (delivered/read receipts)
          if (!msg.from || !msg.id) continue;

          // Profile name from contacts array
          const contact     = contacts.find(c => c.wa_id === msg.from);
          const profileName = contact?.profile?.name || '';
          const sentAt      = msg.timestamp ? new Date(Number(msg.timestamp) * 1000) : new Date();

          // Build document based on message type
          const doc = {
            messageId:   msg.id,
            from:        msg.from,
            profileName,
            sentAt,
            type:        msg.type || 'unknown',
          };

          if (msg.type === 'text') {
            doc.text = msg.text?.body || '';
          } else if (msg.type === 'image') {
            doc.mediaId      = msg.image?.id;
            doc.mediaMime    = msg.image?.mime_type;
            doc.mediaCaption = msg.image?.caption;
          } else if (msg.type === 'audio') {
            doc.mediaId   = msg.audio?.id;
            doc.mediaMime = msg.audio?.mime_type;
          } else if (msg.type === 'video') {
            doc.mediaId      = msg.video?.id;
            doc.mediaMime    = msg.video?.mime_type;
            doc.mediaCaption = msg.video?.caption;
          } else if (msg.type === 'document') {
            doc.mediaId   = msg.document?.id;
            doc.mediaMime = msg.document?.mime_type;
            doc.text      = msg.document?.filename;
          } else if (msg.type === 'sticker') {
            doc.mediaId   = msg.sticker?.id;
            doc.mediaMime = msg.sticker?.mime_type;
          } else if (msg.type === 'location') {
            doc.locationLat  = msg.location?.latitude;
            doc.locationLng  = msg.location?.longitude;
            doc.locationName = msg.location?.name;
          } else if (msg.type === 'button') {
            doc.text = msg.button?.text || msg.button?.payload;
          }

          // Upsert — Meta may re-deliver duplicates on webhook failure
          const existed = await WhatsAppInboundMessage.findOneAndUpdate(
            { messageId: msg.id },
            { $setOnInsert: doc },
            { upsert: true, new: false }
          );
          // Brand-new message from a customer → automatic greeting / away reply (once per cooldown per number)
          if (!existed) require('../services/whatsappAutoReply').maybeAutoReply(msg.from, sendMetaWhatsApp).catch(() => {});
        }
      }
    }
  } catch (err) {
    console.error('[WhatsApp Webhook] Error processing payload:', err.message);
  }
};

// ── GET /api/koyambedu/admin/whatsapp/messages ───────────────────────────────
// List inbound messages for the admin inbox
exports.listMessages = async (req, res) => {
  const page   = Math.max(1, parseInt(req.query.page)  || 1);
  const limit  = Math.min(100, parseInt(req.query.limit) || 50);
  const unread = req.query.unread === 'true';
  const from   = req.query.from;   // filter by phone number

  const filter = {};
  if (unread)  filter.isRead = false;
  if (from)    filter.from   = from;

  const [messages, total, unreadCount] = await Promise.all([
    WhatsAppInboundMessage.find(filter)
      .sort({ sentAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    WhatsAppInboundMessage.countDocuments(filter),
    WhatsAppInboundMessage.countDocuments({ isRead: false }),
  ]);

  res.json({ success: true, messages, total, pages: Math.ceil(total / limit), unreadCount });
};

// ── PATCH /api/koyambedu/admin/whatsapp/messages/:id/read ────────────────────
exports.markRead = async (req, res) => {
  const msg = await WhatsAppInboundMessage.findByIdAndUpdate(
    req.params.id,
    { isRead: true, readAt: new Date(), readBy: req.user._id },
    { new: true }
  );
  if (!msg) return res.status(404).json({ success: false, message: 'Message not found' });
  res.json({ success: true, message: msg });
};

// ── POST /api/koyambedu/admin/whatsapp/messages/:id/reply ────────────────────
// Reply to an inbound message (only works within Meta's 24-hour customer-service window)
exports.replyToMessage = async (req, res) => {
  const { text } = req.body;
  if (!text?.trim()) return res.status(400).json({ success: false, message: 'Reply text required' });

  const original = await WhatsAppInboundMessage.findById(req.params.id).lean();
  if (!original) return res.status(404).json({ success: false, message: 'Message not found' });

  // Check 24-hour window
  const hoursSince = (Date.now() - new Date(original.sentAt).getTime()) / 3_600_000;
  if (hoursSince > 24) {
    return res.status(400).json({
      success: false,
      message: 'Cannot reply — the 24-hour customer service window has expired. Use a WhatsApp message template instead.',
    });
  }

  // Send free-text reply via Meta Cloud API
  // sendMetaWhatsApp never throws — it resolves { success:false, error } — so
  // the result MUST be checked, otherwise failures look like "Reply sent".
  console.log(`[WhatsApp reply] sending to ${original.from} (msg ${req.params.id}, ${hoursSince.toFixed(1)}h old)`);
  let sent;
  try { sent = await sendMetaWhatsApp(original.from, text.trim()); }
  catch (e) { sent = { success: false, error: e.message }; }
  if (!sent || sent.success === false) {
    const reason = sent?.error || 'Unknown error';
    console.error('[WhatsApp reply] send failed:', reason, 'code=', sent?.code);
    const friendly =
      /not configured/i.test(reason) ? 'WhatsApp is not configured on the server (META_WHATSAPP_TOKEN / META_WHATSAPP_PHONE_NUMBER_ID missing).'
      : sent?.code === 190 || /token|OAuth|session/i.test(reason) ? 'WhatsApp access token expired or invalid — generate a new permanent token in Meta and update META_WHATSAPP_TOKEN.'
      : sent?.code === 131047 || /24|re-engagement/i.test(reason) ? 'Outside the 24-hour window — Meta only allows templates now.'
      : `WhatsApp rejected the message: ${reason}`;
    return res.status(502).json({ success: false, message: friendly });
  }

  // Update message record
  await WhatsAppInboundMessage.findByIdAndUpdate(req.params.id, {
    repliedAt: new Date(),
    repliedBy: req.user._id,
    replyText: text.trim(),
    isRead: true,
    readAt: new Date(),
    readBy: req.user._id,
  });

  res.json({ success: true, message: 'Reply sent' });
};

// ── GET /api/koyambedu/admin/whatsapp/messages/:id/media ─────────────────────
// Proxies the actual binary for image/audio/video/document/sticker messages so
// the admin inbox can display/play it instead of just a placeholder label.
// Meta's media URLs require a Bearer token and expire after a few minutes, so
// we always resolve a fresh one from the stored mediaId rather than caching it.
exports.getMedia = async (req, res) => {
  try {
    const msg = await WhatsAppInboundMessage.findById(req.params.id).lean();
    if (!msg || !msg.mediaId) {
      return res.status(404).json({ success: false, message: 'No media on this message' });
    }

    const token = process.env.META_WHATSAPP_TOKEN;
    if (!token) {
      return res.status(503).json({ success: false, message: 'WhatsApp is not configured on the server' });
    }

    // Step 1 — resolve the temporary CDN URL for this media ID
    const metaRes = await fetch(`https://graph.facebook.com/v21.0/${msg.mediaId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!metaRes.ok) {
      return res.status(502).json({ success: false, message: 'Could not resolve media from WhatsApp (link may have expired)' });
    }
    const meta = await metaRes.json();
    if (!meta.url) {
      return res.status(502).json({ success: false, message: 'WhatsApp did not return a media URL' });
    }

    // Step 2 — download the actual binary (also requires the same Bearer token)
    const fileRes = await fetch(meta.url, { headers: { Authorization: `Bearer ${token}` } });
    if (!fileRes.ok) {
      return res.status(502).json({ success: false, message: 'Could not download media from WhatsApp' });
    }

    res.setHeader('Content-Type', meta.mime_type || msg.mediaMime || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    const buf = Buffer.from(await fileRes.arrayBuffer());
    res.send(buf);
  } catch (err) {
    console.error('[WhatsApp Media] Error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to fetch media' });
  }
};

// ── DELETE /api/koyambedu/admin/whatsapp/messages (bulk mark-read) ───────────
exports.markAllRead = async (req, res) => {
  await WhatsAppInboundMessage.updateMany({ isRead: false }, {
    isRead: true, readAt: new Date(), readBy: req.user._id,
  });
  res.json({ success: true, message: 'All messages marked as read' });
};


// ── GET /api/koyambedu/admin/whatsapp/messages/export?from=ISO&to=ISO ───────
// Excel export of received messages within a date-time range (IST display).
exports.exportMessages = async (req, res) => {
  try {
    const ExcelJS = require('exceljs');
    const from = req.query.from ? new Date(req.query.from) : null;
    const to   = req.query.to   ? new Date(req.query.to)   : null;
    if ((from && isNaN(from)) || (to && isNaN(to))) {
      return res.status(400).json({ success: false, message: 'Invalid date/time' });
    }
    const filter = {};
    if (from || to) {
      filter.sentAt = {};
      if (from) filter.sentAt.$gte = from;
      if (to)   filter.sentAt.$lte = to;
    }
    if (req.query.phone) filter.from = req.query.phone;

    const msgs = await WhatsAppInboundMessage.find(filter).sort({ sentAt: 1 }).limit(50000).lean();
    const ist = (d) => d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }) : '';

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('WhatsApp Messages');
    ws.columns = [
      { header: 'Received (IST)', key: 'sentAt', width: 22 },
      { header: 'Phone', key: 'from', width: 16 },
      { header: 'Name', key: 'name', width: 22 },
      { header: 'Type', key: 'type', width: 10 },
      { header: 'Message', key: 'text', width: 70 },
      { header: 'Location', key: 'loc', width: 28 },
      { header: 'Read', key: 'read', width: 7 },
      { header: 'Replied (IST)', key: 'repliedAt', width: 22 },
      { header: 'Our Reply', key: 'reply', width: 50 },
    ];
    ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16A34A' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const m of msgs) {
      const text = [m.text, m.mediaCaption].filter(Boolean).join(' — ') || (m.type !== 'text' ? `[${m.type}]` : '');
      ws.addRow({
        sentAt: ist(m.sentAt), from: m.from, name: m.profileName || '', type: m.type || 'text',
        text, loc: m.locationLat != null ? `${m.locationName || ''} (${m.locationLat}, ${m.locationLng})`.trim() : '',
        read: m.isRead ? 'Yes' : 'No', repliedAt: ist(m.repliedAt), reply: m.replyText || '',
      });
    }
    ws.getColumn('text').alignment = { wrapText: true, vertical: 'top' };
    ws.getColumn('reply').alignment = { wrapText: true, vertical: 'top' };

    const buf = await wb.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="eptomart-whatsapp-messages.xlsx"');
    res.send(Buffer.from(buf));
  } catch (err) {
    console.error('[whatsapp.exportMessages]', err);
    res.status(500).json({ success: false, message: 'Export failed' });
  }
};
