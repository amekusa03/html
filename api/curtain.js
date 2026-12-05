import net from 'net';
import tls from 'tls';

const HISTORY_KEY = 'curtain:history';
const LATEST_KEY = 'curtain:latest';
const MAX_HISTORY_ITEMS = 2016; // 7 days at 5-minute intervals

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
    return {
      value: parseInt(buf.toString('utf8', offset + 1, lineEnd), 10),
      nextOffset: lineEnd + 2
    };
  }

  if (prefix === '$') {
    const len = parseInt(buf.toString('utf8', offset + 1, lineEnd), 10);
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
      rec.last_action_en = rec.last_action;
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
  if (!payload || typeof payload !== 'object') return null;
  return enrichRecord(payload);
}

function getRecordTimeMs(rec) {
  if (!rec) return 0;
  if (rec.updated_at) {
    const parsed = Date.parse(rec.updated_at);
    if (!Number.isNaN(parsed)) return parsed;
  }
  if (typeof rec.timestamp === 'number') {
    return rec.timestamp > 1e12 ? rec.timestamp : rec.timestamp * 1000;
  }
  return 0;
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
  // CORS configuration
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,POST,HEAD');
  res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, x-api-key, Authorization');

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
        return res.status(err.statusCode || 500).json({ error: err.message });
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
        return res.status(500).json({ error: 'Redis Error: ' + err.message });
      }
    }

    return res.status(500).json({ error: 'No Redis configuration found on server.' });
  }

  // --- POST: Save latest status & append to history from ESP32 ---
  if (req.method === 'POST') {
    const headers = req.headers || {};
    const expectedKey = process.env.CURTAIN_API_KEY;
    const clientKey = headers['x-api-key'] || (headers.authorization && headers.authorization.replace(/^Bearer\s+/i, ''));

    // Check API Key if configured
    if (expectedKey && clientKey !== expectedKey) {
      return res.status(401).json({ error: 'Unauthorized: Invalid API key' });
    }

    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body || '{}');
      } catch {
        return res.status(400).json({ error: 'Bad Request: Invalid JSON' });
      }
    }
    body = body || {};

    // Ensure valid json object
    if (!body || typeof body !== 'object') {
      return res.status(400).json({ error: 'Bad Request: JSON body required' });
    }

    // Standardize payload
    const record = {
      timestamp: body.timestamp || Math.floor(Date.now() / 1000),
      outdoor_temp: typeof body.outdoor_temp === 'number' ? body.outdoor_temp : null,
      indoor_temp: typeof body.indoor_temp === 'number' ? body.indoor_temp : null,
      lux: typeof body.lux === 'number' ? body.lux : null,
      curtain_state: body.curtain_state || 'UNKNOWN',
      last_action: body.last_action || 'なし',
      action_time: body.action_time || '',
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
        return res.status(err.statusCode || 500).json({ error: err.message });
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
        return res.status(500).json({ error: 'Redis Error: ' + err.message });
      }
    }

    return res.status(500).json({ error: 'No Redis configuration found on server.' });
  }

  return res.status(405).json({ error: 'Method Not Allowed' });
}
