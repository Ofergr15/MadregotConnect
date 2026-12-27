/**
 * Which reader reads a coach's one-line workout on the server: the one that is live, or `one_line_reader_new`.
 *
 * The switch stays off until the app version that has the same reading (ACPQuickWords.swift) is on phones, so that a sentence is
 * read in one way everywhere: the app reads it by itself and sends it already in the words both readers know, while a typed plan
 * is read here alone.
 */
import type { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { LIVE_READER, type LineReader } from './line-reader';
import { NEW_READER } from './reader-new';

/** Off, or not read: the live one. */
export async function lineReader(db: () => ReturnType<typeof createServerClient>): Promise<LineReader> {
  try {
    return (await clubSwitchOn('one_line_reader_new', db())) ? NEW_READER : LIVE_READER;
  } catch {
    return LIVE_READER;
  }
}
