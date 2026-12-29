import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });

import express from 'express';
import { join } from 'path';
import pairingRoutes from './src/lib/pairing/routes';
import personalExtendedRoutes from './src/lib/extended/personal';

import { getOrCreatePassenger } from './src/lib/notion/passengers';
import {
  createFlight, getActiveFlight, updateFlight, getGroupFlights, getGroupBoardFlights,
  getLastLandedFlight, getAllActiveFlights, parseFlight, applyMemIdPhoto,
} from './src/lib/notion/flights';
import { getAvailableDestinations, seedDestinations } from './src/lib/notion/destinations';
import { calculateFlightDistance } from './src/lib/flight/distance';
import { calculateFlightProgress } from './src/lib/flight/progress';
import { getNarrativeRegion } from './src/lib/flight/region';
import { findArrivalDestination } from './src/lib/flight/direction';
import { fetchLocalContext, resolveCountryIso } from './src/lib/flight/local-context';
import { resolveGroupSocialCue } from './src/lib/flight/social';
import { formatSleepGuidancePrompt, loadPassengerSleepNotes } from './src/lib/flight/sleep-guidance';
import { loadPreviousArrivalStory } from './src/lib/flight/arrival-story';
import { generateCaptainBroadcast, fallbackCaptainBroadcast } from './src/lib/ai/broadcast';
import { generateMorningArrival } from './src/lib/ai/morning-content';
import { generateLandingScenery } from './src/lib/ai/scenery';
import {
  appendReviewComment,
  attachReviewImage,
  createReviewSample,
  getReviewSample,
  getReviewStoreStatus,
  isLiveOverlaySample,
  listReviewSamples,
  liveOverlaySampleId,
  loadReviewImage,
  toReviewClient,
  updateReviewSample,
} from './src/lib/notion/reviews';
import { normalizeReviewScore, parseReviewEntries, scoreForAccount } from './src/lib/review/ratings';
import { findOriginByLocation, globeHop, globePoints, localContextFor, simulateRoute } from './src/lib/review/simulate';
import { loadReviewCalibration } from './src/lib/review/calibration';
import {
  clearReviewAccountCookie,
  loginReviewAccount,
  registerReviewAccount,
  reviewAccountFromRequest,
  setReviewAccountCookie,
} from './src/lib/review/accounts';
import { listRecentLiveFlights } from './src/lib/review/live-flights';
import { getFlightByFlightId } from './src/lib/notion/flight-lookup';
import { listTrackingFlights, normalizeGroupId, trackingDayCount, STUDY_START_DATE, TRACKING_TZ } from './src/lib/flight/tracking';
import { CITIES } from './src/data/cities';
import { openAiApiKey } from './src/lib/ai/openai-env';
import { generateBroadcastSpeech, TAKEOFF_SPEECH_SPEED } from './src/lib/ai/speech';
import { getLandscapeByFlightId } from './src/lib/notion/landscape-images';
import { backfillSceneryForFlights, generateSceneryForLanding } from './src/lib/notion/scenery-backfill';
import { runInBackground } from './src/lib/run-in-background';
import { withTimeout } from './src/lib/with-timeout';
import { getDataModeStatus } from './src/lib/data-mode';
import { isNotionConfigured } from './src/lib/notion/client';
import {
  attachIdPhotoToPage,
  clampTextMemo,
  savePassengerIdPhoto,
} from './src/lib/notion/id-photo';
import { isResearchConsentGranted, stampResearchConsent } from './src/lib/notion/research-consent';
import { getVapidPublicKey, isWebPushConfigured, sendLandingReminderPush } from './src/lib/reminders/push';
import {
  isPersistentReminderStoreConfigured,
  markLandingReminderSent,
  removeLandingReminderByEndpoint,
  removeLandingRemindersForFlight,
  upsertLandingReminder,
} from './src/lib/reminders/store';
import { runLandingReminderCron } from './src/lib/reminders/scheduler';
import type { PushSubscriptionPayload } from './src/lib/reminders/types';

import type { RouteDirection, BroadcastStyle, NarrativeRegion, SocialCue } from './src/types';

const SOLO_SOCIAL_CUE: SocialCue = {
  cueType: 'solo',
  relatedPassenger: null,
  cueText: '今晚你獨自享受這片天空。同組雷達上暫時只有你一人。',
};

async function resolveSocialCueWithBudget(
  current: Parameters<typeof resolveGroupSocialCue>[0],
  groupFlights: Awaited<ReturnType<typeof getGroupFlights>>
): Promise<SocialCue> {
  return withTimeout(resolveGroupSocialCue(current, groupFlights), 8_000, () => SOLO_SOCIAL_CUE);
}

async function generateBroadcastWithBudget(
  input: Parameters<typeof generateCaptainBroadcast>[0],
  fallback: () => string
): Promise<string> {
  try {
    return await withTimeout(generateCaptainBroadcast(input), 5_000, fallback);
  } catch {
    return fallback();
  }
}

async function generateSpeechWithBudget(
  text: string,
  style: BroadcastStyle,
  speed = 1
): Promise<string | null> {
  if (!openAiApiKey() || !text?.trim()) return null;
  try {
    return await withTimeout(
      generateBroadcastSpeech(text.trim(), style, speed).then((buf) => buf.toString('base64')),
      12_000,
      () => null
    );
  } catch {
    return null;
  }
}

function parseDisplayLocation(displayName: string): { cityName: string; countryName: string } {
  const parts = displayName.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return { cityName: parts[0], countryName: parts[parts.length - 1] };
  }
  return { cityName: displayName, countryName: '' };
}
import { formatNotionError } from './src/lib/notion/db-access';
import { introspectNotionSchemas } from './src/lib/notion/schema-introspect';

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use('/api/pairing', pairingRoutes);
app.use('/api/extended/personal', personalExtendedRoutes);
app.get(['/extend', '/extend/'], (_req, res) => res.sendFile(join(process.cwd(), 'public', 'extended', 'flight', 'index.html')));
app.use(express.static(join(process.cwd(), 'public')));

function isValidPushSubscription(value: unknown): value is PushSubscriptionPayload {
  const sub = value as PushSubscriptionPayload | null;
  return !!sub
    && typeof sub.endpoint === 'string'
    && sub.endpoint.startsWith('https://')
    && typeof sub.keys?.p256dh === 'string'
    && typeof sub.keys?.auth === 'string';
}

function isCronAuthorized(req: express.Request): boolean {
  const secret = process.env.REMINDER_CRON_SECRET || process.env.CRON_SECRET;
  if (!secret) return true;
  const auth = req.get('authorization') || '';
  const querySecret = typeof req.query.secret === 'string' ? req.query.secret : '';
  return auth === `Bearer ${secret}` || querySecret === secret;
}

function logReminderCleanup(err: unknown) {
  console.warn('[landing-reminder] cleanup failed:', err instanceof Error ? err.message : err);
}

// ── GET /api/config ───────────────────────────────────────────────────────────

app.get('/api/config', async (_req, res) => {
  try {
    const status = await getDataModeStatus();
    const review = await getReviewStoreStatus();
    res.json({
      ...status,
      openaiReady: Boolean(openAiApiKey()),
      reviewReady: review.ready,
      reviewHint: review.hint,
    });
  } catch (err) {
    res.status(500).json({ error: formatNotionError(err) });
  }
});

// ── Landing reminder push config / subscription ──────────────────────────────

