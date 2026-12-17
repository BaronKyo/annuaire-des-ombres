// Registre partagé : les fiches sont dans une base Upstash Redis, protégées par un mot de passe commun.
const { createHash, timingSafeEqual } = require('node:crypto');
const CHAMPS = { prenom: 120, nom: 120, nuit: 120, clan: 4000, cercle: 4000, hibou: 4000, source: 4000, type: 40, priorite: 20 };
const env = process.env;

async function redis(...cmd) {
  const r = await fetch(env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN) },
    body: JSON.stringify(cmd),
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(j.error || 'redis ' + r.status);
  return j.result;
}
const hash = s => createHash('sha256').update(s).digest();

function propre(b) {
  const o = {};
  for (const k in CHAMPS) if (typeof b?.[k] === 'string') o[k] = b[k].slice(0, CHAMPS[k]);
  for (const k of Object.keys(b || {}).filter(k => /^x_[a-z0-9]{1,20}$/.test(k)).slice(0, 60)) if (typeof b[k] === 'string') o[k] = b[k].slice(0, 4000);
  if (typeof b?.favori === 'boolean') o.favori = b.favori;
  return o;
}

function reglages(b) {
  const o = {};
  for (const l of ['types', 'prios', 'champs']) {
    if (!Array.isArray(b?.[l])) return null;
    o[l] = b[l].slice(0, 60).map(x => ({ id: String(x?.id || '').slice(0, 40), nom: String(x?.nom || '').slice(0, 60), ...(x?.long ? { long: true } : {}) }));
    if (o[l].some(x => !x.id || !x.nom)) return null;
  }
  if (o.champs.some(c => !['clan', 'cercle', 'hibou', 'source'].includes(c.id) && !/^x_[a-z0-9]{1,20}$/.test(c.id))) return null;
  return o.types.length && o.prios.length ? o : null;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!(env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL)) return res.status(503).json({ manque: 'base' });
  if (!env.ANNUAIRE_MDP) return res.status(503).json({ manque: 'mdp' });
  try {
    const cle = 'essais:' + String(req.headers['x-real-ip'] || 'inconnu');
    let mdp = '';
    try { mdp = decodeURIComponent(req.headers['x-mdp'] || ''); } catch {}
    if (!mdp) return res.status(401).json({});
    if (Number(await redis('GET', cle)) >= 20) return res.status(429).json({});
    if (!timingSafeEqual(hash(mdp), hash(env.ANNUAIRE_MDP))) {
      await redis('INCR', cle); await redis('EXPIRE', cle, 900);
      return res.status(401).json({});
    }
    if (req.method === 'GET') {
      const a = await redis('HGETALL', 'fiches') || [], fiches = [];
      for (let i = 0; i < a.length; i += 2) fiches.push({ ...JSON.parse(a[i + 1]), id: a[i] });
      return res.status(200).json({ fiches, reglages: JSON.parse(await redis('GET', 'reglages') || 'null') });
    }
    if (req.query.reglages) {
      const r = req.method === 'PUT' && reglages(req.body);
      if (!r) return res.status(400).json({});
      await redis('SET', 'reglages', JSON.stringify(r));
      return res.status(200).json({ ok: true });
    }
    const id = String(req.query.id || '');
    if (!/^[\w-]{1,64}$/.test(id)) return res.status(400).json({});
    if (req.method === 'PUT') await redis('HSET', 'fiches', id, JSON.stringify(propre(req.body)));
    else if (req.method === 'PATCH') {
      const old = await redis('HGET', 'fiches', id);
      if (!old) return res.status(404).json({});
      await redis('HSET', 'fiches', id, JSON.stringify({ ...JSON.parse(old), ...propre(req.body) }));
    } else if (req.method === 'DELETE') await redis('HDEL', 'fiches', id);
    else return res.status(405).json({});
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error(e);
    return res.status(500).json({});
  }
};
