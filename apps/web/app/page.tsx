'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { Highlight } from '@/components/LessonSearch';
import { StatusBadge } from '@/components/StatusBadge';
import { CardTrashButton, TrashIcon } from '@/components/Trash';
import { api, formatTime, formatTokens, STATUS_META, type LessonView } from '@/lib/api';
import { searchLessons } from '@/lib/search';

export default function HomePage() {
  // useSearchParams (?q=) cần Suspense để phần còn lại của trang vẫn được dựng sẵn
  return (
    <Suspense fallback={<main className="page"><div className="empty">Đang tải...</div></main>}>
      <Lessons />
    </Suspense>
  );
}

function Lessons() {
  const router = useRouter();
  const query = (useSearchParams().get('q') ?? '').trim();
  const [lessons, setLessons] = useState<LessonView[] | null>(null);
  const [trashCount, setTrashCount] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.listLessons().then(setLessons).catch((e: Error) => setError(e.message));
    api.listTrash().then((t) => setTrashCount(t.length)).catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const shown = useMemo(
    () => (lessons && query ? searchLessons(lessons, query).map((h) => h.lesson) : lessons),
    [lessons, query],
  );

  return (
    <main className="page">
      <div>
        <section>
          <div className="page-head">
            <div>
              <h1>Bài học</h1>
              <p className="muted small" style={{ margin: '4px 0 0' }}>
                Bạn đưa ý tưởng, duyệt kịch bản và thành phẩm. Mọi bước còn lại do AI làm.
              </p>
            </div>
            <div className="actions">
              <Link href="/trash" className="btn" title="Bài đã xoá, khôi phục được trong 5 ngày">
                <TrashIcon size={15} /> Thùng rác{trashCount ? ` (${trashCount})` : ''}
              </Link>
              <Link href="/new" className="btn btn-primary">
                ＋ Tạo bài học
              </Link>
            </div>
          </div>
          {error ? <div className="alert alert-error">{error}</div> : null}
          {query && shown ? (
            <div className="search-summary">
              <span>
                {shown.length ? `${shown.length} phim khớp` : 'Không có phim nào khớp'} “<strong>{query}</strong>”
              </span>
              <button type="button" className="btn btn-sm" onClick={() => router.replace('/')}>
                Xoá tìm kiếm
              </button>
            </div>
          ) : null}
          {lessons === null || shown === null ? (
            <div className="empty">Đang tải...</div>
          ) : lessons.length === 0 ? (
            <div className="card empty">
              Chưa có bài học nào. <Link href="/new">Tạo bài học đầu tiên</Link>.
            </div>
          ) : shown.length === 0 ? (
            <div className="card empty">Thử từ khoá khác, ngắn hơn hoặc bỏ bớt từ.</div>
          ) : (
            <div className="lesson-list">
              {shown.map((l) => (
                <Link key={l.id} href={l.path} className="lesson-card">
                  <div className="thumb">
                    {l.urls?.thumbnail ? <img src={l.urls.thumbnail} alt="" /> : <span>{STATUS_META[l.status].label}</span>}
                    <CardTrashButton lesson={l} onDone={load} />
                  </div>
                  <div className="lesson-card-body">
                    <h3>{query ? <Highlight text={l.title} query={query} /> : l.title}</h3>
                    <div className="actions" style={{ justifyContent: 'space-between' }}>
                      <StatusBadge status={l.status} />
                      <span className="muted small">
                        {l.idea.subject} · {l.idea.grade}
                      </span>
                    </div>
                    <div className="muted small" style={{ marginTop: 6 }}>
                      {l.creatorName ? `${l.creatorName} · ` : ''}Cập nhật {formatTime(l.updatedAt)}
                      {l.tokens ? ` · ${formatTokens(l.tokens)} token` : ''}
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
