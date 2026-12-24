import crypto from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AudioSettingsSchema, type Lesson, type LessonEvent, type LessonIdea } from '@edu/shared';
import { DbService } from './db.service.js';

const CODE_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Mã 6 ký tự ngẫu nhiên cho URL bài học */
function randomCode() {
  const bytes = crypto.randomBytes(6);
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

const COLUMNS: Record<string, string> = {
  title: 'title',
  status: 'status',
  step: 'step',
  progress: 'progress',
  error: 'error',
  script: 'script',
  scriptPrevious: 'script_previous',
  storyboard: 'storyboard',
  output: 'output',
  qa: 'qa',
  feedback: 'feedback',
  audio: 'audio',
};
/** Kèm tên người tạo bài và người chuyển bài vào thùng rác */
const SELECT =
  'select l.*, u.name as creator_name, du.name as deleted_by_name from lessons l ' +
  'left join users u on u.id = l.created_by left join users du on du.id = l.deleted_by';

const JSON_COLUMNS = new Set(['script', 'scriptPrevious', 'storyboard', 'output', 'qa', 'audio']);

function toLesson(r: any): Lesson {
  return {
    id: r.id,
    code: r.code,
    title: r.title,
    idea: r.idea,
    status: r.status,
    step: r.step,
    progress: r.progress,
    error: r.error,
    script: r.script,
    scriptPrevious: r.script_previous ?? null,
    storyboard: r.storyboard,
    output: r.output,
    qa: r.qa,
    feedback: r.feedback,
    // Bài cũ chưa có cài đặt âm thanh: dùng mặc định (hoặc cài đặt lúc tạo)
    audio: AudioSettingsSchema.parse(r.audio ?? r.idea?.audio ?? {}),
    createdBy: r.created_by ?? null,
    creatorName: r.creator_name ?? null,
    deletedAt: r.deleted_at ? r.deleted_at.toISOString() : null,
    deletedByName: r.deleted_by_name ?? null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

@Injectable()
export class LessonsRepo {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  async create(idea: LessonIdea, userId: string | null): Promise<Lesson> {
    const audio = AudioSettingsSchema.parse(idea.audio ?? {});
    for (let attempt = 0; ; attempt++) {
      try {
        const row = await this.db.one(
          `insert into lessons (title, idea, status, step, code, audio, created_by)
           values ($1, $2, 'generating_script', 'script', $3, $4, $5) returning id`,
          [idea.topic.slice(0, 200), JSON.stringify(idea), randomCode(), JSON.stringify(audio), userId],
        );
        return (await this.get(row.id))!;
      } catch (err) {
        // Trùng mã (rất hiếm): sinh mã khác
        if ((err as { code?: string }).code !== '23505' || attempt >= 5) throw err;
      }
    }
  }

  async getByCode(code: string): Promise<Lesson | null> {
    const row = await this.db.one(`${SELECT} where l.code = $1`, [code]);
    return row ? toLesson(row) : null;
  }

  async get(id: string): Promise<Lesson | null> {
    const row = await this.db.one(`${SELECT} where l.id = $1`, [id]);
    return row ? toLesson(row) : null;
  }

  /** Bài đang dùng (không gồm thùng rác) */
  async list(): Promise<Lesson[]> {
    const rows = await this.db.query(`${SELECT} where l.deleted_at is null order by l.created_at desc limit 200`);
    return rows.map(toLesson);
  }

  /** Bài trong thùng rác, mới chuyển vào trước */
  async listTrash(): Promise<Lesson[]> {
    const rows = await this.db.query(`${SELECT} where l.deleted_at is not null order by l.deleted_at desc`);
    return rows.map(toLesson);
  }

  async moveToTrash(id: string, userId: string) {
    await this.db.query('update lessons set deleted_at = now(), deleted_by = $2 where id = $1 and deleted_at is null', [id, userId]);
  }

  async restore(id: string) {
    await this.db.query('update lessons set deleted_at = null, deleted_by = null, updated_at = now() where id = $1', [id]);
  }

  /** Bài đã nằm trong thùng rác quá số ngày cho phép */
  async expiredTrash(days: number): Promise<string[]> {
    const rows = await this.db.query(`select id from lessons where deleted_at < now() - make_interval(days => $1)`, [days]);
    return rows.map((r) => r.id);
  }

  /**
   * Bài kẹt ở "đang xử lý" quá lâu (tiến trình worker đã chết mà không kịp ghi lỗi, ví dụ database hết kết nối):
   * chuyển sang lỗi để người dùng bấm Chạy lại hoặc xoá. Worker Cloud Run bị dừng sau 60 phút nên quá `minutes` phút
   * không cập nhật là chắc chắn đã dừng.
   */
  async failStale(minutes: number): Promise<{ id: string; status: string }[]> {
    return this.db.query(
      `update lessons set status = 'failed',
              error = 'Tiến trình xử lý bị dừng giữa chừng (mất kết nối database hoặc quá thời gian). Bấm "Chạy lại" để tiếp tục.',
              updated_at = now()
        where status in ('producing', 'generating_script') and updated_at < now() - make_interval(mins => $1)
        returning id, status`,
      [minutes],
    );
  }

  async update(id: string, patch: Partial<Omit<Lesson, 'id' | 'idea' | 'createdAt' | 'updatedAt'>>) {
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [k, v] of Object.entries(patch)) {
      const col = COLUMNS[k];
      if (!col) continue;
      values.push(JSON_COLUMNS.has(k) && v !== null ? JSON.stringify(v) : v);
      sets.push(`${col} = $${values.length}`);
    }
    if (!sets.length) return;
    values.push(id);
    await this.db.query(
      `update lessons set ${sets.join(', ')}, updated_at = now() where id = $${values.length}`,
      values,
    );
  }

  /**
   * Xoá vĩnh viễn, đồng thời lưu lại tên bài, người tạo, người xoá (người chuyển vào thùng rác) để báo cáo chi phí vẫn
   * hiện bài này (một câu lệnh, nguyên tử). `deletedBy` = người bấm xoá vĩnh viễn, null khi tự xoá hết hạn.
   */
  async delete(id: string, deletedBy: string | null) {
    await this.db.query(
      `with snapshot as (
         insert into deleted_lessons (id, title, code, subject, grade, created_by, creator_name, created_at,
                                      deleted_at, deleted_by, deleted_by_name, purged_at)
         select l.id, l.title, l.code, l.idea->>'subject', l.idea->>'grade', l.created_by, u.name, l.created_at,
                coalesce(l.deleted_at, now()), coalesce(l.deleted_by, $2::uuid),
                (select name from users where id = coalesce(l.deleted_by, $2::uuid)), now()
           from lessons l left join users u on u.id = l.created_by
          where l.id = $1
         on conflict (id) do nothing
         returning id
       )
       delete from lessons where id = $1`,
      [id, deletedBy],
    );
  }

  async addEvent(lessonId: string, type: string, message: string) {
    await this.db.query('insert into lesson_events (lesson_id, type, message) values ($1, $2, $3)', [
      lessonId,
      type,
      message,
    ]);
  }

  async events(lessonId: string): Promise<LessonEvent[]> {
    const rows = await this.db.query(
      'select * from lesson_events where lesson_id = $1 order by id desc limit 100',
      [lessonId],
    );
    return rows.map((r) => ({
      id: Number(r.id),
      lessonId: r.lesson_id,
      type: r.type,
      message: r.message,
      createdAt: r.created_at.toISOString(),
    }));
  }
}
