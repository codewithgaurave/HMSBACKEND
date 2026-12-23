const crypto = require('crypto');
const NotificationLog = require('../models/NotificationLog');
const User = require('../models/User');

const base64Url = (input) =>
  Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

let cachedAccessToken = null;
let cachedTokenExpiry = 0;

const parseServiceAccount = () => {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    } catch {
      return null;
    }
  }
  if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
    return {
      project_id: process.env.FIREBASE_PROJECT_ID,
      client_email: process.env.FIREBASE_CLIENT_EMAIL,
      private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
    };
  }
  return null;
};

const getFcmV1AccessToken = async (sa) => {
  if (cachedAccessToken && Date.now() < cachedTokenExpiry - 60000) {
    return cachedAccessToken;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600
    })
  );
  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  const signature = signer
    .sign(sa.private_key, 'base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${signature}`
    })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OAuth token exchange failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = await res.json();
  cachedAccessToken = data.access_token;
  cachedTokenExpiry = Date.now() + (Number(data.expires_in || 3600) * 1000);
  return cachedAccessToken;
};

/**
 * Dispatch real push notifications to registered FCM tokens via Firebase FCM HTTP v1 API.
 * Logs exact per-token delivery results in the backend terminal and prunes dead/stale tokens.
 */
const dispatchFcmPush = async ({ tokens = [], tokenOwners = {}, title, message, data = {} }) => {
  const uniqueTokens = [...new Set(tokens.map((t) => String(t || '').trim()).filter(Boolean))];
  if (uniqueTokens.length === 0) {
    console.log(`[FCM Push] No registered device tokens for "${title}" -> delivered In-App only.`);
    return { targetedTokens: 0, deliveredCount: 0, failedCount: 0, mode: 'in_app_only' };
  }

  const serviceAccount = parseServiceAccount();
  if (serviceAccount?.project_id && serviceAccount?.client_email && serviceAccount?.private_key) {
    let deliveredCount = 0;
    let failedCount = 0;
    const invalidTokens = [];

    try {
      const accessToken = await getFcmV1AccessToken(serviceAccount);
      const endpoint = `https://fcm.googleapis.com/v1/projects/${serviceAccount.project_id}/messages:send`;

      await Promise.all(
        uniqueTokens.map(async (token) => {
          const ownerLabel = tokenOwners[token] || 'Unknown User';
          const shortTok = `${token.slice(0, 18)}...`;
          try {
            const resp = await fetch(endpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${accessToken}`
              },
              body: JSON.stringify({
                message: {
                  token,
                  notification: { title, body: message },
                  webpush: {
                    notification: {
                      title,
                      body: message,
                      icon: '/favicon.svg'
                    },
                    fcm_options: {
                      link: data.actionUrl || '/'
                    }
                  },
                  data: Object.fromEntries(
                    Object.entries(data).map(([k, v]) => [String(k), String(v ?? '')])
                  )
                }
              })
            });

            if (resp.ok) {
              const okJson = await resp.json().catch(() => ({}));
              deliveredCount += 1;
              console.log(`[FCM Push] SENT OK -> ${ownerLabel} | token=${shortTok} | fcmId=${okJson.name || 'ok'}`);
            } else {
              failedCount += 1;
              const errBody = await resp.json().catch(() => ({}));
              const fcmErrMsg = errBody?.error?.message || `HTTP ${resp.status}`;
              const fcmErrCode = errBody?.error?.details?.[0]?.errorCode || errBody?.error?.status || '';
              console.error(`[FCM Push] FAILED -> ${ownerLabel} | token=${shortTok} | ${resp.status} ${fcmErrCode}: ${fcmErrMsg}`);
              if (resp.status === 404 || resp.status === 400 || ['UNREGISTERED', 'INVALID_ARGUMENT'].includes(fcmErrCode)) {
                invalidTokens.push(token);
              }
            }
          } catch (err) {
            failedCount += 1;
            console.error(`[FCM Push] NETWORK ERROR -> ${ownerLabel} | token=${shortTok} | ${err.message}`);
          }
        })
      );

      if (invalidTokens.length > 0) {
        await User.updateMany(
          { 'fcmTokens.token': { $in: invalidTokens } },
          { $pull: { fcmTokens: { token: { $in: invalidTokens } } } }
        ).catch(() => {});
        console.log(`[FCM Push] Pruned ${invalidTokens.length} stale/invalid FCM token(s) from database.`);
      }

      console.log(`[FCM Push] Summary for "${title}": targeted=${uniqueTokens.length}, delivered=${deliveredCount}, failed=${failedCount}, mode=fcm_v1`);
      return { targetedTokens: uniqueTokens.length, deliveredCount, failedCount, mode: 'fcm_v1' };
    } catch (err) {
      console.error(`[FCM Push] Auth/Config Error for "${title}": ${err.message}`);
      return { targetedTokens: uniqueTokens.length, deliveredCount: 0, failedCount: uniqueTokens.length, mode: 'fcm_v1_error' };
    }
  }

  if (process.env.FCM_SERVER_KEY) {
    try {
      const resp = await fetch('https://fcm.googleapis.com/fcm/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `key=${process.env.FCM_SERVER_KEY}`
        },
        body: JSON.stringify({
          registration_ids: uniqueTokens,
          notification: { title, body: message },
          data
        })
      });
      if (resp.ok) {
        const result = await resp.json().catch(() => ({}));
        const deliveredCount = Number(result.success ?? uniqueTokens.length);
        const failedCount = Number(result.failure ?? 0);
        console.log(`[FCM Push Legacy] Summary for "${title}": targeted=${uniqueTokens.length}, delivered=${deliveredCount}, failed=${failedCount}`);
        return { targetedTokens: uniqueTokens.length, deliveredCount, failedCount, mode: 'fcm_legacy' };
      }
      console.error(`[FCM Push Legacy] Failed HTTP ${resp.status}`);
      return { targetedTokens: uniqueTokens.length, deliveredCount: 0, failedCount: uniqueTokens.length, mode: 'fcm_legacy_error' };
    } catch (err) {
      console.error(`[FCM Push Legacy] Error: ${err.message}`);
      return { targetedTokens: uniqueTokens.length, deliveredCount: 0, failedCount: uniqueTokens.length, mode: 'fcm_legacy_error' };
    }
  }

  console.log(`[FCM Push] Firebase backend env keys not set. Saved In-App only (${uniqueTokens.length} token(s) waiting).`);
  return { targetedTokens: uniqueTokens.length, deliveredCount: 0, failedCount: 0, mode: 'in_app_only' };
};

/**
 * Reusable panel-to-panel notification creator + FCM push dispatcher.
 */
const sendPanelNotification = async ({
  hospitalAdminId,
  senderId,
  senderName = 'Hospital System',
  senderRole = 'system',
  targetType = 'user',
  targetRole = '',
  recipientIds = [],
  title,
  message,
  priority = 'Normal',
  actionUrl = ''
}) => {
  if (!hospitalAdminId || !title || !message) return null;

  const isSuperAdminTarget = targetType === 'role' && targetRole === 'superadmin';
  const userQuery = isSuperAdminTarget
    ? { status: 'active', role: 'superadmin' }
    : {
        status: 'active',
        $or: [
          { _id: hospitalAdminId },
          { hospitalAdmin: hospitalAdminId },
          { createdBy: hospitalAdminId }
        ]
      };

  if (targetType === 'user') {
    if (!Array.isArray(recipientIds) || recipientIds.length === 0) return null;
    userQuery._id = { $in: recipientIds };
  } else if (targetType === 'role') {
    if (!targetRole) return null;
    userQuery.role = targetRole;
  } else if (targetType === 'all') {
    userQuery.role = { $ne: 'superadmin' };
    if (senderId) {
      userQuery._id = { $ne: senderId };
    }
  }

  const targetUsers = await User.find(userQuery)
    .select('_id name role fcmTokens')
    .lean();

  if (targetUsers.length === 0) return null;

  const tokenOwners = {};
  const allTokens = [];
  targetUsers.forEach((u) => {
    (u.fcmTokens || []).forEach((t) => {
      if (t?.token) {
        allTokens.push(t.token);
        tokenOwners[t.token] = `${u.name} (${u.role})`;
      }
    });
  });

  console.log(`[Panel Notification] Title="${String(title).trim()}" | targetType=${targetType}${targetRole ? `(${targetRole})` : ''} | recipients=${targetUsers.length} | fcmTokens=${allTokens.length}`);

  const fcmStats = await dispatchFcmPush({
    tokens: allTokens,
    tokenOwners,
    title: String(title).trim().slice(0, 140),
    message: String(message).trim().slice(0, 1500),
    data: { actionUrl: actionUrl || '', priority, targetType, targetRole: targetRole || '' }
  });

  const log = await NotificationLog.create({
    title: String(title).trim().slice(0, 140),
    message: String(message).trim().slice(0, 1500),
    priority: ['Normal', 'Important', 'Urgent'].includes(priority) ? priority : 'Normal',
    targetType,
    targetRole: targetRole || '',
    actionUrl: String(actionUrl || '').trim().slice(0, 250),
    senderName: String(senderName || 'Hospital System').trim().slice(0, 100),
    senderRole: String(senderRole || 'system').trim(),
    recipients: targetUsers.map((u) => ({
      user: u._id,
      userName: u.name,
      userRole: u.role,
      read: false,
      readAt: null
    })),
    fcmStats,
    hospitalAdmin: hospitalAdminId,
    createdBy: senderId || hospitalAdminId
  });

  return log;
};

const notifySafe = (payload) =>
  Promise.resolve()
    .then(() => sendPanelNotification(payload))
    .catch((err) => {
      console.error('[Panel Notification] Non-blocking dispatch error:', err?.message || err);
      return null;
    });

module.exports = {
  dispatchFcmPush,
  sendPanelNotification,
  notifySafe
};
