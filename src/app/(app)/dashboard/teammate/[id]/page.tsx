'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { AlertCircle, Star, UserCheck, UserPlus } from 'lucide-react';
import { apiHeaders, useApi } from '@/lib/api';
import { StaffAthletePanel } from '@/components/staff/StaffAthletePanel';
import { useAthleteId } from '@/lib/use-athlete-id';
import { Button, EmptyState, LoadError, LoadingBlock, Skeleton, BackNav, SaveFailed } from '@/components/ui';
import { cn, profilePackChip } from '@/lib/utils';
import { FeedAvatar } from '@/components/FeedAvatar';
import CoreRunnerBadge from '@/components/CoreRunnerBadge';
import { ProfileHero, HeroChip } from '@/components/profile/ProfileHero';
import { ProfileCounts } from '@/components/profile/ProfileCounts';
import { AthleteProfileBody } from '@/components/profile/AthleteProfileBody';
import { levelName } from '@/lib/academy/bands';

// Peer-facing "teammate" profile — any club member can view any other member's
// profile here. Deliberately a NEW route, distinct from the coach-only admin
// roster at dashboard/athletes/page.tsx.
//
// This page is now the hero only: back-nav, avatar, name, group, and the follow
// toggle. Everything below it — the stat trio, the דבוקה card, the runs list, the
// weekly km table, the ten-week chart and the PRs — is AthleteProfileBody, the
// SAME component the owner's own profile renders. That is what "unify the two
// profiles" means in practice: one implementation, two heroes, and no way for
// the peer view to quietly fall behind again. It used to be this page's whole
// content: a name, a group and two follower counts, with no runs, no band and no
// kilometres anywhere — a dead end from every feed card that linked here.
//
// Reads GET /api/athletes/[id]/public for identity and
// GET /api/athletes/[id]/connections for the counts + the viewer's follow state;
// the body shares both of those SWR keys, so adding it cost no extra request.

interface PublicProfile {
  id: string;
  name: string;
  avatarUrl: string | null;
  groupId: string | null;
  groupName: string | null;
  memberSince: string | null;
  isCoreRunner: boolean;
  isAcademy: boolean;
  /** Academy trainees only — /public nulls both for everyone else. */
  academyBand: { name: string | null } | null;
  coachName: string | null;
}

interface ConnectionsSummary {
  followerCount: number;
  followingCount: number;
  isFollowing: boolean;
  followers: Array<{ id: string; name: string; avatarUrl: string | null }>;
  following: Array<{ id: string; name: string; avatarUrl: string | null }>;
}

