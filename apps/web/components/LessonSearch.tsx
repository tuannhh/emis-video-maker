'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, STATUS_META, type LessonView } from '@/lib/api';
import { highlightRanges, searchLessons, type SearchHit } from '@/lib/search';

const MAX_RESULTS = 8;
/** Danh sách bài dùng để tìm được tải lại sau khoảng này */
const STALE_MS = 30_000;
/** Sự kiện mở hộp tìm kiếm (nút nổi, phím tắt) */
const OPEN_EVENT = 'lesson-search:open';

// Một bộ nhớ đệm chung cho thanh trên cùng và hộp tìm kiếm nổi
let cache: { at: number; lessons: LessonView[] } | null = null;
let pending: Promise<LessonView[]> | null = null;

function loadLessons(force = false): Promise<LessonView[]> {
  if (!force && cache && Date.now() - cache.at < STALE_MS) return Promise.resolve(cache.lessons);
  pending ??= api
    .listLessons()
    .then((lessons) => {
      cache = { at: Date.now(), lessons };
      return lessons;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Danh sách bài để tìm: tải khi người dùng bắt đầu tìm, làm mới khi cũ */
export function useLessonIndex(active: boolean) {
  const [lessons, setLessons] = useState<LessonView[] | null>(cache?.lessons ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    loadLessons()
      .then((l) => alive && (setLessons(l), setError(null)))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [active]);
  return { lessons, error };
}

/** Tô đậm phần khớp từ khoá */
export function Highlight({ text, query }: { text: string; query: string }) {
  const value = text.normalize('NFC');
  const ranges = highlightRanges(value, query);
  if (!ranges.length) return <>{value}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([a, b], i) => {
    if (a > at) parts.push(value.slice(at, a));
    parts.push(<mark key={i}>{value.slice(a, b)}</mark>);
    at = b;
  });
  if (at < value.length) parts.push(value.slice(at));
  return <>{parts}</>;
}

function SearchIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2.2" />
      <path d="m20 20-3.6-3.6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

/** Ô nhập + danh sách kết quả (dùng ở thanh trên cùng và hộp tìm kiếm nổi) */
function SearchPanel({
  variant,
  onClose,
  autoFocus,
}: {
  variant: 'bar' | 'palette';
  onClose?: () => void;
  autoFocus?: boolean;
}) {
  const router = useRouter();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const open = variant === 'palette' || (focused && query.trim().length > 0);
  const { lessons, error } = useLessonIndex(variant === 'palette' || focused);

  const hits: SearchHit[] = useMemo(() => (lessons && query.trim() ? searchLessons(lessons, query) : []), [lessons, query]);
  const shown = hits.slice(0, MAX_RESULTS);
  const more = hits.length > shown.length;
  const options = shown.length + (more ? 1 : 0);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  // "/" hoặc Ctrl/⌘ K: nhảy vào thanh tìm kiếm trên cùng
  useEffect(() => {
    if (variant !== 'bar') return;
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable="true"]');
      const visible = inputRef.current && inputRef.current.offsetParent !== null;
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        if (visible) inputRef.current!.focus();
        else window.dispatchEvent(new Event(OPEN_EVENT));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [variant]);

  const finish = useCallback(
    (href: string) => {
      router.push(href);
      setQuery('');
      inputRef.current?.blur();
      onClose?.();
    },
    [router, onClose],
  );
  const seeAll = () => finish(`/?q=${encodeURIComponent(query.trim())}`);

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' && options) {
      e.preventDefault();
      setActive((i) => (i + 1) % options);
    } else if (e.key === 'ArrowUp' && options) {
      e.preventDefault();
      setActive((i) => (i - 1 + options) % options);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!query.trim()) return;
      if (active < shown.length) finish(shown[active].lesson.path);
      else seeAll();
    } else if (e.key === 'Escape') {
      if (query && variant === 'bar') setQuery('');
      else {
        inputRef.current?.blur();
        onClose?.();
      }
    }
  }

  return (
    <div className={`search search-${variant}`}>
      <div className="search-input">
        <SearchIcon />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={onKeyDown}
          placeholder={variant === 'bar' ? 'Tìm phim theo từ khoá...' : 'Gõ vài từ khoá: tên bài, chủ đề, môn, lớp, mã bài...'}
          aria-label="Tìm phim"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && options ? `${listId}-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
        />
        {variant === 'bar' && !query ? <kbd className="search-kbd">Ctrl K</kbd> : null}
        {variant === 'palette' ? (
          <button type="button" className="search-esc" onClick={onClose} aria-label="Đóng">
            Esc
          </button>
        ) : null}
      </div>
      {open ? (
        // mousedown giữ focus ở ô nhập để click vào kết quả không làm đóng danh sách trước
        <div className="search-results" id={listId} role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {!query.trim() ? (
            <div className="search-empty">Gõ một phần tên bài, chủ đề, môn, lớp hay mã bài. Không cần dấu, không cần gõ đủ.</div>
          ) : error ? (
            <div className="search-empty">Không tải được danh sách bài: {error}</div>
          ) : lessons === null ? (
            <div className="search-empty">Đang tải danh sách bài...</div>
          ) : shown.length === 0 ? (
            <div className="search-empty">Không tìm thấy phim nào khớp “{query.trim()}”.</div>
          ) : (
            <>
              {shown.map((h, i) => (
                <div
                  key={h.lesson.id}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={`search-hit ${i === active ? 'active' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => finish(h.lesson.path)}
                >
                  <div className="search-thumb">
                    {h.lesson.urls?.thumbnail ? <img src={h.lesson.urls.thumbnail} alt="" /> : <SearchIcon size={16} />}
                  </div>
                  <div className="search-hit-body">
                    <div className="search-hit-title">
                      <Highlight text={h.lesson.title} query={query} />
                    </div>
                    <div className="search-hit-meta">
                      {h.lesson.idea.subject} · {h.lesson.idea.grade} · {STATUS_META[h.lesson.status].label}
                      {h.matched < h.total ? ` · khớp ${h.matched}/${h.total} từ` : ''}
                    </div>
                    {h.snippet ? (
                      <div className="search-hit-snippet">
                        <Highlight text={h.snippet} query={query} />
                      </div>
                    ) : null}
                  </div>
                </div>
              ))}
              {more ? (
                <div
                  id={`${listId}-${shown.length}`}
                  role="option"
                  aria-selected={active === shown.length}
                  className={`search-all ${active === shown.length ? 'active' : ''}`}
                  onMouseEnter={() => setActive(shown.length)}
                  onClick={seeAll}
                >
                  Xem tất cả {hits.length} kết quả →
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Thanh tìm kiếm trên cùng */
export function TopSearch() {
  return <SearchPanel variant="bar" />;
}

/**
 * Nút tìm kiếm nổi ở góc dưới bên phải: luôn đi theo màn hình khi cuộn, nhẹ nhàng trôi theo hướng con trỏ chuột,
 * hút về phía chuột khi lại gần. Bấm (hoặc Ctrl K khi thanh trên cùng bị ẩn) để mở hộp tìm kiếm.
 */
export function SearchFab() {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  // Trôi theo chuột (lò xo), tắt khi người dùng chọn giảm chuyển động
  useEffect(() => {
    const el = btn.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let mouse: { x: number; y: number } | null = null;
    const cur = { x: 0, y: 0 };
    let frame = 0;
    const home = () => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2 - cur.x, y: r.top + r.height / 2 - cur.y };
    };
    const tick = () => {
      let tx = 0;
      let ty = 0;
      if (mouse) {
        const h = home();
        const dx = mouse.x - h.x;
        const dy = mouse.y - h.y;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist < 150) {
          // Lại gần: hút về phía chuột
          tx = dx * 0.32;
          ty = dy * 0.32;
        } else {
          // Ở xa: trôi nhẹ theo hướng chuột, tối đa 22px
          const k = Math.min(22, dist * 0.03) / dist;
          tx = dx * k;
          ty = dy * k;
        }
      }
      cur.x += (tx - cur.x) * 0.12;
      cur.y += (ty - cur.y) * 0.12;
      el.style.setProperty('--fab-x', `${cur.x.toFixed(2)}px`);
      el.style.setProperty('--fab-y', `${cur.y.toFixed(2)}px`);
      frame = Math.abs(tx - cur.x) + Math.abs(ty - cur.y) > 0.05 ? requestAnimationFrame(tick) : 0;
    };
    const kick = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      mouse = { x: e.clientX, y: e.clientY };
      kick();
    };
    const onLeave = () => {
      mouse = null;
      kick();
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('mouseleave', onLeave);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('mouseleave', onLeave);
    };
    // Nút chỉ có sau khi gắn portal (mounted)
  }, [mounted]);

  // Khoá cuộn trang khi hộp tìm kiếm mở
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!mounted) return null;
  return createPortal(
    <>
      <button
        ref={btn}
        type="button"
        className={`search-fab ${open ? 'hidden' : ''}`}
        onClick={() => setOpen(true)}
        aria-label="Tìm phim"
        title="Tìm phim (Ctrl K)"
      >
        <SearchIcon size={24} />
      </button>
      {open ? (
        <div className="search-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="search-dialog" role="dialog" aria-modal="true" aria-label="Tìm phim">
            <SearchPanel variant="palette" autoFocus onClose={() => setOpen(false)} />
          </div>
        </div>
      ) : null}
    </>,
    document.body,
  );
}
