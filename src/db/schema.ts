import { integer, jsonb, pgTable, serial, text, timestamp } from 'drizzle-orm/pg-core';
import type { ReviewLine } from '@/lib/review';
import type { AnalysisOptions } from '@/lib/synoptic/options';

/** 经人工核对后保存的分析。要素场不入库，GFS 资料可按起报时间重新读取。 */
export const analyses = pgTable('analyses', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  analyst: text('analyst').notNull().default(''),
  /** gfs 或 file（本地 MICAPS 文件）。 */
  source: text('source').notNull(),
  /** GFS 起报时间 YYYYMMDDHH（UTC）；本地文件为空。 */
  cycle: text('cycle'),
  forecastHour: integer('forecast_hour').notNull().default(0),
  validTime: timestamp('valid_time', { withTimezone: true }).notNull(),
  region: text('region').notNull(),
  view: text('view').notNull(),
  options: jsonb('options').$type<AnalysisOptions>().notNull(),
  lines: jsonb('lines').$type<ReviewLine[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
