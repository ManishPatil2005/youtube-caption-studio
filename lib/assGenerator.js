/**
 * Generates ASS (Advanced SubStation Alpha) subtitles with word-by-word
 * active-phrase highlighting (matching the YouTube Shorts purple-pill style)
 * as well as standard SRT files.
 */

function toAssTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const cs = Math.round((s - Math.floor(s)) * 100);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${hrs}:${pad(mins)}:${pad(secs)}.${pad(cs >= 100 ? 99 : cs)}`;
}

function toSrtTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)},${pad(ms >= 1000 ? 999 : ms, 3)}`;
}

function parseTimeToSeconds(str) {
  if (typeof str === 'number') return str;
  const clean = String(str).trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function parseSrt(srtText) {
  const blocks = String(srtText).replace(/\r\n/g, '\n').trim().split(/\n\s*\n/);
  const segments = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;
    const [startStr, endStr] = lines[timeLineIdx].split('-->').map((s) => s.trim());
    const text = lines.slice(timeLineIdx + 1).join(' ').trim();
    if (!text) continue;
    segments.push({
      start: parseTimeToSeconds(startStr),
      end: parseTimeToSeconds(endStr),
      text,
    });
  }
  return segments;
}

function wrapLines(text, maxCharsPerLine = 28) {
  const words = text.trim().split(/\s+/);
  const lines = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if ((current + ' ' + w).length <= maxCharsPerLine) {
      current += ' ' + w;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Convert segments into ASS file content.
 * @param {Array<{start:number, end:number, text:string}>} segments
 * @param {Object} options
 */
function generateAss(segments, options = {}) {
  const {
    width = 1080,
    height = 1920,
    highlightColorBgr = 'E8337B', // Vibrant purple-violet in ASS BGR
    captionStyle = 'highlight',   // 'highlight' | 'pill'
    fontSize = width >= height ? 54 : 62,
    marginV = width >= height ? 90 : 220,
  } = options;

  const isBoxStyle = captionStyle === 'pill';
  const borderStyle = isBoxStyle ? 3 : 1;
  const outline = isBoxStyle ? 3 : 4;
  const shadow = isBoxStyle ? 0 : 2;
  const backColour = isBoxStyle ? '&H99000000' : '&H66000000';
  const maxChars = width >= height ? 44 : 26;

  const header = `[Script Info]
Title: YouTube Caption Studio Export
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,${fontSize},&H00FFFFFF,&H000000FF,&H00000000,${backColour},-1,0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},2,70,70,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events = [];
  const hlTag = `{\\3c&H${highlightColorBgr}&\\bord14\\blur2\\shad0}`;

  for (const seg of segments) {
    const start = parseTimeToSeconds(seg.start);
    const end = parseTimeToSeconds(seg.end);
    const text = String(seg.text || '').trim();
    if (!text || end <= start) continue;

    const lines = wrapLines(text, maxChars);
    const displayText = lines.join('\\N');

    if (captionStyle === 'pill') {
      events.push(`Dialogue: 0,${toAssTime(start)},${toAssTime(end)},Default,,0,0,0,,${displayText}`);
      continue;
    }

    // Word-chunked highlight: split words into 2-3 chunks across the segment duration
    const words = text.split(/\s+/);
    const chunkCount = words.length <= 2 ? words.length : Math.min(3, Math.ceil(words.length / 2));
    const chunkSize = Math.ceil(words.length / chunkCount);
    const dur = end - start;

    for (let c = 0; c < chunkCount; c++) {
      const cStart = start + (dur * c) / chunkCount;
      const cEnd = start + (dur * (c + 1)) / chunkCount;
      const hlFrom = c * chunkSize;
      const hlTo = Math.min(words.length, (c + 1) * chunkSize);

      // Rebuild wrapped lines while wrapping the active word range in hlTag ... {\r}
      let wordIdx = 0;
      const renderedLines = lines.map((line) => {
        const lineWords = line.split(/\s+/);
        const outWords = [];
        let inHl = false;
        for (const lw of lineWords) {
          const isActive = wordIdx >= hlFrom && wordIdx < hlTo;
          if (isActive && !inHl) {
            outWords.push(`${hlTag}${lw}`);
            inHl = true;
          } else if (!isActive && inHl) {
            outWords[outWords.length - 1] += `{\\r}`;
            outWords.push(lw);
            inHl = false;
          } else {
            outWords.push(lw);
          }
          wordIdx++;
        }
        if (inHl) {
          outWords[outWords.length - 1] += `{\\r}`;
        }
        return outWords.join(' ');
      });

      events.push(
        `Dialogue: 0,${toAssTime(cStart)},${toAssTime(cEnd)},Default,,0,0,0,,${renderedLines.join('\\N')}`
      );
    }
  }

  return header + events.join('\n') + '\n';
}

function generateSrt(segments) {
  return segments
    .map((seg, idx) => {
      const start = parseTimeToSeconds(seg.start);
      const end = parseTimeToSeconds(seg.end);
      return `${idx + 1}\n${toSrtTime(start)} --> ${toSrtTime(end)}\n${String(seg.text || '').trim()}\n`;
    })
    .join('\n');
}

module.exports = {
  generateAss,
  generateSrt,
  parseSrt,
  parseTimeToSeconds,
};
