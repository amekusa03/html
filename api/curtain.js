import crypto from 'crypto';
import net from 'net';
import tls from 'tls';

const HISTORY_KEY = 'curtain:history';
const LATEST_KEY = 'curtain:latest';
const MAX_HISTORY_ITEMS = 2016; // 7 days at 5-minute intervals
const ALLOWED_CURTAIN_STATES = new Set(['OPEN', 'CLOSED', 'UNKNOWN']);
const MAX_STRING_LEN = 120;

/**
 * Parse one complete RESP value from a Buffer starting at offset.
 * Returns { value, nextOffset } or { error, nextOffset }, or null if incomplete.
 */
export function parseRespValue(buf, offset = 0) {
  if (offset >= buf.length) return null;

  const prefix = String.fromCharCode(buf[offset]);
  const lineEnd = buf.indexOf('\r\n', offset);
  if (lineEnd === -1) return null;

  if (prefix === '+') {
    return {
      value: buf.toString('utf8', offset + 1, lineEnd),
      nextOffset: lineEnd + 2
    };
  }

  if (prefix === '-') {
    return {
      error: buf.toString('utf8', offset + 1, lineEnd),
      nextOffset: lineEnd + 2
    };
  }

  if (prefix === ':') {
    const num = parseInt(buf.toString('utf8', offset + 1, lineEnd), 10);
    return {
      value: Number.isFinite(num) ? num : 0,
      nextOffset: lineEnd + 2
    };
  }

  if (prefix === '$') {
    const len = parseInt(buf.toString('utf8', offset + 1, lineEnd), 10);
    if (!Number.isFinite(len) || len < -1) {
      return { error: 'Invalid RESP bulk length', nextOffset: lineEnd + 2 };
    }
    if (len === -1) {
      return { value: null, nextOffset: lineEnd + 2 };
    }
    const dataStart = lineEnd + 2;
    const dataEnd = dataStart + len;
    if (buf.length < dataEnd + 2) return null;
    return {
      value: buf.toString('utf8', dataStart, dataEnd),
      nextOffset: dataEnd + 2
    };
  }

  if (prefix === '*') {
    const count = parseInt(buf.toString('utf8', offset + 1, lineEnd), 10);
    if (!Number.isFinite(count) || count < -1) {
      return { error: 'Invalid RESP array length', nextOffset: lineEnd + 2 };
    }
    if (count === -1) {
      return { value: null, nextOffset: lineEnd + 2 };
    }
    const items = [];
    let cur = lineEnd + 2;
    for (let i = 0; i < count; i++) {
      const parsed = parseRespValue(buf, cur);
      if (!parsed) return null;
      if (parsed.error) return parsed;
      items.push(parsed.value);
      cur = parsed.nextOffset;
    }
    return { value: items, nextOffset: cur };
  }

  return {
    value: buf.toString('utf8', offset, lineEnd),
    nextOffset: lineEnd + 2
  };
}

function sendRedisTcpCommands(redisUrlStr, commandsList) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let client = null;

    const finish = (err, results) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (client && !client.destroyed) client.destroy();
      if (err) reject(err);
      else resolve(results);
    };

    try {
      const url = new URL(redisUrlStr);
      const isTls = url.protocol === 'rediss:';
      const port = parseInt(url.port || (isTls ? '6380' : '6379'), 10);
      const host = url.hostname;
      const password = decodeURIComponent(url.password || '');

      const cmds = [];
      if (password) {
        cmds.push(['AUTH', password]);
      }
      for (const cmd of commandsList) {
        cmds.push(cmd);
      }

      client = (isTls ? tls : net).connect({ host, port, rejectUnauthorized: false }, () => {
        let payload = '';
        for (const cmd of cmds) {
          payload += `*${cmd.length}\r\n`;
          for (const arg of cmd) {
            const str = String(arg);
            payload += `$${Buffer.byteLength(str)}\r\n${str}\r\n`;
          }
        }
        client.write(payload);
      });

      const chunks = [];
      client.on('data', (chunk) => {
        chunks.push(chunk);
        const buf = Buffer.concat(chunks);
        const parsedResults = [];
        let offset = 0;
        for (let i = 0; i < cmds.length; i++) {
          const res = parseRespValue(buf, offset);
          if (!res) return; // Wait for more chunks
          if (res.error) {
            finish(new Error(res.error));
            return;
          }
          parsedResults.push(res.value);
          offset = res.nextOffset;
        }
        client.end();
        finish(null, password ? parsedResults.slice(1) : parsedResults);
      });

      client.on('end', () => {
        if (!settled) {
          finish(new Error('Redis connection closed before complete response'));
        }
      });

      client.on('error', (err) => finish(err));

      timer = setTimeout(() => {
        finish(new Error('Redis connection timeout'));
      }, 5000);
    } catch (e) {
      finish(e);
    }
  });
}