app.get('/api/reminders/config', (_req, res) => {
  res.json({
    webPushReady: isWebPushConfigured(),
    vapidPublicKey: getVapidPublicKey(),
    persistentStoreReady: isPersistentReminderStoreConfigured(),
    firstReminderMinutes: 0,
    repeatReminderMinutes: 0,
  });
});

app.post('/api/reminders/subscribe', async (req, res) => {
  try {
    const {
      passengerId,
      passengerName = '',
      name = '',
      groupId = '',
      flightId = '',
      takeoffTime = '',
      subscription,
    } = req.body as {
      passengerId?: string;
      passengerName?: string;
      name?: string;
      groupId?: string;
      flightId?: string;
      takeoffTime?: string;
      subscription?: unknown;
    };

    if (!isWebPushConfigured()) {
      res.status(503).json({ error: 'web_push_not_configured', message: 'VAPID keys have not been configured.' });
      return;
    }
    if (!passengerId || !flightId || !isValidPushSubscription(subscription)) {
      res.status(400).json({ error: 'invalid_subscription', message: 'Missing passenger, flight, or push subscription.' });
      return;
    }

    const activeFlight = await getActiveFlight(passengerId);
    if (!activeFlight || activeFlight.flightId !== flightId) {
      res.status(409).json({ error: 'no_active_flight', message: 'No active flight found for this passenger.' });
      return;
    }

    const record = await upsertLandingReminder({
      passengerId,
      passengerName: passengerName || name || activeFlight.passengerName,
      groupId: groupId || activeFlight.groupId,
      flightId,
      takeoffTime: takeoffTime || activeFlight.takeoffTime,
      subscription,
    });

    let sent = false;
    if (!record.lastReminderAt) {
      try {
        await sendLandingReminderPush(record);
        await markLandingReminderSent(record.id);
        sent = true;
      } catch (err) {
        console.warn('[landing-reminder] immediate push failed:', err instanceof Error ? err.message : err);
      }
    }

    res.json({
      ok: true,
      reminder: {
        id: record.id,
        flightId: record.flightId,
        sent,
        persistentStoreReady: isPersistentReminderStoreConfigured(),
      },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

app.post('/api/reminders/unsubscribe', async (req, res) => {
  try {
    const { passengerId, endpoint } = req.body as { passengerId?: string; endpoint?: string };
    if (!passengerId || !endpoint) {
      res.status(400).json({ error: 'missing_subscription', message: 'Passenger ID and endpoint required.' });
      return;
    }
    const removed = await removeLandingReminderByEndpoint(passengerId, endpoint);
    res.json({ ok: true, removed });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

async function handleReminderCron(req: express.Request, res: express.Response) {
  if (!isCronAuthorized(req)) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  try {
    const result = await runLandingReminderCron();
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
}

app.get('/api/reminders/cron', handleReminderCron);
app.post('/api/reminders/cron', handleReminderCron);

// ── GET /api/notion/schema ────────────────────────────────────────────────────

/** 讀取主辦 Notion 總表目前實際欄位（對照刪欄後的現況）。 */
app.get('/api/notion/schema', async (_req, res) => {
  try {
    res.json(await introspectNotionSchemas());
  } catch (err) {
    res.status(500).json({ error: formatNotionError(err) });
  }
});

// ── POST /api/passenger ───────────────────────────────────────────────────────

app.post('/api/passenger', async (req, res) => {
  try {
    const { passengerId, name, groupId } = req.body;
    if (!isResearchConsentGranted(req.body)) {
      res.status(403).json({ error: 'Research consent is required to board.' });
      return;
    }
    if (!passengerId || !name || !groupId) {
      res.status(400).json({ error: 'Enter passenger ID, name, and group ID.' });
      return;
    }
    const result = await getOrCreatePassenger(passengerId, name, groupId);

    // 飛行中：直接用已查到的航班列更新姓名／小隊，不再重打 getActiveFlight
    if (result.passenger.status === 'in_flight' && result.sourcePage) {
      const patch: { passengerName?: string; groupId?: string } = {};
      const incomingName = typeof name === 'string' ? name.trim() : '';
      if (incomingName && !['旅人', 'Traveler'].includes(incomingName) && incomingName !== result.passenger.name) {
        patch.passengerName = incomingName;
      }
      if (groupId && groupId !== result.passenger.groupId) patch.groupId = groupId;
      if (Object.keys(patch).length > 0) {
        await updateFlight(result.passenger.notionId, patch);
        if (patch.passengerName) result.passenger.name = patch.passengerName;
        if (patch.groupId) result.passenger.groupId = patch.groupId;
      }
    }

    // 開頁恢復不要每次重寫同意；只有乘客主動登錄才蓋章。
    if (req.body.stampConsent !== false) {
      const consentAt = typeof req.body.researchConsentAt === 'string'
        ? req.body.researchConsentAt
        : new Date().toISOString();
      const stampPageId = result.sourcePage && typeof (result.sourcePage as { id?: string }).id === 'string'
        ? (result.sourcePage as { id: string }).id
        : result.passenger.notionId;
      await stampResearchConsent(stampPageId, consentAt).catch(() => {});
    }

    // 重用 getOrCreatePassenger 已查到的列，避免再開頁再打一次 Notion
    let activeFlight = null;
    let lastLandedFlight = null;
    if (result.sourceKind === 'in_flight' && result.sourcePage) {
      activeFlight = parseFlight(result.sourcePage);
    } else if (result.sourceKind === 'landed' && result.sourcePage) {
      lastLandedFlight = parseFlight(result.sourcePage);
    } else if (result.passenger.status !== 'in_flight') {
      lastLandedFlight = await getLastLandedFlight(passengerId);
    }

    // 風景圖改由前端背景載入，不擋登入回應
    res.json({
      passenger: {
        ...result.passenger,
        idPhotoUrl: result.passenger.idPhotoUrl || lastLandedFlight?.idPhotoUrl || null,
      },
      created: result.created,
      activeFlight,
      lastLandedFlight,
      landingScenery: null,
    });
  } catch (err) {
    const message = formatNotionError(err);
    res.status(500).json({ error: message, message });
  }
});

app.post('/api/passenger/avatar', async (req, res) => {
  try {
    const { passengerId, imageDataUrl } = req.body as { passengerId?: string; imageDataUrl?: string };
    if (!passengerId || !imageDataUrl) {
      res.status(400).json({ error: 'Passenger ID and profile picture required.' });
      return;
    }
    const result = await savePassengerIdPhoto(passengerId, imageDataUrl);
    if (result.idPhotoUrl) applyMemIdPhoto(passengerId, result.idPhotoUrl);
    res.json(result);
  } catch (err) {
    const message = formatNotionError(err);
    res.status(500).json({ error: message, message });
  }
});

app.post('/api/flight/memo', async (req, res) => {
  try {
    const { passengerId, flightId, textMemo } = req.body as {
      passengerId?: string;
      flightId?: string;
      textMemo?: string;
    };
    if (!passengerId) {
      res.status(400).json({ error: 'Passenger ID required.' });
      return;
    }
    const flight = await getActiveFlight(passengerId);
    if (!flight) {
      res.status(404).json({ error: 'No active flight found.' });
      return;
    }
    if (flightId && flight.flightId !== flightId) {
      res.status(409).json({ error: 'Flight has changed. Please reload.' });
      return;
    }
    const memo = clampTextMemo(textMemo);
    await updateFlight(flight.notionId, { textMemo: memo });
    res.json({ textMemo: memo, flight: { ...flight, textMemo: memo } });
  } catch (err) {
    const message = formatNotionError(err);
    res.status(500).json({ error: message, message });
  }
});

// ── POST /api/flight/takeoff ──────────────────────────────────────────────────

app.post('/api/flight/takeoff', async (req, res) => {
  const triggeredAt = new Date().toISOString();
  try {
    const {
      passengerId,
      name = '',
      groupId = '',
      routeDirection = 'auto',
      broadcastStyle = 'formal_captain',
      simulatedTakeoffTime,
      clientTimeZone,
      locale = 'en',
      idPhotoBase64,
    } = req.body;

    if (!passengerId) { res.status(400).json({ error: 'Passenger ID required.' }); return; }
    if (!isResearchConsentGranted(req.body)) {
      res.status(403).json({ error: 'Research consent is required to take off.' });
      return;
    }

    const { passenger } = await getOrCreatePassenger(passengerId, name, groupId);
    if (!passenger.name || !passenger.groupId) {
      res.status(400).json({
        error: 'missing_profile',
        message: 'Passenger name or group not found. Sign in again before takeoff.',
      });
      return;
    }

    const existing = await getActiveFlight(passengerId);
    if (existing) {
      res.status(409).json({ error: 'already_in_flight', message: 'You already have an active flight. Land or cancel it first.' });
      return;
    }

    const takeoffTime = typeof simulatedTakeoffTime === 'string' && simulatedTakeoffTime
      ? simulatedTakeoffTime
      : triggeredAt;

    const flight = await createFlight({
      passengerId,
      passengerName: passenger.name,
      groupId: passenger.groupId,
      departureLocation: passenger.currentLocation,
      departureLatitude: passenger.currentLatitude,
      departureLongitude: passenger.currentLongitude,
      routeDirection: routeDirection as RouteDirection,
      takeoffTime,
      clientTimeZone: typeof clientTimeZone === 'string' ? clientTimeZone.slice(0, 80) : undefined,
    });
    const consentAt = typeof req.body.researchConsentAt === 'string'
      ? req.body.researchConsentAt
      : new Date().toISOString();
    await stampResearchConsent(flight.notionId, consentAt).catch(() => {});

    if (typeof idPhotoBase64 === 'string' && idPhotoBase64.startsWith('data:image/')) {
      try {
        if (isNotionConfigured() && !flight.notionId.startsWith('mem_')) {
          flight.idPhotoUrl = await attachIdPhotoToPage(flight.notionId, idPhotoBase64);
        } else {
          applyMemIdPhoto(passengerId, idPhotoBase64);
          flight.idPhotoUrl = idPhotoBase64;
        }
      } catch (err) {
        console.warn('[takeoff id photo]', err);
      }
    }

    const groupFlights = await getGroupFlights(passenger.groupId);
    const depPlace = parseDisplayLocation(flight.departureLocation);
    const [socialCue, depLocal, sleepNotes, previousStory] = await Promise.all([
      resolveSocialCueWithBudget(
        {
          passengerId,
          passengerName: passenger.name,
          departureLocation: flight.departureLocation,
          departureLatitude: flight.departureLatitude,
          departureLongitude: flight.departureLongitude,
          arrivalLocation: null,
          arrivalLatitude: null,
          arrivalLongitude: null,
          routeDirection: flight.routeDirection,
          takeoffTime: flight.takeoffTime,
          landingTime: null,
          flightProgress: 0,
          phase: 'takeoff',
        },
        groupFlights
      ),
      fetchLocalContext({
        cityName: depPlace.cityName,
        countryName: depPlace.countryName,
        countryIso: resolveCountryIso(
          flight.departureLatitude,
          flight.departureLongitude,
          flight.departureLocation
        ),
        latitude: flight.departureLatitude,
        longitude: flight.departureLongitude,
      }).catch(() => null),
      loadPassengerSleepNotes(passengerId).catch(() => []),
      withTimeout(loadPreviousArrivalStory(flight), 3_000, () => null).catch(() => null),
    ]);
    const sleepGuidance = formatSleepGuidancePrompt(sleepNotes);

    const calibration = await loadReviewCalibration();
    const takeoffBroadcast = await generateBroadcastWithBudget(
      {
        phase: 'takeoff',
        passengerName: passenger.name,
        departureLocation: flight.departureLocation,
        arrivalLocation: null,
        narrativeRegion: 'departure_clouds',
        flightDurationMinutes: null,
        flightProgress: 0,
        estimatedDistanceKm: null,
        routeDirection: flight.routeDirection,
        style: broadcastStyle as BroadcastStyle,
        localContext: depLocal,
        locale: locale === 'en' ? 'en' : 'zh',
        reviewCalibration: calibration.takeoff || undefined,
        sleepGuidance: sleepGuidance || undefined,
        previousStory: previousStory?.text,
      },
      () => fallbackCaptainBroadcast(
        'takeoff',
        passenger.name,
        flight.departureLocation,
        null,
        flight.routeDirection,
        null,
        '',
        depLocal,
        locale === 'en' ? 'en' : 'zh',
        sleepNotes,
        previousStory?.text
      )
    );

    const [_, speechAudioBase64] = await Promise.all([
      updateFlight(flight.notionId, {
        takeoffBroadcastStyle: broadcastStyle as BroadcastStyle,
        takeoffBroadcast,
        socialCueType: socialCue.cueType,
        socialCueText: socialCue.cueText,
        relatedPassenger: socialCue.relatedPassenger ?? '',
      }),
      generateSpeechWithBudget(takeoffBroadcast, broadcastStyle as BroadcastStyle, TAKEOFF_SPEECH_SPEED),
    ]);

    res.json({
      flight: {
        ...flight,
        takeoffBroadcastStyle: broadcastStyle as BroadcastStyle,
        takeoffBroadcast,
        socialCueType: socialCue.cueType,
        socialCueText: socialCue.cueText,
        relatedPassenger: socialCue.relatedPassenger,
      },
      speechAudioBase64,
      socialTakeaway: '',
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// ── POST /api/flight/land ─────────────────────────────────────────────────────

app.post('/api/flight/land', async (req, res) => {
  const triggeredAt = new Date().toISOString();
  try {
    const {
      passengerId,
      name = '',
      groupId = '',
      broadcastStyle = 'formal_captain',
      simulatedDurationMinutes,
      simulatedLandingTime,
      locale = 'en',
    } = req.body;
    if (!passengerId) { res.status(400).json({ error: 'Passenger ID required.' }); return; }

    const { passenger } = await getOrCreatePassenger(passengerId, name, groupId);
    const activeFlight = await getActiveFlight(passengerId);

    if (!activeFlight) {
      res.status(404).json({ error: 'no_active_flight', message: 'No active flight found.' });
      return;
    }

    const simMinutes = typeof simulatedDurationMinutes === 'number' && simulatedDurationMinutes > 0
      ? Math.round(simulatedDurationMinutes)
      : null;
    const landingTime = typeof simulatedLandingTime === 'string' && simulatedLandingTime
      ? simulatedLandingTime
      : simMinutes
        ? new Date(new Date(activeFlight.takeoffTime).getTime() + simMinutes * 60000).toISOString()
        : triggeredAt;
    const sleepOpportunityMinutes = Math.max(0, Math.round(
      (new Date(landingTime).getTime() - new Date(activeFlight.takeoffTime).getTime()) / 60000 * 100
    ) / 100);
    const durationMinutes = Math.max(1, Math.round(
      (new Date(landingTime).getTime() - new Date(activeFlight.takeoffTime).getTime()) / 60000
    ));
    const distanceKm = calculateFlightDistance(durationMinutes);
    const progress = 100;
    const region = getNarrativeRegion(progress);

    const destinations = await getAvailableDestinations();
    const arrival = findArrivalDestination(
      activeFlight.departureLatitude,
      activeFlight.departureLongitude,
      distanceKm,
      activeFlight.routeDirection,
      destinations,
      activeFlight.departureLocation
    );

    const arrPlace = parseDisplayLocation(arrival.displayName);
    const [groupFlights, arrLocal] = await Promise.all([
      getGroupFlights(passenger.groupId),
      fetchLocalContext({
        cityName: arrival.city || arrPlace.cityName,
        countryName: arrival.country || arrPlace.countryName,
        countryIso: arrival.countryIso,
        latitude: arrival.latitude,
        longitude: arrival.longitude,
      }).catch(() => null),
    ]);
    const socialCue = await resolveSocialCueWithBudget(
      {
        passengerId,
        passengerName: passenger.name,
        departureLocation: activeFlight.departureLocation,
        departureLatitude: activeFlight.departureLatitude,
        departureLongitude: activeFlight.departureLongitude,
        arrivalLocation: arrival.displayName,
        arrivalLatitude: arrival.latitude,
        arrivalLongitude: arrival.longitude,
        routeDirection: activeFlight.routeDirection,
        takeoffTime: activeFlight.takeoffTime,
        landingTime,
        flightProgress: 100,
        phase: 'landing',
      },
      groupFlights
    );

    const useMorningVoice = locale !== 'en' || req.body?.deferArrivalVoice === true;

    const broadcastFallback = () => fallbackCaptainBroadcast(
      'landing',
      passenger.name,
      activeFlight.departureLocation,
      arrival.displayName,
      activeFlight.routeDirection,
      durationMinutes,
      '',
      arrLocal,
      locale === 'en' ? 'en' : 'zh'
    );

    const captainBroadcast = useMorningVoice
      ? ''
      : await generateBroadcastWithBudget(
          {
            phase: 'landing',
            passengerName: passenger.name,
            departureLocation: activeFlight.departureLocation,
            arrivalLocation: arrival.displayName,
            narrativeRegion: region,
            flightDurationMinutes: durationMinutes,
            flightProgress: 100,
            estimatedDistanceKm: distanceKm,
            routeDirection: activeFlight.routeDirection,
            style: broadcastStyle as BroadcastStyle,
            localContext: arrLocal,
            locale: 'en',
            reviewCalibration: (await loadReviewCalibration()).landing || undefined,
          },
          broadcastFallback
        );

    const [_, speechAudioBase64] = await Promise.all([
      updateFlight(activeFlight.notionId, {
        status: 'landed',
        landingTime,
        flightDurationMinutes: durationMinutes,
        sleepOpportunityMinutes,
        estimatedFlightDistanceKm: Math.round(distanceKm),
        arrivalLocation: arrival.displayName,
        arrivalLatitude: arrival.latitude,
        arrivalLongitude: arrival.longitude,
        ...(useMorningVoice ? {} : { captainBroadcast }),
        socialCueType: socialCue.cueType,
        socialCueText: socialCue.cueText,
        relatedPassenger: socialCue.relatedPassenger ?? '',
      }),
      useMorningVoice ? Promise.resolve(null) : generateSpeechWithBudget(captainBroadcast, broadcastStyle as BroadcastStyle),
    ]);

    removeLandingRemindersForFlight(activeFlight.passengerId, activeFlight.flightId)
      .catch(logReminderCleanup);

    // 中文早晨語音與對齊的風景改由 /api/arrival-voice 在下降過程中生成。
    // 英文維持原本降落當下背景生圖。
    if (!useMorningVoice) {
      runInBackground(`scenery ${activeFlight.flightId}`, async () => {
        const result = await generateSceneryForLanding({
          flightId: activeFlight.flightId,
          passengerId: activeFlight.passengerId,
          passengerName: activeFlight.passengerName,
          groupId: passenger.groupId,
          arrivalLocation: arrival.displayName,
          landingTime,
          timezone: arrival.timezone,
        });
        if (result.error) {
          console.error(`[scenery] ${activeFlight.flightId} 降落背景生圖失敗：${result.error}`);
        }
      });
    }

    res.json({
      flight: {
        ...activeFlight,
        status: 'landed',
        landingTime,
        flightDurationMinutes: durationMinutes,
        sleepOpportunityMinutes,
        estimatedFlightDistanceKm: Math.round(distanceKm),
        arrivalLocation: arrival.displayName,
        arrivalLatitude: arrival.latitude,
        arrivalLongitude: arrival.longitude,
        flightProgress: 100,
        narrativeRegion: 'arrival_harbor',
        captainBroadcast,
        socialCueType: socialCue.cueType,
        socialCueText: socialCue.cueText,
        relatedPassenger: socialCue.relatedPassenger,
      },
      landingScenery: null,
      speechAudioBase64,
      socialTakeaway: '',
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

function cityKey(location: string | null | undefined): string {
  return String(location || '').split(',')[0].trim().toLocaleLowerCase();
}

async function landingJourneyHints(flight: {
  flightId: string;
  passengerId: string;
  groupId: string;
  arrivalLocation: string | null;
}): Promise<{ previousArrival: string | null; returnVisit: boolean; visitCount: number }> {
  const city = cityKey(flight.arrivalLocation);
  let hops: Array<{
    flightId: string;
    passengerId: string;
    status: string;
    arrivalLocation: string | null;
    landingTime: string | null;
    takeoffTime: string;
  }> = [];
  try {
    if (flight.groupId) {
      hops = (await getGroupFlights(flight.groupId, 48)).filter(
        (item) => item.passengerId === flight.passengerId && item.status === 'landed'
      );
    }
  } catch {
    hops = [];
  }
  if (!hops.length) {
    const last = await getLastLandedFlight(flight.passengerId).catch(() => null);
    if (last) hops = [last];
  }
  hops.sort((a, b) => {
    const ta = Date.parse(a.landingTime || a.takeoffTime || '') || 0;
    const tb = Date.parse(b.landingTime || b.takeoffTime || '') || 0;
    return tb - ta;
  });
  const others = hops.filter((item) => item.flightId !== flight.flightId);
  const previousArrival = others[0]?.arrivalLocation || null;
  const priorSame = others.filter((item) => city && cityKey(item.arrivalLocation) === city).length;
  return {
    previousArrival,
    returnVisit: priorSame > 0,
    visitCount: priorSame + 1,
  };
}

// 下降過程中生成：當地早晨語音、對齊的風景，以及同一段話的語音檔。
app.post('/api/arrival-voice', async (req, res) => {
  try {
    const flightId = String(req.body?.flightId || '');
    const broadcastStyle = (req.body?.broadcastStyle || 'formal_captain') as BroadcastStyle;
    if (!flightId) { res.status(400).json({ error: 'Flight ID required.' }); return; }
    const flight = await getFlightByFlightId(flightId);
    if (!flight?.arrivalLocation) { res.status(404).json({ error: 'No landed flight found.' }); return; }

    const parts = flight.arrivalLocation.split(',').map((s) => s.trim()).filter(Boolean);
    const city = parts[0] || flight.arrivalLocation;
    const country = parts.length >= 2 ? parts[parts.length - 1] : city;
    const known = CITIES.find((item) => item.displayName === flight.arrivalLocation);
    const local = flight.arrivalLatitude != null && flight.arrivalLongitude != null
      ? await fetchLocalContext({
          cityName: known?.city || city,
          countryName: known?.country || country,
          countryIso: known?.countryIso || resolveCountryIso(
            flight.arrivalLatitude,
            flight.arrivalLongitude,
            flight.arrivalLocation
          ),
          latitude: flight.arrivalLatitude,
          longitude: flight.arrivalLongitude,
        }).catch(() => null)
      : null;

    const landingCalibration = (await loadReviewCalibration()).landing;
    const [journey, previousStory] = await Promise.all([
      landingJourneyHints(flight),
      withTimeout(loadPreviousArrivalStory(flight), 3_000, () => null).catch(() => {
        console.warn('[arrival story] lookup unavailable; continuing without a story');
        return null;
      }),
    ]);
    const morning = await generateMorningArrival({
      locale: req.body?.locale === 'zh' ? 'zh' : 'en',
      country: known?.country || country,
      city: known?.city || city,
      countryIso: known?.countryIso || local?.countryIso,
      localGreeting: local?.morningGreeting,
      weatherSummary: local?.weatherSummary,
      localTimeLabel: local?.localTimeLabel,
      reviewCalibration: landingCalibration || undefined,
      departureLocation: flight.departureLocation,
      flightDurationMinutes: flight.flightDurationMinutes,
      previousArrival: journey.previousArrival,
      previousStory: previousStory?.text,
      returnVisit: journey.returnVisit,
      visitCount: journey.visitCount,
      cultureNote: local?.culture,
      placeLabel: flight.arrivalLocation,
    });
    const [speechAudioBase64] = await Promise.all([
      generateSpeechWithBudget(morning.voiceText, broadcastStyle),
      updateFlight(flight.notionId, { captainBroadcast: morning.voiceText }).catch(() => null),
      generateSceneryForLanding({
        flightId: flight.flightId,
        passengerId: flight.passengerId,
        passengerName: flight.passengerName,
        groupId: flight.groupId,
        arrivalLocation: flight.arrivalLocation,
        landingTime: flight.landingTime,
        timezone: known?.timezone,
        alignedPrompt: morning.imagePrompt,
      }),
    ]);
    res.json({ text: morning.voiceText, speechAudioBase64, imagePrompt: morning.imagePrompt });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// 降落實際播出的機長廣播。起飛廣播在 /api/flight/takeoff 已寫入 Takeoff Broadcast。
app.post('/api/flight/captain-broadcast', async (req, res) => {
  try {
    const passengerId = String(req.body?.passengerId || '');
    const flightId = String(req.body?.flightId || '');
    const captainBroadcast = typeof req.body?.captainBroadcast === 'string' ? req.body.captainBroadcast.trim() : '';
    if (!passengerId || !flightId || !captainBroadcast) {
      res.status(400).json({ error: 'Passenger, flight, and announcement required.' }); return;
    }
    const flight = await getLastLandedFlight(passengerId);
    if (!flight || flight.flightId !== flightId) {
      res.status(404).json({ error: 'Landed flight not found.' }); return;
    }
    await updateFlight(flight.notionId, { captainBroadcast: captainBroadcast.slice(0, 2000) });
    res.json({ ok: true, flightId });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// Optional self-report. The timed window interval remains separate from time actually slept.
app.post('/api/flight/sleep-report', async (req, res) => {
  try {
    const { passengerId, flightId, selfReportedSleepMinutes, sleepQuality, moodAfter: moodAfterRaw } = req.body;
    const minutes = selfReportedSleepMinutes === '' || selfReportedSleepMinutes == null
      ? null : Number(selfReportedSleepMinutes);
    const quality = sleepQuality === '' || sleepQuality == null ? null : Number(sleepQuality);
    const moodAfter = moodAfterRaw === '' || moodAfterRaw == null ? null : Number(moodAfterRaw);
    if (typeof passengerId !== 'string' || !passengerId || typeof flightId !== 'string' || !flightId) {
      res.status(400).json({ error: 'Passenger and flight ID required.' }); return;
    }
    if (minutes === null && quality === null && moodAfter === null) {
      res.status(400).json({ error: 'Complete at least one sleep report field.' }); return;
    }
    if (minutes !== null && (!Number.isFinite(minutes) || minutes < 0 || minutes > 1440)) {
      res.status(400).json({ error: 'Sleep minutes must be between 0 and 1440.' }); return;
    }
    if (quality !== null && (!Number.isInteger(quality) || quality < 1 || quality > 5)) {
      res.status(400).json({ error: 'Sleep quality must be between 1 and 5.' }); return;
    }
    if (moodAfter !== null && (!Number.isInteger(moodAfter) || moodAfter < 0 || moodAfter > 100)) {
      res.status(400).json({ error: 'Mood must be between 0 and 100.' }); return;
    }
    const flight = await getLastLandedFlight(passengerId);
    if (!flight || flight.flightId !== flightId) {
      res.status(404).json({ error: 'Landed flight not found.' }); return;
    }
    await updateFlight(flight.notionId, {
      ...(minutes === null ? {} : { selfReportedSleepMinutes: minutes }),
      ...(quality === null ? {} : { sleepQuality: quality }),
      ...(moodAfter === null ? {} : { moodAfter }),
    });
    res.json({ ok: true, flightId });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// ── GET /api/flight/progress ──────────────────────────────────────────────────

app.get('/api/flight/progress', async (req, res) => {
  try {
    const passengerId = req.query.passengerId as string;
    if (!passengerId) { res.status(400).json({ error: '請提供 passengerId。' }); return; }

    const flight = await getActiveFlight(passengerId);
    if (!flight) {
      const flightId = typeof req.query.flightId === 'string' ? req.query.flightId : '';
      const landed = await getLastLandedFlight(passengerId);
      res.json({
        activeFlight: null,
        lastLandedFlight: flightId
          ? (landed?.flightId === flightId ? landed : null)
          : landed,
      });
      return;
    }

    const progress = calculateFlightProgress(flight.takeoffTime);
    const region = getNarrativeRegion(progress);
    res.json({ activeFlight: { ...flight, flightProgress: progress, narrativeRegion: region } });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// ── GET /api/board ────────────────────────────────────────────────────────────

app.get('/api/board', async (req, res) => {
  try {
    const groupId = req.query.groupId as string;
    if (!groupId) { res.status(400).json({ error: '請提供 groupId。' }); return; }

    const flights = await getGroupBoardFlights(groupId);
    const enriched = flights.map((f) => {
      if (f.status !== 'in_flight') return f;
      const progress = calculateFlightProgress(f.takeoffTime);
      const region = getNarrativeRegion(progress);
      return {
        ...f,
        arrivalLocation: null,
        arrivalLatitude: null,
        arrivalLongitude: null,
        landingTime: null,
        flightDurationMinutes: null,
        estimatedFlightDistanceKm: null,
        captainBroadcast: null,
        flightProgress: progress,
        narrativeRegion: region,
      };
    });
    res.json({ flights: enriched });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

app.get('/api/tracking', async (req, res) => {
  try {
    const groupId = normalizeGroupId(String(req.query.groupId || '0001'));
    const flights = await listTrackingFlights(groupId, { includeResearchDetails: groupId === '0001' });
    res.json({
      groupId,
      timezone: TRACKING_TZ,
      startDate: STUDY_START_DATE,
      dayCount: trackingDayCount(flights),
      flights,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// ── GET /api/scenery ──────────────────────────────────────────────────────────
// 唯讀：依 flightId 取降落風景（供小隊看板查看隊友的降落風景圖）

app.post('/api/scenery/preview', async (req, res) => {
  try {
    if (!openAiApiKey()) {
      res.status(503).json({ error: 'OPENAI_API_KEY is not configured.' });
      return;
    }
    const city = String(req.body?.city || '').trim();
    const country = String(req.body?.country || city).trim();
    const displayName = String(req.body?.displayName || city).trim();
    if (!city) {
      res.status(400).json({ error: 'City required.' });
      return;
    }
    const result = await generateLandingScenery(
      city,
      country || city,
      displayName || city,
      `preview-${Date.now()}`,
      {
        landingTime: new Date().toISOString(),
        timezone: typeof req.body?.timezone === 'string' ? req.body.timezone : null,
      }
    );
    if (!result) {
      res.status(502).json({ error: 'Image generation failed.' });
      return;
    }
    res.json({
      imageUrl: `data:${result.contentType};base64,${result.imageBuffer.toString('base64')}`,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

app.get('/api/scenery', async (req, res) => {
  try {
    const flightId = req.query.flightId as string;
    if (!flightId) { res.status(400).json({ error: 'Flight ID required.' }); return; }
    const scenery = await getLandscapeByFlightId(flightId);
    res.json({ scenery });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// ── GET /api/scenery-image ────────────────────────────────────────────────────
// 同源代理降落風景圖：Notion 檔案是 S3 簽名網址、沒有 CORS 標頭，
// 前端 DOM 擷取（html2canvas）讀不到跨域 pixel，改由伺服器抓回再轉送。

app.get('/api/scenery-image', async (req, res) => {
  try {
    const flightId = req.query.flightId as string;
    if (!flightId) { res.status(400).json({ error: 'Flight ID required.' }); return; }
    const scenery = await getLandscapeByFlightId(flightId);
    const imageUrl = scenery?.imageUrl;
    if (!imageUrl) { res.status(404).json({ error: 'Arrival image not found.' }); return; }

    if (imageUrl.startsWith('data:')) {
      const match = /^data:([^;,]+)?(;base64)?,(.*)$/.exec(imageUrl);
      if (!match) { res.status(500).json({ error: 'Unexpected image format.' }); return; }
      const buffer = match[2]
        ? Buffer.from(match[3], 'base64')
        : Buffer.from(decodeURIComponent(match[3]), 'utf8');
      res.setHeader('Content-Type', match[1] || 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(buffer);
      return;
    }

    const upstream = await fetch(imageUrl);
    if (!upstream.ok) { res.status(502).json({ error: `Image download failed (${upstream.status}).` }); return; }
    res.setHeader('Content-Type', upstream.headers.get('content-type') ?? 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// ── GET /api/workshop ─────────────────────────────────────────────────────────

app.get('/api/workshop', async (_req, res) => {
  try {
    const activeFlights = await getAllActiveFlights();
    const groupIds = new Set(activeFlights.map((f) => f.groupId));

    const regionCounts: Partial<Record<NarrativeRegion, number>> = {};
    for (const f of activeFlights) {
      const progress = calculateFlightProgress(f.takeoffTime);
      const region = getNarrativeRegion(progress);
      regionCounts[region] = (regionCounts[region] ?? 0) + 1;
    }

    const mostCommonRegion = Object.entries(regionCounts)
      .sort((a, b) => b[1] - a[1])[0]?.[0] as NarrativeRegion | undefined;

    res.json({
      summary: {
        activeGroupCount: groupIds.size,
        totalInFlightCount: activeFlights.length,
        totalLandedCount: null,
        mostCommonRegion: mostCommonRegion ?? null,
      },
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// ── POST /api/broadcast/speech ────────────────────────────────────────────────

app.post('/api/broadcast/speech', async (req, res) => {
  try {
    const { text, style, speed } = req.body;
    if (!text || typeof text !== 'string' || !text.trim()) {
      res.status(400).json({ error: 'Announcement text required.' });
      return;
    }
    const pace = typeof speed === 'number' ? speed : 1;
    const audio = await generateBroadcastSpeech(text.trim(), style as BroadcastStyle | undefined, pace);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(audio);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Speech generation failed' });
  }
});

// ── GET /api/approach-voice ───────────────────────────────────────────────────
// 開窗降落那句短廣播：生成一次後留在記憶體，前端預載後可在手勢當下同步播放

const APPROACH_VOICE_TEXT = { en: 'Passengers, we are about to land.', zh: '各位旅客，我們即將降落。' };
const approachVoiceCache = new Map<string, Buffer>();
const approachVoiceJobs = new Map<string, Promise<Buffer>>();

app.get('/api/approach-voice', async (req, res) => {
  const locale = req.query.locale === 'zh' ? 'zh' : 'en';
  if (!openAiApiKey()) {
    res.status(404).json({ error: 'OPENAI_API_KEY is not configured.' });
    return;
  }
  try {
    if (!approachVoiceCache.has(locale)) {
      let job = approachVoiceJobs.get(locale);
      if (!job) {
        job = generateBroadcastSpeech(APPROACH_VOICE_TEXT[locale], 'formal_captain');
        approachVoiceJobs.set(locale, job);
      }
      approachVoiceCache.set(locale, await job);
      approachVoiceJobs.delete(locale);
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(approachVoiceCache.get(locale));
  } catch (err) {
    approachVoiceJobs.delete(locale);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Speech generation failed' });
  }
});

// ── POST /api/scenery/backfill ────────────────────────────────────────────────

app.post('/api/scenery/backfill', async (req, res) => {
  try {
    const { flightIds, force } = req.body as { flightIds?: string[]; force?: boolean };
    if (!Array.isArray(flightIds) || flightIds.length === 0) {
      res.status(400).json({ error: 'Flight IDs array required.' });
      return;
    }
    if (flightIds.length > 10) {
      res.status(400).json({ error: 'Limit: 10 at a time.' });
      return;
    }
    const results = await backfillSceneryForFlights(flightIds, { force: !!force });
    res.json({ results });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// ── 心理師快速測試：不走完整體驗，也不寫入 Flight Log 主庫 ────────────────

const REVIEW_DIRECTIONS = new Set([
  'eastbound', 'westbound', 'northbound', 'southbound',
  'northeast', 'northwest', 'southeast', 'southwest',
]);

function parseReviewDirection(value: unknown): RouteDirection {
  const key = String(value || 'eastbound');
  return (REVIEW_DIRECTIONS.has(key) ? key : 'eastbound') as RouteDirection;
}

app.get('/review', (_req, res) => {
  res.sendFile(join(process.cwd(), 'public', 'review.html'));
});

app.get('/tracking', (_req, res) => {
  res.sendFile(join(process.cwd(), 'public', 'tracking.html'));
});

function reviewClient(req: express.Request, sample: Parameters<typeof toReviewClient>[0]) {
  return toReviewClient(sample, reviewAccountFromRequest(req));
}

app.get('/api/review/me', (req, res) => {
  const account = reviewAccountFromRequest(req);
  res.json({ account });
});

app.post('/api/review/register', async (req, res) => {
  try {
    const account = await registerReviewAccount(String(req.body?.account || ''), String(req.body?.password || ''));
    setReviewAccountCookie(res, account);
    res.json({ account });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Registration failed' });
  }
});

app.post('/api/review/login', async (req, res) => {
  try {
    const account = await loginReviewAccount(String(req.body?.account || ''), String(req.body?.password || ''));
    setReviewAccountCookie(res, account);
    res.json({ account });
  } catch (err) {
    res.status(401).json({ error: err instanceof Error ? err.message : 'Sign-in failed' });
  }
});

app.post('/api/review/logout', (_req, res) => {
  clearReviewAccountCookie(res);
  res.json({ account: null });
});

app.get('/api/review/samples', async (req, res) => {
  try {
    const [samples, review, live] = await Promise.all([
      listReviewSamples(80),
      getReviewStoreStatus(),
      listRecentLiveFlights(32)
        .then((flights) => ({ flights, flightsError: '' }))
        .catch((err) => {
          console.error('[review] live flights', err);
          return {
            flights: [] as Awaited<ReturnType<typeof listRecentLiveFlights>>,
            flightsError: err instanceof Error ? err.message : 'Could not read live flights',
          };
        }),
    ]);
    const overlays = new Map(
      samples.filter(isLiveOverlaySample).map((item) => [item.sampleId, item])
    );
    const labSamples = samples.filter((item) => !isLiveOverlaySample(item));
    const account = reviewAccountFromRequest(req);
    res.json({
      samples: labSamples.map((item) => reviewClient(req, item)),
      flights: live.flights.map((flight) => {
        const overlay = overlays.get(liveOverlaySampleId(flight.flightId));
        const comments = overlay?.comments || '';
        return {
          ...flight,
          comments,
          ratings: parseReviewEntries(comments),
          myScore: scoreForAccount(comments, account),
          textScore: overlay?.textScore ?? null,
          reviewer: overlay?.reviewer || '',
        };
      }),
      flightsError: live.flightsError,
      ...review,
      openaiReady: Boolean(openAiApiKey()),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Could not load test content' });
  }
});

app.get('/api/review/image', async (req, res) => {
  try {
    const sampleId = String(req.query.sampleId || '');
    if (!sampleId) {
      res.status(400).json({ error: 'Sample ID required.' });
      return;
    }
    const image = await loadReviewImage(sampleId);
    if (!image) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(404).json({ error: 'Image not found.' });
      return;
    }
    res.setHeader('Content-Type', image.contentType);
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.send(image.buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Image could not be loaded' });
  }
});

app.get('/api/review/preview', (req, res) => {
  try {
    const fromLocation = String(req.query.fromLocation || '').trim();
    const toLocation = String(req.query.toLocation || '').trim();
    if (toLocation) {
      res.json({ route: globeHop(fromLocation, toLocation) });
      return;
    }
    const routeDirection = parseReviewDirection(req.query.routeDirection);
    const durationMinutes = Number(req.query.durationMinutes) || 90;
    const rawHour = req.query.landingHour;
    const landingHour = rawHour === '' || rawHour == null || Number(rawHour) < 0
      ? null
      : Math.max(0, Math.min(23, Number(rawHour)));
    const route = simulateRoute(routeDirection, durationMinutes, landingHour, fromLocation);
    res.json({ route: globePoints(route) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Route preview failed' });
  }
});

app.post('/api/review/generate', async (req, res) => {
  try {
    const kind = String(req.body?.kind || '');
    if (!['flight', 'takeoff', 'landing', 'scenery'].includes(kind)) {
      res.status(400).json({ error: 'Select flight or image generation.' });
      return;
    }

    const parseHour = (value: unknown) => (
      value === '' || value == null || Number(value) < 0
        ? null
        : Math.max(0, Math.min(23, Number(value)))
    );

    if (kind === 'scenery') {
      const current = await getReviewSample(String(req.body?.sampleId || ''));
      if (!current) {
        res.status(400).json({ error: 'Generate a takeoff and arrival sample first.' });
        return;
      }
      if (!openAiApiKey()) {
        res.status(400).json({ error: 'OPENAI_API_KEY is missing; image generation is unavailable.' });
        return;
      }
      const route = simulateRoute(
        parseReviewDirection(current.routeDirection),
        current.durationMinutes,
        current.landingHour,
        current.departureLocation
      );
      const generated = await withTimeout(
        generateLandingScenery(
          route.arrivalCity,
          route.arrivalCountry,
          route.arrivalLocation,
          current.sampleId,
          {
            landingTime: route.landingTime,
            timezone: route.arrivalTimezone,
            alignedPrompt: current.imagePrompt,
          }
        ),
        90_000,
        () => null
      );
      if (!generated) {
        res.status(504).json({ error: 'Image generation timed out or failed. Please retry.', sample: reviewClient(req, current) });
        return;
      }
      const imageUrl = await attachReviewImage(
        current,
        generated.imageBuffer,
        generated.filename,
        generated.contentType
      );
      const sample = await updateReviewSample(current.sampleId, {
        imagePrompt: generated.imagePrompt,
        imageUrl,
        phase: 'scenery',
      });
      res.json({
        sample: reviewClient(req, sample),
        route: globeHop(current.departureLocation, current.arrivalLocation || route.arrivalLocation),
        review: await getReviewStoreStatus(),
      });
      return;
    }

    const routeDirection = parseReviewDirection(req.body?.routeDirection);
    const durationMinutes = Number(req.body?.durationMinutes) || 90;
    const landingHour = parseHour(req.body?.landingHour);
    const fromLocation = String(req.body?.fromLocation || '').trim();
    const route = simulateRoute(routeDirection, durationMinutes, landingHour, fromLocation);
    const origin = findOriginByLocation(fromLocation);

    let sample = await createReviewSample({
      routeDirection,
      durationMinutes: route.durationMinutes,
      landingHour,
      departureLocation: route.departureLocation,
      arrivalLocation: route.arrivalLocation,
      phase: 'draft',
    });

    const depLocal = await localContextFor(
      origin.city,
      origin.country,
      origin.countryIso,
      route.departureLatitude, route.departureLongitude,
      route.departureLocation, null
    );
    const arrLocal = await localContextFor(
      route.arrivalCity, route.arrivalCountry, route.arrivalIso,
      route.arrivalLatitude, route.arrivalLongitude,
      route.arrivalLocation, landingHour
    );
    const calibration = await loadReviewCalibration();

    if (kind === 'takeoff') {
      const takeoffBroadcast = await generateBroadcastWithBudget(
        {
          phase: 'takeoff',
          passengerName: 'passenger',
          departureLocation: route.departureLocation,
          arrivalLocation: null,
          narrativeRegion: 'departure_clouds',
          flightDurationMinutes: null,
          flightProgress: 0,
          estimatedDistanceKm: null,
          routeDirection,
          style: 'formal_captain',
          localContext: depLocal,
          locale: 'en',
          reviewCalibration: calibration.takeoff || undefined,
        },
        () => fallbackCaptainBroadcast(
          'takeoff', 'passenger', route.departureLocation, null, routeDirection, null,
          '', depLocal, 'en'
        )
      );
      sample = await updateReviewSample(sample.sampleId, { takeoffBroadcast, phase: 'takeoff' });
      res.json({ sample: reviewClient(req, sample), route: globePoints(route), review: await getReviewStoreStatus() });
      return;
    }

    if (kind === 'landing') {
      const morning = await generateMorningArrival({
        locale: 'en',
        country: route.arrivalCountry,
        city: route.arrivalCity,
        countryIso: route.arrivalIso || arrLocal?.countryIso,
        localGreeting: arrLocal?.morningGreeting,
        weatherSummary: arrLocal?.weatherSummary,
        localTimeLabel: arrLocal?.localTimeLabel,
        reviewCalibration: calibration.landing || undefined,
        departureLocation: route.departureLocation,
        flightDurationMinutes: route.durationMinutes,
        cultureNote: arrLocal?.culture,
        placeLabel: route.arrivalLocation,
      });
      sample = await updateReviewSample(sample.sampleId, {
        landingBroadcast: morning.voiceText,
        imagePrompt: morning.imagePrompt,
        arrivalLocation: route.arrivalLocation,
        phase: 'landing',
      });
      res.json({ sample: reviewClient(req, sample), route: globePoints(route), review: await getReviewStoreStatus() });
      return;
    }

    const [takeoffBroadcast, morning] = await Promise.all([
      generateBroadcastWithBudget(
        {
          phase: 'takeoff',
          passengerName: 'passenger',
          departureLocation: route.departureLocation,
          arrivalLocation: null,
          narrativeRegion: 'departure_clouds',
          flightDurationMinutes: null,
          flightProgress: 0,
          estimatedDistanceKm: null,
          routeDirection,
          style: 'formal_captain',
          localContext: depLocal,
          locale: 'en',
          reviewCalibration: calibration.takeoff || undefined,
        },
        () => fallbackCaptainBroadcast(
          'takeoff', 'passenger', route.departureLocation, null, routeDirection, null,
          '', depLocal, 'en'
        )
      ),
      generateMorningArrival({
        locale: 'en',
        country: route.arrivalCountry,
        city: route.arrivalCity,
        countryIso: route.arrivalIso || arrLocal?.countryIso,
        localGreeting: arrLocal?.morningGreeting,
        weatherSummary: arrLocal?.weatherSummary,
        localTimeLabel: arrLocal?.localTimeLabel,
        reviewCalibration: calibration.landing || undefined,
        departureLocation: route.departureLocation,
        flightDurationMinutes: route.durationMinutes,
        cultureNote: arrLocal?.culture,
        placeLabel: route.arrivalLocation,
      }),
    ]);

    sample = await updateReviewSample(sample.sampleId, {
      takeoffBroadcast,
      landingBroadcast: morning.voiceText,
      imagePrompt: morning.imagePrompt,
      arrivalLocation: route.arrivalLocation,
      phase: 'landing',
    });

    const includeImage = Boolean(req.body?.includeImage);
    if (includeImage) {
      if (!openAiApiKey()) {
        res.json({
          sample: reviewClient(req, sample),
          route: globePoints(route),
          review: await getReviewStoreStatus(),
          warning: 'Text saved; image generation is unavailable because OpenAI is not configured.',
        });
        return;
      }
      const generated = await withTimeout(
        generateLandingScenery(
          route.arrivalCity,
          route.arrivalCountry,
          route.arrivalLocation,
          sample.sampleId,
          {
            landingTime: route.landingTime,
            timezone: route.arrivalTimezone,
            alignedPrompt: morning.imagePrompt,
          }
        ),
        90_000,
        () => null
      );
      if (!generated) {
        res.json({
          sample: reviewClient(req, sample),
          route: globePoints(route),
          review: await getReviewStoreStatus(),
          warning: 'Text saved. Image generation failed; please retry.',
        });
        return;
      }
      const imageUrl = await attachReviewImage(
        sample,
        generated.imageBuffer,
        generated.filename,
        generated.contentType
      );
      sample = await updateReviewSample(sample.sampleId, {
        imagePrompt: generated.imagePrompt,
        imageUrl,
        phase: 'scenery',
      });
    }

    res.json({ sample: reviewClient(req, sample), route: globePoints(route), review: await getReviewStoreStatus() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Generation failed' });
  }
});

app.post('/api/review/comment', async (req, res) => {
  try {
    const account = reviewAccountFromRequest(req);
    if (!account) {
      res.status(401).json({ error: 'Sign in to a review account first.' });
      return;
    }
    const sampleId = String(req.body?.sampleId || '');
    const source = String(req.body?.source || 'lab');
    const comment = String(req.body?.comment || '').trim();
    const rawScore = req.body?.textScore;
    const textScore = rawScore === '' || rawScore == null ? null : normalizeReviewScore(Number(rawScore));
    if (!sampleId) { res.status(400).json({ error: 'Select a sample first.' }); return; }
    if (!comment && !(Number.isFinite(textScore) && textScore >= 1)) {
      res.status(400).json({ error: 'Write a comment or choose a text rating.' });
      return;
    }
    if (source === 'live') {
      const flight = await getFlightByFlightId(sampleId);
      if (!flight) {
        res.status(404).json({ error: 'Live flight not found.' });
        return;
      }
      const overlay = await appendReviewComment(
        liveOverlaySampleId(flight.flightId),
        comment,
        account,
        textScore,
        {
          phase: 'landing',
          routeDirection: flight.routeDirection,
          durationMinutes: flight.flightDurationMinutes || 0,
          departureLocation: flight.departureLocation || '',
          arrivalLocation: flight.arrivalLocation || '',
          takeoffBroadcast: flight.takeoffBroadcast || '',
          landingBroadcast: flight.captainBroadcast || '',
        }
      );
      const comments = overlay.comments || '';
      res.json({
        sample: {
          source: 'live',
          sampleId: flight.flightId,
          flightId: flight.flightId,
          passengerName: flight.passengerName || '',
          phase: flight.status,
          routeDirection: flight.routeDirection || 'eastbound',
          durationMinutes: flight.flightDurationMinutes || 0,
          landingHour: null,
          departureLocation: flight.departureLocation || '',
          arrivalLocation: flight.arrivalLocation || '',
          takeoffBroadcast: flight.takeoffBroadcast || '',
          landingBroadcast: flight.captainBroadcast || '',
          hasImage: flight.status === 'landed',
          imageUrl: flight.status === 'landed'
            ? `/api/scenery-image?flightId=${encodeURIComponent(flight.flightId)}`
            : '',
          imagePrompt: '',
          comments,
          ratings: parseReviewEntries(comments),
          myScore: scoreForAccount(comments, account),
          textScore: overlay.textScore,
          reviewer: overlay.reviewer,
          generatedAt: flight.landingTime || flight.takeoffTime || flight.updatedAt || flight.createdAt || '',
        },
      });
      return;
    }
    const sample = await appendReviewComment(sampleId, comment, account, textScore);
    res.json({ sample: reviewClient(req, sample) });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Could not save feedback' });
  }
});

// ── POST /api/seed ────────────────────────────────────────────────────────────

app.post('/api/seed', async (_req, res) => {
  try {
    const result = await seedDestinations();
    res.json({
      message: `城市資料已在後台載入（${result.skipped} 筆），不需寫入 Notion。`,
      ...result,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Unknown error' });
  }
});

// ── Start ─────────────────────────────────────────────────────────────────────

if (!process.env.VERCEL) {
  const PORT = process.env.PORT ?? 3000;
  app.listen(PORT, () => {
    console.log(`✈  甦醒航班 server running → http://localhost:${PORT}`);
  });
}

export default app;
