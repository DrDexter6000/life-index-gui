import { useState, useCallback } from 'react';

interface GeolocationState {
  loading: boolean;
  error: string | null;
  location: string | null;
}

/**
 * Hook for browser geolocation — coordinates only.
 *
 * Returns browser coordinates as a "lat, lng" string. Naming and IP/weather
 * enrichment happen through backend adapter routes, not by this hook.
 */
export function useGeolocation() {
  const [state, setState] = useState<GeolocationState>({
    loading: false,
    error: null,
    location: null,
  });

  const detect = useCallback(async (): Promise<string | null> => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setState({ loading: false, error: 'Geolocation not available', location: null });
      return null;
    }

    setState((prev) => ({ ...prev, loading: true, error: null }));

    return new Promise<string | null>((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const { latitude, longitude } = position.coords;
          const locationString = `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`;
          setState({ loading: false, error: null, location: locationString });
          resolve(locationString);
        },
        (err) => {
          let message = 'Location unavailable';
          if (err.code === err.PERMISSION_DENIED) {
            message = 'Permission denied';
          } else if (err.code === err.TIMEOUT) {
            message = 'Location request timed out';
          }
          setState({ loading: false, error: message, location: null });
          resolve(null);
        },
        {
          enableHighAccuracy: false,
          timeout: 8000,
          maximumAge: 300000,
        },
      );
    });
  }, []);

  return { ...state, detect };
}
