import { isIPv6 } from "node:net";

/**
 * Limiteur en mémoire (fenêtre glissante). Suffisant car le site tourne dans un seul conteneur ;
 * les compteurs repartent de zéro au redémarrage.
 */
export function rateLimiter(limit: number, windowMs: number, maxKeys = 20_000) {
  const hits = new Map<string, number[]>();

  return (key: string, now = Date.now()): boolean => {
    if (!hits.has(key) && hits.size >= maxKeys) {
      for (const [k, times] of hits) {
        if (now - times[times.length - 1] >= windowMs) hits.delete(k);
      }
      // Mémoire bornée : on refuse les nouveaux venus plutôt que d'oublier les compteurs actifs.
      if (hits.size >= maxKeys) return false;
    }

    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) return false;
    recent.push(now);
    hits.set(key, recent);
    return true;
  };
}

/**
 * Clé du visiteur : dernière adresse de X-Forwarded-For, celle ajoutée par Caddy.
 * En IPv6 on garde le réseau /64, car un visiteur en contrôle toutes les adresses.
 */
export function visitorKey(forwardedFor: string | null): string {
  const ip = (forwardedFor?.split(",").pop()?.trim() || "inconnu").replace(/^::ffff:(?=\d+\.)/i, "");
  if (!isIPv6(ip)) return ip;

  const [head, tail] = ip.split("%")[0].split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}
