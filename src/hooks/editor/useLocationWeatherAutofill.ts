import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useGeolocation } from '@/hooks/useGeolocation';
import { dashboardAPI } from '@/lib/api-client';
import { isStillFilled, type FilledMetadata, type JournalMetadata } from '@/stores/journal-draft';

export function parseCoordinates(value: string): { lat: number; lng: number } | null {
  const match = value.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (!match) return null;

  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;

  return { lat, lng };
}

export interface UseLocationWeatherAutofillOptions {
  metadata: JournalMetadata;
  filled: FilledMetadata | null | undefined;
  fieldScope: 'full' | 'import-review';
  fill: (values: Partial<JournalMetadata>, body?: string) => void;
  onUpdate: (metadata: Partial<JournalMetadata>) => void;
  t: (key: string) => string;
  lang: string;
}

/**
 * Owns the transient location/weather enrichment: GPS or IP city detection,
 * date-aware weather lookup, scope generations for import-review, and the
 * latest*Ref guards so a lookup never overwrites manually edited weather.
 */
export function useLocationWeatherAutofill({
  metadata,
  filled,
  fieldScope,
  fill,
  onUpdate,
  t,
  lang,
}: UseLocationWeatherAutofillOptions) {
  const [locationStatus, setLocationStatus] = useState<string | null>(null);
  const [weatherStatus, setWeatherStatus] = useState<string | null>(null);
  const [isResolvingLocation, setIsResolvingLocation] = useState(false);
  const [isResolvingWeather, setIsResolvingWeather] = useState(false);
  const fieldScopeRef = useRef(fieldScope);
  const enrichmentScopeGenerationRef = useRef(0);
  const enrichmentMountedRef = useRef(false);
  const latestLocationRef = useRef(metadata.location ?? '');
  const latestDateRef = useRef(metadata.date);
  const latestWeatherRef = useRef(metadata.weather ?? '');
  const weatherEditVersionRef = useRef(0);
  const geolocation = useGeolocation();

  useLayoutEffect(() => {
    latestLocationRef.current = metadata.location ?? '';
    latestDateRef.current = metadata.date;
    latestWeatherRef.current = metadata.weather ?? '';
  }, [metadata.location, metadata.date, metadata.weather]);

  useLayoutEffect(() => {
    if (fieldScopeRef.current !== fieldScope) {
      fieldScopeRef.current = fieldScope;
      enrichmentScopeGenerationRef.current += 1;
    }
    enrichmentMountedRef.current = true;
    return () => {
      enrichmentMountedRef.current = false;
    };
  }, [fieldScope]);

  const isEnrichmentScopeCurrent = useCallback(
    (generation: number) =>
      enrichmentMountedRef.current &&
      fieldScopeRef.current === 'full' &&
      enrichmentScopeGenerationRef.current === generation,
    [],
  );

  // The only way a weather lookup starts: the weather button, or the city
  // detection that the detect button asks for.
  const queryWeatherForLocation = useCallback(async (
    locationOverride?: string,
    options?: { scopeGeneration?: number },
  ) => {
    const scopeGeneration = options?.scopeGeneration ?? enrichmentScopeGenerationRef.current;
    if (!isEnrichmentScopeCurrent(scopeGeneration)) return;
    const targetLocation = (locationOverride ?? latestLocationRef.current).trim();
    const targetDate = metadata.date;
    if (!targetLocation) return;

    setIsResolvingWeather(true);
    setWeatherStatus(t('weatherResolving'));

    // A manual weather edit (including typing then clearing) during the flight
    // outranks the pending lookup: compare both edit version and value.
    const weatherAtStart = latestWeatherRef.current;
    const weatherVersionAtStart = weatherEditVersionRef.current;

    try {
      const weather = await dashboardAPI.getWeather(targetLocation, targetDate, lang);
      if (!isEnrichmentScopeCurrent(scopeGeneration)) return;
      if (latestLocationRef.current.trim() !== targetLocation || latestDateRef.current !== targetDate) {
        setWeatherStatus(null);
        return;
      }
      if (
        weatherEditVersionRef.current !== weatherVersionAtStart
        || latestWeatherRef.current !== weatherAtStart
      ) {
        // The person edited or cleared weather while we waited — keep their choice.
        setWeatherStatus(null);
        return;
      }
      if (weather.trim()) {
        fill({ weather });
        setWeatherStatus(t('weatherReady'));
      } else {
        setWeatherStatus(t('weatherUnavailable'));
      }
    } catch {
      if (!isEnrichmentScopeCurrent(scopeGeneration)) return;
      setWeatherStatus(t('weatherUnavailable'));
    } finally {
      if (isEnrichmentScopeCurrent(scopeGeneration)) {
        setIsResolvingWeather(false);
      }
    }
  }, [isEnrichmentScopeCurrent, lang, metadata.date, fill, t]);

  const detectLocationAndWeather = useCallback(async () => {
    const scopeGeneration = enrichmentScopeGenerationRef.current;
    if (!isEnrichmentScopeCurrent(scopeGeneration)) return;
    setIsResolvingLocation(true);
    setLocationStatus(t('locationResolving'));

    try {
      let resolvedCity = '';
      const coordsString = await geolocation.detect();
      if (!isEnrichmentScopeCurrent(scopeGeneration)) return;

      if (coordsString) {
        const parsed = parseCoordinates(coordsString);
        if (parsed) {
          try {
            resolvedCity = (await dashboardAPI.getGeocode(parsed.lat, parsed.lng)).trim();
          } catch {
            resolvedCity = '';
          }
        }
      }

      if (!resolvedCity && isEnrichmentScopeCurrent(scopeGeneration)) {
        try {
          resolvedCity = (await dashboardAPI.getIpGeocode()).trim();
        } catch {
          resolvedCity = '';
        }
      }

      if (!isEnrichmentScopeCurrent(scopeGeneration)) return;

      if (resolvedCity) {
        fill({ location: resolvedCity });
        latestLocationRef.current = resolvedCity;
        setLocationStatus(t('locationReady'));
        await queryWeatherForLocation(resolvedCity, { scopeGeneration });
      } else {
        setLocationStatus(t('locationPermissionUnavailable'));
      }
    } catch {
      if (!isEnrichmentScopeCurrent(scopeGeneration)) return;
      setLocationStatus(t('locationPermissionUnavailable'));
    } finally {
      if (isEnrichmentScopeCurrent(scopeGeneration)) {
        setIsResolvingLocation(false);
      }
    }
  }, [geolocation, isEnrichmentScopeCurrent, fill, queryWeatherForLocation, t]);

  // Weather belongs to a place and a day: looked-up weather goes when either
  // changes. Weather the person typed is left alone, and nothing is looked up
  // here — the person asks for new weather with the weather button.
  const updatePlaceOrDate = (patch: Partial<JournalMetadata>) => {
    onUpdate(isStillFilled(metadata, filled, 'weather') ? { ...patch, weather: '' } : patch);
  };

  const handleWeatherEdit = (weather: string) => {
    weatherEditVersionRef.current += 1;
    onUpdate({ weather });
  };

  return {
    locationStatus,
    weatherStatus,
    isResolvingLocation,
    isResolvingWeather,
    queryWeatherForLocation,
    detectLocationAndWeather,
    updatePlaceOrDate,
    handleWeatherEdit,
  };
}
