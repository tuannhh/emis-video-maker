'use client';

import { TRASH_DAYS } from '@edu/shared';
import { useSession } from '@/components/Session';
import { api, type LessonView } from '@/lib/api';

export function TrashIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 6h18" />
      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  );
}

/** Người tạo bài hoặc admin mới được xoá / khôi phục */
export function useCanManage() {
  const { user, isAdmin } = useSession();
  return (lesson: Pick<LessonView, 'createdBy'>) => isAdmin || (!!user && lesson.createdBy === user.id);
}

/** Hỏi lại rồi chuyển bài vào thùng rác. Trả về true khi đã chuyển. */
export async function moveToTrash(lesson: Pick<LessonView, 'id' | 'title' | 'status'>) {
  const busy = lesson.status === 'producing' || lesson.status === 'generating_script';
  const ok = confirm(
    `Chuyển "${lesson.title}" vào thùng rác?\n\n` +
      (busy ? 'Bài đang được xử lý sẽ dừng lại.\n' : '') +
      `Trong ${TRASH_DAYS} ngày vẫn khôi phục được ở mục Thùng rác, sau đó bài tự xoá vĩnh viễn.`,
  );
  if (!ok) return false;
  try {
    await api.deleteLesson(lesson.id);
    return true;
  } catch (e) {
    alert((e as Error).message);
    return false;
  }
}

/** Nút thùng rác góc trên bên phải thumbnail (nằm trong thẻ link nên chặn điều hướng) */
export function CardTrashButton({ lesson, onDone }: { lesson: LessonView; onDone: () => void }) {
  const canManage = useCanManage();
  if (!canManage(lesson)) return null;
  return (
    <button
      type="button"
      className="card-trash"
      title="Chuyển vào thùng rác"
      aria-label={`Chuyển "${lesson.title}" vào thùng rác`}
      onClick={async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (await moveToTrash(lesson)) onDone();
      }}
    >
      <TrashIcon />
    </button>
  );
}
