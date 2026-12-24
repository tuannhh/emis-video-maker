import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import pg from 'pg';
import { config } from './config.js';

const MIGRATION = /* sql */ `
create table if not exists lessons (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  idea jsonb not null,
  status text not null,
  step text,
  progress int not null default 0,
  error text,
  script jsonb,
  storyboard jsonb,
  output jsonb,
  qa jsonb,
  feedback text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists lesson_events (
  id bigserial primary key,
  lesson_id uuid not null references lessons(id) on delete cascade,
  type text not null,
  message text not null,
  created_at timestamptz not null default now()
);
create index if not exists lesson_events_lesson_idx on lesson_events (lesson_id, id);

create table if not exists assets (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  key text not null,
  name text not null,
  description text not null,
  files jsonb not null default '{}',
  meta jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (kind, key)
);

create table if not exists tts_cache (
  hash text primary key,
  file_key text not null,
  duration_ms int not null,
  mouth text not null,
  created_at timestamptz not null default now()
);
alter table tts_cache add column if not exists level text;

alter table lessons add column if not exists code text;
alter table lessons add column if not exists audio jsonb;
-- Kịch bản trước lần AI sửa theo góp ý (tô màu câu đã đổi, hoàn tác từng câu)
alter table lessons add column if not exists script_previous jsonb;
update lessons set code = substr(md5(random()::text || id::text), 1, 6) where code is null;
create unique index if not exists lessons_code_idx on lessons (code);

-- Token Gemini đã dùng, để tính chi phí. Xoá bài học vẫn giữ nguyên lesson_id (không khoá ngoại) để báo cáo vẫn tách
-- được từng bài đã xoá; thông tin bài đã xoá nằm ở deleted_lessons. Số liệu cũ trước khi có bảng này: lesson_id = null.
create table if not exists gemini_usage (
  id bigserial primary key,
  lesson_id uuid,
  step text not null default 'other',
  label text not null,
  model text not null,
  prompt_tokens int not null default 0,
  output_tokens int not null default 0,
  thoughts_tokens int not null default 0,
  cached_tokens int not null default 0,
  total_tokens int not null default 0,
  input_detail jsonb not null default '{}',
  output_detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists gemini_usage_lesson_idx on gemini_usage (lesson_id);
alter table gemini_usage drop constraint if exists gemini_usage_lesson_id_fkey;

-- Bản ghi bài học đã xoá (cho báo cáo chi phí: tên bài, người tạo, ai xoá, khi nào)
-- Thùng rác: bài có deleted_at nằm trong thùng rác, tự xoá vĩnh viễn sau TRASH_DAYS ngày
alter table lessons add column if not exists deleted_at timestamptz;
alter table lessons add column if not exists deleted_by uuid references users(id) on delete set null;
create index if not exists lessons_deleted_idx on lessons (deleted_at) where deleted_at is not null;

create table if not exists deleted_lessons (
  id uuid primary key,
  title text not null,
  code text,
  subject text,
  grade text,
  created_by uuid,
  creator_name text,
  created_at timestamptz,
  deleted_at timestamptz not null default now(),
  deleted_by uuid,
  deleted_by_name text
);
-- Thời điểm xoá vĩnh viễn (deleted_at = lúc chuyển vào thùng rác); bản ghi cũ trước khi có thùng rác để trống
alter table deleted_lessons add column if not exists purged_at timestamptz;

-- Tài khoản. session_version tăng khi đổi mật khẩu / khoá tài khoản để đăng xuất mọi phiên cũ.
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  role text not null default 'member',
  password_hash text not null,
  active boolean not null default true,
  session_version int not null default 1,
  last_login_at timestamptz,
  created_at timestamptz not null default now()
);
alter table lessons add column if not exists created_by uuid references users(id) on delete set null;

-- Cấu hình hệ thống (giá trị nhạy cảm được mã hoá trước khi lưu)
create table if not exists settings (
  key text primary key,
  value jsonb not null,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- Tệp người dùng tải lên (tư liệu, ảnh phong cách, ảnh tham chiếu, mascot). text = nội dung AI đã đọc (cache).
create table if not exists uploads (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  name text not null,
  mime text not null,
  size int not null,
  file_key text not null,
  text text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
`;

/** Postgres từ chối vì đã hết kết nối (too_many_connections / chỉ còn chỗ cho superuser) */
function isConnectionLimit(err: unknown) {
  const e = err as { code?: string; message?: string };
  return e?.code === '53300' || /remaining connection slots|too many clients|too many connections/i.test(e?.message ?? '');
}

@Injectable()
export class DbService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DbService.name);
  // Trả kết nối rảnh sớm để nhường chỗ cho tiến trình khác (Cloud SQL nhỏ chỉ có ~25 kết nối)
  readonly pool = new pg.Pool({ connectionString: config.databaseUrl, max: config.dbPoolMax, idleTimeoutMillis: 10_000 });

  private migration: Promise<void> | null = null;

  async onModuleInit() {
    await this.migrated();
  }

  /** Chờ migrate xong (dịch vụ khác có thể gọi trong onModuleInit của mình, chạy song song với hàm trên) */
  migrated() {
    this.migration ??= this.migrate();
    return this.migration;
  }

  private async migrate() {
    // Nhiều tiến trình (api, worker, job) có thể cùng khởi động: khoá để migrate một lần
    const client = await this.connect();
    try {
      await client.query('select pg_advisory_lock(7342001)');
      await client.query(MIGRATION);
    } finally {
      await client.query('select pg_advisory_unlock(7342001)');
      client.release();
    }
    this.logger.log('Database sẵn sàng');
  }

  /** Lấy một kết nối, chờ và thử lại khi database hết chỗ kết nối */
  private async connect() {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.pool.connect();
      } catch (err) {
        if (!isConnectionLimit(err) || attempt >= 8) throw err;
        await new Promise((r) => setTimeout(r, Math.min(15_000, 1000 * 2 ** attempt)));
      }
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }

  async query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
    // Database hết chỗ kết nối (nhiều video sản xuất cùng lúc): chờ rồi thử lại thay vì bỏ dở bài giữa chừng
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.pool.query<T>(text, params);
        return res.rows;
      } catch (err) {
        if (!isConnectionLimit(err) || attempt >= 8) throw err;
        const wait = Math.min(15_000, 1000 * 2 ** attempt) * (0.7 + Math.random() * 0.6);
        this.logger.warn(`Database hết chỗ kết nối, thử lại sau ${Math.round(wait / 1000)}s`);
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }

  async one<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
    const rows = await this.query<T>(text, params);
    return rows[0] ?? null;
  }
}
