import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import {
  AudioSettingsSchema,
  LESSON_CODE,
  LessonIdeaSchema,
  LessonScriptSchema,
  type LessonIdea,
  type LessonScript,
} from '@edu/shared';
import { LessonsRepo } from '../core/lessons.repo.js';
import { UsageService } from '../core/usage.service.js';
import { AdminOnly, CurrentUser } from './auth.guard.js';
import type { SessionUser } from './auth.service.js';
import { LessonsService } from './lessons.service.js';
import { ZodPipe } from './zod.pipe.js';

const FeedbackSchema = z.object({ feedback: z.string().trim().min(3).max(2000) });
const RejectSchema = FeedbackSchema.extend({ mode: z.enum(['script', 'video']) });
/** Góp ý kịch bản, có thể kèm các câu cần sửa ("section:line") */
const ScriptFeedbackSchema = FeedbackSchema.extend({ scope: z.array(z.string().regex(/^\d{1,3}:\d{1,3}$/)).max(100).optional() });
const AudioBodySchema = z.object({ audio: AudioSettingsSchema, rerender: z.boolean().default(true) });

@Controller('api/lessons')
export class LessonsController {
  constructor(
    @Inject(LessonsService) private readonly service: LessonsService,
    @Inject(LessonsRepo) private readonly repo: LessonsRepo,
    @Inject(UsageService) private readonly usage: UsageService,
  ) {}

  /** Mọi thành viên thấy mọi bài; số token (chi phí) chỉ admin thấy */
  @Get()
  async list(@CurrentUser() user: SessionUser) {
    const admin = user.role === 'admin';
    const [lessons, tokens] = await Promise.all([this.repo.list(), admin ? this.usage.totalsByLesson() : ({} as Record<string, number>)]);
    return lessons.map((l) => ({ ...this.service.withUrls(l), ...(admin ? { tokens: tokens[l.id] ?? 0 } : {}) }));
  }

  /** Bài trong thùng rác (tự xoá vĩnh viễn sau TRASH_DAYS ngày) */
  @Get('trash')
  async trash() {
    return (await this.service.listTrash()).map((l) => this.service.withUrls(l));
  }

  /** Tìm bài theo mã 6 ký tự ở cuối URL /{môn}/{lớp}/{tên-bài}/{mã} */
  @Get('by-code/:code')
  async byCode(@Param('code') code: string) {
    if (!LESSON_CODE.test(code)) throw new NotFoundException('Không tìm thấy bài học');
    const lesson = await this.repo.getByCode(code);
    if (!lesson) throw new NotFoundException('Không tìm thấy bài học');
    return { lesson: this.service.withUrls(lesson), events: await this.repo.events(lesson.id) };
  }

  @Post()
  async create(@CurrentUser() user: SessionUser, @Body(new ZodPipe(LessonIdeaSchema)) idea: LessonIdea) {
    return this.service.create(idea, user.id);
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const lesson = await this.service.get(id);
    return { lesson: this.service.withUrls(lesson), events: await this.repo.events(id) };
  }

  /** Tổng token Gemini của bài (mọi lần tạo và làm lại) */
  @AdminOnly()
  @Get(':id/usage')
  async usageOf(@Param('id', ParseUUIDPipe) id: string) {
    await this.service.get(id);
    return this.usage.summary(id);
  }

  @Put(':id/audio')
  async updateAudio(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(AudioBodySchema)) body: z.infer<typeof AudioBodySchema>,
  ) {
    return this.service.withUrls(await this.service.updateAudio(id, body.audio, body.rerender));
  }

  @Put(':id/script')
  async saveScript(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(LessonScriptSchema)) script: LessonScript) {
    return this.service.saveScript(id, script);
  }

  @Post(':id/script/regenerate')
  @HttpCode(202)
  async regenerate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(ScriptFeedbackSchema)) body: z.infer<typeof ScriptFeedbackSchema>,
  ) {
    await this.service.regenerateScript(id, body.feedback, body.scope);
  }

  @Post(':id/script/approve')
  @HttpCode(202)
  async approveScript(@Param('id', ParseUUIDPipe) id: string) {
    await this.service.approveScript(id);
  }

  @Post(':id/final/approve')
  @HttpCode(204)
  async approveFinal(@Param('id', ParseUUIDPipe) id: string) {
    await this.service.approveFinal(id);
  }

  @Post(':id/final/reject')
  @HttpCode(202)
  async rejectFinal(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(RejectSchema)) body: z.infer<typeof RejectSchema>,
  ) {
    await this.service.rejectFinal(id, body.feedback, body.mode);
  }

  @Post(':id/retry')
  @HttpCode(202)
  async retry(@Param('id', ParseUUIDPipe) id: string) {
    await this.service.retry(id);
  }

  /** Chuyển vào thùng rác */
  @Delete(':id')
  @HttpCode(204)
  async delete(@CurrentUser() user: SessionUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.service.delete(id, user);
  }

  @Post(':id/restore')
  @HttpCode(204)
  async restore(@CurrentUser() user: SessionUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.service.restore(id, user);
  }

  /** Xoá vĩnh viễn ngay (chỉ bài đang ở thùng rác) */
  @Delete(':id/permanent')
  @HttpCode(204)
  async purge(@CurrentUser() user: SessionUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.service.purge(id, user);
  }
}
