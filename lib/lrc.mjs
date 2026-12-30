// Standard LRC, Enhanced word-level LRC (<mm:ss.xx>), and SRT lyric parser/formatter.
// Pure ES module compatible with both Node.js and Browser.

function parseTimestamp(minStr, secStr) {
  const m = parseInt(minStr, 10) || 0;
  const s = parseFloat(secStr) || 0;
  return Number((m * 60 + s).toFixed(3));
}

function parseSrtTimestamp(ts) {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(ts.trim());
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  const s = parseInt(m[3], 10);
  const ms = parseInt(m[4].padEnd(3, '0'), 10);
  return Number((h * 3600 + min * 60 + s + ms / 1000).toFixed(3));
}

export function formatLrcTimestamp(sec) {
  const clamped = Math.max(0, Number(sec) || 0);
  const m = Math.floor(clamped / 60);
  const rem = clamped - m * 60;
  return `${String(m).padStart(2, '0')}:${rem < 10 ? '0' : ''}${rem.toFixed(2)}`;
}

const CJK_CHAR_RE = /[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;

export function joinLyricTokens(tokens) {
  if (!Array.isArray(tokens) || tokens.length === 0) return '';
  let out = '';
  for (const raw of tokens) {
    const tok = String(raw ?? '').trim();
    if (!tok) continue;
    if (!out) {
      out = tok;
      continue;
    }
    const prevChar = out[out.length - 1];
    const nextChar = tok[0];
    const noSpace = CJK_CHAR_RE.test(prevChar) || CJK_CHAR_RE.test(nextChar);
    out += noSpace ? tok : ` ${tok}`;
  }
  return out;
}

export function parseLrc(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { meta: {}, lines: [] };
  }

  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  const meta = {};
  const lines = [];

  // Detect SRT format (contains --> arrows)
  if (normalized.includes('-->')) {
    const blocks = normalized.split(/\n{2,}/);
    for (const blk of blocks) {
      const rows = blk.split('\n').map((r) => r.trim()).filter(Boolean);
      const arrowIdx = rows.findIndex((r) => r.includes('-->'));
      if (arrowIdx < 0) continue;
      const [startRaw, endRaw] = rows[arrowIdx].split('-->');
      const start = parseSrtTimestamp(startRaw);
      const end = parseSrtTimestamp(endRaw);
      const text = rows.slice(arrowIdx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
      if (start !== null && text) {
        lines.push({ time: start, end: end ?? start + 4.5, text, words: [] });
      }
    }
    lines.sort((a, b) => a.time - b.time);
    return { meta, lines };
  }

  // Standard & Enhanced LRC
  const metaRe = /^\[([a-zA-Z]+):(.*)\]$/;
  const lineTagRe = /\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]/g;
  const wordTagRe = /<(\d{1,2}):(\d{2}(?:\.\d{1,3})?)>([^<]*)/g;

  for (const rawLine of normalized.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const times = [];
    let match;
    lineTagRe.lastIndex = 0;
    while ((match = lineTagRe.exec(trimmed)) !== null) {
      times.push(parseTimestamp(match[1], match[2]));
    }

    if (times.length === 0) {
      const mm = metaRe.exec(trimmed);
      if (mm) meta[mm[1].toLowerCase()] = mm[2].trim();
      continue;
    }

    const body = trimmed.replace(lineTagRe, '').trim();
    const words = [];
    wordTagRe.lastIndex = 0;
    let wm;
    while ((wm = wordTagRe.exec(body)) !== null) {
      const wt = wm[3].trim();
      if (wt) {
        words.push({ time: parseTimestamp(wm[1], wm[2]), word: wt });
      }
    }

    const cleanText = words.length > 0
      ? joinLyricTokens(words.map((w) => w.word))
      : body.replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, '').trim();

    if (!cleanText) continue;

    for (const t of times) {
      lines.push({
        time: t,
        end: t + 5.0,
        text: cleanText,
        words: words.length > 0 ? words : []
      });
    }
  }

  lines.sort((a, b) => a.time - b.time);
  for (let i = 0; i < lines.length; i++) {
    if (i < lines.length - 1) {
      lines[i].end = Math.max(lines[i].time + 0.4, lines[i + 1].time - 0.05);
    } else if (lines[i].words.length > 0) {
      const lastW = lines[i].words[lines[i].words.length - 1];
      lines[i].end = Math.max(lines[i].time + 2.5, lastW.time + 1.5);
    }
  }

  return { meta, lines };
}

export function formatLrc(lines, meta = {}) {
  const out = [];
  for (const [k, v] of Object.entries(meta || {})) {
    if (v) out.push(`[${k}:${v}]`);
  }
  if (out.length > 0) out.push('');
  for (const line of lines || []) {
    if (!line || !line.text) continue;
    const prefix = `[${formatLrcTimestamp(line.time)}]`;
    if (Array.isArray(line.words) && line.words.length > 0) {
      let body = '';
      let prevWord = '';
      for (const w of line.words) {
        const word = String(w?.word ?? '').trim();
        if (!word) continue;
        const tag = `<${formatLrcTimestamp(w.time)}>${word}`;
        if (!body) {
          body = tag;
        } else {
          const noSpace = CJK_CHAR_RE.test(prevWord[prevWord.length - 1]) || CJK_CHAR_RE.test(word[0]);
          body += noSpace ? tag : ` ${tag}`;
        }
        prevWord = word;
      }
      out.push(`${prefix}${body || line.text}`);
    } else {
      out.push(`${prefix}${line.text}`);
    }
  }
  return out.join('\n') + '\n';
}

export function getActiveLyricIndex(lines, currentSec, offsetSec = 0) {
  if (!Array.isArray(lines) || lines.length === 0) return -1;
  const t = currentSec - (Number(offsetSec) || 0);
  if (t < lines[0].time) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}
