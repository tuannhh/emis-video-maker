'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { TRASH_DAYS, trashPurgeAt } from '@edu/shared';
import { TrashIcon, useCanManage } from '@/components/Trash';
import { api, formatTime, type LessonView } from '@/lib/api';

/** Còn bao lâu trước khi bài bị xoá vĩnh viễn */
function remaining(deletedAt: string) {
  const ms = trashPurgeAt(deletedAt).getTime() - Date.now();
  if (ms <= 0) return 'sắp xoá vĩnh viễn';
  const hours = Math.ceil(ms / 3600_000);
  return hours > 24 ? `còn ${Math.ceil(hours / 24)} ngày` : `còn ${hours} giờ`;
}

export default function TrashPage() {
  const canManage = useCanManage();
  const [lessons, setLessons] = useState<LessonView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .listTrash()
      .then((t) => {
        setLessons(t);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  async function act(l: LessonView, kind: 'restore' | 'purge') {
    if (
      kind === 'purge' &&
      !confirm(`Xoá vĩnh viễn "${l.title}"?\n\nVideo, kịch bản và hình ảnh của bài sẽ mất, không khôi phục được. Chi phí của bài vẫn ghi trong báo cáo.`)
    )
      return;
    setWorking(l.id);
    try {
      if (kind === 'restore') await api.restoreLesson(l.id);
      else await api.purgeLesson(l.id);
      load();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setWorking(null);
    }
  }

  return (
    <main className="page">
      <div className="page-head">
        <div>
          <Link href="/" className="small">
            ← Tất cả bài học
          </Link>
          <h1 style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
            <TrashIcon size={22} /> Thùng rác
          </h1>
          <p className="muted small" style={{ margin: '4px 0 0' }}>
            Bài đã xoá nằm ở đây {TRASH_DAYS} ngày rồi tự xoá vĩnh viễn. Trong thời gian đó có thể khôi phục. Chi phí của mọi bài, kể cả bài
            đã xoá, vẫn ghi trong báo cáo.
          </p>
        </div>
      </div>
      {error ? <div className="alert alert-error">{error}</div> : null}
      {lessons === null ? (
        <div className="empty">Đang tải...</div>
      ) : lessons.length === 0 ? (
        <div className="card empty">Thùng rác trống.</div>
      ) : (
        <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Bài học</th>
                <th>Người tạo</th>
                <th>Xoá lúc</th>
                <th>Tự xoá vĩnh viễn</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lessons.map((l) => (
                <tr key={l.id}>
                  <td>
                    <Link href={l.path}>
                      <strong>{l.title}</strong>
                    </Link>
                    <div className="muted small">
                      {l.idea.subject} · {l.idea.grade}
                    </div>
                  </td>
                  <td className="small">{l.creatorName ?? '—'}</td>
                  <td className="small">
                    {formatTime(l.deletedAt!)}
                    {l.deletedByName ? <div className="muted">bởi {l.deletedByName}</div> : null}
                  </td>
                  <td className="small">
                    {formatTime(trashPurgeAt(l.deletedAt!).toISOString())}
                    <div className="muted">{remaining(l.deletedAt!)}</div>
                  </td>
                  <td>
                    {canManage(l) ? (
                      <div className="actions" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                        <button className="btn btn-sm" disabled={working === l.id} onClick={() => act(l, 'restore')}>
                          Khôi phục
                        </button>
                        <button className="btn btn-sm btn-danger" disabled={working === l.id} onClick={() => act(l, 'purge')}>
                          Xoá vĩnh viễn
                        </button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
