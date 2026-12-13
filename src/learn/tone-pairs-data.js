// Neutral tone 5 in the HSK files is represented as 0 in pair labels.
function silabas(value) {
  if (typeof value !== 'string') return [];
  const text = value.trim();
  if (!text || !/^[a-züv0-5\s'-]+$/iu.test(text)) return [];
  const parts = text.match(/[a-züv]+[0-5]/giu) || [];
  if (parts.length !== 2 || parts.some(part => /^r[0-5]$/i.test(part))) return [];
  const remainder = text.replace(/[a-züv]+[0-5]/giu, '');
  if (!/^[\s'-]*$/.test(remainder) || !/^[a-züv]+[0-5](?:[\s'-]*[a-züv]+[0-5])$/iu.test(text)) return [];
  return parts;
}

export function extraerTonos(pinyinNumeric) {
  return silabas(pinyinNumeric).map(part => Number(part.at(-1)) % 5);
}

export function agruparPorPares(items) {
  const groups = {};
  for (const first of [1, 2, 3, 4]) {
    for (const second of [1, 2, 3, 4, 0]) groups[`${first}-${second}`] = [];
  }
  for (const item of items) {
    const parts = silabas(item?.pinyinNumeric);
    if (!parts.length) continue;
    const tones = parts.map(part => Number(part.at(-1)) % 5);
    const [first, second] = tones;
    const key = `${first}-${second}`;
    if (!groups[key]) continue;
    let sandhi;
    if (first === 3 && second === 3) sandhi = { tipo: '3-3', sonido: `${parts[0].slice(0, -1)}2 ${parts[1]}` };
    if (item.hanzi?.startsWith('不') && /^bu[24]$/i.test(parts[0]) && second === 4) {
      sandhi = { tipo: 'bu', sonido: `${parts[0].slice(0, -1)}2 ${parts[1]}` };
    }
    if (item.hanzi?.startsWith('一') && /^yi[124]$/i.test(parts[0]) && second >= 1 && second <= 4) {
      const sound = second === 4 ? 2 : 4;
      sandhi = { tipo: 'yi', sonido: `${parts[0].slice(0, -1)}${sound} ${parts[1]}` };
    }
    groups[key].push(sandhi ? { ...item, sandhi } : { ...item });
  }
  return groups;
}
