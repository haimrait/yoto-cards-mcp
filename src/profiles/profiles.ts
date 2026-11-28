import { randomUUID } from 'node:crypto';

import type { Store } from '../storage/store.js';
import { UserFacingError } from '../util/errors.js';

/**
 * What the server keeps about a child: as little as discovery needs.
 * No full name, no exact birthday (month and year only, so the age stays
 * current without storing it), nothing that identifies the child outside
 * this family. Stored on this computer and never sent to Yoto. Tool results
 * carry it to the chat's AI provider; podcast search gets only search words
 * and a country code, never the nickname or age.
 */
export interface ChildProfile {
  profileId: string;
  nickname: string;
  /** "YYYY-MM". */
  birthMonth: string;
  /** BCP 47 codes, e.g. ["he", "en"]. */
  languages: string[];
  interests: string[];
  avoid: string[];
  maxEpisodeMinutes?: number;
  /** Two-letter store country for podcast search, e.g. "IL". */
  country?: string;
  notes?: string;
  /** Shows already proposed, so nothing is suggested twice. */
  history: Record<string, { title: string; decision: 'suggested' | 'accepted' | 'rejected'; at: string }>;
  createdAt: string;
  updatedAt: string;
}

export type ProfileInput = Pick<ChildProfile, 'nickname' | 'birthMonth' | 'languages' | 'interests'> &
  Partial<Pick<ChildProfile, 'avoid' | 'maxEpisodeMinutes' | 'country' | 'notes'>>;

const BIRTH_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function ageFrom(birthMonth: string, now = new Date()): { years: number; months: number } {
  const m = BIRTH_MONTH.exec(birthMonth);
  if (!m) throw new UserFacingError('bad_profile', `Birth month must look like "2021-04" (got "${birthMonth}").`);
  const total = (now.getUTCFullYear() - Number(m[1])) * 12 + (now.getUTCMonth() + 1 - Number(m[2]));
  if (total < 0) throw new UserFacingError('bad_profile', 'That birth month is in the future.');
  return { years: Math.floor(total / 12), months: total % 12 };
}

function validate(input: ProfileInput): void {
  ageFrom(input.birthMonth);
  if (ageFrom(input.birthMonth).years > 17) throw new UserFacingError('bad_profile', 'Profiles are for children (under 18).');
  if (!input.nickname.trim()) throw new UserFacingError('bad_profile', 'A nickname is needed (a first name or pet name is enough).');
  if (input.languages.length === 0) throw new UserFacingError('bad_profile', 'At least one language is needed, e.g. ["he"].');
  if (input.country && !/^[A-Z]{2}$/.test(input.country)) throw new UserFacingError('bad_profile', 'Country must be a two-letter code like "IL" or "GB".');
}

export class Profiles {
  constructor(
    private readonly store: Store,
    private readonly accountId = 'default',
  ) {}

  private key(id: string) {
    if (!/^[a-f0-9]{8}$/.test(id)) throw new UserFacingError('bad_profile', `"${id}" is not a profile ID. Use list_child_profiles.`);
    return `accounts/${this.accountId}/profiles/${id}`;
  }

  async save(input: ProfileInput, profileId?: string): Promise<ChildProfile> {
    validate(input);
    const now = new Date().toISOString();
    const existing = profileId ? await this.get(profileId) : undefined;
    const profile: ChildProfile = {
      profileId: existing?.profileId ?? randomUUID().slice(0, 8),
      nickname: input.nickname.trim(),
      birthMonth: input.birthMonth,
      languages: [...new Set(input.languages.map(l => l.trim()).filter(Boolean))],
      interests: [...new Set(input.interests.map(i => i.trim()).filter(Boolean))],
      avoid: input.avoid?.map(a => a.trim()).filter(Boolean) ?? existing?.avoid ?? [],
      ...(input.maxEpisodeMinutes ? { maxEpisodeMinutes: input.maxEpisodeMinutes } : existing?.maxEpisodeMinutes ? { maxEpisodeMinutes: existing.maxEpisodeMinutes } : {}),
      ...((input.country ?? existing?.country) ? { country: input.country ?? existing!.country! } : {}),
      ...((input.notes ?? existing?.notes) ? { notes: (input.notes ?? existing!.notes!).trim() } : {}),
      history: existing?.history ?? {},
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.store.set(this.key(profile.profileId), profile);
    return profile;
  }

  async get(profileId: string): Promise<ChildProfile> {
    const profile = await this.store.get<ChildProfile>(this.key(profileId));
    if (!profile) throw new UserFacingError('profile_not_found', `No profile ${profileId}. Use list_child_profiles.`);
    return profile;
  }

  async list(): Promise<ChildProfile[]> {
    const keys = await this.store.list(`accounts/${this.accountId}/profiles`);
    return (await Promise.all(keys.map(k => this.store.get<ChildProfile>(k)))).filter((p): p is ChildProfile => Boolean(p));
  }

  async delete(profileId: string): Promise<void> {
    await this.store.delete(this.key(profileId));
  }

  async record(profileId: string, feedUrl: string, title: string, decision: 'suggested' | 'accepted' | 'rejected'): Promise<void> {
    const profile = await this.get(profileId);
    profile.history[feedUrl] = { title, decision, at: new Date().toISOString() };
    profile.updatedAt = profile.history[feedUrl].at;
    await this.store.set(this.key(profileId), profile);
  }
}

/** What an agent sees: the age instead of the birth month. */
export function describeProfile(p: ChildProfile) {
  const age = ageFrom(p.birthMonth);
  return {
    profileId: p.profileId,
    nickname: p.nickname,
    age: age.years < 3 ? `${age.years * 12 + age.months} months` : `${age.years}`,
    languages: p.languages,
    interests: p.interests,
    ...(p.avoid.length ? { avoid: p.avoid } : {}),
    ...(p.maxEpisodeMinutes ? { maxEpisodeMinutes: p.maxEpisodeMinutes } : {}),
    ...(p.country ? { country: p.country } : {}),
    ...(p.notes ? { notes: p.notes } : {}),
    showsAlreadySuggested: Object.keys(p.history).length,
  };
}
