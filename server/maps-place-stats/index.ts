// maps-place-stats — Edge Function Supabase untuk refresh real-time rating & jumlah ulasan Google Maps.
//
// Endpoint permanen HTTPS yang selalu aktif sehingga tombol Refresh Google Maps
// di Workflow -> Payroll tetap bekerja dari hosting statis (Telegram Cloud / preview bersama).
//
// Env function (Supabase Secrets, BUKAN di repo):
//   GOOGLE_MAPS_API_KEY — API Key Google Cloud dengan izin Places API (New).
//
// Deploy dengan verify_jwt=false agar dapat dipanggil langsung dari aplikasi.
// Catatan: Kunci API tidak pernah dikirim ke browser (selalu di sisi server / Edge Function).

const MAPS_API_KEY = (
  Deno.env.get('GOOGLE_MAPS_API_KEY') ||
  Deno.env.get('VITE_GOOGLE_MAPS_API_KEY') ||
  ''
).trim();

const MAPS_TARGET_PLACE = {
  query: 'Intika Gadget (Servis HP)',
  latitude: -6.8121471,
  longitude: 110.8423637,
  radiusMeters: 500.0,
  fallbackUrl:
    'https://www.google.com/maps/place/Intika+Gadget+(Servis+HP)/@-6.8123034,110.8419787,15z/data=!4m6!3m5!1s0x2e70c52dd2ca2039:0x89c4d0ccdb60b36c!8m2!3d-6.8121471!4d110.8423637!16s%2Fg%2F11tjvfbtd3',
};

const MAPS_FORCE_COOLDOWN_MS = 3 * 1000;
const MAPS_QUOTA_HELP_URL =
  'https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Cache-Control': 'no-store',
};

let lastCache: Record<string, unknown> | null = null;
let lastAttemptAt = 0;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function cleanText(raw: string, maxLen = 180): string {
  return String(raw || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

interface PlaceItem {
  id?: string;
  displayName?: { text?: string };
  location?: { latitude?: number; longitude?: number };
  rating?: number;
  userRatingCount?: number;
  googleMapsUri?: string;
}

function pickClosestPlace(places: PlaceItem[] | undefined, targetLat: number, targetLng: number): PlaceItem | null {
  if (!Array.isArray(places) || !places.length) return null;
  const distSq = (p: PlaceItem) => {
    const lat = p && p.location && typeof p.location.latitude === 'number' ? p.location.latitude : NaN;
    const lng = p && p.location && typeof p.location.longitude === 'number' ? p.location.longitude : NaN;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return Infinity;
    const dLat = lat - targetLat;
    const dLng = lng - targetLng;
    return dLat * dLat + dLng * dLng;
  };
  const named = places.filter((p) => String(p?.displayName?.text || '').toLowerCase().includes('intika'));
  const pool = named.length ? named : places;
  return pool.slice().sort((a, b) => distSq(a) - distSq(b))[0] || null;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    return json({ ok: false, error: 'Metode tidak didukung.' }, 405);
  }

  const url = new URL(req.url);
  if (url.searchParams.get('ping') === '1') {
    return json({
      ok: true,
      service: 'maps-place-stats',
      configured: Boolean(MAPS_API_KEY),
    });
  }

  if (!MAPS_API_KEY) {
    return json(
      {
        ok: false,
        error: 'Kunci Google Maps API belum diatur pada secret fungsi cloud (GOOGLE_MAPS_API_KEY).',
      },
      503,
    );
  }

  const now = Date.now();
  if (lastCache && now - lastAttemptAt < MAPS_FORCE_COOLDOWN_MS) {
    return json({ ...lastCache, cached: true });
  }
  lastAttemptAt = now;

  try {
    const upstream = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': MAPS_API_KEY,
        'X-Goog-FieldMask':
          'places.id,places.displayName,places.location,places.rating,places.userRatingCount,places.googleMapsUri',
        'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
      },
      body: JSON.stringify({
        textQuery: MAPS_TARGET_PLACE.query,
        languageCode: 'id',
        regionCode: 'ID',
        pageSize: 5,
        locationBias: {
          circle: {
            center: {
              latitude: MAPS_TARGET_PLACE.latitude,
              longitude: MAPS_TARGET_PLACE.longitude,
            },
            radius: MAPS_TARGET_PLACE.radiusMeters,
          },
        },
      }),
      signal: AbortSignal.timeout(10000),
    });

    const data = await upstream.json().catch(() => null) as {
      error?: { status?: string; message?: string };
      places?: PlaceItem[];
    } | null;

    if (!upstream.ok) {
      const apiStatus = data?.error?.status ? String(data.error.status) : '';
      const rawMsg = data?.error?.message ? String(data.error.message) : '';
      if (upstream.status === 429 || apiStatus === 'RESOURCE_EXHAUSTED') {
        return json(
          {
            ok: false,
            quotaExceeded: true,
            status: apiStatus || 'RESOURCE_EXHAUSTED',
            error: 'Kuota Google Maps sementara habis. Coba lagi nanti atau cek kuota API.',
            helpUrl: MAPS_QUOTA_HELP_URL,
          },
          429,
        );
      }
      if (upstream.status === 403 || apiStatus === 'PERMISSION_DENIED') {
        return json(
          {
            ok: false,
            status: apiStatus || 'PERMISSION_DENIED',
            error: 'Akses Google Maps API ditolak (cek izin Places API New & pembatasan kunci).',
          },
          403,
        );
      }
      return json(
        {
          ok: false,
          status: apiStatus || `HTTP_${upstream.status}`,
          error: rawMsg
            ? cleanText(rawMsg.replace(MAPS_API_KEY, '[redacted]'), 180)
            : 'Gagal mengambil data Google Maps.',
        },
        upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502,
      );
    }

    const place = pickClosestPlace(data?.places, MAPS_TARGET_PLACE.latitude, MAPS_TARGET_PLACE.longitude);
    if (!place) {
      return json({ ok: false, error: 'Lokasi Intika Gadget (Servis HP) tidak ditemukan di Google Maps.' }, 404);
    }

    const userRatingCount = Number.isFinite(Number(place.userRatingCount))
      ? Math.max(0, Math.round(Number(place.userRatingCount)))
      : null;
    const rating = Number.isFinite(Number(place.rating)) ? Number(place.rating) : null;
    const safeUrl =
      typeof place.googleMapsUri === 'string' &&
      /^https:\/\/(www\.)?(google\.com\/maps|maps\.google\.com|maps\.app\.goo\.gl)\b/i.test(place.googleMapsUri)
        ? place.googleMapsUri
        : MAPS_TARGET_PLACE.fallbackUrl;

    const payload = {
      ok: true,
      placeId: place.id || null,
      name: place.displayName?.text || MAPS_TARGET_PLACE.query,
      rating,
      userRatingCount,
      mapsUrl: safeUrl,
      fetchedAt: new Date(now).toISOString(),
      cached: false,
    };
    lastCache = payload;
    return json(payload);
  } catch {
    return json(
      { ok: false, error: 'Koneksi ke Google Maps timeout atau gagal. Silakan coba lagi.' },
      502,
    );
  }
});
