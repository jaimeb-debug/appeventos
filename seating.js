// Algoritmo de sorteo de asientos.
// Mesa rectangular: los asientos se reparten en dos lados enfrentados.
//   Lado A: columnas 0..a-1   Lado B: columnas 0..b-1  (a = ceil(n/2), b = floor(n/2))
//   Prohibido para parejas: estar contiguos (mismo lado, columna ±1),
//   estar enfrente (otro lado, misma columna) o enfrente en diagonal (otro lado, columna ±1).
// Mesa redonda: asientos en círculo.
//   Prohibido: contiguos (vecinos en el círculo) o enfrente (asiento opuesto y sus vecinos si n >= 8).

function seatGeometry(n, shape) {
  const seats = [];
  if (shape === 'round') {
    for (let i = 0; i < n; i++) seats.push({ idx: i, ring: i });
  } else {
    const a = Math.ceil(n / 2);
    for (let i = 0; i < n; i++) {
      seats.push(i < a ? { idx: i, side: 'A', col: i } : { idx: i, side: 'B', col: i - a });
    }
  }
  return seats;
}

function conflicts(s1, s2, n, shape) {
  if (shape === 'round') {
    const d = Math.abs(s1.ring - s2.ring);
    const dist = Math.min(d, n - d);
    if (dist === 1) return true; // contiguos
    if (n >= 4 && n % 2 === 0) {
      const half = n / 2;
      if (dist === half) return true; // enfrente
      if (n >= 8 && dist === half - 1) return true; // enfrente cercano
    }
    if (n >= 5 && n % 2 === 1) {
      const half = Math.floor(n / 2);
      if (dist === half) return true; // los dos "casi enfrente"
    }
    return false;
  }
  if (s1.side === s2.side) return Math.abs(s1.col - s2.col) === 1;
  return Math.abs(s1.col - s2.col) <= 1; // enfrente o diagonal
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * people: array de ids de asistente
 * partnerOf: Map id -> Set(ids de pareja)
 * Devuelve array de longitud seats con ids (o null para asiento vacío) o null si imposible.
 */
function seatTable(people, seats, shape, partnerOf, maxAttempts = 400) {
  if (people.length > seats) return null;
  const geo = seatGeometry(seats, shape);
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // Colocamos primero a quienes tienen pareja en la misma mesa (más restringidos)
    const order = shuffle(people).sort((x, y) => {
      const px = partnerOf.get(x)?.size ? 1 : 0;
      const py = partnerOf.get(y)?.size ? 1 : 0;
      return py - px;
    });
    const result = new Array(seats).fill(null);
    const seatOf = new Map();
    let steps = 0;
    const ok = (function place(k) {
      if (++steps > 20000) return false;
      if (k === order.length) return true;
      const p = order[k];
      const partners = partnerOf.get(p) || new Set();
      for (const s of shuffle(geo.map(g => g.idx))) {
        if (result[s] !== null) continue;
        let bad = false;
        for (const q of partners) {
          if (seatOf.has(q) && conflicts(geo[s], geo[seatOf.get(q)], seats, shape)) { bad = true; break; }
        }
        if (bad) continue;
        result[s] = p; seatOf.set(p, s);
        if (place(k + 1)) return true;
        result[s] = null; seatOf.delete(p);
      }
      return false;
    })(0);
    if (ok) return result;
  }
  return null;
}

module.exports = { seatTable, seatGeometry, conflicts, shuffle };