const ACTION_TRANSLATIONS = {
  '冬・採光（開）': 'Winter Sunlight (Open)',
  '冬・断熱（閉）': 'Winter Insulation (Closed)',
  '夏・遮熱（閉）': 'Summer Heat Shield (Closed)',
  '夏・排熱（開）': 'Summer Heat Exhaust (Open)',
  '日中換気（窓開け）': 'Midday Vent (Open Window)',
  '夕涼み（窓開け）': 'Evening Breeze (Open Window)',
  '朝の窓閉め': 'Morning Window Close',
  'テスト再生': 'Test Audio'
};

function enrichRecord(rec) {
  if (rec && typeof rec === 'object') {
    if (rec.last_action && ACTION_TRANSLATIONS[rec.last_action]) {
      rec.last_action_en = ACTION_TRANSLATIONS[rec.last_action];
    } else if (rec.last_action === 'なし' || !rec.last_action) {
      rec.last_action_en = 'Normal Cruise';
    } else {
      rec.last_action_en = String(rec.last_action).slice(0, MAX_STRING_LEN);
    }
  }
  return rec;
}

function parseRecord(raw) {
  if (!raw) return null;
  let payload = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch {
      const s = raw.indexOf('{');
      const e = raw.lastIndexOf('}');
      if (s !== -1 && e !== -1 && e > s) {
        try {
          payload = JSON.parse(raw.substring(s, e + 1));
        } catch {
          return null;
        }
      } else {
        return null;
      }
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  return enrichRecord(payload);
}

function getRecordTimeMs(rec) {
  if (!rec) return 0;
  if (rec.updated_at) {
    const parsed = Date.parse(rec.updated_at);
    if (!Number.isNaN(parsed)) return parsed;
  }
  if (typeof rec.timestamp === 'number' && Number.isFinite(rec.timestamp)) {
    return rec.timestamp > 1e12 ? rec.timestamp : rec.timestamp * 1000;
  }
  return 0;
}

function safeCompareSecret(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sanitizeFiniteNumber(val) {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function sanitizeString(val, fallback) {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, MAX_STRING_LEN) : fallback;
}

async function upstashCommand(restUrl, restToken, commandArgs) {
  const response = await fetch(`${restUrl}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${restToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(commandArgs)
  });

  if (!response.ok) {
    const errText = await response.text();
    const err = new Error(errText || `Upstash HTTP ${response.status}`);
    err.statusCode = response.status;
    throw err;
  }

  const data = await response.json();
  return data ? data.result : null;
}

function buildHistoryResponse(rawLatest, rawHistoryList) {
  const latest = parseRecord(rawLatest);
  const items = Array.isArray(rawHistoryList)
    ? rawHistoryList.map(parseRecord).filter(Boolean)
    : [];

  if (items.length === 0 && latest) {
    items.push(latest);
  }

  items.sort((a, b) => getRecordTimeMs(a) - getRecordTimeMs(b));

  return {
    latest: latest || (items.length > 0 ? items[items.length - 1] : null),
    history: items,
    count: items.length
  };
}

export default async function handler(req, res) {
  // CORS configuration (public read / API-key-protected write; no cookies)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,POST,HEAD');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key, Authorization');

  if (req.method === 'OPTIONS' || req.method === 'HEAD') {
    return res.status(200).end();
  }

  const redisUrl = process.env.REDIS_URL || process.env.KV_URL;
  const restUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const restToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

  // --- GET: Fetch latest curtain & climate state (or history when ?history=1 / ?history=true) ---
  if (req.method === 'GET') {
    const query = req.query || {};
    const wantHistory = query.history === '1' || query.history === 'true';
    const rawLimit = parseInt(query.limit, 10);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(rawLimit, 1), MAX_HISTORY_ITEMS)
      : MAX_HISTORY_ITEMS;

    // 1. Upstash REST API
    if (restUrl && restToken) {
      try {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        if (wantHistory) {
          const [rawLatest, rawHistory] = await Promise.all([
            upstashCommand(restUrl, restToken, ['GET', LATEST_KEY]),
            upstashCommand(restUrl, restToken, ['LRANGE', HISTORY_KEY, 0, limit - 1])
          ]);
          return res.status(200).json(buildHistoryResponse(rawLatest, rawHistory));
        }

        const rawLatest = await upstashCommand(restUrl, restToken, ['GET', LATEST_KEY]);
        const payload = parseRecord(rawLatest);
        return res.status(200).json(payload || { status: 'waiting_for_data' });
      } catch (err) {
        console.error('Upstash GET error:', err);
        return res.status(500).json({ error: 'Failed to fetch sensor data' });
      }
    }

    // 2. TCP REDIS_URL
    if (redisUrl) {
      try {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        if (wantHistory) {
          const [rawLatest, rawHistory] = await sendRedisTcpCommands(redisUrl, [
            ['GET', LATEST_KEY],
            ['LRANGE', HISTORY_KEY, 0, limit - 1]
          ]);
          return res.status(200).json(buildHistoryResponse(rawLatest, rawHistory));
        }

        const [rawLatest] = await sendRedisTcpCommands(redisUrl, [['GET', LATEST_KEY]]);
        const payload = parseRecord(rawLatest);
        return res.status(200).json(payload || { status: 'waiting_for_data' });
      } catch (err) {
        console.error('Redis TCP GET error:', err);
        return res.status(500).json({ error: 'Failed to fetch sensor data' });
      }
    }

    return res.status(500).json({ error: 'Service not configured' });
  }

  // --- POST: Save latest status & append to history from ESP32 ---
  if (req.method === 'POST') {
    const headers = req.headers || {};
    const expectedKey = process.env.CURTAIN_API_KEY;
    const rawAuth = typeof headers.authorization === 'string' ? headers.authorization : '';
    const bearerMatch = rawAuth.match(/^Bearer\s+(.+)$/i);
    const clientKey = typeof headers['x-api-key'] === 'string'
      ? headers['x-api-key']
      : (bearerMatch ? bearerMatch[1] : '');

    // Check API Key if configured
    if (expectedKey && !safeCompareSecret(clientKey, expectedKey)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body || '{}');
      } catch {
        return res.status(400).json({ error: 'Bad Request: Invalid JSON' });
      }
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'Bad Request: JSON object required' });
    }

    const rawState = typeof body.curtain_state === 'string' ? body.curtain_state.trim().toUpperCase() : 'UNKNOWN';
    const curtainState = ALLOWED_CURTAIN_STATES.has(rawState) ? rawState : 'UNKNOWN';

    const record = {
      timestamp: sanitizeFiniteNumber(body.timestamp) ?? Math.floor(Date.now() / 1000),
      outdoor_temp: sanitizeFiniteNumber(body.outdoor_temp),
      indoor_temp: sanitizeFiniteNumber(body.indoor_temp),
      lux: sanitizeFiniteNumber(body.lux),
      curtain_state: curtainState,
      last_action: sanitizeString(body.last_action, 'なし'),
      action_time: sanitizeString(body.action_time, ''),
      updated_at: new Date().toISOString()
    };
    enrichRecord(record);

    const recordJson = JSON.stringify(record);

    // 1. Upstash REST API
    if (restUrl && restToken) {
      try {
        await Promise.all([
          upstashCommand(restUrl, restToken, ['SET', LATEST_KEY, recordJson]),
          upstashCommand(restUrl, restToken, ['LPUSH', HISTORY_KEY, recordJson])
        ]);
        await upstashCommand(restUrl, restToken, ['LTRIM', HISTORY_KEY, 0, MAX_HISTORY_ITEMS - 1]);

        return res.status(200).json({ success: true, saved: record });
      } catch (err) {
        console.error('Upstash POST error:', err);
        return res.status(500).json({ error: 'Failed to save sensor data' });
      }
    }

    // 2. TCP REDIS_URL
    if (redisUrl) {
      try {
        await sendRedisTcpCommands(redisUrl, [
          ['SET', LATEST_KEY, recordJson],
          ['LPUSH', HISTORY_KEY, recordJson],
          ['LTRIM', HISTORY_KEY, 0, MAX_HISTORY_ITEMS - 1]
        ]);
        return res.status(200).json({ success: true, saved: record });
      } catch (err) {
        console.error('Redis TCP POST error:', err);
        return res.status(500).json({ error: 'Failed to save sensor data' });
      }
    }

    return res.status(500).json({ error: 'Service not configured' });
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
