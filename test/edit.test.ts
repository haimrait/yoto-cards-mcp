import { describe, expect, it } from 'vitest';

import {
  chapterFromTrack,
  insertTracks,
  limitProblems,
  moveTrack,
  normalizeCard,
  removeTracks,
  renameTrack,
  reorderTracks,
  setTrackIcon,
  summarizeCard,
} from '../src/cards/edit.js';
import { CardSchema, type Card } from '../src/yoto/types.js';

function card(titles: string[]): Card {
  return CardSchema.parse({
    cardId: 'abc12',
    title: 'Test',
    content: {
      chapters: titles.map((t, i) => ({
        ...chapterFromTrack({ title: t, trackUrl: `yoto:#${i}`, type: 'audio', duration: 100, fileSize: 1000 }),
        extra: 'kept',
      })),
    },
    metadata: { author: 'kept too' },
    someServerField: 1,
  });
}

const titles = (c: Card) => c.content.chapters.map(ch => ch.title);

describe('card editing', () => {
  it('renumbers keys and labels and totals media', () => {
    const c = normalizeCard(card(['a', 'b', 'c']));
    expect(c.content.chapters.map(ch => ch.key)).toEqual(['01', '02', '03']);
    expect(c.content.chapters.map(ch => ch.tracks[0]!.overlayLabel)).toEqual(['1', '2', '3']);
    expect(c.metadata.media).toMatchObject({ duration: 300, fileSize: 3000 });
  });

  it('keeps unknown fields through edits', () => {
    const c = renameTrack(removeTracks(card(['a', 'b']), [1]), 1, 'B!');
    expect((c.content.chapters[0] as Record<string, unknown>).extra).toBe('kept');
    expect((c.metadata as Record<string, unknown>).author).toBe('kept too');
    expect((c as Record<string, unknown>).someServerField).toBe(1);
  });

  it('inserts at a position', () => {
    const extra = chapterFromTrack({ title: 'new', trackUrl: 'yoto:#n', type: 'audio' });
    expect(titles(insertTracks(card(['a', 'b']), [extra], 2))).toEqual(['a', 'new', 'b']);
    expect(titles(insertTracks(card(['a', 'b']), [extra]))).toEqual(['a', 'b', 'new']);
  });

  it('reorders, moves and removes', () => {
    expect(titles(reorderTracks(card(['a', 'b', 'c']), [3, 1, 2]))).toEqual(['c', 'a', 'b']);
    expect(titles(moveTrack(card(['a', 'b', 'c']), 1, 3))).toEqual(['b', 'c', 'a']);
    expect(titles(removeTracks(card(['a', 'b', 'c']), [2, 2]))).toEqual(['a', 'c']);
  });

  it('rejects bad orders and positions', () => {
    expect(() => reorderTracks(card(['a', 'b']), [1, 1])).toThrow(/exactly once/);
    expect(() => removeTracks(card(['a']), [2])).toThrow(/does not exist/);
  });

  it('sets icons on chapter and track', () => {
    const c = setTrackIcon(card(['a']), 1, 'yoto:#icon');
    expect(c.content.chapters[0]!.display?.icon16x16).toBe('yoto:#icon');
    expect(c.content.chapters[0]!.tracks[0]!.display?.icon16x16).toBe('yoto:#icon');
  });

  it('never mutates its input', () => {
    const original = card(['a', 'b']);
    const snapshot = structuredClone(original);
    reorderTracks(original, [2, 1]);
    removeTracks(original, [1]);
    expect(original).toEqual(snapshot);
  });

  it('reports limit problems', () => {
    const long = card(['a']);
    long.content.chapters[0]!.tracks[0]!.duration = 61 * 60;
    expect(limitProblems(long.content.chapters).join(' ')).toMatch(/longer than 60 minutes/);
    const many = card(Array.from({ length: 101 }, (_, i) => `t${i}`));
    expect(limitProblems(many.content.chapters).join(' ')).toMatch(/101 tracks/);
  });

  it('summarizes for the agent', () => {
    const s = summarizeCard(normalizeCard(card(['a', 'b'])));
    expect(s.tracks.map(t => t.number)).toEqual([1, 2]);
    expect(s.totals.tracks).toBe('2 / 100');
    expect(s.limitProblems).toEqual([]);
  });
});
