import type { LessonView } from './api';

/**
 * Tìm bài học theo từ khoá: không phân biệt hoa thường, có dấu hay không dấu, thứ tự từ; gõ thiếu (tiền tố, một phần từ)
 * hoặc sai một hai chữ cái vẫn ra. Kết quả xếp theo mức khớp: khớp tiêu đề > chủ đề > nội dung kịch bản.
 */

/** Bỏ dấu, chữ thường; giữ nguyên độ dài để đánh dấu đúng vị trí trên chuỗi gốc */
export function fold(text: string): string {
  let out = '';
  for (const ch of text.normalize('NFC')) {
    const lower = ch.toLowerCase();
    const base = lower === 'đ' ? 'd' : lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    // Ký tự đặc biệt có thể đổi độ dài khi đổi chữ thường: giữ nguyên để không lệch vị trí
    out += base.length === ch.length ? base : ch.length === 1 ? (base[0] ?? ' ') : ch;
  }
  return out;
}

const WORD = /[a-z0-9]+/g;

/** Từ hay gặp, bỏ qua khi tìm nếu câu có từ khác */
const STOP_WORDS = new Set(['bai', 'hoc', 've', 'cua', 'va', 'cho', 'cac', 'nhung', 'mot', 'la', 'voi', 'trong', 'qua', 'phim', 'video']);

export function queryTokens(query: string): string[] {
  const words = fold(query).match(WORD) ?? [];
  const unique = [...new Set(words)];
  const meaningful = unique.filter((w) => !STOP_WORDS.has(w));
  return meaningful.length ? meaningful : unique;
}

interface Field {
  text: string;
  folded: string;
  words: string[];
  weight: number;
}

function field(text: string | undefined | null, weight: number): Field | null {
  if (!text) return null;
  text = text.normalize('NFC');
  const folded = fold(text);
  return { text, folded, words: folded.match(WORD) ?? [], weight };
}

/** Khoảng cách sửa (Damerau–Levenshtein rút gọn), dừng sớm khi vượt max */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** Điểm khớp của một từ khoá với một trường (0 = không khớp) */
function tokenScore(token: string, f: Field): number {
  let best = 0;
  for (const w of f.words) {
    if (w === token) return 1;
    if (w.startsWith(token)) best = Math.max(best, 0.8);
    else if (token.length >= 3 && w.includes(token)) best = Math.max(best, 0.55);
    else if (token.length >= 3 && best < 0.45) {
      // Gõ sai: so với từ (hoặc phần đầu từ dài hơn) cùng độ dài; từ khoá ngắn chỉ được sai một chữ và điểm thấp hơn
      const max = token.length >= 7 ? 2 : 1;
      const target = w.length > token.length + max ? w.slice(0, token.length) : w;
      if (editDistance(token, target, max) <= max) best = Math.max(best, token.length >= 4 ? 0.45 : 0.3);
    }
  }
  // Từ khoá dính liền nhiều từ (ví dụ "chuvi") hoặc số ngắn nằm trong chuỗi
  if (!best && token.length >= 4 && f.folded.replace(/[^a-z0-9]/g, '').includes(token)) best = 0.4;
  return best;
}

export interface SearchHit {
  lesson: LessonView;
  score: number;
  /** Số từ khoá khớp / tổng số từ khoá */
  matched: number;
  total: number;
  /** Đoạn trích nơi khớp (khi không khớp ở tiêu đề) */
  snippet: string | null;
}

function lessonFields(l: LessonView): { title: Field; rest: Field[] } {
  const s = l.script;
  const rest = [
    field(s?.title, 0.95),
    field(l.idea.topic, 0.85),
    field(l.code, 0.9),
    field(`${l.idea.subject} ${l.idea.grade}`, 0.6),
    field(l.creatorName, 0.5),
    field(s?.summary, 0.6),
    field(s?.objectives?.join(' · '), 0.55),
    field(s?.recap?.join(' · '), 0.5),
    field(s?.sections?.map((x) => x.heading).join(' · '), 0.5),
    field(l.idea.notes, 0.4),
    field(s?.sections?.flatMap((x) => x.lines.map((line) => line.text)).join(' '), 0.35),
  ].filter((f): f is Field => f !== null);
  return { title: field(l.title, 1)!, rest };
}