export default function TeammateProfilePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const locale = useLocale();
  const t = useTranslations('teammate');
  const tProfile = useTranslations('profile');
  const tc = useTranslations('common');

  // The viewer's own athlete id, read during the first render (see
  // src/lib/use-athlete-id.ts). This replaced a mount effect plus a
  // `viewerLoaded` flag whose only job was to stop the connections fetch from
  // firing once without a viewerId and again a moment later — with the id known
  // on render #1 there is no "not read yet" state left to distinguish.
  const viewerId = useAthleteId();

  const { data: profile, error: profileError, isLoading: profileLoading, mutate: rereadProfile } = useApi<PublicProfile>(
    id ? `/api/athletes/${id}/public` : null,
  );

  const connectionsKey = id
    ? `/api/athletes/${id}/connections${viewerId ? `?viewerId=${encodeURIComponent(viewerId)}` : ''}`
    : null;
  const {
    data: connections,
    isLoading: connectionsLoading,
    mutate: mutateConnections,
  } = useApi<ConnectionsSummary>(connectionsKey);

  // The viewer's own favourites list (ff8d932e). Ids only, and the route takes
  // the owner from the session — see /api/athletes/favorites. Deliberately NOT
  // folded into the connections request: a favourite is private, and the
  // connections payload is about this athlete's public social graph.
  const { data: favorites, mutate: mutateFavorites } = useApi<{ athleteIds: string[] }>(
    viewerId ? '/api/athletes/favorites' : null,
  );
  const isFavorite = !!favorites?.athleteIds?.includes(id);
  const [favoritePending, setFavoritePending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function handleFavoriteToggle() {
    if (!id || !favorites || favoritePending) return;
    setFavoritePending(true);
    setFailed(false);
    const next = !isFavorite;
    try {
      const res = await fetch(
        next ? '/api/athletes/favorites' : `/api/athletes/favorites?athleteId=${encodeURIComponent(id)}`,
        {
          method: next ? 'POST' : 'DELETE',
          headers: await apiHeaders(true),
          body: next ? JSON.stringify({ athleteId: id }) : undefined,
        },
      );
      // A failed call leaves the list exactly as the server has it — the star
      // is only patched on success, so it can never claim a favourite that
      // isn't stored (which would then quietly not show up in the feed filter).
      if (res.ok) {
        mutateFavorites(
          prev => {
            const ids = prev?.athleteIds || [];
            return { athleteIds: next ? [...ids, id] : ids.filter(x => x !== id) };
          },
          { revalidate: false },
        );
      } else setFailed(true);
    } catch {
      setFailed(true); // nothing was changed locally, so nothing to roll back
    } finally {
      setFavoritePending(false);
    }
  }

  const [followPending, setFollowPending] = useState(false);
  // Viewing your own profile via this route (e.g. from a shared link) — no
  // self-follow concept (blocked by the athlete_follows CHECK constraint
  // anyway), so the toggle is hidden entirely rather than shown disabled.
  const isOwnProfile = !!viewerId && viewerId === id;

  async function handleFollowToggle() {
    if (!viewerId || !id || !connections || followPending) return;
    setFollowPending(true);
    setFailed(false);
    try {
      const res = await fetch('/api/athletes/follow', {
        method: connections.isFollowing ? 'DELETE' : 'POST',
        // Both directions check that the caller IS followerId, from the
        // verified session — hence the bearer token, not just a content type.
        headers: await apiHeaders(true),
        body: JSON.stringify({ followerId: viewerId, followeeId: id }),
      });
      if (res.ok) {
        const body: { following: boolean } = await res.json();
        // Optimistic local patch (no revalidate) — this athlete's own
        // follower count changed by exactly one; a background revalidate on
        // next focus will reconcile with the server if anything else changed
        // followerCount in the meantime.
        mutateConnections(
          (prev) =>
            prev
              ? {
                  ...prev,
                  isFollowing: body.following,
                  followerCount: Math.max(0, prev.followerCount + (body.following ? 1 : -1)),
                }
              : prev,
          { revalidate: false },
        );
      } else setFailed(true);
    } catch {
      setFailed(true); // the button stays in its prior state
    } finally {
      setFollowPending(false);
    }
  }

  if (profileLoading) return <LoadingBlock className="min-h-[60vh]" />;

  const profileStatus = (profileError as { status?: number } | undefined)?.status;
  if (!profile && profileError && profileStatus !== 404 && profileStatus !== 403 && profileStatus !== 400) {
    return (
      <div className="mx-auto max-w-lg px-4 py-4">
        <BackNav label={tc('back')} onBack={() => router.back()} />
        <LoadError onRetry={() => { void rereadProfile(); }} />
      </div>
    );
  }

  if (profileError || !profile) {
    return (
      <div className="max-w-lg mx-auto px-4 py-10">
        <EmptyState
          icon={AlertCircle}
          title={t('notFound')}
          description={t('notFoundHint')}
          action={
            <Button variant="secondary" onClick={() => router.back()}>
              {tc('back')}
            </Button>
          }
        />
      </div>
    );
  }

  const showConnectionsSkeleton = connectionsLoading && !connections;

  return (
    <div className="max-w-lg mx-auto space-y-5 pb-8">
      {/* ═══ HERO ═══ — the same top as your own profile (ProfileHero): band,
          photo, name, pack, the four numbers, and what you can do about this
          person. The owner-only bits (photo upload, settings) have no place here. */}
      <div className="relative">
        <div className="absolute start-0 top-0 z-10"><BackNav label={tc('back')} onBack={() => router.back()} className="mb-0" /></div>
        <ProfileHero
          photo={
            // Enlargeable here and not in the feed: this header is the one place the
            // photo is the subject rather than a label beside a name.
            <FeedAvatar name={profile.name} url={profile.avatarUrl} className="h-full w-full" textClassName="text-2xl" enlargeable />
          }
          name={profile.name}
          nameAside={profile.isCoreRunner ? <CoreRunnerBadge className="text-base" /> : undefined}
          chips={
            <>
              {profilePackChip(profile.groupName, profile.isAcademy ? profile.academyBand?.name : null) && (
                <HeroChip brand>{profilePackChip(profile.groupName, profile.isAcademy ? profile.academyBand?.name : null)}</HeroChip>
              )}
              {profile.isAcademy && profile.academyBand?.name && <HeroChip>{levelName(profile.academyBand.name)}</HeroChip>}
              {profile.isAcademy && profile.coachName && <HeroChip>{tProfile('coachChip', { name: profile.coachName })}</HeroChip>}
              {profile.memberSince && (
                <HeroChip>
                  {tProfile('memberSince')}{' '}
                  {new Date(profile.memberSince).toLocaleDateString(locale, { month: 'long', year: 'numeric' })}
                </HeroChip>
              )}
            </>
          }
          counts={<ProfileCounts athleteId={id} viewerId={viewerId} />}
          actions={
            /* Follow/Following and the favourite star — hidden entirely on your own
               profile. Two separate actions on one line: a follow is public and drives
               their notifications, a favourite is private and only changes the
               viewer's own feed. */
            !isOwnProfile && viewerId ? (
              <div className="w-full">
            {showConnectionsSkeleton ? (
              <Skeleton className="h-11 w-full rounded-xl" />
            ) : (
              <div className="flex items-center gap-2">
                <Button
                  variant={connections?.isFollowing ? 'secondary' : 'primary'}
                  className="flex-1"
                  disabled={followPending}
                  onClick={handleFollowToggle}
                >
                  {connections?.isFollowing ? (
                    <>
                      <UserCheck className="h-4 w-4" />
                      {t('followingButton')}
                    </>
                  ) : (
                    <>
                      <UserPlus className="h-4 w-4" />
                      {t('follow')}
                    </>
                  )}
                </Button>
                {/* Icon-only: the label would have to say "add to my private
                    favourites" to be honest, which is a paragraph next to a
                    one-word button. The accessible name carries it instead. */}
                <button
                  type="button"
                  onClick={handleFavoriteToggle}
                  disabled={favoritePending || !favorites}
                  aria-pressed={isFavorite}
                  aria-label={isFavorite ? t('favoriteRemove') : t('favoriteAdd')}
                  title={isFavorite ? t('favoriteRemove') : t('favoriteAdd')}
                  className={cn(
                    'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-colors disabled:opacity-50',
                    // The filled state uses the brand indigo rather than a star's
                    // conventional gold: the palette has no amber that clears AA on
                    // its own wash (see tailwind.config.ts), and inventing one for a
                    // single button is how a second accent colour gets into an app.
                    isFavorite
                      ? 'border-brand-600/40 bg-brand-600/10 text-brand-600'
                      : 'border-page bg-card text-ink-400 hover:text-ink-500',
                  )}
                >
                  <Star className={cn('h-5 w-5', isFavorite && 'fill-current')} />
                </button>
              </div>
            )}
            {failed && <SaveFailed action className="mt-1.5 text-center" />}
              </div>
            ) : undefined
          }
        />
      </div>

      <AthleteProfileBody athleteId={id} viewerId={viewerId} variant="peer" />
      {/* Staff only: private coach notes + pain follow-ups (task 254). Renders nothing for anyone else. */}
      <StaffAthletePanel athleteId={id} viewerId={viewerId} />
    </div>
  );
}
