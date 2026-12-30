'use strict';
/* Contas de posição sobre o trajeto. Usado pelo app e pelo teste de previsão. */
const Geo = (() => {
  const X = 102600, Y = 110900;                 // metros por grau em Niterói
  const ON_ROUTE_M = 60, STOP_M = 30;
  function path(coords) {
    const cum = [0];
    for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + Math.hypot((coords[i][0] - coords[i - 1][0]) * X, (coords[i][1] - coords[i - 1][1]) * Y));
    return { coords, cum };
  }
  // Projeta um ponto no trecho i: distância até ele, metros desde o início e rumo.
  function onSegment(p, path, i) {
    const a = path.coords[i - 1], b = path.coords[i];
    const ax = (a[0] - p[0]) * X, ay = (a[1] - p[1]) * Y, dx = (b[0] - a[0]) * X, dy = (b[1] - a[1]) * Y;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    return { d: Math.hypot(ax + t * dx, ay + t * dy), at: path.cum[i - 1] + t * (path.cum[i] - path.cum[i - 1]), heading: heading(a, b) };
  }
  const heading = (a, b) => (Math.atan2((b[0] - a[0]) * X, (b[1] - a[1]) * Y) * 180 / Math.PI + 360) % 360;
  const turn = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
  // Onde o ônibus está no trajeto; null se estiver fora dele ou andando ao contrário (angle null = rumo desconhecido).
  function locate(path, pos, angle) {
    let best = null;
    for (let i = 1; i < path.coords.length; i++) {
      const s = onSegment(pos, path, i);
      if (s.d < ON_ROUTE_M && (angle === null || turn(s.heading, angle) < 80) && (!best || s.d < best.d)) best = s;
    }
    return best;
  }
  // Todas as vezes em que o trajeto passa pelo ponto, em metros desde o início.
  function passes(path, pos) {
    const out = []; let run = null;
    for (let i = 1; i < path.coords.length; i++) {
      const s = onSegment(pos, path, i);
      if (s.d < STOP_M) { if (!run || s.d < run.d) run = s; } else if (run) { out.push(run.at); run = null; }
    }
    if (run) out.push(run.at);
    return out;
  }
  return { path, heading, locate, passes };
})();
if (typeof module !== 'undefined') module.exports = Geo;