/** Trích một đoạn ngắn quanh vị trí khớp đầu tiên */
function snippetOf(f: Field, tokens: string[]): string {
  let at = -1;
  for (const t of tokens) {
    const i = f.folded.indexOf(t);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) at = 0;
  const start = Math.max(0, at - 40);
  const end = Math.min(f.text.length, at + 90);
  return `${start > 0 ? '…' : ''}${f.text.slice(start, end).replace(/\s+/g, ' ').trim()}${end < f.text.length ? '…' : ''}`;
}

export function searchLessons(lessons: LessonView[], query: string): SearchHit[] {
  const tokens = queryTokens(query);
  if (!tokens.length) return [];
  const phrase = fold(query).trim().replace(/\s+/g, ' ');
  const hits: SearchHit[] = [];
  for (const lesson of lessons) {
    const { title, rest } = lessonFields(lesson);
    const all = [title, ...rest];
    let relevance = 0;
    let matched = 0;
    let bestOther: { f: Field; s: number } | null = null;
    for (const t of tokens) {
      let best = 0;
      for (const f of all) {
        const s = tokenScore(t, f) * f.weight;
        if (s > best) best = s;
        if (f !== title && s > 0 && (!bestOther || s > bestOther.s)) bestOther = { f, s };
      }
      if (best > 0) matched++;
      relevance += best;
    }
    if (!matched) continue;
    relevance /= tokens.length;
    // Cả cụm khớp liền mạch: cộng thêm (ưu tiên đúng dấu)
    if (phrase.length >= 3 && tokens.length > 1) {
      const strongest = all.reduce((m, f) => (f.folded.includes(phrase) ? Math.max(m, f.weight) : m), 0);
      relevance += strongest * 1.2;
      if (lesson.title.toLowerCase().includes(query.trim().toLowerCase())) relevance += 0.3;
    }
    const titleScores = tokens.map((t) => tokenScore(t, title));
    const titleHit = titleScores.some((v) => v > 0);
    // Mọi từ khoá đều có trong tiêu đề: ưu tiên hơn bài chỉ khớp ở nội dung
    if (tokens.length > 1 && titleScores.every((v) => v > 0)) relevance += 0.5;
    hits.push({
      lesson,
      score: relevance + matched,
      matched,
      total: tokens.length,
      snippet: !titleHit && bestOther ? snippetOf(bestOther.f, tokens) : null,
    });
  }
  // Có bài khớp đủ mọi từ khoá thì chỉ giữ các bài đó; nếu không, giữ bài khớp nhiều từ nhất
  const most = Math.max(0, ...hits.map((h) => h.matched));
  const need = tokens.length > 1 && most === tokens.length ? most : Math.max(1, Math.ceil(most * 0.5));
  const kept = hits.filter((h) => h.matched >= need);
  // Bỏ bài chỉ khớp lác đác (ví dụ từ khoá nằm rải rác trong lời thoại) khi đã có bài khớp rõ hơn nhiều
  const top = Math.max(0, ...kept.map((h) => h.score - h.matched));
  return kept
    .filter((h) => h.score - h.matched >= top * 0.4)
    .sort((a, b) => b.score - a.score || b.lesson.updatedAt.localeCompare(a.lesson.updatedAt));
}

/** Các đoạn [start, end) trong text khớp từ khoá (để tô đậm) */
export function highlightRanges(text: string, query: string): [number, number][] {
  const folded = fold(text.normalize('NFC'));
  const ranges: [number, number][] = [];
  for (const t of queryTokens(query)) {
    const re = new RegExp(`[a-z0-9]*${t.replace(/[^a-z0-9]/g, '')}[a-z0-9]*`, 'g');
    for (const m of folded.matchAll(re)) {
      // Chỉ tô phần đúng từ khoá (đầu từ hoặc giữa từ)
      const start = m.index + m[0].indexOf(t);
      ranges.push([start, start + t.length]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}
