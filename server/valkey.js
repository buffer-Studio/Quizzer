const Redis = require('ioredis');

const valkeyHost = process.env.VALKEY_HOST || 'localhost';
const valkeyPort = parseInt(process.env.VALKEY_PORT || '6379', 10);

// In-memory fallback map for offline standalone development without Valkey docker
const memoryStore = new Map();
const sortedSetStore = new Map();

let valkeyClient = null;
let isValkeyConnected = false;

try {
  valkeyClient = new Redis({
    host: valkeyHost,
    port: valkeyPort,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    retryStrategy(times) {
      if (times > 3) {
        console.warn('[VALKEY] Connection threshold reached. Using high-speed in-memory store fallback.');
        return null;
      }
      return Math.min(times * 100, 1000);
    }
  });

  valkeyClient.connect().then(() => {
    isValkeyConnected = true;
    console.log(`[VALKEY] Connected to Valkey server at ${valkeyHost}:${valkeyPort}`);
  }).catch(err => {
    console.warn('[VALKEY] Connection unavailable. Falling back to local in-memory store:', err.message);
  });

  valkeyClient.on('error', (err) => {
    isValkeyConnected = false;
  });
} catch (e) {
  console.warn('[VALKEY] Using fallback store:', e.message);
}

// Uniform Valkey Cache Interface
const Valkey = {
  async get(key) {
    if (isValkeyConnected && valkeyClient) {
      try { return await valkeyClient.get(key); } catch (e) {}
    }
    return memoryStore.get(key) || null;
  },

  async set(key, value, expireSec) {
    if (isValkeyConnected && valkeyClient) {
      try {
        if (expireSec) {
          return await valkeyClient.set(key, value, 'EX', expireSec);
        }
        return await valkeyClient.set(key, value);
      } catch (e) {}
    }
    memoryStore.set(key, String(value));
    return 'OK';
  },

  async incr(key) {
    if (isValkeyConnected && valkeyClient) {
      try { return await valkeyClient.incr(key); } catch (e) {}
    }
    const current = parseInt(memoryStore.get(key) || '0', 10) + 1;
    memoryStore.set(key, String(current));
    return current;
  },

  async decr(key) {
    if (isValkeyConnected && valkeyClient) {
      try { return await valkeyClient.decr(key); } catch (e) {}
    }
    const current = Math.max(0, parseInt(memoryStore.get(key) || '0', 10) - 1);
    memoryStore.set(key, String(current));
    return current;
  },

  async del(key) {
    if (isValkeyConnected && valkeyClient) {
      try { return await valkeyClient.del(key); } catch (e) {}
    }
    memoryStore.delete(key);
    return 1;
  },

  // Valkey Sorted Sets for Real-Time Leaderboards
  async zadd(key, score, member) {
    if (isValkeyConnected && valkeyClient) {
      try { return await valkeyClient.zadd(key, score, member); } catch (e) {}
    }
    if (!sortedSetStore.has(key)) sortedSetStore.set(key, new Map());
    const setMap = sortedSetStore.get(key);
    setMap.set(member, score);
    return 1;
  },

  async zrevrangeWithScores(key, start = 0, stop = 9) {
    if (isValkeyConnected && valkeyClient) {
      try {
        const raw = await valkeyClient.zrevrange(key, start, stop, 'WITHSCORES');
        const results = [];
        for (let i = 0; i < raw.length; i += 2) {
          results.push({ name: raw[i], score: parseInt(raw[i+1], 10) });
        }
        return results;
      } catch (e) {}
    }
    if (!sortedSetStore.has(key)) return [];
    const setMap = sortedSetStore.get(key);
    const sorted = Array.from(setMap.entries())
      .map(([name, score]) => ({ name, score }))
      .sort((a, b) => b.score - a.score);
    return sorted.slice(start, stop + 1);
  }
};

module.exports = Valkey;
